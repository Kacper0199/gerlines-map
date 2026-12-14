import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import type { DB } from "@gerlines/db";
import type { Kysely } from "kysely";
import { neutralKey } from "../signals/iris-notices.ts";
import { MISSING_KEY } from "../signals/parse-days.ts";
import { warningWindow } from "../signals/warnings/commands.ts";
import { recordedReadings, sampledReadings } from "./recorded.ts";
import { WORKS_SOURCE_IDS } from "./sources.ts";
import { locateSections, type WorksReading, writeReading } from "./store.ts";

export const WORKS_USAGE = `  works --from DAY|INSTANT [--to DAY|INSTANT] | --sample DIRECTORY [--allow-shared]
      read the recorded strecken.info and VRR answers of the window (or the files sample.ts saved) into the track_
      tables and cut the sections from the matched shapes; a second run leaves every row as it was`;

async function* readings(values: {
  from?: string;
  to?: string;
  sample?: string;
}): AsyncGenerator<WorksReading> {
  const root = values.sample ?? process.env.RECORDINGS_DIR?.trim() ?? "";
  if (!isAbsolute(root)) throw new Error("--sample or RECORDINGS_DIR must be an absolute path");
  if (values.sample !== undefined) {
    yield* sampledReadings(root);
    return;
  }
  const window = warningWindow(values);
  for (const source of WORKS_SOURCE_IDS) {
    yield* recordedReadings(root, source, window.from, window.to);
  }
}

export async function commandWorks(
  args: string[],
  open: (allowShared: boolean) => Promise<Kysely<DB>>,
): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: "string" },
      to: { type: "string" },
      sample: { type: "string" },
      "allow-shared": { type: "boolean" },
    },
  });
  const key = neutralKey(process.env.SIGNALS_NOTICE_KEY);
  if (key === null) {
    process.stderr.write(`${MISSING_KEY}\n`);
    return 2;
  }
  const db = await open(values["allow-shared"] ?? false);
  try {
    const totals: Record<string, { readings: number; kept: number; unreadable: number }> = {};
    for await (const reading of readings(values)) {
      const counts = await writeReading(db, reading, key);
      const total = totals[reading.source] ?? { readings: 0, kept: 0, unreadable: 0 };
      totals[reading.source] = {
        readings: total.readings + 1,
        kept: total.kept + counts.kept,
        unreadable: total.unreadable + counts.unreadable,
      };
    }
    const sections = await locateSections(db);
    process.stdout.write(`${JSON.stringify({ totals, sections }, null, 2)}\n`);
    return 0;
  } finally {
    await db.destroy();
  }
}

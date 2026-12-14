import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import type { DB } from "@gerlines/db";
import type { Kysely } from "kysely";
import { RECORDED_FEEDS } from "./model.ts";
import { parseRecordedWarnings } from "./parse.ts";
import { stationsUnderWarnings, warningsReport } from "./report.ts";

export const WARNING_USAGE = `  warnings --from DAY|INSTANT [--to DAY|INSTANT] [--sources id,id] [--allow-earlier-window] [--allow-shared]
      read the DWD CAP, NINA and LHP warning payloads observed in the window (a day YYYY-MM-DD covers the whole UTC
      day, both days included; an ISO instant with its offset starts or ends the window exactly, the end excluded)
      into warning_version, warning_text, warning_area, warning_gap and signal_payload; a second run leaves every
      row as it was. Windows are parsed in order: a window is refused when payloads observed after its end were
      already read. --allow-earlier-window parses it anyway; then what the later payloads closed is not seen and
      not derived again, so a warning can stay open or closed wrongly until every later window is parsed again
  warnings-report --from DAY|INSTANT [--to DAY|INSTANT] [--at INSTANT --feed-version ID] [--allow-shared]
      totals of the stored warnings of the window, chains, cells, bytes and row digests (JSON); with --at, the
      German stop places under a warning in force at that instant by Land`;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const DAY_MS = 86_400_000;

/** The window [from, to) in epoch ms: a day starts at its UTC midnight and, as `--to`, ends at the next one. */
export function warningWindow(values: { from?: string; to?: string }): {
  from: number;
  to: number;
} {
  const start = values.from ?? "";
  const end = values.to ?? start;
  const read = (value: string, isEnd: boolean): number => {
    if (DAY.test(value)) return Date.parse(`${value}T00:00:00Z`) + (isEnd ? DAY_MS : 0);
    if (INSTANT.test(value)) return Date.parse(value);
    throw new Error(`${value} is neither a UTC day YYYY-MM-DD nor an ISO instant with its offset`);
  };
  const from = read(start, false);
  const to = read(end, true);
  if (!(to > from)) throw new Error("--to must end after --from");
  return { from, to };
}

type Open = (allowShared: boolean) => Promise<Kysely<DB>>;

const instant = (value: string | undefined, flag: string): Date | null => {
  if (value === undefined) return null;
  if (!INSTANT.test(value)) throw new Error(`${flag} takes an ISO instant with its offset`);
  return new Date(value);
};

/** The station read the report options ask for: an instant, the instant known at, and a feed version. */
function stationRead(values: {
  at?: string;
  "as-of"?: string;
  "feed-version"?: string;
}): { at: Date; asOf: Date | null; feedVersion: number } | null {
  const at = instant(values.at, "--at");
  const asOf = instant(values["as-of"], "--as-of");
  const feedVersion = values["feed-version"] === undefined ? null : Number(values["feed-version"]);
  if ((at === null) !== (feedVersion === null))
    throw new Error("--at and --feed-version go together");
  if (feedVersion !== null && !Number.isInteger(feedVersion))
    throw new Error("--feed-version takes an id");
  return at && feedVersion !== null ? { at, asOf, feedVersion } : null;
}

function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

function recordingsRoot(): string {
  const root = process.env.RECORDINGS_DIR?.trim() ?? "";
  if (!isAbsolute(root)) throw new Error("RECORDINGS_DIR must be an absolute path");
  return root;
}

function sourceList(value: string | undefined): string[] | undefined {
  const sources = value?.split(",");
  for (const source of sources ?? []) {
    if (!RECORDED_FEEDS[source]) {
      throw new Error(`--sources takes ${Object.keys(RECORDED_FEEDS).join(", ")}`);
    }
  }
  return sources;
}

/** The warning commands of `gerlines signals`, given the CLI's guarded database opener. */
export function warningCommands(open: Open): Record<string, (args: string[]) => Promise<number>> {
  return {
    warnings: async (args) => {
      const { values } = parseArgs({
        args,
        options: {
          from: { type: "string" },
          to: { type: "string" },
          sources: { type: "string" },
          "allow-earlier-window": { type: "boolean" },
          "allow-shared": { type: "boolean" },
        },
      });
      const window = warningWindow(values);
      const root = recordingsRoot();
      const sources = sourceList(values.sources);
      const db = await open(values["allow-shared"] ?? false);
      try {
        const started = Date.now();
        const report = await parseRecordedWarnings(
          db,
          {
            root,
            ...window,
            ...(sources ? { sources } : {}),
            allowEarlierWindow: values["allow-earlier-window"] ?? false,
          },
          (line) => process.stderr.write(`${line}\n`),
        );
        print(JSON.stringify({ ...report, seconds: (Date.now() - started) / 1000 }, null, 2));
        return report.failedPayloads === 0 ? 0 : 1;
      } finally {
        await db.destroy();
      }
    },
    "warnings-report": async (args) => {
      const { values } = parseArgs({
        args,
        options: {
          from: { type: "string" },
          to: { type: "string" },
          at: { type: "string" },
          "as-of": { type: "string" },
          "feed-version": { type: "string" },
          "allow-shared": { type: "boolean" },
        },
      });
      const window = warningWindow(values);
      const read = stationRead(values);
      const db = await open(values["allow-shared"] ?? false);
      try {
        const report = await warningsReport(db, new Date(window.from), new Date(window.to));
        const stations = read
          ? {
              at: read.at.toISOString(),
              asOf: (read.asOf ?? read.at).toISOString(),
              byLand: await stationsUnderWarnings(db, read.feedVersion, read.at, read.asOf),
            }
          : null;
        print(JSON.stringify({ ...report, stations }, null, 2));
        return 0;
      } finally {
        await db.destroy();
      }
    },
  };
}

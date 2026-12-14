import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { createDatabase, type DB, resolveDatabaseUrl } from "@gerlines/db";
import { type Kysely, sql } from "kysely";
import { errorMessage } from "../log.ts";
import { assertThrowawayDatabase, databaseNameOf } from "../realtime/database-guard.ts";
import { loadTimetables } from "../realtime/timetable-load.ts";
import { commandWorks, WORKS_USAGE } from "../works/commands.ts";
import { BOARD_USAGE, commandBoard, commandBoardCompare } from "./board/command.ts";
import { neutralKey } from "./iris-notices.ts";
import { dayMatchers, linkRecordedDays, timetableVersionsFor } from "./link-days.ts";
import { MISSING_KEY, parseRecordedDays } from "./parse-days.ts";
import { signalsReport } from "./report.ts";
import { WARNING_USAGE, warningCommands } from "./warnings/commands.ts";

const USAGE = `gerlines signals

Usage: node src/signals/cli.ts <command> [options]

  parse --from YYYY-MM-DD [--to YYYY-MM-DD] [--stations EVA,EVA] [--only iris|fasta] [--allow-shared]
      read the IRIS changes and plans and the FaSta states recorded on these UTC days (both included) into
      train_notice, facility_state and signal_payload; a second run leaves every row as it was
  link --from YYYY-MM-DD [--to YYYY-MM-DD] [--allow-shared]
      link the IRIS stops of the trips that start on these days (IRIS start dates, both included) to trip instances
      with the realtime matcher and the newest two timetable versions published by each day (ADR-0015), and let
      their notices take the links; a day no loaded version covers is left as it is; a second run over the same
      answers changes no row; about 1.2 GB resident
  report --from YYYY-MM-DD [--to YYYY-MM-DD] [--allow-shared]
      totals of the stored notices and lift states of the window, bytes and row digests (JSON)
${WARNING_USAGE}
${WORKS_USAGE}
${BOARD_USAGE}

Environment: SIGNALS_NOTICE_KEY (at least 32 characters, for the keyed hash of neutral notices), RECORDINGS_DIR (absolute), DATABASE_URL or POSTGRES_HOST, _PORT, _USER, _PASSWORD, _DB
(a throwaway database such as gerlines_test124n; the shared gerlines only with --allow-shared).`;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

function days(values: { from?: string; to?: string }): { from: string; to: string } {
  const from = values.from ?? "";
  const to = values.to ?? from;
  if (!DAY.test(from) || !DAY.test(to) || to < from) {
    throw new Error("--from (and --to) must be UTC days YYYY-MM-DD, --to not before --from");
  }
  return { from, to };
}

async function openDatabase(allowShared: boolean): Promise<Kysely<DB>> {
  const databaseUrl =
    process.env.DATABASE_URL?.trim() ||
    (process.env.POSTGRES_HOST?.trim() ? resolveDatabaseUrl(process.env) : undefined);
  if (!databaseUrl)
    throw new Error("DATABASE_URL (or POSTGRES_HOST and the other POSTGRES_ settings) is required");
  assertThrowawayDatabase(databaseNameOf(databaseUrl), allowShared);
  const db = createDatabase({
    databaseUrl: resolveDatabaseUrl({ DATABASE_URL: databaseUrl }),
    applicationName: "gerlines-signals",
    maxConnections: 2,
  });
  try {
    const row = await sql<{ name: string }>`SELECT current_database() AS name`.execute(db);
    assertThrowawayDatabase(row.rows[0]?.name ?? null, allowShared);
    return db;
  } catch (error) {
    await db.destroy();
    throw error;
  }
}

async function commandParse(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: "string" },
      to: { type: "string" },
      stations: { type: "string" },
      only: { type: "string" },
      "allow-shared": { type: "boolean" },
    },
  });
  const window = days(values);
  const root = process.env.RECORDINGS_DIR?.trim() ?? "";
  if (!isAbsolute(root)) throw new Error("RECORDINGS_DIR must be an absolute path");
  if (values.only !== undefined && values.only !== "iris" && values.only !== "fasta") {
    throw new Error("--only takes iris or fasta");
  }
  const stations = values.stations?.split(",").map((value) => {
    if (!/^\d{7}$/.test(value))
      throw new Error(`--stations takes seven-digit EVA numbers, not ${value}`);
    return Number(value);
  });
  const key = neutralKey(process.env.SIGNALS_NOTICE_KEY);
  if (key === null && values.only !== "fasta") {
    process.stderr.write(`${MISSING_KEY}\n`);
    return 2;
  }
  const db = await openDatabase(values["allow-shared"] ?? false);
  try {
    const started = Date.now();
    const report = await parseRecordedDays(
      db,
      {
        root,
        ...window,
        ...(stations ? { stations } : {}),
        iris: values.only !== "fasta",
        fasta: values.only !== "iris",
        neutralKey: key,
      },
      (line) => process.stderr.write(`${line}\n`),
    );
    print(JSON.stringify({ ...report, seconds: (Date.now() - started) / 1000 }, null, 2));
    return report.failedPayloads === 0 ? 0 : 1;
  } finally {
    await db.destroy();
  }
}

async function commandLink(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: "string" },
      to: { type: "string" },
      "allow-shared": { type: "boolean" },
    },
  });
  const window = days(values);
  const root = process.env.RECORDINGS_DIR?.trim() ?? "";
  if (!isAbsolute(root)) throw new Error("RECORDINGS_DIR must be an absolute path");
  const db = await openDatabase(values["allow-shared"] ?? false);
  try {
    const started = Date.now();
    const matcherFor = dayMatchers(
      (day) => timetableVersionsFor(db, day),
      (ids) => loadTimetables(db, { at: Date.parse(`${window.to}T12:00:00Z`), max: 2, ids }),
    );
    const reports = await linkRecordedDays(db, { root, ...window, matcherFor }, (line) =>
      process.stderr.write(`${line}\n`),
    );
    print(JSON.stringify({ days: reports, seconds: (Date.now() - started) / 1000 }, null, 2));
    return reports.every((report) => report.failedPayloads === 0) ? 0 : 1;
  } finally {
    await db.destroy();
  }
}

async function commandReport(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: "string" },
      to: { type: "string" },
      "allow-shared": { type: "boolean" },
    },
  });
  const window = days(values);
  const db = await openDatabase(values["allow-shared"] ?? false);
  try {
    const from = new Date(`${window.from}T00:00:00Z`);
    const to = new Date(Date.parse(`${window.to}T00:00:00Z`) + 86_400_000);
    print(JSON.stringify(await signalsReport(db, from, to), null, 2));
    return 0;
  } finally {
    await db.destroy();
  }
}

const COMMANDS: Record<string, (args: string[]) => Promise<number>> = {
  parse: commandParse,
  link: commandLink,
  report: commandReport,
  ...warningCommands(openDatabase),
  works: (args) => commandWorks(args, openDatabase),
  board: commandBoard,
  "board-compare": commandBoardCompare,
};

async function main(argv: string[]): Promise<number> {
  const [name, ...args] = argv;
  const command = name ? COMMANDS[name] : undefined;
  if (!command) {
    print(USAGE);
    return name ? 2 : 0;
  }
  return command(args);
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`signals command failed: ${errorMessage(error).slice(0, 500)}\n`);
    process.exitCode = 1;
  },
);

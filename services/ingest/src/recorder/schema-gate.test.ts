import { createServer, type Server, type Socket } from "node:net";
import { checkMigrations, type MigrationComparison } from "@gerlines/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Logger, LogLevel } from "../log.ts";
import type { SourceDefinition } from "../sources.ts";
import { FakeIndex } from "../testing/fake-index.ts";
import { VirtualClock } from "../testing/virtual-clock.ts";
import { SCHEMA_CHECK_TIMEOUT_MS, SCHEMA_RECHECK_MS, SchemaGate } from "./schema-gate.ts";

const START = Date.parse("2026-11-14T22:00:00.000Z");
const source = { id: "vbn-rt" } as SourceDefinition;
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const never = new Promise<MigrationComparison>(() => undefined);

function comparison(state: MigrationComparison["state"], extra: Partial<MigrationComparison> = {}) {
  return {
    state,
    codeNewest: 105,
    databaseNewest: state === "behind" ? 103 : state === "ahead" ? 106 : 105,
    pending: state === "behind" ? [104, 105] : [],
    unknown: state === "ahead" ? [106] : [],
    changed: [],
    ...extra,
  } satisfies MigrationComparison;
}

type Answer = MigrationComparison | Error | Promise<MigrationComparison>;

const CHECK_TIMEOUT_MS = 200;

function setup(answers: Answer[], check?: () => Promise<MigrationComparison>) {
  const clock = new VirtualClock(START);
  const index = new FakeIndex();
  const lines: Array<{ level: LogLevel; message: string; fields: Record<string, unknown> }> = [];
  const logger: Logger = {
    log: (level, message, fields = {}) => lines.push({ level, message, fields: { ...fields } }),
  };
  let checks = 0;
  const gate = new SchemaGate({
    index,
    clock,
    logger,
    database: "db:5432/gerlines",
    checkTimeoutMs: CHECK_TIMEOUT_MS,
    check: async () => {
      checks += 1;
      if (check) return check();
      const answer = answers[Math.min(checks - 1, answers.length - 1)];
      if (answer instanceof Error) throw answer;
      if (!answer) throw new Error("no answer");
      return answer;
    },
  });
  return { clock, index, lines, gate, checks: () => checks };
}

const sockets: Socket[] = [];
let silent: Server;
let silentUrl: string;

beforeAll(async () => {
  silent = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  silentUrl = `postgres://u:p@127.0.0.1:${(silent.address() as { port: number }).port}/gerlines_never_answers`;
});

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => silent.close(resolve));
});

describe("SchemaGate", () => {
  it("passes writes once the database is equal and logs that once", async () => {
    const { gate, index, lines } = setup([comparison("equal")]);

    await gate.recheck();
    await gate.upsertSources([source]);
    await gate.recheck();

    expect(index.sources.has("vbn-rt")).toBe(true);
    expect(lines).toEqual([
      {
        level: "info",
        message: "database schema checked, migrations are left to the deploy step",
        fields: {
          database: "db:5432/gerlines",
          state: "equal",
          databaseNewest: 105,
          codeNewest: 105,
          unknown: [],
          changed: [],
        },
      },
    ]);
  });

  it("passes writes when the database is ahead and names the migrations it does not know", async () => {
    const { gate, index, lines } = setup([comparison("ahead")]);

    await gate.recheck();
    await gate.upsertSources([source]);

    expect(index.sources.has("vbn-rt")).toBe(true);
    expect(lines[0]?.fields).toMatchObject({ state: "ahead", databaseNewest: 106, unknown: [106] });
  });

  it("warns when an applied migration's file changed, and still passes writes", async () => {
    const { gate, index, lines } = setup([comparison("equal", { changed: [41] })]);

    await gate.recheck();
    await gate.upsertSources([source]);

    expect(index.sources.has("vbn-rt")).toBe(true);
    expect(lines[0]).toMatchObject({ level: "warn", fields: { changed: [41] } });
  });

  it("refuses every write while the database is behind, logging the error once", async () => {
    const { gate, index, lines } = setup([comparison("behind")]);

    await gate.recheck();
    await expect(gate.upsertSources([source])).rejects.toThrow(
      "index writes refused: the database schema is behind this build's migrations (pending 104, 105)",
    );
    await expect(gate.insertObjects([])).rejects.toThrow(/behind/);
    await gate.recheck();

    expect(index.calls).toEqual([]);
    expect(lines).toEqual([
      {
        level: "error",
        message:
          "database schema is behind this build's migrations, recording continues and index writes wait for the deploy step",
        fields: {
          database: "db:5432/gerlines",
          databaseNewest: 103,
          codeNewest: 105,
          pending: [104, 105],
        },
      },
    ]);
  });

  it("checks again at most once a minute on a refused write and resumes once the deploy step migrated", async () => {
    const { gate, index, lines, clock, checks } = setup([
      comparison("behind"),
      comparison("behind"),
      comparison("equal"),
    ]);
    await gate.recheck();

    await expect(gate.upsertSources([source])).rejects.toThrow(/behind/);
    expect(checks()).toBe(1);
    await clock.runUntil(START + SCHEMA_RECHECK_MS);
    await expect(gate.upsertSources([source])).rejects.toThrow(/behind/);
    await settle();
    expect(checks()).toBe(2);
    await clock.runUntil(START + 2 * SCHEMA_RECHECK_MS - 1);
    await expect(gate.upsertSources([source])).rejects.toThrow(/behind/);
    expect(checks()).toBe(2);
    await clock.runUntil(START + 2 * SCHEMA_RECHECK_MS);
    await expect(gate.upsertSources([source])).rejects.toThrow(/behind/);
    await settle();
    await gate.upsertSources([source]);

    expect(checks()).toBe(3);
    expect(index.sources.has("vbn-rt")).toBe(true);
    expect(lines.map((line) => `${line.level} ${line.message}`)).toEqual([
      "error database schema is behind this build's migrations, recording continues and index writes wait for the deploy step",
      "info database schema checked, index writes resume",
    ]);
  });

  it("refuses writes while the check cannot reach the database and opens on the first check that can", async () => {
    const { gate, index, lines, clock } = setup([
      new Error("connect ECONNREFUSED 127.0.0.1:5432"),
      comparison("equal"),
    ]);

    await gate.recheck();
    await expect(gate.upsertSources([source])).rejects.toThrow(
      "index writes refused: the schema check failed: connect ECONNREFUSED 127.0.0.1:5432",
    );
    await clock.runUntil(START + SCHEMA_RECHECK_MS);
    await expect(gate.upsertSources([source])).rejects.toThrow(/ECONNREFUSED/);
    await settle();
    await gate.upsertSources([source]);

    expect(index.sources.has("vbn-rt")).toBe(true);
    expect(lines).toEqual([
      {
        level: "warn",
        message:
          "database schema not checked, recording continues and index writes wait for a check",
        fields: { database: "db:5432/gerlines", error: "connect ECONNREFUSED 127.0.0.1:5432" },
      },
      expect.objectContaining({
        level: "info",
        message: "database schema checked, index writes resume",
      }),
    ]);
  });

  it("refuses writes at once while a check runs, starting one check for all of them", async () => {
    let answer: (value: MigrationComparison) => void = () => undefined;
    const pending = new Promise<MigrationComparison>((resolve) => {
      answer = resolve;
    });
    const { gate, index, checks } = setup([pending]);

    const results = await Promise.allSettled([
      gate.upsertSources([source]),
      gate.upsertGap("vbn-rt", { start: 1, end: 2 }),
    ]);
    answer(comparison("equal"));
    await settle();
    await gate.upsertSources([source]);

    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(checks()).toBe(1);
    expect(index.calls).toEqual(["sources"]);
  });

  it("gives up a check that does not answer within its real-time timeout, and refuses writes meanwhile", async () => {
    const { gate, lines } = setup([never]);

    const checking = gate.recheck();
    await expect(gate.upsertSources([source])).rejects.toThrow("was not checked yet");
    const started = Date.now();
    await checking;

    expect(Date.now() - started).toBeLessThan(CHECK_TIMEOUT_MS + 500);
    expect(gate.open).toBe(false);
    expect(lines).toEqual([
      expect.objectContaining({
        level: "warn",
        fields: expect.objectContaining({
          error: `the schema check did not answer within ${CHECK_TIMEOUT_MS / 1_000} s`,
        }),
      }),
    ]);
  });

  it("never lets a write wait for a database that accepts connections and never answers", async () => {
    const { gate, lines } = setup([], () =>
      checkMigrations({ databaseUrl: silentUrl, timeoutMs: 600_000 }),
    );

    const checking = gate.recheck();
    const started = Date.now();
    await expect(gate.upsertSources([source])).rejects.toThrow("was not checked yet");
    const refusedAfterMs = Date.now() - started;
    await checking;

    expect(refusedAfterMs).toBeLessThan(100);
    expect(lines.map((line) => line.fields.error)).toEqual([
      `the schema check did not answer within ${CHECK_TIMEOUT_MS / 1_000} s`,
    ]);
  });

  it("times its check in real time, so virtual time racing ahead does not fail a check that answers", async () => {
    let answer: (value: MigrationComparison) => void = () => undefined;
    const { gate, clock } = setup([
      new Promise<MigrationComparison>((resolve) => {
        answer = resolve;
      }),
    ]);

    const checking = gate.recheck();
    await clock.runUntil(START + 10 * SCHEMA_CHECK_TIMEOUT_MS);
    answer(comparison("equal"));
    await checking;

    expect(gate.open).toBe(true);
  });

  it("closes an open gate when a later check finds the database behind", async () => {
    const { gate, index, lines } = setup([comparison("equal"), comparison("behind")]);
    await gate.recheck();

    await expect(gate.ensureOpen()).rejects.toThrow(/behind/);
    await expect(gate.upsertSources([source])).rejects.toThrow(/behind/);

    expect(index.calls).toEqual([]);
    expect(lines.map((line) => line.level)).toEqual(["info", "error"]);
  });

  it("guards another writer with the same state", async () => {
    const { gate } = setup([comparison("behind"), comparison("equal")]);
    const other = new FakeIndex();
    const guarded = gate.over(other);
    await gate.recheck();

    await expect(guarded.upsertSources([source])).rejects.toThrow(/behind/);
    await gate.ensureOpen();
    await guarded.upsertSources([source]);

    expect(other.calls).toEqual(["sources"]);
  });

  it("checks without waiting for the minute when the reconcile asks", async () => {
    const { gate, checks } = setup([comparison("behind"), comparison("equal")]);
    await gate.recheck();

    await gate.ensureOpen();

    expect(checks()).toBe(2);
    expect(gate.open).toBe(true);
  });
});

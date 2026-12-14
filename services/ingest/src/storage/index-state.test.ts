import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  describeIndexState,
  INDEX_STATE_PATH,
  type IndexState,
  indexProblem,
  readIndexState,
  writeIndexState,
} from "./index-state.ts";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-index-state-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const owner = { pid: 4242, host: "recorder-host" };

function state(extra: Partial<IndexState> = {}): IndexState {
  return {
    pid: 4242,
    host: "recorder-host",
    mode: "check",
    state: "closed",
    since: "2026-11-15T00:10:00.000Z",
    reason: "the database schema is behind this build's migrations",
    pending: [104, 105],
    database: "db:5432/gerlines",
    unindexedSince: null,
    failingSince: null,
    failedWrites: 0,
    recoveredAt: null,
    ...extra,
  };
}

describe("the index state file", () => {
  it("is written whole and read back", async () => {
    await writeIndexState(root, state());

    expect(await readIndexState(root)).toEqual(state());
    expect(await readdir(root)).toContain(INDEX_STATE_PATH);
  });

  it("reads as missing when absent or unreadable", async () => {
    expect(await readIndexState(root)).toBeNull();
  });
});

describe("indexProblem", () => {
  it("names a closed gate of the recorder that holds the lock", () => {
    expect(indexProblem(state(), owner)).toBe(
      "index closed since 2026-11-15T00:10:00.000Z: the database schema is behind this build's migrations (pending 104, 105)",
    );
  });

  it("names a refused database setting", () => {
    expect(
      indexProblem(
        state({
          mode: "off",
          state: "refused",
          reason: "database URL is not a valid URL",
          pending: [],
        }),
        owner,
      ),
    ).toBe("index off since 2026-11-15T00:10:00.000Z: database URL is not a valid URL");
  });

  it("names failing index writes", () => {
    expect(
      indexProblem(
        state({
          state: "open",
          reason: null,
          pending: [],
          failingSince: "2026-11-15T00:20:00.000Z",
          failedWrites: 3,
        }),
        owner,
      ),
    ).toBe("index writes failing since 2026-11-15T00:20:00.000Z (3 failed)");
  });

  it.each([
    ["an open gate", state({ state: "open", reason: null, pending: [] }), owner],
    ["the database switched off", state({ mode: "off", state: "off", pending: [] }), owner],
    ["a state another process wrote", state(), { pid: 4243, host: "recorder-host" }],
    ["a state of another host", state(), { pid: 4242, host: "elsewhere" }],
    ["no recorder holding the lock", state(), null],
    ["no state", null, owner],
  ])("finds nothing wrong with %s", (_what, current, holder) => {
    expect(indexProblem(current, holder)).toBeNull();
  });
});

describe("describeIndexState", () => {
  it("names failing index writes and, once they work again, the recovery", () => {
    const open = { state: "open" as const, reason: null, pending: [], mode: "apply" as const };

    expect(
      describeIndexState(
        state({ ...open, failingSince: "2026-11-15T00:20:00.000Z", failedWrites: 12 }),
        owner,
      ),
    ).toBe(
      "index: open since 2026-11-15T00:10:00.000Z (apply mode, db:5432/gerlines); writes failing since 2026-11-15T00:20:00.000Z (12 failed)",
    );
    expect(
      describeIndexState(state({ ...open, recoveredAt: "2026-11-15T00:30:00.000Z" }), owner),
    ).toBe(
      "index: open since 2026-11-15T00:10:00.000Z (apply mode, db:5432/gerlines); writes recovered at 2026-11-15T00:30:00.000Z",
    );
    expect(
      describeIndexState(state({ ...open, unindexedSince: "2026-11-13T08:00:00.000Z" }), owner),
    ).toBe(
      "index: open since 2026-11-15T00:10:00.000Z (apply mode, db:5432/gerlines); rows missing since 2026-11-13T08:00:00.000Z, the reconcile writes them",
    );
  });

  it.each([
    [
      state(),
      "index: CLOSED since 2026-11-15T00:10:00.000Z (check mode, db:5432/gerlines): the database schema is behind this build's migrations (pending 104, 105)",
    ],
    [
      state({ state: "open", reason: null, pending: [] }),
      "index: open since 2026-11-15T00:10:00.000Z (check mode, db:5432/gerlines)",
    ],
    [
      state({
        mode: "apply",
        state: "open",
        reason: "migrations not applied: connect ECONNREFUSED",
        pending: [],
      }),
      "index: open since 2026-11-15T00:10:00.000Z (apply mode, db:5432/gerlines): migrations not applied: connect ECONNREFUSED",
    ],
    [
      state({ mode: "off", state: "off", reason: null, pending: [], database: null }),
      "index: off (RECORDER_DATABASE=off)",
    ],
    [
      state({
        mode: "off",
        state: "refused",
        reason: "database URL is not a valid URL",
        pending: [],
        database: null,
      }),
      "index: OFF since 2026-11-15T00:10:00.000Z: database URL is not a valid URL",
    ],
  ])("describes %j", (current, line) => {
    expect(describeIndexState(current, owner)).toBe(line);
  });

  it("says when no state comes from the recorder that holds the lock", () => {
    expect(describeIndexState(state(), { pid: 1, host: "other" })).toBe(
      "index: no state from the running recorder",
    );
    expect(describeIndexState(null, null)).toBe("index: no state from the running recorder");
  });
});

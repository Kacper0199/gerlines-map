import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SegmentPeriod } from "../../storage/paths.ts";
import { PayloadStore } from "../../storage/payload-store.ts";
import { boardFromRecordings } from "./command.ts";
import { fixtureText, MIDNIGHT, type Recorded } from "./fixtures.test-support.ts";
import { stationEvas } from "./recorded.ts";

const BASE = "https://apis.deutschebahn.com/db-api-marketplace/apis/timetables/v1";

/** The fixtures as the recorder stores them, plus one unchanged fetch of the last change answer. */
const STORED: readonly { recorded: Recorded; url: string; at?: string; payload?: Buffer }[] = [
  { recorded: MIDNIGHT.plan23, url: `${BASE}/plan/8000207/261112/23` },
  { recorded: MIDNIGHT.plan00, url: `${BASE}/plan/8000207/261113/00` },
  { recorded: MIDNIGHT.early, url: `${BASE}/fchg/8000207` },
  { recorded: MIDNIGHT.late, url: `${BASE}/fchg/8000207` },
  { recorded: MIDNIGHT.late, url: `${BASE}/fchg/8000207`, at: "2026-11-12T22:48:08.376Z" },
];

async function record(root: string, stored: typeof STORED = STORED): Promise<void> {
  const stores = new Map<string, PayloadStore>();
  for (const { recorded, url, at = recorded.at, payload: given } of stored) {
    const source = `db-iris-${recorded.endpoint}-${recorded.eva ?? 8000207}`;
    const period: SegmentPeriod = recorded.endpoint === "plan" ? "day" : "hour";
    const store =
      stores.get(source) ??
      new PayloadStore({ root, source, writer: "live", period, contentType: "application/xml" });
    stores.set(source, store);
    const payload = given ?? Buffer.from(fixtureText(recorded.file), "utf8");
    await store.storePayload(
      {
        v: 1,
        type: "fetch",
        source,
        run: "01a1bc5d-5405-75f6-9e34-8f0e79f7ce92",
        writer: "live",
        url,
        method: "GET",
        startedAt: at,
        observedAt: at,
        durationMs: 50,
        status: 200,
        headers: {},
      },
      payload,
      createHash("sha256").update(payload).digest("hex"),
      Date.parse(at),
    );
  }
  for (const store of stores.values()) await store.close();
}

async function listing(root: string): Promise<string[]> {
  return (await readdir(root, { recursive: true, withFileTypes: true }))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

describe("the board read from a recordings folder", () => {
  let root: string;
  const PATH_CHANGE = "-1789962302144368302-2611122242-4";
  const options = (at: string) => ({
    root,
    eva: 8000207,
    at: Date.parse(at),
    from: Date.parse("2026-11-12T22:20:00Z"),
    minutes: 60,
  });

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "gerlines-board-"));
    await record(root);
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("uses the newest fetch at or before the instant, an unchanged one included", async () => {
    const board = await boardFromRecordings(options("2026-11-12T22:49:00Z"));
    expect(board.realtime).toMatchObject({
      state: "current",
      knownAt: "2026-11-12T22:48:08Z",
      ageSeconds: 51,
    });
    expect(board.arrivals.find((row) => row.stopId === PATH_CHANGE)?.state).toBe("changed");
    const slot = (date: string, hour: number, inWindow: boolean) => ({
      date,
      hour,
      eva: 8000207,
      inWindow,
    });
    expect(board.planSlots).toEqual([
      { ...slot("2026-11-12", 21, false), knownAt: null, held: "not_recorded", stops: null },
      { ...slot("2026-11-12", 22, false), knownAt: null, held: "not_recorded", stops: null },
      { ...slot("2026-11-12", 23, true), knownAt: "2026-11-12T19:04:31Z", held: "stops", stops: 3 },
      { ...slot("2026-11-13", 0, true), knownAt: "2026-11-12T20:02:27Z", held: "stops", stops: 4 },
    ]);
    expect(board.realtime.answers).toEqual([
      { eva: 8000207, knownAt: "2026-11-12T22:48:08Z", held: "stops", stops: 7 },
    ]);
    expect(board.coverage).toEqual({
      state: "complete",
      reasons: [],
      evas: [{ eva: 8000207, state: "complete", reasons: [] }],
    });
  });

  it("never reads an answer fetched after the instant", async () => {
    const board = await boardFromRecordings(options("2026-11-12T22:20:00Z"));
    expect(board.realtime.knownAt).toBe("2026-11-12T22:18:09Z");
    expect(board.arrivals.find((row) => row.stopId === PATH_CHANGE)?.state).toBe("scheduled");
    const planOnly = await boardFromRecordings(options("2026-11-12T20:00:00Z"));
    expect(planOnly.realtime.state).toBe("none");
    expect(planOnly.departures.map((row) => row.scheduledTime)).toEqual([
      "2026-11-12T22:31:00Z",
      "2026-11-12T22:56:00Z",
      "2026-11-12T22:57:00Z",
    ]);
    expect(planOnly.planSlots.at(-1)).toMatchObject({ hour: 0, knownAt: null });
    const nothing = await boardFromRecordings(options("2026-11-12T19:00:00Z"));
    expect(nothing.departures).toEqual([]);
    expect(nothing.knownAt).toBeNull();
  });

  it("applies no change answer older than two hours and says so", async () => {
    const board = await boardFromRecordings(options("2026-11-13T00:48:10Z"));
    expect(board.realtime).toMatchObject({ state: "none", knownAt: null, ageSeconds: null });
    expect(board.departures.length).toBeGreaterThan(0);
    expect(board.departures.every((row) => row.predictedTime === null)).toBe(true);
  });

  it("gives the same board twice and writes nothing into the folder", async () => {
    const files = await listing(root);
    const first = await boardFromRecordings(options("2026-11-12T22:46:00Z"));
    const second = await boardFromRecordings(options("2026-11-12T22:46:00Z"));
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(await listing(root)).toEqual(files);
  });

  it("refuses a station that is not recorded", async () => {
    await expect(
      boardFromRecordings({ ...options("2026-11-12T22:46:00Z"), eva: 8000261 }),
    ).rejects.toThrow(/no DB Timetables recordings for EVA 8000261/);
  });
});

describe("an unchanged plan fetch that names an object of an earlier day", () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "gerlines-board-same-"));
    await record(root, [
      {
        recorded: MIDNIGHT.plan23,
        url: `${BASE}/plan/8000207/261109/13`,
        at: "2026-11-09T09:04:00Z",
      },
      { recorded: MIDNIGHT.plan23, url: `${BASE}/plan/8000207/261112/23` },
    ]);
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reads the earlier day's sidecar to find the stored answer", async () => {
    const board = await boardFromRecordings({
      root,
      eva: 8000207,
      at: Date.parse("2026-11-12T22:00:00Z"),
      from: Date.parse("2026-11-12T22:20:00Z"),
      minutes: 60,
    });
    expect(board.departures.map((row) => row.scheduledTime)).toEqual([
      "2026-11-12T22:31:00Z",
      "2026-11-12T22:56:00Z",
      "2026-11-12T22:57:00Z",
    ]);
    expect(board.planSlots.find((slot) => slot.hour === 23)?.knownAt).toBe("2026-11-12T19:04:31Z");
  });
});

describe("sources that answer empty (Emmerich 8001774, Berlin Hbf 8011160 beside 8098160)", () => {
  let root: string;
  const EMPTY = "iris-empty-8001774-20261108T155615Z.xml";
  const empty = (eva: number, endpoint: "plan" | "fchg", at: string): Recorded => ({
    endpoint,
    file: EMPTY,
    at,
    eva,
  });
  const lower = (endpoint: "plan" | "fchg", file: string, at: string): Recorded => ({
    endpoint,
    file,
    at,
    eva: 8098160,
  });
  const board = (eva: number, at: string) =>
    boardFromRecordings({
      root,
      eva,
      at: Date.parse(at),
      from: Date.parse("2026-11-12T23:00:00+01:00"),
      minutes: 60,
    });

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "gerlines-board-empty-"));
    await record(root, [
      {
        recorded: empty(8001774, "plan", "2026-11-12T19:04:00Z"),
        url: `${BASE}/plan/8001774/261112/23`,
      },
      { recorded: empty(8001774, "fchg", "2026-11-12T20:57:00Z"), url: `${BASE}/fchg/8001774` },
      {
        recorded: empty(8011160, "plan", "2026-11-12T19:04:00Z"),
        url: `${BASE}/plan/8011160/261112/23`,
      },
      { recorded: empty(8011160, "fchg", "2026-11-12T20:57:00Z"), url: `${BASE}/fchg/8011160` },
      {
        recorded: lower(
          "plan",
          "iris-plan-8098160-20261112T190401Z.xml",
          "2026-11-12T19:04:01.794Z",
        ),
        url: `${BASE}/plan/8098160/261112/23`,
      },
      {
        recorded: lower(
          "fchg",
          "iris-fchg-8098160-20261112T205705Z.xml",
          "2026-11-12T20:57:05.550Z",
        ),
        url: `${BASE}/fchg/8098160`,
      },
    ]);
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("says a station whose every answer is the empty timetable has no coverage, not no trains", async () => {
    const result = await board(8001774, "2026-11-12T21:00:00Z");
    expect(result.departures).toEqual([]);
    expect(result.coverage).toEqual({
      state: "none",
      reasons: ["source_empty"],
      evas: [{ eva: 8001774, state: "none", reasons: ["source_empty"] }],
    });
    expect(result.planSlots.find((slot) => slot.inWindow)).toMatchObject({
      held: "empty",
      stops: 0,
    });
    expect(result.realtime.answers).toEqual([
      { eva: 8001774, knownAt: "2026-11-12T20:57:00Z", held: "empty", stops: 0 },
    ]);
  });

  it("names the empty station number when another number of the station holds its rows", async () => {
    const result = await board(8011160, "2026-11-12T21:00:00Z");
    expect(result.station.evas).toEqual([8011160, 8098160]);
    expect(result.coverage).toEqual({
      state: "partial",
      reasons: ["source_empty"],
      evas: [
        { eva: 8011160, state: "none", reasons: ["source_empty"] },
        { eva: 8098160, state: "complete", reasons: [] },
      ],
    });
    expect(result.arrivals.map((row) => row.eva)).toEqual([8098160, 8098160, 8098160]);
  });

  it("says a board asked for an instant before the first recording has nothing recorded yet", async () => {
    const result = await board(8001774, "2026-11-12T18:00:00Z");
    expect(result.coverage).toEqual({
      state: "none",
      reasons: ["before_recording"],
      evas: [{ eva: 8001774, state: "none", reasons: ["before_recording"] }],
    });
  });
});

describe("the plan of a stop the changes alone name in the window", () => {
  let root: string;
  const NX_89738 = "9196165267678705306-2611122028-22";

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "gerlines-board-earlier-"));
    const late = Buffer.from(
      fixtureText(MIDNIGHT.late.file).replace(
        '<dp ct="2611130016" l="RE6">',
        '<dp ct="2611130210" l="RE6">',
      ),
      "utf8",
    );
    await record(root, [
      { recorded: MIDNIGHT.plan23, url: `${BASE}/plan/8000207/261112/23` },
      { recorded: MIDNIGHT.plan00, url: `${BASE}/plan/8000207/261113/00` },
      { recorded: MIDNIGHT.late, url: `${BASE}/fchg/8000207`, payload: late },
    ]);
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("is read back to the trip's start, so a long delay keeps its schedule (edited real answer: 2 h 13 min late)", async () => {
    const board = await boardFromRecordings({
      root,
      eva: 8000207,
      at: Date.parse("2026-11-12T22:50:00Z"),
      from: Date.parse("2026-11-13T01:00:00Z"),
      minutes: 60,
    });
    expect(board.departures.find((row) => row.stopId === NX_89738)).toMatchObject({
      planMissing: false,
      scheduledTime: "2026-11-12T22:57:00Z",
      predictedTime: "2026-11-13T01:10:00Z",
      delaySeconds: 133 * 60,
      platform: { scheduled: "3 A-C" },
    });
    expect(board.planSlots.filter((slot) => !slot.inWindow).map((slot) => slot.hour)).toEqual([
      20, 21, 22, 23, 0, 1,
    ]);
  });
});

describe("stationEvas", () => {
  it("adds the recorded platform areas that fold into a station", () => {
    expect(stationEvas(8000261, new Set([8000261, 8098261, 8098262]))).toEqual([
      8000261, 8098261, 8098262,
    ]);
    expect(stationEvas(8000261, new Set([8000261, 8098262]))).toEqual([8000261, 8098262]);
    expect(stationEvas(8000207, new Set([8000207, 8098261]))).toEqual([8000207]);
  });
});

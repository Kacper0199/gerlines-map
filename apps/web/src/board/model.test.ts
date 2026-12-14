import { describe, expect, it } from "vitest";
import { BOARD_NOW, boardRow } from "./fixtures.ts";
import {
  faceTimesOf,
  filterRows,
  groupsIn,
  ribbonOf,
  statusOf,
  summaryOf,
  timesOf,
  trackOf,
  tracksOf,
  viaHighlights,
  viaOf,
  withoutOwnTown,
} from "./model.ts";

const MIN = 60_000;

describe("board rows", () => {
  it("reads a missing realtime value as timetable only, never as on time", () => {
    expect(statusOf(boardRow({ delay: null }))).toEqual({ kind: "none" });
    expect(statusOf(boardRow({ delay: 0 }))).toEqual({ kind: "delay", minutes: 0, level: "ok" });
  });

  it("counts whole minutes as the punctuality rule does", () => {
    expect(statusOf(boardRow({ delaySeconds: 359 }))).toMatchObject({ minutes: 5, level: "minor" });
    expect(statusOf(boardRow({ delaySeconds: 360 }))).toMatchObject({ minutes: 6, level: "major" });
    expect(statusOf(boardRow({ delay: 15 }))).toMatchObject({ level: "severe" });
  });

  it("shows a cancelled train as cancelled whatever its delay", () => {
    expect(statusOf(boardRow({ state: "cancelled", delay: 4 }))).toEqual({ kind: "cancelled" });
  });

  it("keeps the planned time beside the expected one only when a whole minute lies between them", () => {
    const late = timesOf(boardRow({ minute: 5, delay: 7 }));
    expect(late).toEqual({ shown: BOARD_NOW + 12 * MIN, replaced: BOARD_NOW + 5 * MIN });
    const seconds = boardRow({ minute: 5, delaySeconds: 40 });
    expect(timesOf(seconds)).toEqual({ shown: BOARD_NOW + 5 * MIN, replaced: null });
  });

  it("puts the planned time on the face, so a board in planned order reads sorted, and the expected one beside it", () => {
    const rows = [
      boardRow({ minute: 1, delay: 20 }),
      boardRow({ minute: 2, delay: 0 }),
      boardRow({ minute: 3, delaySeconds: 40 }),
      boardRow({ minute: 4, delay: null }),
      boardRow({ minute: 5, state: "cancelled", delay: 9 }),
    ];
    const faces = rows.map(faceTimesOf);
    expect(faces.map((face) => face.planned)).toEqual(
      [1, 2, 3, 4, 5].map((minute) => BOARD_NOW + minute * MIN),
    );
    expect(faces.map((face) => face.expected)).toEqual([
      BOARD_NOW + 21 * MIN,
      null,
      null,
      null,
      null,
    ]);
  });

  it("finds the track of a platform with sections", () => {
    expect(["10 A-B", "9", "4a", "Gleis 3", "101"].map(trackOf)).toEqual([
      "10",
      "9",
      "4a",
      "Gleis 3",
      "101",
    ]);
  });

  it("lists tracks in number order and names the changed one", () => {
    const platform = (scheduled: string, actual: string | null) => ({
      scheduled,
      actual,
      changed: actual !== null,
    });
    const rows = [
      boardRow({ platform: platform("10 A-B", null) }),
      boardRow({ platform: platform("3", "2") }),
    ];
    expect(tracksOf(rows)).toEqual(["2", "10"]);
  });

  it("leaves the end and stops no longer served out of the stops between", () => {
    const row = boardRow({
      via: [
        { stopPlaceId: null, name: "Köln-Ehrenfeld", state: "cancelled" },
        { stopPlaceId: null, name: "Horrem", state: "scheduled" },
        {
          stopPlaceId: "00000000-0000-4000-8000-0000000000aa",
          name: "Aachen Hbf",
          state: "scheduled",
        },
      ],
    });
    expect(viaOf(row)).toEqual(["Horrem"]);
  });

  it("picks the next stop and the main stations when not all fit, in running order", () => {
    expect(viaHighlights(["A", "B", "Bonn Hbf", "C", "Koblenz Hbf", "D"], 3)).toEqual([
      "A",
      "Bonn Hbf",
      "Koblenz Hbf",
    ]);
    expect(viaHighlights(["A", "B", "C"], 2)).toEqual(["A", "B"]);
  });

  it("leaves the own town out of the stops of a main station's board", () => {
    const stops = ["Frankfurt (Main) Galluswarte", "Frankfurt (Oder)", "Langen (Hessen)"];
    expect(withoutOwnTown(stops, "Frankfurt (Main) Hbf")).toEqual([
      "Galluswarte",
      "Frankfurt (Oder)",
      "Langen (Hessen)",
    ]);
    expect(withoutOwnTown(["Frankfurt (Oder)"], "Frankfurt Hbf")).toEqual(["Frankfurt (Oder)"]);
    expect(withoutOwnTown(["Bad Nauheim"], "Bad Homburg")).toEqual(["Bad Nauheim"]);
  });
});

describe("the list", () => {
  const ice = boardRow({ minute: 1, train: { category: "hsr" } });
  const s12 = boardRow({
    minute: 2,
    train: { category: "sbahn" },
    platform: { scheduled: "11 B-C", actual: null, changed: null },
  });
  const bus = boardRow({ minute: 3, train: { category: "bus" } });

  it("offers only the groups that have a train and filters by group and track together", () => {
    const rows = [ice, s12, bus];
    expect(groupsIn(rows)).toEqual(["long", "sbahn", "other"]);
    expect(filterRows(rows, { groups: ["sbahn", "long"], track: null })).toEqual([ice, s12]);
    expect(filterRows(rows, { groups: ["sbahn", "long"], track: "11" })).toEqual([s12]);
    expect(filterRows(rows, { groups: [], track: null })).toBe(rows);
  });

  it("gives late trains as a share of those with a realtime value", () => {
    const rows = [
      boardRow({ delay: 0 }),
      boardRow({ delay: 6 }),
      boardRow({ delay: null }),
      boardRow({ state: "cancelled", delay: null }),
    ];
    expect(summaryOf(rows)).toEqual({ trains: 4, known: 2, late: 1, cancelled: 1 });
  });

  it("stacks the trains of a minute and leaves out those beyond the window", () => {
    const rows = [
      boardRow({ minute: 5 }),
      boardRow({ minute: 3, delay: 2 }),
      boardRow({ minute: 59, delay: 1 }),
      boardRow({ minute: -4, delay: 1 }),
    ];
    expect(ribbonOf(rows, BOARD_NOW, 60).map(({ minute, level }) => [minute, level])).toEqual([
      [5, 0],
      [5, 1],
    ]);
  });
});

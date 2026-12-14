import { describe, expect, it } from "vitest";
import { buildCardModel } from "./model.ts";
import { type StripRow, stripKeys, stripRows } from "./strip-rows.ts";
import { FIVE_STOPS, MINUTE, T0, testDetail, testStops } from "./test-detail.ts";

const NOW = T0 + 30 * MINUTE;

function shape(rows: StripRow[]): string[] {
  return rows.map((row) => {
    const name =
      row.kind === "now"
        ? "now"
        : row.kind === "gap"
          ? `gap:${row.side}:${row.count}`
          : `${row.kind}:${row.stop.name}`;
    return `${name} ${row.upper}/${row.lower}`;
  });
}

describe("stripRows", () => {
  it("shows the last passed stop, Now, the next stop, the one after it and the destination when collapsed", () => {
    const rows = stripRows(buildCardModel(testDetail(), NOW), "focus", false);
    expect(shape(rows)).toEqual([
      "gap:earlier:1 none/passed",
      "passed:Berlin-Spandau passed/passed",
      "now passed/ahead",
      "headline:Stendal Hbf ahead/ahead",
      "upcoming:Wolfsburg Hbf ahead/ahead",
      "upcoming:Hannover Hbf ahead/none",
    ]);
  });

  it("counts the stops it leaves out between the stop after next and the destination", () => {
    const specs = [
      ...FIVE_STOPS.slice(0, 4),
      { name: "Lehrte", arrival: 80, departure: 81, delay: 6 },
      { name: "Hannover Messe", arrival: 90, departure: 91, delay: 6 },
      { name: "Hannover Hbf", arrival: 100, delay: 5, platform: "9" },
    ];
    const rows = stripRows(
      buildCardModel(testDetail({ stops: testStops(specs) }), NOW),
      "focus",
      false,
    );
    expect(shape(rows).slice(3)).toEqual([
      "headline:Stendal Hbf ahead/ahead",
      "upcoming:Wolfsburg Hbf ahead/ahead",
      "gap:later:2 ahead/ahead",
      "upcoming:Hannover Hbf ahead/none",
    ]);
  });

  it("keys both later gaps of a train whose last stops are cancelled", () => {
    const specs = [
      ...FIVE_STOPS.slice(0, 4),
      { name: "Lehrte", arrival: 80, departure: 81, delay: 6 },
      { name: "Hannover Messe", arrival: 90, departure: 91, delay: 6 },
      { name: "Hannover Hbf", arrival: 100, departure: 101, delay: 5 },
      { name: "Minden", arrival: 130, cancelled: true },
    ];
    const rows = stripRows(
      buildCardModel(testDetail({ stops: testStops(specs) }), NOW),
      "focus",
      false,
    );
    expect(rows.filter((row) => row.kind === "gap" && row.side === "later")).toHaveLength(2);
    const keys = stripKeys(rows);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.at(-1)).toBe("gap-end");
    const moved = stripKeys(
      stripRows(
        buildCardModel(testDetail({ stops: testStops(specs) }), NOW + MINUTE),
        "focus",
        false,
      ),
    );
    expect(moved).toEqual(keys);
  });

  it("has no gap rows in the phone peek or with every stop shown", () => {
    const model = buildCardModel(testDetail(), NOW);
    for (const rows of [stripRows(model, "focus", true), stripRows(model, "all", false)]) {
      expect(rows.some((row) => row.kind === "gap")).toBe(false);
    }
  });

  it("starts the line at the Now dot in the phone peek", () => {
    const rows = stripRows(buildCardModel(testDetail(), NOW), "focus", true);
    expect(shape(rows)).toEqual(["now none/ahead", "headline:Stendal Hbf ahead/none"]);
  });

  it("lists every stop with passed and ahead parts of the line", () => {
    const rows = stripRows(buildCardModel(testDetail(), NOW), "all", false);
    expect(shape(rows)).toEqual([
      "passed:Berlin Hbf none/passed",
      "passed:Berlin-Spandau passed/passed",
      "now passed/ahead",
      "headline:Stendal Hbf ahead/ahead",
      "upcoming:Wolfsburg Hbf ahead/ahead",
      "upcoming:Hannover Hbf ahead/none",
    ]);
  });

  it("keeps a skipped cancelled stop ahead of Now", () => {
    const specs = FIVE_STOPS.map((spec, i) => (i === 2 ? { ...spec, cancelled: true } : spec));
    const rows = stripRows(
      buildCardModel(testDetail({ stops: testStops(specs) }), NOW),
      "all",
      false,
    );
    expect(shape(rows).slice(1, 5)).toEqual([
      "passed:Berlin-Spandau passed/passed",
      "now passed/ahead",
      "upcoming:Stendal Hbf ahead/ahead",
      "headline:Wolfsburg Hbf ahead/ahead",
    ]);
  });

  describe("cancelled stops the train has already passed", () => {
    const specs = [
      { name: "Berlin Hbf", departure: 0, delay: 2 },
      { name: "Berlin-Spandau", arrival: 10, departure: 12, delay: 4 },
      { name: "Rathenow", arrival: 18, departure: 19, delay: 5, cancelled: true },
      { name: "Schoenhausen", arrival: 22, departure: 23, delay: 5, cancelled: true },
      { name: "Stendal Ost", arrival: 36, departure: 37, delay: 6, cancelled: true },
      { name: "Stendal Hbf", arrival: 40, departure: 42, delay: 6 },
      { name: "Hannover Hbf", arrival: 100, delay: 5 },
    ];
    const model = buildCardModel(
      testDetail({ stops: testStops(specs), progress: { lastPassedIndex: 1, nextIndex: 2 } }),
      NOW,
    );

    it("places Now after the cancelled stops whose expected time has passed", () => {
      expect(shape(stripRows(model, "all", false))).toEqual([
        "passed:Berlin Hbf none/passed",
        "passed:Berlin-Spandau passed/passed",
        "passed:Rathenow passed/passed",
        "passed:Schoenhausen passed/passed",
        "now passed/ahead",
        "upcoming:Stendal Ost ahead/ahead",
        "headline:Stendal Hbf ahead/ahead",
        "upcoming:Hannover Hbf ahead/none",
      ]);
    });

    it("keeps the same order in the collapsed card", () => {
      expect(shape(stripRows(model, "focus", false))).toEqual([
        "gap:earlier:1 none/passed",
        "passed:Berlin-Spandau passed/passed",
        "passed:Rathenow passed/passed",
        "passed:Schoenhausen passed/passed",
        "now passed/ahead",
        "upcoming:Stendal Ost ahead/ahead",
        "headline:Stendal Hbf ahead/ahead",
        "upcoming:Hannover Hbf ahead/none",
      ]);
    });

    it("leaves the passed ones out of the phone peek", () => {
      expect(shape(stripRows(model, "focus", true))).toEqual([
        "now none/ahead",
        "upcoming:Stendal Ost ahead/ahead",
        "headline:Stendal Hbf ahead/none",
      ]);
    });

    it("never puts Now between cancelled stops when an earlier one has a stale or no time", () => {
      const names = (rows: StripRow[]) =>
        rows
          .filter((row) => row.kind !== "gap")
          .map((row) => (row.kind === "now" ? "now" : row.stop.name));
      const stale = testStops(specs).map((stop) =>
        stop.name === "Rathenow"
          ? { ...stop, predictedArrival: new Date(T0 + 50 * MINUTE).toISOString() }
          : stop,
      );
      const timeless = testStops(specs).map((stop) =>
        stop.name === "Rathenow"
          ? {
              ...stop,
              scheduledArrival: null,
              scheduledDeparture: null,
              predictedArrival: null,
              predictedDeparture: null,
            }
          : stop,
      );
      for (const stops of [stale, timeless]) {
        const shown = buildCardModel(
          testDetail({ stops, progress: { lastPassedIndex: 1, nextIndex: 2 } }),
          NOW,
        );
        expect(names(stripRows(shown, "all", false)).slice(1, 5)).toEqual([
          "Berlin-Spandau",
          "now",
          "Rathenow",
          "Schoenhausen",
        ]);
        expect(shape(stripRows(shown, "all", false)).slice(2, 5)).toEqual([
          "now passed/ahead",
          "upcoming:Rathenow ahead/ahead",
          "upcoming:Schoenhausen ahead/ahead",
        ]);
      }
    });

    it("places a cancelled stop without a prediction by its timetable shifted by the delay", () => {
      const unpredicted = testStops(specs).map((stop) =>
        stop.cancelled ? { ...stop, predictedArrival: null, predictedDeparture: null } : stop,
      );
      const late = buildCardModel(
        testDetail({ stops: unpredicted, progress: { lastPassedIndex: 1, nextIndex: 2 } }),
        T0 + 25 * MINUTE,
      );
      expect(
        stripRows(late, "all", false)
          .filter((row) => row.kind !== "gap")
          .map((row) => (row.kind === "now" ? "now" : row.stop.name)),
      ).toEqual([
        "Berlin Hbf",
        "Berlin-Spandau",
        "Rathenow",
        "now",
        "Schoenhausen",
        "Stendal Ost",
        "Stendal Hbf",
        "Hannover Hbf",
      ]);
    });
  });

  it("shows the first stop and the next one before departure", () => {
    const detail = testDetail({ progress: { lastPassedIndex: null, nextIndex: 0 } });
    const rows = stripRows(buildCardModel(detail, T0 - 5 * MINUTE), "focus", false);
    expect(shape(rows)).toEqual([
      "headline:Berlin Hbf none/ahead",
      "upcoming:Berlin-Spandau ahead/ahead",
      "gap:later:2 ahead/ahead",
      "upcoming:Hannover Hbf ahead/none",
    ]);
  });

  it("keeps only the stop the train stands at in the phone peek", () => {
    const detail = testDetail({ progress: { lastPassedIndex: 2, nextIndex: 3 } });
    const rows = stripRows(buildCardModel(detail, T0 + 47 * MINUTE), "focus", true);
    expect(shape(rows)).toEqual(["headline:Stendal Hbf none/none"]);
  });

  it("ends with the destination once the train has arrived", () => {
    const detail = testDetail({ progress: { lastPassedIndex: 4, nextIndex: null } });
    const rows = stripRows(buildCardModel(detail, T0 + 110 * MINUTE), "focus", false);
    expect(shape(rows)).toEqual([
      "gap:earlier:3 none/passed",
      "passed:Wolfsburg Hbf passed/passed",
      "headline:Hannover Hbf passed/none",
    ]);
  });

  it("shows cancelled stops between Now and the next served stop when collapsed", () => {
    const specs = FIVE_STOPS.map((spec, i) => (i === 2 ? { ...spec, cancelled: true } : spec));
    const model = buildCardModel(testDetail({ stops: testStops(specs) }), NOW);
    expect(shape(stripRows(model, "focus", false))).toEqual([
      "gap:earlier:1 none/passed",
      "passed:Berlin-Spandau passed/passed",
      "now passed/ahead",
      "upcoming:Stendal Hbf ahead/ahead",
      "headline:Wolfsburg Hbf ahead/ahead",
      "upcoming:Hannover Hbf ahead/none",
    ]);
    expect(shape(stripRows(model, "focus", true))).toEqual([
      "now none/ahead",
      "upcoming:Stendal Hbf ahead/ahead",
      "headline:Wolfsburg Hbf ahead/none",
    ]);
  });

  it("draws the line after the last served stop of a train that ends early in passed grey", () => {
    const specs = FIVE_STOPS.map((spec, i) => (i >= 3 ? { ...spec, cancelled: true } : spec));
    const model = buildCardModel(testDetail({ stops: testStops(specs) }), NOW);
    expect(shape(stripRows(model, "all", false)).slice(3)).toEqual([
      "headline:Stendal Hbf ahead/passed",
      "upcoming:Wolfsburg Hbf passed/passed",
      "upcoming:Hannover Hbf passed/none",
    ]);
    expect(shape(stripRows(model, "focus", false))).toEqual([
      "gap:earlier:1 none/passed",
      "passed:Berlin-Spandau passed/passed",
      "now passed/ahead",
      "headline:Stendal Hbf ahead/passed",
      "gap:later:2 passed/none",
    ]);
  });

  it("draws a cancelled train in plain rows from first to last stop", () => {
    const rows = stripRows(buildCardModel(testDetail({ cancelled: true }), NOW), "focus", false);
    expect(shape(rows)).toEqual([
      "plain:Berlin Hbf none/plain",
      "gap:later:3 plain/plain",
      "plain:Hannover Hbf plain/none",
    ]);
  });
});

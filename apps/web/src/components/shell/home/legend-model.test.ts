import { copyFor } from "@gerlines/i18n";
import { describe, expect, it } from "vitest";
import type { DataStatus } from "../../../motion/protocol.ts";
import {
  barSegments,
  countsKnown,
  type LegendState,
  legendColumns,
  legendEntries,
} from "./legend-model.ts";
import { countAt } from "./use-count-up.ts";

const copy = copyFor("en");

const STATUS: DataStatus = {
  state: "recorded",
  dataTimeMs: 1_760_970_000_000,
  trips: 100,
  realtime: 40,
  untracked: 10,
  counts: { hsr: 10, ld: 5, night: 0, rfast: 20, reg: 30, sbahn: 30, foreign: 5 },
  delayCounts: { ok: 60, minor: 10, major: 5, severe: 1, none: 19, foreign: 5 },
  error: undefined,
};

const STATE: LegendState = {
  colourMode: "category",
  status: STATUS,
  hiddenCategories: [],
  hiddenOperatorGroups: [],
};

describe("countsKnown", () => {
  it("is false while loading, before a data time and before the first applied keyframe", () => {
    expect(countsKnown({ ...STATUS, state: "loading" })).toBe(false);
    expect(countsKnown({ ...STATUS, dataTimeMs: undefined })).toBe(false);
    expect(countsKnown({ ...STATUS, framed: false })).toBe(false);
    expect(countsKnown(STATUS)).toBe(true);
  });
});

describe("legendEntries", () => {
  it("lists the seven categories with their counts, night hollow and foreign muted", () => {
    const entries = legendEntries(STATE, copy);
    expect(entries.map((entry) => entry.id)).toEqual([
      "hsr",
      "ld",
      "night",
      "rfast",
      "reg",
      "sbahn",
      "foreign",
    ]);
    expect(entries.map((entry) => entry.count)).toEqual([10, 5, 0, 20, 30, 30, 5]);
    expect(entries.find((entry) => entry.id === "night")?.hollow).toBe(true);
    expect(entries.find((entry) => entry.id === "foreign")?.opacity).toBeLessThan(1);
    expect(entries.every((entry) => entry.toggle === "category")).toBe(true);
  });

  it("marks a hidden category as not shown and keeps its count", () => {
    const entries = legendEntries({ ...STATE, hiddenCategories: ["sbahn"] }, copy);
    const sbahn = entries.find((entry) => entry.id === "sbahn");
    expect(sbahn?.shown).toBe(false);
    expect(sbahn?.count).toBe(30);
  });

  it("shows the counts as missing, never as zero, until they are known", () => {
    const entries = legendEntries({ ...STATE, status: { ...STATUS, framed: false } }, copy);
    expect(entries.every((entry) => entry.count === null)).toBe(true);
  });

  it("lists the delay classes in the delay mode, which cannot be hidden", () => {
    const entries = legendEntries({ ...STATE, colourMode: "delay" }, copy);
    expect(entries.map((entry) => entry.id)).toEqual([
      "ok",
      "minor",
      "major",
      "severe",
      "none",
      "foreign",
    ]);
    expect(entries.map((entry) => entry.count)).toEqual([60, 10, 5, 1, 19, 5]);
    expect(entries.every((entry) => entry.toggle === null)).toBe(true);
  });

  it("lists the operator groups in the operator mode, the neutral ones smaller and counts missing without data", () => {
    const entries = legendEntries({ ...STATE, colourMode: "operator" }, copy);
    expect(entries.at(-2)?.id).toBe("other");
    expect(entries.at(-1)?.id).toBe("unknown");
    expect(entries.at(-1)?.scale).toBeLessThan(1);
    expect(entries[0]?.scale).toBe(1);
    expect(entries.every((entry) => entry.count === null)).toBe(true);
    expect(entries.every((entry) => entry.toggle === "operator")).toBe(true);
  });
});

describe("barSegments", () => {
  it("gives each colour with trains its share, in legend order, and leaves out the empty ones", () => {
    const segments = barSegments(legendEntries(STATE, copy));
    expect(segments.map((segment) => segment.id)).toEqual([
      "hsr",
      "ld",
      "rfast",
      "reg",
      "sbahn",
      "foreign",
    ]);
    expect(segments.reduce((sum, segment) => sum + segment.share, 0)).toBeCloseTo(1);
    expect(segments[0]?.share).toBeCloseTo(0.1);
  });

  it("draws nothing while a count is missing or no train runs", () => {
    expect(
      barSegments(legendEntries({ ...STATE, status: { ...STATUS, framed: false } }, copy)),
    ).toEqual([]);
    const empty = { hsr: 0, ld: 0, night: 0, rfast: 0, reg: 0, sbahn: 0, foreign: 0 };
    expect(
      barSegments(legendEntries({ ...STATE, status: { ...STATUS, counts: empty } }, copy)),
    ).toEqual([]);
  });

  it("keeps a hidden colour in the bar, marked as not shown", () => {
    const segments = barSegments(legendEntries({ ...STATE, hiddenCategories: ["reg"] }, copy));
    expect(segments.find((segment) => segment.id === "reg")?.shown).toBe(false);
  });
});

describe("countAt", () => {
  it("starts at zero, never passes the target and lands on it", () => {
    expect(countAt(2694, 0)).toBe(0);
    expect(countAt(2694, 450)).toBeGreaterThan(1347);
    expect(countAt(2694, 450)).toBeLessThan(2694);
    expect(countAt(2694, 900)).toBe(2694);
    expect(countAt(2694, 5000)).toBe(2694);
  });

  it("only grows", () => {
    let last = 0;
    for (let elapsed = 0; elapsed <= 900; elapsed += 30) {
      const now = countAt(2694, elapsed);
      expect(now).toBeGreaterThanOrEqual(last);
      last = now;
    }
  });
});

describe("legendColumns", () => {
  const german = [175, 160, 120, 150, 90, 120, 171.5];
  it("keeps two columns when the widest row of each fits beside the other", () => {
    expect(legendColumns(german, 384, 8)).toBe(2);
    expect(legendColumns([135, 120, 110, 100, 90, 120, 140], 342, 8)).toBe(2);
  });

  it("falls to one column when a name would have to break, as the German at a tablet's panel", () => {
    expect(legendColumns([185, 160, 120, 150, 90, 120, 171.5], 342, 8)).toBe(1);
  });

  it("counts the first half, rounded up, as the first column", () => {
    expect(legendColumns([100, 100, 200, 100, 100], 309, 8)).toBe(2);
    expect(legendColumns([100, 100, 100, 200, 100], 307, 8)).toBe(1);
  });

  it("keeps two columns while nothing is measured", () => {
    expect(legendColumns([], 0, 8)).toBe(2);
    expect(legendColumns([0, 0, 0], 0, 8)).toBe(2);
  });
});

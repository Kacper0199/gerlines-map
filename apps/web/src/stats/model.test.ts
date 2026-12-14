import { STATS_DELAY_BINS, type StatsDelayBin, type StatsNetwork } from "@gerlines/schema/stats";
import { describe, expect, it } from "vitest";
import network from "./fixtures/network-2025-11.json" with { type: "json" };
import today from "./fixtures/today.json" with { type: "json" };
import {
  bandScale,
  binClass,
  binLabelMinutes,
  categoryEntries,
  delayBands,
  delayClasses,
  delayClassOf,
  durationParts,
  durationText,
  emptyReason,
  hourSeries,
  isTinyShare,
  percentNumber,
  percentOf,
  productOfLines,
} from "./model.ts";

const NET = network as unknown as StatsNetwork;

describe("delayClassOf", () => {
  it("follows the delay colour mode: early and under 3 minutes ok, 3 to 5 minor, 6 to 14 major, 15 and more severe", () => {
    expect(delayClassOf(-1800)).toBe("ok");
    expect(delayClassOf(-300)).toBe("ok");
    expect(delayClassOf(0)).toBe("ok");
    expect(delayClassOf(120)).toBe("ok");
    expect(delayClassOf(180)).toBe("minor");
    expect(delayClassOf(300)).toBe("minor");
    expect(delayClassOf(360)).toBe("major");
    expect(delayClassOf(840)).toBe("major");
    expect(delayClassOf(900)).toBe("severe");
    expect(delayClassOf(7200)).toBe("severe");
  });
});

describe("delayClasses", () => {
  it("sums the histogram bins per class and keeps the total equal to the observed stops", () => {
    const classes = delayClasses(NET.delayHistogram);
    expect(classes.total).toBe(NET.summary.observed);
    expect(classes.ok + classes.minor + classes.major + classes.severe).toBe(classes.total);
    expect(classes.ok).toBe(
      NET.delayHistogram.filter((bin) => (bin.fromS ?? 0) < 180).reduce((s, b) => s + b.count, 0),
    );
  });
  it("is empty for an empty histogram", () => {
    expect(delayClasses([])).toEqual({ ok: 0, minor: 0, major: 0, severe: 0, total: 0 });
  });
});

describe("binLabelMinutes", () => {
  it("names a bin by its lower edge in whole minutes and the open end with a plus", () => {
    expect(binLabelMinutes({ fromS: -1800, toS: -300, count: 1 })).toBe("\u221230");
    expect(binLabelMinutes({ fromS: 0, toS: 60, count: 1 })).toBe("0");
    expect(binLabelMinutes({ fromS: 960, toS: 1200, count: 1 })).toBe("16");
    expect(binLabelMinutes({ fromS: 7200, toS: null, count: 1 })).toBe("120+");
  });
});

describe("binClass", () => {
  it("colours a bin by its lower edge like the Delay mode of the map", () => {
    expect(binClass({ fromS: 0, toS: 60, count: 1 })).toBe("ok");
    expect(binClass({ fromS: 180, toS: 240, count: 1 })).toBe("minor");
    expect(binClass({ fromS: 600, toS: 660, count: 1 })).toBe("major");
    expect(binClass({ fromS: 960, toS: 1200, count: 1 })).toBe("severe");
    expect(binClass({ fromS: 7200, toS: null, count: 1 })).toBe("severe");
  });

  it("counts a bin without a lower edge as early, never as severe", () => {
    expect(binClass({ fromS: null, toS: -1800, count: 1 })).toBe("ok");
    const totals = delayClasses([{ fromS: null, toS: 0, count: 4 }]);
    expect(totals).toMatchObject({ ok: 4, severe: 0, total: 4 });
  });
});

describe("categoryEntries", () => {
  it("lists every map category in the legend order, with no row for those the answer lacks", () => {
    const entries = categoryEntries(NET.byCategory);
    expect(entries.map((entry) => entry.category)).toEqual([
      "hsr",
      "ld",
      "night",
      "rfast",
      "reg",
      "sbahn",
    ]);
    expect(entries.map((entry) => entry.row !== null)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
    expect(entries[2]?.row).toBe(NET.byCategory.find((row) => row.category === "night"));
  });

  it("appends the categories outside the map and the rows without a category after the map ones", () => {
    const row = (category: "urban" | "bus" | null) => ({ ...NET.byCategory[0], category }) as never;
    const entries = categoryEntries([row(null), row("bus"), ...NET.byCategory, row("urban")]);
    expect(entries.map((entry) => entry.category)).toEqual([
      "hsr",
      "ld",
      "night",
      "rfast",
      "reg",
      "sbahn",
      null,
      "bus",
      "urban",
    ]);
  });

  it("keeps an empty answer as six rows without data", () => {
    expect(categoryEntries([]).every((entry) => entry.row === null)).toBe(true);
  });
});

describe("productOfLines", () => {
  it("reads the product letters the lines carry, never the category", () => {
    expect(productOfLines(["IC35"])).toBe("IC");
    expect(productOfLines(["ICE"])).toBe("ICE");
    expect(productOfLines(["RE5", "RE5"])).toBe("RE");
    expect(productOfLines(["ICE", null])).toBe("ICE");
  });
  it("gives no product when the lines disagree, carry none or are not letters then digits", () => {
    expect(productOfLines(["IC35", "ICE"])).toBeNull();
    expect(productOfLines([null, null])).toBeNull();
    expect(productOfLines([])).toBeNull();
    expect(productOfLines(["S 1"])).toBeNull();
    expect(productOfLines(["12"])).toBeNull();
  });
});

describe("hourSeries", () => {
  it("lists all 24 hours, with a missing share where nothing was observed", () => {
    const series = hourSeries(NET.byHour);
    expect(series).toHaveLength(24);
    const first = NET.byHour[0];
    expect(series[first?.hour ?? 0]?.punctual6).toBe(first?.punctual6);
    const gap = hourSeries([
      { hour: 5, stops: 3, cancelled: 3, observedArrivals: 0, punctual6: null, meanDelayS: null },
    ]);
    expect(gap[5]?.punctual6).toBeNull();
    expect(gap[6]).toEqual({
      hour: 6,
      stops: 0,
      cancelled: 0,
      observedArrivals: 0,
      punctual6: null,
      meanDelayS: null,
    });
  });
});

describe("percentOf and durationParts", () => {
  it("formats a share with one decimal in the language's own style", () => {
    expect(percentOf(0.5278, "en")).toBe("52.8%");
    expect(percentOf(0.5278, "de")).toBe("52,8 %");
    expect(percentOf(0.5278, "pl")).toBe("52,8%");
    expect(percentOf(null, "en")).toBeNull();
  });
  it("says under 0.1 for a share above zero that would round to 0.0, and keeps a true zero", () => {
    const under = (value: string) => `under ${value}`;
    expect(percentOf(0.0003, "en", under)).toBe("under 0.1%");
    expect(percentOf(0.0003, "de", under)).toBe("under 0,1\u00a0%");
    expect(percentOf(0.0003, "fr", under)).toBe("under 0,1\u00a0%");
    expect(percentOf(0.0003, "nl", under)).toBe("under 0,1%");
    expect(percentOf(0.0004, "pl", under)).toBe("under 0,1%");
    expect(percentOf(0, "en", under)).toBe("0.0%");
    expect(percentOf(0.0005, "en", under)).toBe("0.1%");
    expect(percentOf(0.0003, "en")).toBe("0.0%");
    expect(isTinyShare(0.0004)).toBe(true);
    expect(isTinyShare(0)).toBe(false);
    expect(isTinyShare(0.0005)).toBe(false);
  });
  it("writes a delay under an hour in minutes with one decimal and from an hour in hours and whole minutes", () => {
    expect(durationParts(42)).toEqual({ unit: "min", value: 0.7 });
    expect(durationParts(0)).toEqual({ unit: "min", value: 0 });
    expect(durationParts(662.2)).toEqual({ unit: "min", value: 11 });
    expect(durationParts(3597)).toEqual({ unit: "min", value: 60 });
    expect(durationParts(3600)).toEqual({ unit: "h", value: 1, minutes: 0 });
    expect(durationParts(5340)).toEqual({ unit: "h", value: 1, minutes: 29 });
    expect(durationParts(17940)).toEqual({ unit: "h", value: 4, minutes: 59 });
    expect(durationParts(-90)).toEqual({ unit: "min", value: -1.5 });
    expect(durationText(662.2, "en", "min")).toBe("11.0 min");
    expect(durationText(276, "en", "min")).toBe("4.6 min");
    expect(durationText(42, "en", "min")).toBe("0.7 min");
    expect(durationText(0, "en", "min")).toBe("0.0 min");
    expect(durationText(5340, "en", "min")).toBe("1 h 29 min");
    expect(durationParts(null)).toBeNull();
  });
  it("never writes one screen in two styles: 89 minutes and 2 h 27 min are both hours", () => {
    const styles = [0, 120, 2_700, 5_340, 8_820].map((seconds) => durationParts(seconds)?.unit);
    expect(styles).toEqual(["min", "min", "min", "h", "h"]);
  });
});

describe("emptyReason", () => {
  it("separates a period without any stop from stops without a realtime arrival", () => {
    expect(emptyReason(NET.summary)).toBeNull();
    expect(emptyReason((today as unknown as StatsNetwork).summary)).toBe("no-stops");
    expect(
      emptyReason({ ...NET.summary, stops: 12, observed: 0, observedArrivals: 0, punctual6: null }),
    ).toBe("no-realtime");
    expect(emptyReason({ ...NET.summary, observedArrivals: 0, punctual6: null })).toBe(
      "no-arrivals",
    );
  });
});

describe("percentNumber", () => {
  it("rounds half up on the decimal digits of the share, never on its binary error", () => {
    expect(percentNumber(0.4305)).toBe(43.1);
    expect(percentNumber(0.5278)).toBe(52.8);
    expect(percentNumber(0.41049)).toBe(41);
    expect(percentNumber(0.4105)).toBe(41.1);
    expect(percentNumber(0)).toBe(0);
    expect(percentNumber(1)).toBe(100);
    expect(percentNumber(0.0005)).toBe(0.1);
  });
});

describe("delayBands", () => {
  const bin = (fromS: number | null, toS: number | null, count: number) => ({ fromS, toS, count });
  const histogram = [
    bin(-1800, -300, 2),
    bin(-300, 0, 8),
    bin(0, 60, 50),
    bin(60, 120, 6),
    bin(120, 180, 4),
    bin(180, 240, 7),
    bin(300, 360, 3),
    bin(360, 420, 5),
    bin(840, 900, 5),
    bin(900, 960, 3),
    bin(1500, 1800, 2),
    bin(1800, 2100, 2),
    bin(3600, 5400, 1),
    bin(7200, null, 2),
  ];

  it("folds the minute bins into the seven bands of the map's Delay classes", () => {
    const bands = delayBands(histogram);
    expect(bands.map((band) => band.key)).toEqual(["early", "b0", "b3", "b6", "b15", "b30", "b60"]);
    expect(bands.map((band) => band.count)).toEqual([10, 60, 10, 10, 5, 2, 3]);
    expect(bands.map((band) => band.className)).toEqual([
      "ok",
      "ok",
      "minor",
      "major",
      "severe",
      "severe",
      "severe",
    ]);
    expect(bands.map((band) => [band.fromMin, band.toMin])).toEqual([
      [null, 0],
      [0, 2],
      [3, 5],
      [6, 14],
      [15, 29],
      [30, 59],
      [60, null],
    ]);
  });

  it("gives each band its share of all observed stops and keeps the minute bins inside it", () => {
    const bands = delayBands(histogram);
    expect(bands.reduce((sum, band) => sum + band.share, 0)).toBeCloseTo(1, 9);
    expect(bands[1]?.share).toBeCloseTo(0.6, 9);
    expect(bands[3]?.minutes.map((entry) => entry.fromS)).toEqual([360, 840]);
  });

  it("keeps all seven bands at zero for an empty histogram", () => {
    const bands = delayBands([]);
    expect(bands).toHaveLength(7);
    expect(bands.every((band) => band.count === 0 && band.share === 0)).toBe(true);
  });

  it("matches the per class totals of the legend it replaces", () => {
    const bands = delayBands(NET.delayHistogram);
    const classes = delayClasses(NET.delayHistogram);
    const severe = bands.filter((band) => band.className === "severe");
    expect(severe.reduce((sum, band) => sum + band.count, 0)).toBe(classes.severe);
    expect(bands.reduce((sum, band) => sum + band.count, 0)).toBe(classes.total);
  });
});

describe("bandScale", () => {
  it("rounds the tallest share up to a half, three quarters or the whole", () => {
    expect(bandScale([0.1, 0.3], "share")).toBe(0.5);
    expect(bandScale([0.5], "share")).toBe(0.5);
    expect(bandScale([0.614, 0.136], "share")).toBe(0.75);
    expect(bandScale([0.8], "share")).toBe(1);
  });

  it("scales small samples to the tallest count itself", () => {
    expect(bandScale([4, 1, 2], "count")).toBe(4);
    expect(bandScale([7], "count")).toBe(7);
    expect(bandScale([0, 0], "count")).toBe(1);
  });
});

/** A small seeded generator, so the properties run over the same 400 histograms every time. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function randomHistogram(next: () => number): StatsDelayBin[] {
  const sparse = next() < 0.3;
  return STATS_DELAY_BINS.map(([fromS, toS]) => ({
    fromS,
    toS,
    count: sparse && next() < 0.7 ? 0 : Math.floor(next() ** 3 * 5000),
  }));
}

describe("delayBands and bandScale, as properties over random histograms", () => {
  const next = seeded(20261207);
  const cases = Array.from({ length: 400 }, () => randomHistogram(next));

  it("puts every minute bin in exactly one band and loses no stop", () => {
    for (const histogram of cases) {
      const bands = delayBands(histogram);
      const placed = bands.flatMap((band) => band.minutes);
      expect(placed).toHaveLength(histogram.length);
      expect(new Set(placed).size).toBe(histogram.length);
      const total = histogram.reduce((sum, bin) => sum + bin.count, 0);
      expect(bands.reduce((sum, band) => sum + band.count, 0)).toBe(total);
      for (const band of bands) {
        expect(band.count).toBe(band.minutes.reduce((sum, bin) => sum + bin.count, 0));
      }
    }
  });

  it("gives shares that add up to one, or all zero for an empty histogram", () => {
    for (const histogram of cases) {
      const bands = delayBands(histogram);
      const total = bands.reduce((sum, band) => sum + band.count, 0);
      const shares = bands.reduce((sum, band) => sum + band.share, 0);
      if (total === 0) expect(shares).toBe(0);
      else expect(shares).toBeCloseTo(1, 9);
      expect(bands.every((band) => band.share >= 0 && band.share <= 1)).toBe(true);
    }
  });

  it("puts a bin in the band whose edges hold its lower edge", () => {
    const holds = (band: ReturnType<typeof delayBands>[number], bin: StatsDelayBin) => {
      const minute = bin.fromS === null ? Number.NEGATIVE_INFINITY : bin.fromS / 60;
      return (
        (band.fromMin === null || minute >= band.fromMin) &&
        (band.toMin === null || minute <= band.toMin)
      );
    };
    const bands = cases.slice(0, 20).flatMap((histogram) => delayBands(histogram));
    expect(bands.every((band) => band.minutes.every((bin) => holds(band, bin)))).toBe(true);
  });

  it("scales shares to 0.5, 0.75 or 1, never under the tallest band", () => {
    for (const histogram of cases) {
      const shares = delayBands(histogram).map((band) => band.share);
      const top = bandScale(shares, "share");
      expect([0.5, 0.75, 1]).toContain(top);
      expect(top).toBeGreaterThanOrEqual(Math.max(...shares) - 1e-9);
    }
  });
});

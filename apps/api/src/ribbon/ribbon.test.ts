import type { RibbonQuarter } from "@gerlines/schema/day-ribbon";
import { describe, expect, it } from "vitest";
import { berlinMidnight, quartersOf, risesOf, type WarningSpan, warningMarks } from "./ribbon.ts";

const q = (late: number, measured = 1000): RibbonQuarter => ({ running: 1400, measured, late });
const START = Date.parse("2026-11-12T23:00:00Z");
const at = (time: string) => Date.parse(`2026-11-13T${time}:00Z`);

describe("quartersOf", () => {
  it("has 96 quarter hours, 92 and 100 on the days the clocks change", () => {
    expect(berlinMidnight("2026-11-13")).toBe(START);
    expect(berlinMidnight("2026-07-01")).toBe(Date.parse("2026-06-30T22:00:00Z"));
    expect(quartersOf("2026-11-13")).toHaveLength(96);
    expect(quartersOf("2026-03-29")).toHaveLength(92);
    expect(quartersOf("2026-10-25")).toHaveLength(100);
  });
});

describe("risesOf", () => {
  it("finds the fastest hour, its start and its numbers", () => {
    const [rise, ...more] = risesOf([q(100), q(100), q(110), q(150), q(200), q(200)], START);
    expect(more).toEqual([]);
    expect(rise).toMatchObject({
      at: "2026-11-12T23:00:00.000Z",
      to: "2026-11-13T00:00:00.000Z",
    });
    expect([rise?.from.late, rise?.until.late]).toEqual([100, 200]);
  });

  it("keeps at most three hours that do not overlap, in the order of the day", () => {
    const rises = risesOf(
      Array.from({ length: 40 }, (_, index) => q(100 + index * 15)),
      START,
    );
    expect(rises).toHaveLength(3);
    for (const [index, rise] of rises.entries()) {
      const next = rises[index + 1];
      if (next) expect(Date.parse(next.at)).toBeGreaterThanOrEqual(Date.parse(rise.to));
    }
  });

  it("says nothing over a gap, for few trains or a small change", () => {
    expect(risesOf([q(100), q(100), null, q(150), q(300)], START)).toEqual([]);
    expect(risesOf([q(1, 50), q(1, 50), q(1, 50), q(1, 50), q(40, 50)], START)).toEqual([]);
    expect(risesOf([q(100), q(100), q(100), q(100), q(120)], START)).toEqual([]);
  });
});

describe("warningMarks", () => {
  const day = { start: START, end: START + 24 * 3_600_000 };
  const span = (over: Partial<WarningSpan>): WarningSpan => ({
    eventCode: "52",
    level: 2,
    knownAt: at("05:00"),
    from: at("06:00"),
    expiresAt: at("10:00"),
    closedAt: null,
    names: [{ language: "de", name: "STURMBÖEN" }],
    ...over,
  });
  const edges = (spans: WarningSpan[], now: string) =>
    warningMarks(spans, day, at(now)).map((mark) => `${mark.edge} ${mark.at.slice(11, 16)}`);

  it("joins an update to the warning it replaces", () => {
    const spans = [
      span({ closedAt: at("08:00") }),
      span({ knownAt: at("08:00"), from: at("08:00"), expiresAt: at("12:00") }),
    ];
    expect(edges(spans, "20:00")).toEqual(["begins 06:00", "ends 12:00"]);
  });

  it("shows nothing after the instant and nothing learned after it", () => {
    expect(edges([span({})], "04:00")).toEqual([]);
    expect(edges([span({})], "05:30")).toEqual([]);
    expect(edges([span({ closedAt: at("09:00") })], "08:30")).toEqual(["begins 06:00"]);
    expect(edges([span({ closedAt: at("09:00") })], "09:30")).toEqual([
      "begins 06:00",
      "ends 09:00",
    ]);
  });

  it("drops a warning withdrawn before it began and edges outside the day", () => {
    expect(edges([span({ closedAt: at("05:30") })], "20:00")).toEqual([]);
    expect(edges([span({ from: START - 3_600_000 })], "20:00")).toEqual(["ends 10:00"]);
  });
});

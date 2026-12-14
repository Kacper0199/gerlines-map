import { describe, expect, it } from "vitest";
import {
  axisScale,
  END_NAME_PX,
  endNamePx,
  HOVER_SLACK_PX,
  namedStops,
  sectionAt,
  sectionNear,
  shareAt,
  spanOnAxis,
  spanPx,
  xOf,
} from "./diagram.ts";
import type { AxisStop } from "./marey.ts";

const FRAME = { left: 44, width: 300 };

const STOPS: AxisStop[] = [
  { stopPlaceId: "a", name: "A", distanceM: 0, x: 0 },
  { stopPlaceId: "b", name: "B", distanceM: 10_000, x: 0.25 },
  { stopPlaceId: "c", name: "C", distanceM: 20_000, x: 0.5 },
  { stopPlaceId: "d", name: "D", distanceM: 40_000, x: 1 },
];

describe("axisScale", () => {
  it("maps the axis to the plot", () => {
    const scale = axisScale(FRAME);
    expect(xOf(scale, 0)).toBe(44);
    expect(xOf(scale, 1)).toBe(344);
  });

  it("never draws the plot narrower than 40 px", () => {
    expect(axisScale({ left: 0, width: 10 }).width).toBe(40);
  });
});

describe("a mirrored axis", () => {
  const scale = axisScale(FRAME, true);

  it("puts the first stop on the right", () => {
    expect(xOf(scale, 0)).toBe(344);
    expect(xOf(scale, 1)).toBe(44);
    expect(xOf(scale, 0.25)).toBe(269);
  });

  it("reads a pixel back to its share of the axis, either way", () => {
    expect(shareAt(scale, 269)).toBeCloseTo(0.25, 9);
    expect(shareAt(axisScale(FRAME), 119)).toBeCloseTo(0.25, 9);
  });

  it("gives a span its left edge and width whichever way the axis runs", () => {
    expect(spanPx(scale, [0.25, 0.5])).toEqual({ x: 194, width: 75 });
    expect(spanPx(axisScale(FRAME), [0.25, 0.5])).toEqual({ x: 119, width: 75 });
  });
});

describe("sections on the axis", () => {
  it("finds the span of a section in either direction", () => {
    expect(spanOnAxis({ fromId: "b", toId: "c" }, STOPS)).toEqual([0.25, 0.5]);
    expect(spanOnAxis({ fromId: "c", toId: "b" }, STOPS)).toEqual([0.25, 0.5]);
    expect(spanOnAxis({ fromId: "b", toId: "x" }, STOPS)).toBeNull();
  });

  it("names the section under a place of the axis", () => {
    const bands = [
      { index: 0, fromId: "d", toId: "c" },
      { index: 1, fromId: "c", toId: "b" },
    ] as never;
    expect(sectionAt(bands, STOPS, 0.8)).toBe(0);
    expect(sectionAt(bands, STOPS, 0.3)).toBe(1);
    expect(sectionAt(bands, STOPS, 0.1)).toBeNull();
  });
});

describe("namedStops", () => {
  it("names the two ends only, so no name is cut short between them", () => {
    expect(namedStops(STOPS).map((stop) => stop.name)).toEqual(["A", "D"]);
    expect(namedStops(STOPS.slice(0, 1)).map((stop) => stop.name)).toEqual(["A"]);
    expect(namedStops([])).toEqual([]);
  });

  it("gives each end name up to half the strip", () => {
    expect(endNamePx(300)).toBe(142);
    expect(endNamePx(100)).toBe(END_NAME_PX);
  });
});

describe("sectionNear", () => {
  const scale = axisScale(FRAME);
  const gapped = [
    { index: 0, fromId: "a", toId: "b" },
    { index: 2, fromId: "c", toId: "d" },
  ];
  const bEdge = xOf(scale, 0.25);
  const cEdge = xOf(scale, 0.5);

  it("lights the section under the pointer whatever was lit", () => {
    expect(sectionNear(gapped, STOPS, scale, xOf(scale, 0.1), 2)).toBe(0);
    expect(sectionNear(gapped, STOPS, scale, xOf(scale, 0.7), 0)).toBe(2);
  });

  it("holds the lit section for a few pixels into a gap", () => {
    expect(sectionNear(gapped, STOPS, scale, bEdge + HOVER_SLACK_PX - 1, 0)).toBe(0);
    expect(sectionNear(gapped, STOPS, scale, cEdge - HOVER_SLACK_PX + 1, 0)).toBe(2);
  });

  it("lets go in the middle of a wide gap", () => {
    expect(sectionNear(gapped, STOPS, scale, (bEdge + cEdge) / 2, 0)).toBeNull();
  });

  it("takes the nearest section within the slack when nothing is lit", () => {
    expect(sectionNear(gapped, STOPS, scale, bEdge + 2, null)).toBe(0);
    expect(sectionNear(gapped, STOPS, scale, cEdge - 2, null)).toBe(2);
  });

  it("lets go beyond the ends of the line", () => {
    expect(sectionNear(gapped, STOPS, scale, 44 - HOVER_SLACK_PX - 1, 0)).toBeNull();
    expect(sectionNear(gapped, STOPS, scale, 344 + HOVER_SLACK_PX + 1, 2)).toBeNull();
    expect(sectionNear(gapped, STOPS, scale, 344 + 3, 2)).toBe(2);
  });

  it("reads a mirrored axis the same way", () => {
    const mirrored = axisScale(FRAME, true);
    expect(sectionNear(gapped, STOPS, mirrored, xOf(mirrored, 0.1), null)).toBe(0);
    expect(sectionNear(gapped, STOPS, mirrored, xOf(mirrored, 0.25) - 2, 0)).toBe(0);
  });
});

describe("namedStops", () => {
  it("names the two ends only, so no name is cut short between them", () => {
    expect(namedStops(STOPS).map((stop) => stop.name)).toEqual(["A", "D"]);
    expect(namedStops(STOPS.slice(0, 1)).map((stop) => stop.name)).toEqual(["A"]);
    expect(namedStops([])).toEqual([]);
  });

  it("gives each end name up to half the strip", () => {
    expect(endNamePx(300)).toBe(142);
    expect(endNamePx(100)).toBe(END_NAME_PX);
  });
});

import { describe, expect, it } from "vitest";
import { projectOnView } from "../map/pitched-fit.ts";
import {
  frameBounds,
  LINE_MAX_ZOOM,
  LINE_PITCH,
  type LineCamera,
  lineAzimuth,
  lineCamera,
  lineFrame,
  lineSide,
} from "./camera.ts";
import type { LonLat } from "./track.ts";

const VIEW = {
  viewport: { width: 1440, height: 900 },
  padding: { top: 24, right: 68, bottom: 104, left: 424 },
  bandPx: 150,
};

const EASTWARD: LonLat[] = [
  [10, 50],
  [10.5, 50.02],
  [11, 50],
];
const SOUTHWARD: LonLat[] = [
  [10, 52],
  [10.02, 51.5],
  [10, 51],
];
const RING: LonLat[] = [
  [13.3, 52.5],
  [13.4, 52.55],
  [13.5, 52.5],
  [13.4, 52.45],
  [13.3, 52.5],
];

const NO_PADDING = { top: 0, right: 0, bottom: 0, left: 0 };

function drawnBox(
  camera: LineCamera,
  coordinates: readonly LonLat[],
  viewport = VIEW.viewport,
): { left: number; right: number; top: number; bottom: number } {
  const view = { ...viewport, pitch: camera.pitch, bearing: camera.bearing, principal: NO_PADDING };
  const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (const point of coordinates) {
    const p = projectOnView(view, camera, point);
    if (!p) throw new Error("behind the camera");
    box.left = Math.min(box.left, p.x);
    box.right = Math.max(box.right, p.x);
    box.top = Math.min(box.top, p.y);
    box.bottom = Math.max(box.bottom, p.y);
  }
  return box;
}

describe("lineAzimuth", () => {
  it("is the direction from the first end to the last", () => {
    expect(lineAzimuth(EASTWARD)).toBeCloseTo(90, 5);
    expect(lineAzimuth(SOUTHWARD)).toBeCloseTo(180, 5);
    expect(lineAzimuth([...EASTWARD].reverse())).toBeCloseTo(-90, 5);
  });

  it("takes the longest stretch of a ring, pointing east", () => {
    const stretched: LonLat[] = RING.map(([lon, lat]) => [13.4 + (lon - 13.4) * 3, lat]);
    expect(lineAzimuth(stretched)).toBeCloseTo(90, 0);
  });
});

describe("lineCamera", () => {
  it("looks across the line with its first end on the left", () => {
    expect(lineCamera({ ...VIEW, coordinates: EASTWARD })).toMatchObject({ mirrored: false });
    expect(lineCamera({ ...VIEW, coordinates: EASTWARD }).bearing).toBeCloseTo(0, 5);
    expect(lineCamera({ ...VIEW, coordinates: SOUTHWARD }).bearing).toBeCloseTo(90, 5);
  });

  it("keeps north in the upper half: a westward line has its first end on the right", () => {
    const westward = lineCamera({ ...VIEW, coordinates: [...EASTWARD].reverse() });
    expect(westward.bearing).toBeCloseTo(0, 5);
    expect(westward.mirrored).toBe(true);
    const northward = lineCamera({ ...VIEW, coordinates: [...SOUTHWARD].reverse() });
    expect(Math.abs(northward.bearing)).toBeCloseTo(90, 5);
    expect(northward.mirrored).toBe(false);
  });

  it("looks from the other side when flipped, and says where the first end then is", () => {
    const flipped = lineCamera({ ...VIEW, coordinates: EASTWARD, flipped: true });
    expect(Math.abs(flipped.bearing)).toBeCloseTo(180, 5);
    expect(flipped.mirrored).toBe(true);
    const back = lineSide([...EASTWARD].reverse(), true);
    expect(Math.abs(back.bearing)).toBeCloseTo(180, 5);
    expect(back.mirrored).toBe(false);
  });

  it("tilts and keeps the room for the bands above the line", () => {
    const camera = lineCamera({ ...VIEW, coordinates: EASTWARD });
    expect(camera.pitch).toBe(LINE_PITCH);
    expect(camera.padding.top).toBe(24 + 150);
  });

  it("draws the whole line inside the free area, across its full width, centred under the bands", () => {
    const camera = lineCamera({ ...VIEW, coordinates: EASTWARD });
    const box = drawnBox(camera, EASTWARD);
    expect(box.left).toBeGreaterThanOrEqual(424 - 1);
    expect(box.right).toBeLessThanOrEqual(1440 - 68 + 1);
    expect(box.right - box.left).toBeGreaterThan(0.99 * (1440 - 424 - 68));
    expect(box.top - (24 + 150)).toBeCloseTo(900 - 104 - box.bottom, 0);
  });

  it("keeps a long line on a large screen inside the free area", () => {
    const view = { ...VIEW, viewport: { width: 2560, height: 1440 } };
    const ice10: LonLat[] = [
      [7.01, 51.45],
      [7.46, 51.52],
      [8.53, 52.03],
      [9.74, 52.38],
      [10.54, 52.25],
      [11.63, 52.13],
      [13.37, 52.52],
    ];
    const camera = lineCamera({ ...view, coordinates: ice10 });
    const box = drawnBox(camera, ice10, view.viewport);
    expect(box.left).toBeGreaterThanOrEqual(424 - 1);
    expect(box.right).toBeLessThanOrEqual(2560 - 68 + 1);
    expect(box.right - box.left).toBeGreaterThan(0.99 * (2560 - 424 - 68));
    expect(box.top).toBeGreaterThan(24 + 150);
    expect(box.bottom).toBeLessThan(1440 - 104);
  });

  it("zooms out more for a longer line and never closer than the limit", () => {
    const long = lineCamera({
      ...VIEW,
      coordinates: [
        [7, 51],
        [13, 52.5],
      ],
    });
    const short = lineCamera({ ...VIEW, coordinates: EASTWARD });
    const tiny = lineCamera({
      ...VIEW,
      coordinates: [
        [10, 50],
        [10.001, 50],
      ],
    });
    expect(long.zoom).toBeLessThan(short.zoom);
    expect(tiny.zoom).toBe(LINE_MAX_ZOOM);
  });
});

describe("frameBounds", () => {
  it("is the box around the places of the line, west and south first", () => {
    expect(
      frameBounds([
        [8.66, 50.11],
        [9.93, 51.53],
        [9.74, 52.38],
        [9.94, 53.55],
      ]),
    ).toEqual([
      [8.66, 50.11],
      [9.94, 53.55],
    ]);
  });

  it("is nothing for fewer than two places", () => {
    expect(frameBounds([[8.66, 50.11]])).toBeNull();
    expect(frameBounds([])).toBeNull();
  });
});

describe("the frame of the direction shown", () => {
  const direction = (id: 0 | 1, coordinates: LonLat[]) =>
    ({ direction: id, geometry: { kind: "measured", coordinates }, stops: [] }) as never;
  const OUT: LonLat[] = [
    [13.37, 52.52],
    [10, 52],
    [7.01, 51.45],
  ];
  const BACK: LonLat[] = [
    [6.96, 50.94],
    [10, 52],
    [13.37, 52.52],
  ];

  it("frames the places of the direction shown, where its own start lies", () => {
    const frame = lineFrame({ directions: [direction(0, OUT), direction(1, BACK)] }, 1);
    expect(frame).toContainEqual([6.96, 50.94]);
    expect(frame).not.toContainEqual([7.01, 51.45]);
  });

  it("keeps the first direction's way round, so switching does not turn the camera about", () => {
    const frame = lineFrame({ directions: [direction(0, OUT), direction(1, BACK)] }, 1) ?? [];
    expect(lineAzimuth(frame)).toBeCloseTo(lineAzimuth(OUT), -1.5);
    expect(frame[0]).toEqual([13.37, 52.52]);
  });

  it("frames the first direction when the one asked for is not there", () => {
    expect(lineFrame({ directions: [direction(0, OUT)] }, 1)).toEqual(OUT);
  });
});

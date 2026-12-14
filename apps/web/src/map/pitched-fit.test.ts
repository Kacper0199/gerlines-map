import { describe, expect, it } from "vitest";
import {
  boxPoints,
  cameraForPoints,
  type FitBounds,
  type FitCamera,
  type FitPoint,
  type FitView,
  projectOnView,
} from "./pitched-fit.ts";
import { planningPadding, type ViewPadding } from "./view-padding.ts";

const GERMANY: FitBounds = [
  [5.866, 47.27],
  [15.042, 55.059],
];
const NONE: ViewPadding = { top: 0, bottom: 0, left: 0, right: 0 };
const PHONE = { width: 390, height: 844 };
const TERRAIN_PITCH = 50;

function drawn(view: FitView, camera: FitCamera, points: readonly FitPoint[]) {
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    const p = projectOnView(view, camera, point);
    if (p === null) throw new Error("behind the camera");
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    top = Math.min(top, p.y);
    bottom = Math.max(bottom, p.y);
  }
  return { left, right, top, bottom };
}

function edgesOf(view: { width: number; height: number }, room: ViewPadding) {
  return {
    left: room.left,
    right: view.width - room.right,
    top: room.top,
    bottom: view.height - room.bottom,
  };
}

/** The camera MapLibre's own fit gives: the box as seen from straight above, whatever the tilt. */
function flatFit(view: FitView, bounds: FitBounds, room: ViewPadding): FitCamera {
  const flat = cameraForPoints(boxPoints(bounds), { ...view, pitch: 0 }, { room, maxZoom: 22 });
  if (!flat) throw new Error("no fit");
  return flat;
}

function along(from: FitPoint, to: FitPoint, steps = 40): FitPoint[] {
  return Array.from({ length: steps + 1 }, (_, i) => [
    from[0] + ((to[0] - from[0]) * i) / steps,
    from[1] + ((to[1] - from[1]) * i) / steps + 0.15 * Math.sin((i / steps) * Math.PI * 3),
  ]);
}

describe("projectOnView", () => {
  it("draws the camera's own centre in the middle of the map's padding", () => {
    const view: FitView = {
      width: 1440,
      height: 900,
      pitch: 62,
      bearing: -15,
      principal: { top: 24, bottom: 104, left: 424, right: 68 },
    };
    const p = projectOnView(view, { center: [10, 51], zoom: 7 }, [10, 51]);
    expect(p?.x).toBeCloseTo(424 + (1440 - 424 - 68) / 2, 6);
    expect(p?.y).toBeCloseTo(24 + (900 - 24 - 104) / 2, 6);
  });

  it("draws the near side of a tilted map larger than the far side", () => {
    const view: FitView = { ...PHONE, pitch: TERRAIN_PITCH, bearing: 0, principal: NONE };
    const camera = { center: [10, 51] as [number, number], zoom: 5 };
    const north = drawn(view, camera, [
      [8, 52],
      [12, 52],
    ]);
    const south = drawn(view, camera, [
      [8, 50],
      [12, 50],
    ]);
    expect(south.right - south.left).toBeGreaterThan(north.right - north.left);
  });

  it("is nothing for a place behind the camera", () => {
    const view: FitView = { ...PHONE, pitch: 80, bearing: 0, principal: NONE };
    expect(projectOnView(view, { center: [10, 60], zoom: 8 }, [10, 40])).toBeNull();
  });
});

describe("cameraForPoints", () => {
  it("frames the country seen from above as MapLibre's own fit does", () => {
    const view: FitView = { ...PHONE, pitch: 0, bearing: 0, principal: NONE };
    const room = { top: 76, bottom: 533, left: 12, right: 12 };
    const camera = cameraForPoints(boxPoints(GERMANY), view, { room, maxZoom: 22 });
    if (!camera) throw new Error("no fit");
    const box = drawn(view, camera, boxPoints(GERMANY));
    const edges = edgesOf(PHONE, room);
    expect(box.top).toBeCloseTo(edges.top, 0);
    expect(box.bottom).toBeCloseTo(edges.bottom, 0);
    expect((box.left + box.right) / 2).toBeCloseTo((edges.left + edges.right) / 2, 1);
  });

  it("with the relief's tilt keeps the whole country above a half sheet on the phone", () => {
    const view: FitView = { ...PHONE, pitch: TERRAIN_PITCH, bearing: 0, principal: NONE };
    const room = planningPadding(PHONE);
    const edges = edgesOf(PHONE, room);
    const camera = cameraForPoints(boxPoints(GERMANY), view, { room, maxZoom: 22 });
    if (!camera) throw new Error("no fit");
    const box = drawn(view, camera, boxPoints(GERMANY));
    expect(box.top).toBeGreaterThanOrEqual(edges.top - 1);
    expect(box.bottom).toBeLessThanOrEqual(edges.bottom + 1);
    expect(box.left).toBeGreaterThanOrEqual(edges.left - 1);
    expect(box.right).toBeLessThanOrEqual(edges.right + 1);
    const filled = Math.max(
      (box.bottom - box.top) / (edges.bottom - edges.top),
      (box.right - box.left) / (edges.right - edges.left),
    );
    expect(filled).toBeGreaterThan(0.99);
  });

  it("is needed: the fit seen from above puts the south of the country under the half sheet", () => {
    const view: FitView = { ...PHONE, pitch: TERRAIN_PITCH, bearing: 0, principal: NONE };
    const room = planningPadding(PHONE);
    const box = drawn(view, flatFit(view, GERMANY, room), boxPoints(GERMANY));
    expect(box.bottom).toBeGreaterThan(edgesOf(PHONE, room).bottom + 20);
  });

  it("frames into a room off the middle of the map's own padding", () => {
    const principal = { top: 24, bottom: 104, left: 424, right: 68 };
    const view: FitView = { width: 1440, height: 900, pitch: TERRAIN_PITCH, bearing: 0, principal };
    const camera = cameraForPoints(boxPoints(GERMANY), view, { room: principal, maxZoom: 22 });
    if (!camera) throw new Error("no fit");
    const box = drawn(view, camera, boxPoints(GERMANY));
    const edges = edgesOf(view, principal);
    expect(box.top).toBeGreaterThanOrEqual(edges.top - 1);
    expect(box.bottom).toBeLessThanOrEqual(edges.bottom + 1);
    expect(box.left).toBeGreaterThanOrEqual(edges.left - 1);
    expect(box.right).toBeLessThanOrEqual(edges.right + 1);
    expect(box.top - edges.top).toBeCloseTo(edges.bottom - box.bottom, 0);
  });

  it("fits a long turned line across a wide room, centred", () => {
    const line = along([7.0, 51.45], [13.37, 52.52]);
    const view: FitView = { width: 2560, height: 1440, pitch: 62, bearing: -10, principal: NONE };
    const room = { top: 24 + 120, bottom: 104, left: 424, right: 68 };
    const edges = edgesOf(view, room);
    const camera = cameraForPoints(line, view, { room, maxZoom: 13.5 });
    if (!camera) throw new Error("no fit");
    const box = drawn(view, camera, line);
    expect(box.left).toBeGreaterThanOrEqual(edges.left - 1);
    expect(box.right).toBeLessThanOrEqual(edges.right + 1);
    expect(box.right - box.left).toBeGreaterThan(0.99 * (edges.right - edges.left));
    expect(box.top - edges.top).toBeCloseTo(edges.bottom - box.bottom, 0);
  });

  it("keeps a short line in the middle at the closest zoom it is allowed", () => {
    const line: FitPoint[] = [
      [10, 50],
      [10.001, 50],
    ];
    const view: FitView = { width: 1440, height: 900, pitch: 62, bearing: 0, principal: NONE };
    const room = { top: 24, bottom: 104, left: 424, right: 68 };
    const camera = cameraForPoints(line, view, { room, maxZoom: 13.5 });
    if (!camera) throw new Error("no fit");
    expect(camera.zoom).toBe(13.5);
    const box = drawn(view, camera, line);
    const edges = edgesOf(view, room);
    expect((box.top + box.bottom) / 2).toBeCloseTo((edges.top + edges.bottom) / 2, 0);
    expect((box.left + box.right) / 2).toBeCloseTo((edges.left + edges.right) / 2, 0);
  });

  it("never goes past the farthest zoom it is allowed", () => {
    const view: FitView = { ...PHONE, pitch: TERRAIN_PITCH, bearing: 0, principal: NONE };
    const camera = cameraForPoints(boxPoints(GERMANY), view, {
      room: { top: 400, bottom: 400, left: 12, right: 12 },
      maxZoom: 22,
      minZoom: 3,
    });
    expect(camera?.zoom).toBe(3);
  });

  it("is nothing where the room has no size", () => {
    const view: FitView = { ...PHONE, pitch: TERRAIN_PITCH, bearing: 0, principal: NONE };
    const room = { top: 500, bottom: 400, left: 12, right: 12 };
    expect(cameraForPoints(boxPoints(GERMANY), view, { room, maxZoom: 22 })).toBeUndefined();
  });
});

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { boxPoints, cameraForPoints, type FitView, projectOnView } from "./pitched-fit.ts";

const require = createRequire(import.meta.url);
const SOURCE = join(dirname(require.resolve("maplibre-gl/package.json")), "src");

interface Transform {
  resize(width: number, height: number): void;
  setPitch(pitch: number): void;
  setBearing(bearing: number): void;
  setZoom(zoom: number): void;
  setCenter(center: unknown): void;
  setPadding(padding: { top: number; bottom: number; left: number; right: number }): void;
  setMaxPitch(pitch: number): void;
  locationToScreenPoint(lngLat: unknown): { x: number; y: number };
}

async function maplibreTransform(): Promise<{
  transform: Transform;
  LngLat: new (lng: number, lat: number) => unknown;
}> {
  const { MercatorTransform } = await import(join(SOURCE, "geo/projection/mercator_transform.ts"));
  const { LngLat } = await import(join(SOURCE, "geo/lng_lat.ts"));
  return { transform: new MercatorTransform({ maxPitch: 85 }), LngLat };
}

const GERMANY: readonly [readonly [number, number], readonly [number, number]] = [
  [5.866, 47.27],
  [15.042, 55.059],
];

describe("the tilted projection against MapLibre's own transform", () => {
  it("draws every corner and the middle of a box where MapLibre draws them, tilted and turned", async () => {
    const { transform, LngLat } = await maplibreTransform();
    const principal = { top: 24, bottom: 104, left: 424, right: 68 };
    for (const [pitch, bearing, zoom] of [
      [0, 0, 5.5],
      [50, 0, 5.9],
      [62, -15, 7.5],
      [62, 40, 7.5],
    ] as const) {
      const view: FitView = { width: 1440, height: 900, pitch, bearing, principal };
      const camera = { center: [10.45, 51.1] as [number, number], zoom };
      transform.resize(1440, 900);
      transform.setMaxPitch(85);
      transform.setPitch(pitch);
      transform.setBearing(bearing);
      transform.setZoom(zoom);
      transform.setCenter(new LngLat(10.45, 51.1));
      transform.setPadding(principal);
      for (const point of [
        ...boxPoints([
          [8, 49.5],
          [13, 52.5],
        ]),
        [10.45, 51.1] as const,
      ]) {
        const ours = projectOnView(view, camera, point);
        const theirs = transform.locationToScreenPoint(new LngLat(point[0], point[1]));
        expect(ours?.x).toBeCloseTo(theirs.x, 3);
        expect(ours?.y).toBeCloseTo(theirs.y, 3);
      }
    }
  });

  it("keeps a fitted country inside its room as MapLibre draws it", async () => {
    const { transform, LngLat } = await maplibreTransform();
    const none = { top: 0, bottom: 0, left: 0, right: 0 };
    const room = { top: 76, bottom: 533, left: 12, right: 68 };
    const view: FitView = { width: 390, height: 844, pitch: 50, bearing: 0, principal: none };
    const camera = cameraForPoints(boxPoints(GERMANY), view, { room, maxZoom: 17 });
    if (!camera) throw new Error("no fit");
    transform.resize(390, 844);
    transform.setMaxPitch(85);
    transform.setPitch(50);
    transform.setBearing(0);
    transform.setZoom(camera.zoom);
    transform.setCenter(new LngLat(camera.center[0], camera.center[1]));
    transform.setPadding(none);
    for (const [lng, lat] of boxPoints(GERMANY)) {
      const p = transform.locationToScreenPoint(new LngLat(lng, lat));
      expect(p.x).toBeGreaterThanOrEqual(room.left - 1);
      expect(p.x).toBeLessThanOrEqual(390 - room.right + 1);
      expect(p.y).toBeGreaterThanOrEqual(room.top - 1);
      expect(p.y).toBeLessThanOrEqual(844 - room.bottom + 1);
    }
  });
});

import { describe, expect, it } from "vitest";
import { boxPoints, type FitBounds, type FitCamera, projectOnView } from "./pitched-fit.ts";
import { type FitMap, TiltedFits } from "./tilted-fits.ts";
import type { ViewPadding } from "./view-padding.ts";

const GERMANY: FitBounds = [
  [5.866, 47.27],
  [15.042, 55.059],
];
const DESKTOP = { width: 1440, height: 900 };
const ROOM: ViewPadding = { top: 24, bottom: 104, left: 424, right: 68 };
const NONE: ViewPadding = { top: 0, bottom: 0, left: 0, right: 0 };
const REST_PITCH = 50;

interface Call {
  readonly kind: "fitBounds" | "flyTo" | "cameraForBounds";
  readonly options: Record<string, unknown>;
}

function world(pitch: number, phone = false, padding: ViewPadding = NONE) {
  const calls: Call[] = [];
  const map: FitMap = {
    getPitch: () => pitch,
    getMaxZoom: () => 17,
    getMinZoom: () => 2,
    getVerticalFieldOfView: () => 36.86989764584402,
    getPadding: () => padding,
    cameraForBounds: (_bounds, options) => {
      calls.push({ kind: "cameraForBounds", options });
      return { center: { lng: 10.45, lat: 51.2 }, zoom: 5.4 };
    },
    fitBounds: (_bounds, options) => calls.push({ kind: "fitBounds", options }),
    flyTo: (options) => calls.push({ kind: "flyTo", options }),
  };
  const size = phone ? { width: 390, height: 844 } : DESKTOP;
  const fits = new TiltedFits({ map, size: () => size, phone: () => phone, restPitch: REST_PITCH });
  return { fits, calls, size };
}

function drawnInside(
  size: { width: number; height: number },
  options: Record<string, unknown>,
  pitch: number,
  principal: ViewPadding,
  room: ViewPadding,
): void {
  const camera = { center: options.center, zoom: options.zoom } as FitCamera;
  const view = { ...size, pitch, bearing: 0, principal };
  for (const corner of boxPoints(GERMANY)) {
    const p = projectOnView(view, camera, corner);
    expect(p?.x).toBeGreaterThanOrEqual(room.left - 1);
    expect(p?.x).toBeLessThanOrEqual(size.width - room.right + 1);
    expect(p?.y).toBeGreaterThanOrEqual(room.top - 1);
    expect(p?.y).toBeLessThanOrEqual(size.height - room.bottom + 1);
  }
}

describe("TiltedFits", () => {
  it("fits a view with MapLibre's own fit on a flat map and flies to the tilted camera on the relief", () => {
    const flat = world(0);
    flat.fits.fitView(GERMANY, ROOM, 900);
    expect(flat.calls).toEqual([
      { kind: "fitBounds", options: { padding: ROOM, absolutePadding: true, duration: 900 } },
    ]);
    const tilted = world(REST_PITCH);
    tilted.fits.fitView(GERMANY, ROOM, 900);
    const [call] = tilted.calls;
    expect(call?.kind).toBe("flyTo");
    expect(call?.options).toMatchObject({ bearing: 0, padding: ROOM, duration: 900 });
    drawnInside(DESKTOP, call?.options ?? {}, REST_PITCH, ROOM, ROOM);
  });

  it("frames a guest at the pitch its move ends at, the relief's, not the pitch the map has on the way", () => {
    const { fits, calls } = world(20);
    fits.fitGuest(GERMANY, { padding: ROOM, absolutePadding: true, maxZoom: 9, duration: 1400 });
    const [call] = calls;
    expect(call?.kind).toBe("flyTo");
    expect(call?.options).toMatchObject({
      pitch: REST_PITCH,
      bearing: 0,
      padding: ROOM,
      duration: 1400,
    });
    expect(call?.options).not.toHaveProperty("absolutePadding");
    expect(call?.options).not.toHaveProperty("maxZoom");
    drawnInside(DESKTOP, call?.options ?? {}, REST_PITCH, ROOM, ROOM);
    const flat = world(50);
    const options = { padding: ROOM, absolutePadding: true, maxZoom: 9, pitch: 0, duration: 1400 };
    flat.fits.fitGuest(GERMANY, options);
    expect(flat.calls).toEqual([{ kind: "fitBounds", options }]);
  });

  it("flies to the country keeping the map's own padding, which the tilted camera looks through", () => {
    const own = { top: 0, bottom: 200, left: 0, right: 0 };
    const tilted = world(REST_PITCH, false, own);
    tilted.fits.flyTo(GERMANY, ROOM, 700);
    const [call] = tilted.calls;
    expect(call?.kind).toBe("flyTo");
    expect(call?.options).not.toHaveProperty("padding");
    drawnInside(DESKTOP, call?.options ?? {}, REST_PITCH, own, ROOM);
    const flat = world(0, false, own);
    flat.fits.flyTo(GERMANY, ROOM, 700);
    expect(flat.calls).toEqual([
      {
        kind: "fitBounds",
        options: { padding: { top: 24, bottom: -96, left: 424, right: 68 }, duration: 700 },
      },
    ]);
  });

  it("gives the country's camera from the tilted fit, or from MapLibre's on a flat map", () => {
    const tilted = world(REST_PITCH);
    const camera = tilted.fits.camera(GERMANY, ROOM);
    expect(tilted.calls).toEqual([]);
    drawnInside(DESKTOP, { ...camera }, REST_PITCH, NONE, ROOM);
    const flat = world(0);
    expect(flat.fits.camera(GERMANY, ROOM)).toEqual({ center: [10.45, 51.2], zoom: 5.4 });
    expect(flat.calls.map((call) => call.kind)).toEqual(["cameraForBounds"]);
  });

  it("keeps a tilted fit on the phone clear of the map buttons", () => {
    const { fits, size } = world(REST_PITCH, true);
    const room = { top: 76, bottom: 533, left: 12, right: 12 };
    const camera = fits.tilted(GERMANY, room, NONE);
    drawnInside(size, { ...camera }, REST_PITCH, NONE, { ...room, right: 68 });
  });
});

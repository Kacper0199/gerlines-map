import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { FOLLOW_ANCHOR_MAX_M, FOLLOW_ZOOM } from "./camera-constants.ts";
import type { ChasePose } from "./chase-rig.ts";
import { FollowController, type FollowSelected, standBack } from "./follow-controller.ts";
import {
  anchorBackM,
  type FrameView,
  fitZoom,
  followCeiling,
  freeRect,
  projectGround,
  restZoom,
  safeFrame,
  safeRadiusM,
  screenCentre,
} from "./follow-framing.ts";

const PADDING = { top: 24, bottom: 104, left: 424, right: 68 };
const HEAD: FollowSelected = { lon: 9.5, lat: 49.5, vertex: 1, legKey: "3/7", bearing: 90 };

function follow(selected: FollowSelected, reducedMotion = false) {
  let now = 0;
  let stands: ChasePose = {
    lng: 9.5,
    lat: 49.5,
    zoom: 11.5,
    bearing: 0,
    pitch: 55,
    padding: PADDING,
  };
  const controller = new FollowController({
    map: {
      jumpTo: (options) => {
        const jump = options as { center: [number, number]; zoom: number };
        stands = { ...stands, lng: jump.center[0], lat: jump.center[1], zoom: jump.zoom };
      },
      easeTo: vi.fn(),
      setPadding: vi.fn(),
      cameraForBounds: () => null,
      isMoving: () => false,
      pose: () => stands,
    },
    padding: () => PADDING,
    reducedMotion: () => reducedMotion,
    maxZoom: 17,
    liftZoomLimit: vi.fn(),
    flightMs: (ms) => ms,
    endGesture: vi.fn(),
    onFollowEnd: vi.fn(),
    now: () => now,
  });
  controller.setFollowing(true, selected);
  for (let i = 0; i < 60 * 10; i += 1) {
    now += 1000 / 60;
    controller.frame(selected, undefined, false);
  }
  return stands;
}

describe("standBack", () => {
  it("keeps the zoom for trains up to 200 m and stands back with the length of longer ones, at most 0.6", () => {
    expect(standBack(0, false)).toBe(0);
    expect(standBack(200, false)).toBe(0);
    expect(standBack(283, false)).toBeCloseTo(0.5, 2);
    expect(standBack(360, false)).toBe(0.6);
    expect(standBack(800, false)).toBe(0.6);
    expect(standBack(360, true)).toBe(0);
  });
});

describe("Follow framing", () => {
  it("centres the point behind the head it is given, and the head itself without one", () => {
    const behind = (metres: number) => ({ lon: 9.5 - metres * 1e-5, lat: 49.5 });
    const anchored = follow({ ...HEAD, behind, lengthM: 100 });
    expect(anchored.lng).toBeCloseTo(9.4995, 6);
    expect(follow(HEAD).lng).toBeCloseTo(9.5, 6);
    expect(follow({ ...HEAD, behind }).lng).toBeCloseTo(9.5, 6);
  });

  it("stands back for a long train and not for a short one", () => {
    expect(follow({ ...HEAD, lengthM: 100 }).zoom).toBeCloseTo(FOLLOW_ZOOM, 3);
    expect(follow({ ...HEAD, lengthM: 360 }).zoom).toBeCloseTo(FOLLOW_ZOOM - 0.6, 3);
  });

  it("keeps to the head under reduced motion", () => {
    const still = follow(
      { ...HEAD, behind: () => ({ lon: 9.4995, lat: 49.5 }), lengthM: 360 },
      true,
    );
    expect(still.lng).toBe(9.5);
  });
});

const DESKTOP: FrameView = {
  width: 1440,
  height: 900,
  padding: { top: 24, bottom: 104, left: 424, right: 68 },
  pitch: 60,
  zoom: 20,
  lat: 51,
};
const PHONE: FrameView = {
  width: 1440,
  height: 900,
  padding: { top: 132, bottom: 300, left: 12, right: 12 },
  pitch: 45,
  zoom: 18.2,
  lat: 51,
};
const FLAT: FrameView = {
  width: 1440,
  height: 900,
  padding: { top: 0, bottom: 0, left: 0, right: 0 },
  pitch: 0,
  zoom: 16,
  lat: 51,
};

/**
 * Ground points in metres right of and ahead of the view direction and where MapLibre 6.16 draws them
 * (`map.project`, measured in the app at 1440x900, 51 N).
 */
const MEASURED: readonly (readonly [FrameView, number, number, number, number])[] = [
  [DESKTOP, 0, 0, 898, 410],
  [DESKTOP, 10, 0, 1110.87, 410],
  [DESKTOP, 0, 10, 898, 316.35],
  [DESKTOP, 0, -10, 898, 533.27],
  [DESKTOP, -15, 20, 647.19, 242.79],
  [DESKTOP, 20, -12, 1407.19, 562.76],
  [DESKTOP, 0, 60, 898, 58.98],
  [DESKTOP, 30, 100, 1167.96, -39.94],
  [DESKTOP, -19, -19, 351.83, 683.09],
  [PHONE, 10, 0, 781.13, 366],
  [PHONE, 0, 10, 720, 324.11],
  [PHONE, 0, -10, 720, 410.66],
  [PHONE, -15, 20, 633.82, 284.75],
  [PHONE, 20, -12, 847.15, 419.95],
  [PHONE, 0, 60, 720, 148.44],
  [PHONE, 30, 100, 858.92, 38.57],
  [PHONE, -19, -19, 596.32, 453.45],
  [FLAT, 10, 0, 733.3, 450],
  [FLAT, 0, 10, 720, 436.7],
  [FLAT, -15, 20, 700.04, 423.39],
  [FLAT, 30, 100, 759.91, 316.95],
];

function within(point: { x: number; y: number }, rect: ReturnType<typeof safeFrame>, slack = 0) {
  return (
    point.x >= rect.left - slack &&
    point.x <= rect.right + slack &&
    point.y >= rect.top - slack &&
    point.y <= rect.bottom + slack
  );
}

const viewArbitrary = fc
  .record({
    width: fc.integer({ min: 320, max: 3840 }),
    height: fc.integer({ min: 560, max: 2160 }),
    top: fc.double({ min: 0, max: 1, noNaN: true }),
    bottom: fc.double({ min: 0, max: 1, noNaN: true }),
    left: fc.double({ min: 0, max: 1, noNaN: true }),
    right: fc.double({ min: 0, max: 1, noNaN: true }),
    pitch: fc.double({ min: 0, max: 60, noNaN: true }),
    zoom: fc.double({ min: 14, max: 20, noNaN: true }),
    lat: fc.double({ min: 47, max: 55, noNaN: true }),
  })
  .map(({ width, height, top, bottom, left, right, pitch, zoom, lat }): FrameView => {
    const tall = height - 100;
    const wide = width - 100;
    const padTop = top * tall;
    const padLeft = left * wide;
    return {
      width,
      height,
      padding: {
        top: padTop,
        bottom: bottom * (tall - padTop),
        left: padLeft,
        right: right * (wide - padLeft),
      },
      pitch,
      zoom,
      lat,
    };
  });

describe("projectGround", () => {
  it("puts ground points where MapLibre draws them, to a tenth of a pixel", () => {
    for (const [view, right, ahead, x, y] of MEASURED) {
      const point = projectGround(view, right, ahead);
      expect(Math.abs(point.x - x)).toBeLessThan(0.1);
      expect(Math.abs(point.y - y)).toBeLessThan(0.1);
    }
  });

  it("puts the map centre in the middle of the free map area", () => {
    expect(projectGround(DESKTOP, 0, 0)).toEqual(screenCentre(DESKTOP));
    expect(screenCentre(DESKTOP)).toEqual({ x: 898, y: 410 });
  });

  it("draws a point above the ground higher on a tilted screen", () => {
    expect(projectGround(DESKTOP, 0, 0, 4).y).toBeLessThan(410);
    expect(projectGround(FLAT, 0, 0, 4).y).toBeCloseTo(450, 6);
  });
});

describe("safeRadiusM", () => {
  it("stands close for Around: the first 80 m of a long train across the desktop, never further than zoom 18.4", () => {
    const desktop = { width: 1440, padding: DESKTOP.padding, lat: 51 };
    const phone = { width: 390, padding: { top: 132, bottom: 384, left: 12, right: 12 }, lat: 51 };
    expect(fitZoom(400, desktop)).toBeCloseTo(18.83, 1);
    expect(fitZoom(200, desktop)).toBeCloseTo(18.83, 1);
    expect(fitZoom(60, desktop)).toBeCloseTo(19.25, 1);
    expect(fitZoom(0, desktop)).toBeCloseTo(19.25, 1);
    expect(fitZoom(400, phone)).toBe(18.4);
    expect(fitZoom(25, { ...desktop, width: 3840 })).toBe(19.6);
  });

  it("matches the radii computed for the desktop and the phone", () => {
    const at = (zoom: number) => safeRadiusM({ ...DESKTOP, zoom });
    expect(at(17.6)).toBeCloseTo(102, 0);
    expect(at(18.2)).toBeCloseTo(67, 0);
    expect(at(20)).toBeCloseTo(19.3, 1);
    const phone = safeRadiusM({
      width: 390,
      height: 844,
      padding: { top: 132, bottom: 384, left: 12, right: 12 },
      pitch: 60,
      zoom: 18.2,
      lat: 51,
    });
    expect(phone).toBeCloseTo(22, 0);
  });

  it("is nothing where no free map area is left", () => {
    expect(safeRadiusM({ ...DESKTOP, padding: { top: 500, bottom: 400, left: 0, right: 0 } })).toBe(
      0,
    );
  });

  it("keeps a point that far from the centre inside the safe frame, whatever the direction and the view", () => {
    fc.assert(
      fc.property(
        viewArbitrary,
        fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
        fc.double({ min: 0, max: 400, noNaN: true }),
        (view, direction, lengthM) => {
          const back = anchorBackM(lengthM, safeRadiusM(view));
          const head = projectGround(view, back * Math.sin(direction), back * Math.cos(direction));
          expect(within(head, safeFrame(view), 1e-6)).toBe(true);
        },
      ),
      { seed: 88, numRuns: 2000 },
    );
  });

  it("keeps the roof of the head, 4 m up, inside a free map area of 320 px or more each way", () => {
    fc.assert(
      fc.property(
        viewArbitrary,
        fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
        fc.double({ min: 0, max: 400, noNaN: true }),
        (view, direction, lengthM) => {
          const free = freeRect(view);
          fc.pre(free.right - free.left >= 320 && free.bottom - free.top >= 320);
          const back = anchorBackM(lengthM, safeRadiusM(view));
          const roof = projectGround(
            view,
            back * Math.sin(direction),
            back * Math.cos(direction),
            4,
          );
          expect(within(roof, freeRect(view), 1e-6)).toBe(true);
        },
      ),
      { seed: 88, numRuns: 2000 },
    );
  });
});

describe("anchorBackM", () => {
  it("centres half the train, at most the cap and never beyond the safe radius", () => {
    expect(anchorBackM(0, 500)).toBe(0);
    expect(anchorBackM(100, 500)).toBe(50);
    expect(anchorBackM(400, 500)).toBe(FOLLOW_ANCHOR_MAX_M);
    expect(anchorBackM(400, 19)).toBe(19);
    expect(anchorBackM(Number.NaN, 19)).toBe(0);
  });
});

describe("followCeiling", () => {
  it("lets Follow come closest on the flat vector styles with the train drawn as cars", () => {
    expect(followCeiling({ style: "light", terrain3d: false, cars: true })).toBe(20);
    expect(followCeiling({ style: "dark", terrain3d: false, cars: true })).toBe(20);
    expect(followCeiling({ style: "satellite", terrain3d: false, cars: true })).toBe(19);
    expect(followCeiling({ style: "terrain", terrain3d: true, cars: true })).toBe(18.5);
    expect(followCeiling({ style: "light", terrain3d: false, cars: false })).toBe(18.5);
  });
});

describe("restZoom", () => {
  it("lets a tilted map come as close as Follow on its style, with no train needed", () => {
    expect(restZoom({ style: "dark", terrain3d: false, pitch: 55 }, 17)).toBe(20);
    expect(restZoom({ style: "light", terrain3d: false, pitch: 30 }, 17)).toBe(20);
    expect(restZoom({ style: "satellite", terrain3d: false, pitch: 55 }, 17)).toBe(19);
    expect(restZoom({ style: "terrain", terrain3d: true, pitch: 50 }, 17)).toBe(18.5);
  });

  it("keeps a flat map at its own closest zoom", () => {
    expect(restZoom({ style: "dark", terrain3d: false, pitch: 0 }, 17)).toBe(17);
    expect(restZoom({ style: "terrain", terrain3d: true, pitch: 0.5 }, 17)).toBe(17);
    expect(restZoom({ style: "satellite", terrain3d: false, pitch: 0 }, 17)).toBe(17);
  });

  it("never lets a tilted map come less close than a flat one", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("dark", "light", "satellite", "terrain"),
        fc.boolean(),
        fc.double({ min: 0, max: 85, noNaN: true }),
        (style, relief, pitch) => {
          const zoom = restZoom({ style, terrain3d: relief && style === "terrain", pitch }, 17);
          return zoom >= 17 && zoom <= 20;
        },
      ),
    );
  });
});

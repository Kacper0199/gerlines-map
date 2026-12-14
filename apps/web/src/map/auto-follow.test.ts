import { describe, expect, it } from "vitest";
import {
  type AutoFollowGate,
  type AutoFollowState,
  AutoFollowWatch,
  autoFollowOpen,
  autoFollowReady,
  headAfterZoom,
  inKeepRegion,
  type KeepState,
  keepPan,
  keepShift,
  mapWheelZoom,
  onTrain,
  WheelAim,
  type WheelFollowState,
  wheelFollowReady,
} from "./auto-follow.ts";

const VIEW = {
  width: 1440,
  height: 900,
  padding: { top: 24, bottom: 104, left: 424, right: 68 },
};

const OPEN: AutoFollowGate = {
  enabled: true,
  reducedMotion: false,
  following: false,
  suppressed: false,
  owner: "selection",
  flightPending: false,
  pointerDown: false,
};

const READY: AutoFollowState = {
  ...OPEN,
  moving: false,
  zoom: 16,
  head: { x: 898, y: 410 },
  view: VIEW,
};

const WHEEL: WheelFollowState = {
  ...OPEN,
  zoom: 12.4,
  aim: 15.6,
  head: { x: 900, y: 400 },
  around: { x: 896, y: 404 },
  beganOnTrain: false,
  view: VIEW,
};

describe("inKeepRegion", () => {
  it("is the middle 90 % of the free map area on both axes", () => {
    expect(inKeepRegion({ x: 898, y: 410 }, VIEW)).toBe(true);
    expect(inKeepRegion({ x: 424 + 0.05 * 948 + 1, y: 410 }, VIEW)).toBe(true);
    expect(inKeepRegion({ x: 424 + 0.05 * 948 - 1, y: 410 }, VIEW)).toBe(false);
    expect(inKeepRegion({ x: 898, y: 24 + 0.95 * 772 + 1 }, VIEW)).toBe(false);
    expect(inKeepRegion({ x: 300, y: 410 }, VIEW)).toBe(false);
  });

  it("shrinks with the free area: a phone with a raised sheet keeps a band", () => {
    const phone = {
      width: 390,
      height: 844,
      padding: { top: 132, bottom: 585, left: 12, right: 12 },
    };
    expect(inKeepRegion({ x: 195, y: 195 }, phone)).toBe(true);
    expect(inKeepRegion({ x: 195, y: 255 }, phone)).toBe(false);
  });
});

describe("autoFollowOpen", () => {
  it("is open for a selected train with the switch on and nothing holding the map", () => {
    expect(autoFollowOpen(OPEN)).toBe(true);
  });

  it("is shut when any one of its conditions fails", () => {
    const failing: Partial<AutoFollowGate>[] = [
      { enabled: false },
      { reducedMotion: true },
      { following: true },
      { suppressed: true },
      { owner: "free" },
      { owner: "line" },
      { owner: "follow" },
      { flightPending: true },
      { pointerDown: true },
    ];
    for (const change of failing) {
      expect(autoFollowOpen({ ...OPEN, ...change }), JSON.stringify(change)).toBe(false);
    }
  });
});

describe("autoFollowReady", () => {
  it("is ready for a selected train that is zoomed in on, on a map at rest", () => {
    expect(autoFollowReady(READY)).toBe(true);
  });

  it("is not ready when any one of its conditions fails", () => {
    const failing: Partial<AutoFollowState>[] = [
      { enabled: false },
      { reducedMotion: true },
      { following: true },
      { suppressed: true },
      { owner: "free" },
      { flightPending: true },
      { pointerDown: true },
      { moving: true },
      { zoom: 15.49 },
      { head: null },
      { head: { x: 440, y: 410 } },
    ];
    for (const change of failing) {
      expect(autoFollowReady({ ...READY, ...change }), JSON.stringify(change)).toBe(false);
    }
  });

  it("starts at zoom 15.5", () => {
    expect(autoFollowReady({ ...READY, zoom: 15.5 })).toBe(true);
  });
});

describe("headAfterZoom", () => {
  it("leaves the point under the pointer where it is and spreads the rest by the scale of the zoom", () => {
    expect(headAfterZoom({ x: 500, y: 300 }, { x: 500, y: 300 }, 3)).toEqual({ x: 500, y: 300 });
    expect(headAfterZoom({ x: 510, y: 295 }, { x: 500, y: 300 }, 2)).toEqual({ x: 540, y: 280 });
    expect(headAfterZoom({ x: 510, y: 295 }, { x: 500, y: 300 }, 0)).toEqual({ x: 510, y: 295 });
  });
});

describe("wheelFollowReady", () => {
  it("is ready once the wheel aims at zoom 15.5 with the train under the pointer, the map still on its way", () => {
    expect(wheelFollowReady(WHEEL)).toBe(true);
    expect(wheelFollowReady({ ...WHEEL, aim: 15.5 })).toBe(true);
  });

  it("is not ready below 15.5, without a train drawn, or with the gate shut", () => {
    expect(wheelFollowReady({ ...WHEEL, aim: 15.49 })).toBe(false);
    expect(wheelFollowReady({ ...WHEEL, head: null })).toBe(false);
    expect(wheelFollowReady({ ...WHEEL, suppressed: true })).toBe(false);
    expect(wheelFollowReady({ ...WHEEL, enabled: false })).toBe(false);
    expect(wheelFollowReady({ ...WHEEL, owner: "line" })).toBe(false);
  });

  it("is not ready when the wheel zooms in on another place: the train will have left the screen", () => {
    expect(wheelFollowReady({ ...WHEEL, around: { x: 700, y: 404 } })).toBe(false);
    expect(wheelFollowReady({ ...WHEEL, zoom: 15, aim: 16.5, around: { x: 500, y: 700 } })).toBe(
      false,
    );
  });

  it("takes a train that ran on while the map zoomed, as far as it stays on screen at the zoom aimed at", () => {
    expect(wheelFollowReady({ ...WHEEL, zoom: 15, head: { x: 900, y: 300 } })).toBe(true);
    expect(wheelFollowReady({ ...WHEEL, zoom: 13, head: { x: 900, y: 300 } })).toBe(false);
  });

  it("takes a train the wheel began on for as long as it is on screen, however far it has run from the pointer", () => {
    const ran = {
      ...WHEEL,
      zoom: 15.2,
      aim: 16.4,
      head: { x: 684, y: 587 },
      around: { x: 890, y: 353 },
    };
    expect(wheelFollowReady(ran)).toBe(false);
    expect(wheelFollowReady({ ...ran, beganOnTrain: true })).toBe(true);
    expect(wheelFollowReady({ ...ran, beganOnTrain: true, head: { x: 356, y: 981 } })).toBe(false);
    expect(wheelFollowReady({ ...ran, beganOnTrain: true, aim: 15.4 })).toBe(false);
  });
});

describe("onTrain", () => {
  it("is a pointer within 96 px of the head of the train", () => {
    expect(onTrain({ x: 500, y: 300 }, { x: 500, y: 300 })).toBe(true);
    expect(onTrain({ x: 500, y: 300 }, { x: 560, y: 370 })).toBe(true);
    expect(onTrain({ x: 500, y: 300 }, { x: 580, y: 370 })).toBe(false);
    expect(onTrain(null, { x: 500, y: 300 })).toBe(false);
  });
});

describe("mapWheelZoom", () => {
  it("is what the map makes of one wheel event: a third of a level for a notch of 240, less than linear", () => {
    expect(mapWheelZoom({ deltaY: -240, deltaMode: 0, ctrlKey: false })).toBeCloseTo(0.334, 2);
    expect(mapWheelZoom({ deltaY: 240, deltaMode: 0, ctrlKey: false })).toBeCloseTo(-0.334, 2);
    expect(mapWheelZoom({ deltaY: -100, deltaMode: 0, ctrlKey: false })).toBeCloseTo(0.152, 2);
    expect(mapWheelZoom({ deltaY: 0, deltaMode: 0, ctrlKey: false })).toBe(0);
  });

  it("counts a line as 40 pixels and a trackpad pinch at the faster rate, never more than one level", () => {
    expect(mapWheelZoom({ deltaY: -3, deltaMode: 1, ctrlKey: false })).toBeCloseTo(
      mapWheelZoom({ deltaY: -120, deltaMode: 0, ctrlKey: false }),
      6,
    );
    expect(mapWheelZoom({ deltaY: -20, deltaMode: 0, ctrlKey: true })).toBeCloseTo(0.137, 2);
    expect(mapWheelZoom({ deltaY: -100000, deltaMode: 0, ctrlKey: false })).toBeLessThanOrEqual(1);
  });
});

describe("WheelAim", () => {
  it("adds the steps of one run of the wheel, starting from the zoom the map has", () => {
    const aim = new WheelAim();
    expect(aim.add(0, 11.5, 0.33, 17)).toBeCloseTo(11.83, 6);
    expect(aim.add(350, 11.7, 0.33, 17)).toBeCloseTo(12.16, 6);
    expect(aim.add(700, 12.1, 0.33, 17)).toBeCloseTo(12.49, 6);
  });

  it("never lags behind the map: a map that zooms faster than the estimate is taken at its word", () => {
    const aim = new WheelAim();
    aim.add(0, 11.5, 0.1, 17);
    expect(aim.add(100, 13, 0.1, 17)).toBeCloseTo(13.1, 6);
  });

  it("starts again after a pause, on a turn of the wheel the other way, and stops at the closest zoom", () => {
    const aim = new WheelAim();
    aim.add(0, 11.5, 0.5, 17);
    expect(aim.began).toBe(true);
    expect(aim.add(2000, 11.9, 0.5, 17)).toBeCloseTo(12.4, 6);
    expect(aim.began).toBe(true);
    expect(aim.add(2100, 12.1, -0.5, 17)).toBeCloseTo(11.6, 6);
    expect(aim.began).toBe(true);
    expect(aim.add(2200, 11.9, 0.5, 17)).toBeCloseTo(12.4, 6);
    expect(aim.began).toBe(true);
    expect(aim.add(2300, 16.9, 0.5, 17)).toBe(17);
    expect(aim.began).toBe(false);
  });
});

describe("AutoFollowWatch", () => {
  it("asks for Follow once the map has been ready for an eighth of a second, and only once", () => {
    const watch = new AutoFollowWatch();
    expect(watch.check(true, 1000)).toBe(false);
    expect(watch.check(true, 1100)).toBe(false);
    expect(watch.check(true, 1120)).toBe(true);
    expect(watch.check(true, 1300)).toBe(false);
    expect(watch.check(true, 5000)).toBe(false);
  });

  it("starts the wait again when the map moved in between, as in the tail of a trackpad scroll", () => {
    const watch = new AutoFollowWatch();
    watch.check(true, 1000);
    expect(watch.check(false, 1100)).toBe(false);
    expect(watch.check(true, 1200)).toBe(false);
    expect(watch.check(true, 1300)).toBe(false);
    expect(watch.check(true, 1320)).toBe(true);
  });

  it("may ask again after the map was not ready for a while", () => {
    const watch = new AutoFollowWatch();
    watch.check(true, 0);
    expect(watch.check(true, 120)).toBe(true);
    watch.check(false, 300);
    watch.check(true, 400);
    expect(watch.check(true, 520)).toBe(true);
  });
});

describe("keepShift", () => {
  const KEEP: KeepState = {
    ...OPEN,
    moving: false,
    zoom: 14.9,
    head: { x: 898, y: 410 },
    zoomedOnTrain: false,
    view: VIEW,
  };

  it("asks for nothing while the train is in the middle 80 % of the free map", () => {
    expect(keepShift(KEEP)).toBeNull();
    expect(
      keepShift({ ...KEEP, head: { x: 424 + 0.1 * 948 + 1, y: 24 + 0.9 * 772 - 1 } }),
    ).toBeNull();
  });

  it("gives how far the train has run out of that middle, on each axis", () => {
    const below = keepShift({ ...KEEP, head: { x: 898, y: 760 } });
    expect(below?.x).toBe(0);
    expect(below?.y).toBeCloseTo(760 - (24 + 0.9 * 772), 6);
    const corner = keepShift({ ...KEEP, head: { x: 500, y: 60 } });
    expect(corner?.x).toBeCloseTo(500 - (424 + 0.1 * 948), 6);
    expect(corner?.y).toBeCloseTo(60 - (24 + 0.1 * 772), 6);
  });

  it("does not chase a train that is already off the free map: only one that is about to leave it", () => {
    expect(keepShift({ ...KEEP, head: { x: 898, y: 796 + 20 } })).not.toBeNull();
    expect(keepShift({ ...KEEP, head: { x: 898, y: 796 + 60 } })).toBeNull();
    expect(keepShift({ ...KEEP, head: { x: 300, y: 410 } })).toBeNull();
    expect(keepShift({ ...KEEP, head: null })).toBeNull();
  });

  it("fetches a train back from up to a screen away when the reader has just zoomed in on it", () => {
    const ran = { ...KEEP, zoomedOnTrain: true };
    expect(keepShift({ ...ran, head: { x: 898, y: 796 + 60 } })?.y).toBeCloseTo(137.2, 6);
    expect(keepShift({ ...ran, head: { x: 1372 + 900, y: 410 } })?.x).toBeCloseTo(994.8, 6);
    expect(keepShift({ ...ran, head: { x: 1372 + 1500, y: 410 } })).toBeNull();
    expect(keepShift({ ...ran, head: { x: 898, y: 796 + 960 } })).toBeNull();
  });

  it("holds from zoom 13 and leaves the overview alone", () => {
    const leaving = { ...KEEP, head: { x: 898, y: 760 } };
    expect(keepShift({ ...leaving, zoom: 13 })).not.toBeNull();
    expect(keepShift({ ...leaving, zoom: 12.99 })).toBeNull();
  });

  it("never works against the reader: not with a pointer down, a moving map, Follow on, the switch off or after a drag", () => {
    const leaving = { ...KEEP, head: { x: 898, y: 760 } };
    const stops: Partial<KeepState>[] = [
      { pointerDown: true },
      { moving: true },
      { following: true },
      { enabled: false },
      { suppressed: true },
      { reducedMotion: true },
      { flightPending: true },
      { owner: "free" },
      { owner: "line" },
    ];
    for (const change of stops) {
      expect(keepShift({ ...leaving, ...change }), JSON.stringify(change)).toBeNull();
    }
  });
});

describe("keepPan", () => {
  it("closes the gap softly: three times the gap a second, so the train settles a few pixels out", () => {
    const pan = keepPan({ x: 0, y: 30 }, 1 / 60);
    expect(pan.x).toBe(0);
    expect(pan.y).toBeCloseTo(30 * (1 - Math.exp(-3 / 60)), 6);
    expect(pan.y).toBeLessThan(1.5);
  });

  it("never pans faster than 300 px a second, and not at all without time passed", () => {
    const pan = keepPan({ x: -400, y: 300 }, 0.05);
    expect(Math.hypot(pan.x, pan.y)).toBeCloseTo(15, 6);
    expect(pan.x / pan.y).toBeCloseTo(-400 / 300, 6);
    expect(keepPan({ x: 0, y: 30 }, 0)).toEqual({ x: 0, y: 0 });
  });
});

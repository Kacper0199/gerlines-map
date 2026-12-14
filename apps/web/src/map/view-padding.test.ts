import { afterEach, describe, expect, it } from "vitest";
import { fitZoom, GERMANY_BOX } from "./soft-bounds.ts";
import {
  besideMapButtons,
  countryPadding,
  countryRoom,
  fitPaddingWithin,
  setGrownDock,
  setPanelRoom,
  setSheetPeek,
  viewPadding,
  watchGrownDock,
  watchPanelRoom,
} from "./view-padding.ts";

afterEach(() => {
  setSheetPeek(null);
  setGrownDock(null);
  setPanelRoom(false);
});

describe("viewPadding", () => {
  it("keeps the phone view under the search pill and the quick entries and above the sheet with what floats over it", () => {
    expect(viewPadding(true, false)).toEqual({ top: 132, bottom: 296, left: 12, right: 12 });
    expect(viewPadding(true, true)).toEqual(viewPadding(true, false));
  });

  it("follows the height the sheet rests at", () => {
    setSheetPeek(473);
    expect(viewPadding(true, true).bottom).toBe(585);
    setSheetPeek(null);
    expect(viewPadding(true, true).bottom).toBe(296);
  });

  it("keeps the desktop view right of the side panel, left of the map buttons and above the time dock", () => {
    expect(viewPadding(false, true)).toEqual({ top: 24, bottom: 104, left: 424, right: 68 });
    expect(viewPadding(false, false, { width: 1440, height: 900 })).toEqual(
      viewPadding(false, true),
    );
    expect(viewPadding(false, false, { width: 2560, height: 1440 })).toEqual(
      viewPadding(false, true),
    );
  });

  it("follows the narrower panel up to 1100 px wide", () => {
    expect(viewPadding(false, false, { width: 834, height: 1194 }).left).toBe(384);
    expect(viewPadding(false, false, { width: 1100, height: 800 }).left).toBe(384);
    expect(viewPadding(false, false, { width: 1101, height: 800 }).left).toBe(424);
  });

  it("is the same view with and without a card, since the panel is always there", () => {
    const view = { width: 834, height: 1194 };
    expect(viewPadding(false, false, { ...view, leftSlotOpen: true })).toEqual(
      viewPadding(false, false, view),
    );
    expect(viewPadding(false, true, view)).toEqual(viewPadding(false, false, view));
  });

  it("still shows all of Germany beside the panel on a tablet in portrait", () => {
    const view = { width: 834, height: 1194 };
    const zoom = fitZoom(GERMANY_BOX, { ...view, padding: viewPadding(false, false, view) });
    expect(zoom).toBeGreaterThan(4.6);
  });

  it("clears the grown time dock and keeps room for the country over a raised sheet", () => {
    const desktop = { width: 1440, height: 900 };
    const phone = { width: 390, height: 844 };
    setGrownDock(296);
    expect(viewPadding(false, false, desktop).bottom).toBe(344);
    expect(viewPadding(false, false, { ...desktop, dock: null }).bottom).toBe(104);
    expect(viewPadding(true, false, phone)).toMatchObject({ top: 76, bottom: 536 });
    expect(viewPadding(false, false).bottom).toBe(104);
    setSheetPeek(473);
    expect(viewPadding(true, false, phone).bottom).toBe(585);
  });

  it("tells who watches the dock its height before and after", () => {
    const seen: (number | null)[][] = [];
    const stop = watchGrownDock((before, after) => seen.push([before, after]));
    setGrownDock(200);
    setGrownDock(200);
    setGrownDock(null);
    stop();
    setGrownDock(300);
    expect(seen).toEqual([
      [null, 200],
      [200, null],
    ]);
  });

  it("leaves the phone alone", () => {
    expect(viewPadding(true, false, { width: 390, height: 844 })).toEqual({
      top: 132,
      bottom: 296,
      left: 12,
      right: 12,
    });
  });
});

describe("panel room", () => {
  const phone = { width: 390, height: 844 };

  it("fits the country between the search pill and the credit line over a panel at its half", () => {
    setSheetPeek(473);
    setPanelRoom(true);
    expect(viewPadding(true, false, phone)).toEqual({ top: 76, bottom: 533, left: 12, right: 12 });
    expect(countryRoom(viewPadding(true, false, phone), phone)).toBe(235);
  });

  it("is the room under the quick entries again once the panel leaves its half", () => {
    setSheetPeek(473);
    setPanelRoom(true);
    setPanelRoom(false);
    expect(viewPadding(true, false, phone)).toEqual({ top: 132, bottom: 585, left: 12, right: 12 });
  });

  it("gives a line the room from the search pill to the credit line over the sheet's peek", () => {
    setSheetPeek(270);
    setPanelRoom(true, true);
    expect(viewPadding(true, false, phone)).toEqual({ top: 76, bottom: 330, left: 12, right: 12 });
  });

  it("leaves the desktop alone", () => {
    setPanelRoom(true);
    expect(viewPadding(false, false, { width: 1440, height: 900 })).toEqual(
      viewPadding(false, true),
    );
  });

  it("is too low for the country on a short phone", () => {
    setPanelRoom(true);
    const short = { width: 375, height: 667 };
    expect(countryRoom(viewPadding(true, false, short), short)).toBeLessThan(220);
  });

  it("tells who watches it when it changes", () => {
    const seen: boolean[][] = [];
    const stop = watchPanelRoom((before, after) => seen.push([before, after]));
    setPanelRoom(true);
    setPanelRoom(true);
    setPanelRoom(false);
    stop();
    setPanelRoom(true);
    expect(seen).toEqual([
      [false, true],
      [true, false],
    ]);
  });
});

describe("fitPaddingWithin", () => {
  it("asks a fit only for the room the map's own padding does not already keep clear", () => {
    const room = { top: 132, bottom: 585, left: 12, right: 12 };
    const own = { top: 76, bottom: 533, left: 12, right: 12 };
    expect(fitPaddingWithin(room, own)).toEqual({ top: 56, bottom: 52, left: 0, right: 0 });
  });

  it("keeps the room as it is while the map has no padding of its own", () => {
    const room = { top: 132, bottom: 296, left: 12, right: 12 };
    expect(fitPaddingWithin(room, { top: 0, bottom: 0, left: 0, right: 0 })).toEqual(room);
  });

  it("never asks for more than the room on a phone, so the overview fits after a land was framed", () => {
    const room = viewPadding(true, false, { width: 390, height: 844 });
    const own = room;
    const fit = fitPaddingWithin(room, own);
    expect(own.top + fit.top + own.bottom + fit.bottom).toBe(room.top + room.bottom);
    expect(room.top + room.bottom).toBeLessThan(844);
  });
});

describe("countryPadding", () => {
  it("leaves a room that holds the country as it is", () => {
    const viewport = { width: 390, height: 844 };
    const padding = { top: 132, bottom: 296, left: 12, right: 12 };
    expect(countryPadding(padding, viewport)).toBe(padding);
  });

  it("takes the room from under the sheet where a card at its half leaves less than 200 px", () => {
    setSheetPeek(437);
    const short = { width: 360, height: 780 };
    const padding = viewPadding(true, false, short);
    expect(countryRoom(padding, short)).toBe(99);
    const safe = countryPadding(padding, short);
    expect(safe).toEqual({ ...padding, bottom: 448 });
    expect(countryRoom(safe, short)).toBe(200);
  });

  it("keeps the room at 200 px on the smallest phone, and never asks for less than none below", () => {
    setSheetPeek(373);
    const small = { width: 375, height: 667 };
    expect(countryRoom(countryPadding(viewPadding(true, false, small), small), small)).toBe(200);
    const tiny = { width: 320, height: 300 };
    expect(countryPadding({ top: 132, bottom: 250, left: 12, right: 12 }, tiny).bottom).toBe(0);
  });
});

describe("besideMapButtons", () => {
  it("keeps a tilted fit on the phone clear of the column of map buttons", () => {
    const room = { top: 76, bottom: 533, left: 12, right: 12 };
    expect(besideMapButtons(room)).toEqual({ ...room, right: 44 + 2 * 12 });
  });

  it("leaves a room that already clears the column as it is", () => {
    const room = { top: 76, bottom: 244, left: 12, right: 80 };
    expect(besideMapButtons(room)).toEqual(room);
  });
});

import { describe, expect, it } from "vitest";
import { type CameraPose, OverviewFit } from "./overview-fit.ts";

const LANDSCAPE: CameraPose = { center: { lng: 7.31, lat: 50.89 }, zoom: 5.32 };
const PORTRAIT: CameraPose = { center: { lng: 6.66, lat: 50.73 }, zoom: 4.87 };

function fakeMap(start: CameraPose, overview: CameraPose) {
  const state = { camera: start, overview, owner: "free", refits: 0, moving: false };
  const fit = new OverviewFit({
    camera: () => state.camera,
    target: () => state.overview,
    free: () => state.owner === "free",
    moving: () => state.moving,
    refit: () => {
      state.refits += 1;
      state.camera = state.overview;
    },
  });
  return { state, fit };
}

describe("OverviewFit", () => {
  it("fits the country again when the window turns while the map shows the untouched overview", () => {
    const { state, fit } = fakeMap(LANDSCAPE, LANDSCAPE);
    fit.settled();
    expect(fit.atOverview()).toBe(true);
    state.overview = PORTRAIT;
    fit.resized();
    expect(state.refits).toBe(1);
    expect(state.camera).toEqual(PORTRAIT);
    fit.settled();
    expect(fit.atOverview()).toBe(true);
  });

  it("leaves a map the visitor zoomed or panned", () => {
    const { state, fit } = fakeMap({ ...LANDSCAPE, zoom: 7.1 }, LANDSCAPE);
    fit.settled();
    expect(fit.atOverview()).toBe(false);
    state.overview = PORTRAIT;
    fit.resized();
    expect(state.refits).toBe(0);
  });

  it("leaves the camera to a train, a line or a journey that owns it", () => {
    const { state, fit } = fakeMap(LANDSCAPE, LANDSCAPE);
    fit.settled();
    state.owner = "selection";
    state.overview = PORTRAIT;
    fit.resized();
    expect(state.refits).toBe(0);
    fit.settled();
    expect(fit.atOverview()).toBe(false);
  });

  it("leaves a flight or a gesture under way to its course when the window changes size", () => {
    const { state, fit } = fakeMap(LANDSCAPE, LANDSCAPE);
    fit.settled();
    state.moving = true;
    state.overview = PORTRAIT;
    fit.resized();
    expect(state.refits).toBe(0);
  });

  it("refits an ease of the map's own to the overview, such as the entrance, when the window turns", () => {
    const { state, fit } = fakeMap({ ...LANDSCAPE, zoom: 5 }, LANDSCAPE);
    fit.heading();
    state.moving = true;
    state.overview = PORTRAIT;
    fit.resized();
    expect(state.refits).toBe(1);
  });

  it("forgets an ease to the overview once a hand takes the map", () => {
    const { state, fit } = fakeMap({ ...LANDSCAPE, zoom: 5 }, LANDSCAPE);
    fit.heading();
    fit.left();
    state.moving = true;
    fit.resized();
    expect(state.refits).toBe(0);
  });

  it("forgets the overview as soon as a hand moves the map, before the move ends", () => {
    const { state, fit } = fakeMap(LANDSCAPE, LANDSCAPE);
    fit.settled();
    fit.left();
    state.overview = PORTRAIT;
    fit.resized();
    expect(state.refits).toBe(0);
    expect(fit.atOverview()).toBe(false);
  });

  it("does not refit before the first settled frame", () => {
    const { state, fit } = fakeMap(LANDSCAPE, LANDSCAPE);
    state.overview = PORTRAIT;
    fit.resized();
    expect(state.refits).toBe(0);
  });

  it("reads no overview where the map cannot frame the country", () => {
    const state = { camera: LANDSCAPE };
    const fit = new OverviewFit({
      camera: () => state.camera,
      target: () => undefined,
      free: () => true,
      moving: () => false,
      refit: () => undefined,
    });
    fit.settled();
    expect(fit.atOverview()).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { backTarget, type PanelStackInput, panelStack, stackMove, topView } from "./panel-view.ts";

const EMPTY: PanelStackInput = {
  selectedId: null,
  stationId: null,
  activePanel: null,
  waitingPanel: null,
};

describe("panelStack", () => {
  it("is home alone while nothing is open", () => {
    expect(panelStack(EMPTY)).toEqual(["home"]);
  });

  it("puts a panel above home", () => {
    expect(panelStack({ ...EMPTY, activePanel: "stats" })).toEqual(["home", "stats"]);
  });

  it("puts a train above the panel that waits behind it", () => {
    const stack = panelStack({ ...EMPTY, selectedId: "live:7", waitingPanel: "journeys" });
    expect(stack).toEqual(["home", "journeys", "train"]);
    expect(topView(stack)).toBe("train");
    expect(backTarget(stack)).toBe("journeys");
  });

  it("shows a train before a station when both are set, since the train card holds the slot", () => {
    expect(topView(panelStack({ ...EMPTY, selectedId: "live:7", stationId: "8000207" }))).toBe(
      "train",
    );
  });

  it("puts the planner above the station whose reach it was entered from", () => {
    const stack = panelStack({ ...EMPTY, activePanel: "journeys", fromReach: true });
    expect(stack).toEqual(["home", "station", "journeys"]);
    expect(panelStack({ ...EMPTY, activePanel: "stats", fromReach: true })).toEqual([
      "home",
      "stats",
    ]);
  });

  it("forgets a waiting panel once no card is open", () => {
    expect(panelStack({ ...EMPTY, waitingPanel: "stats" })).toEqual(["home"]);
  });

  it("puts a train opened from a board above its station", () => {
    const returnStationId = "8000207";
    const stack = panelStack({ ...EMPTY, selectedId: "live:7", returnStationId });
    expect(stack).toEqual(["home", "station", "train"]);
    expect(backTarget(stack)).toBe("station");
    expect(panelStack({ ...EMPTY, returnStationId })).toEqual(["home"]);
  });

  it("leads back to home from the first view", () => {
    expect(backTarget(panelStack({ ...EMPTY, stationId: "8000207" }))).toBe("home");
    expect(backTarget(panelStack(EMPTY))).toBe("home");
  });
});

describe("stackMove", () => {
  it("is forward when a view is pushed and back when it is popped", () => {
    expect(stackMove(["home"], ["home", "train"])).toBe("forward");
    expect(stackMove(["home", "stats", "train"], ["home", "stats"])).toBe("back");
    expect(stackMove(["home", "train"], ["home"])).toBe("back");
  });

  it("is none while the top stays", () => {
    expect(stackMove(["home", "train"], ["home", "train"])).toBe("none");
  });

  it("is forward when one view replaces another at the same depth", () => {
    expect(stackMove(["home", "stats"], ["home", "journeys"])).toBe("forward");
    expect(stackMove(["home", "train"], ["home", "station"])).toBe("forward");
  });
});

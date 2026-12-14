import { beforeEach, describe, expect, it } from "vitest";
import { backTarget, panelStack, topView } from "../components/shell/panel/panel-view.ts";
import { resetPanelStore, usePanelStore } from "../state/panel-store.ts";
import {
  closeLine,
  closeLines,
  NO_FILTER,
  openExplorer,
  openLine,
  resetLinesStore,
  useLinesStore,
} from "./store.ts";

beforeEach(() => {
  resetPanelStore();
  resetLinesStore();
});

function stack() {
  const panels = usePanelStore.getState();
  const lines = useLinesStore.getState();
  const panel = panels.active ?? panels.returnTo;
  return panelStack({
    selectedId: null,
    stationId: null,
    activePanel: panels.active,
    waitingPanel: panels.returnTo,
    parentPanel: panel === "line" && lines.fromExplorer ? "lines" : null,
  });
}

describe("the lines views in the panel", () => {
  it("opens the explorer as a view above home", () => {
    openExplorer();
    expect(usePanelStore.getState().active).toBe("lines");
    expect(stack()).toEqual(["home", "lines"]);
  });

  it("opens a line from the explorer above it, and Back returns there with the filter kept", () => {
    openExplorer();
    useLinesStore.getState().setFilter({ q: "re 1", category: "rfast" });
    openLine("re1.odeg", true);
    expect(stack()).toEqual(["home", "lines", "line"]);
    expect(backTarget(stack())).toBe("lines");
    closeLine();
    expect(stack()).toEqual(["home", "lines"]);
    expect(useLinesStore.getState().lineId).toBeNull();
    expect(useLinesStore.getState().filter).toMatchObject({ q: "re 1", category: "rfast" });
  });

  it("opens a line from a link or a search straight above home", () => {
    openLine("re1.odeg");
    expect(stack()).toEqual(["home", "line"]);
    closeLine();
    expect(topView(stack())).toBe("home");
    expect(usePanelStore.getState().active).toBeNull();
  });

  it("closes the line and the explorer under it at once", () => {
    openExplorer();
    openLine("re1.odeg", true);
    closeLines();
    expect(stack()).toEqual(["home"]);
    expect(useLinesStore.getState()).toMatchObject({ lineId: null, fromExplorer: false });
  });

  it("keeps the line while a train card covers its view and shows it again after", () => {
    openLine("re1.odeg");
    usePanelStore.getState().suspend();
    expect(useLinesStore.getState().lineId).toBe("re1.odeg");
    expect(usePanelStore.getState().returnTo).toBe("line");
    usePanelStore.getState().resume();
    expect(usePanelStore.getState().active).toBe("line");
  });

  it("starts another line on its first direction and its near side", () => {
    openLine("re1.odeg");
    useLinesStore.getState().setDirection(1);
    useLinesStore.getState().flip();
    openLine("re1.odeg");
    expect(useLinesStore.getState()).toMatchObject({ direction: 1, flipped: true });
    openLine("s3.s-bahn-hamburg");
    expect(useLinesStore.getState()).toMatchObject({ direction: 0, flipped: false });
  });

  it("drops the hover when the direction changes and ignores a hover that says the same", () => {
    const { setHover, setDirection } = useLinesStore.getState();
    setHover({ section: 3, run: null });
    const held = useLinesStore.getState().hover;
    setHover({ section: 3, run: null });
    expect(useLinesStore.getState().hover).toBe(held);
    setDirection(1);
    expect(useLinesStore.getState().hover).toEqual({ section: null, run: null });
  });

  it("starts with no filter", () => {
    expect(useLinesStore.getState().filter).toEqual(NO_FILTER);
  });
});

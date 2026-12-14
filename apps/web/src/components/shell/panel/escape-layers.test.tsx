// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boundForPanels } from "../../../../test/helpers/load.ts";
import { type ShownObject, useObjectView } from "../../../assistant/chat/object-view.ts";
import { forgetAssistantReturn } from "../../../assistant/object-return.ts";
import { ObjectView } from "../../../assistant/ui/ObjectView.tsx";
import { NO_LINE_DATA, useLineData } from "../../../lines/line-data.ts";
import { openLine, resetLinesStore, useLinesStore } from "../../../lines/store.ts";
import { LINE_FIXTURE } from "../../../lines/test-fixtures.ts";
import { resetPanelStore, usePanelStore } from "../../../state/panel-store.ts";
import { resetPlaceStore } from "../../../state/place-store.ts";
import { useSideStore } from "../../../state/side-store.ts";
import { initialState, useAppStore } from "../../../state/store.ts";
import { useStatsStore } from "../../../stats/store.ts";
import { TRAIN_FIXTURES } from "../../train/fixtures/index.ts";
import { SidePanel } from "./SidePanel.tsx";

vi.mock("./slots.ts", () => ({
  ASSISTANT_SLOT: {
    Panel: () => {
      const shown = useObjectView((state) => state.shown);
      return shown === null ? <p>Conversation</p> : <ObjectView shown={shown} />;
    },
  },
}));

boundForPanels();

const fixture = TRAIN_FIXTURES["ice-delay"];
if (!fixture) throw new Error("missing the ice-delay fixture");
const trainId = fixture.detail.tripInstanceId;
const line: ShownObject = {
  kind: "line",
  id: LINE_FIXTURE.detail.line.id,
  label: LINE_FIXTURE.detail.line.name,
  chip: null,
};

function lineLoaded(): void {
  const retry = () => undefined;
  useLineData.setState({
    detail: { status: "ready", data: LINE_FIXTURE.detail, retry },
    profile: { status: "ready", data: LINE_FIXTURE.profile, retry },
    trips: { status: "ready", data: LINE_FIXTURE.trips, retry },
    onMap: true,
  });
}

const objectLine = () =>
  document.querySelector("[data-slot=chat-object-view] [data-slot=line-view]");
const exploreView = () => document.querySelector("[data-slot=panel-view]");

function pressEscape(): void {
  fireEvent.keyDown(document.body, { key: "Escape" });
}

beforeEach(async () => {
  await changeLocale("en", { persist: false });
  resetPanelStore();
  resetPlaceStore();
  resetLinesStore();
  useLineData.setState(NO_LINE_DATA);
  useAppStore.setState(initialState());
  useSideStore.getState().setSide("assistant");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
});
afterEach(() => {
  cleanup();
  resetPanelStore();
  resetPlaceStore();
  resetLinesStore();
  useObjectView.setState({ shown: null, status: "ready", turn: 0 });
  useSideStore.getState().setSide("explore");
  forgetAssistantReturn();
  vi.unstubAllGlobals();
});

function showLine(): void {
  act(() => {
    lineLoaded();
    openLine(LINE_FIXTURE.detail.line.id);
    useObjectView.setState({ shown: line, status: "done" });
  });
}

describe("Escape with the assistant over Explore", () => {
  it("closes only the line the assistant shows, not the train card hidden under it", async () => {
    useAppStore.setState({ selectedId: trainId });
    render(<SidePanel />);
    showLine();
    await waitFor(() => expect(objectLine()).not.toBeNull());
    expect(exploreView()).not.toBeNull();

    pressEscape();

    expect(useLinesStore.getState().lineId).toBeNull();
    expect(useAppStore.getState().selectedId).toBe(trainId);
  });

  it("closes the line, not the train card a later pick mounts in the hidden Explore", async () => {
    render(<SidePanel />);
    showLine();
    await waitFor(() => expect(objectLine()).not.toBeNull());
    act(() => useAppStore.getState().select(trainId));
    await waitFor(() => expect(exploreView()).not.toBeNull());
    expect(useSideStore.getState().side).toBe("assistant");

    pressEscape();

    expect(useLinesStore.getState().lineId).toBeNull();
    expect(useAppStore.getState().selectedId).toBe(trainId);
  });

  it("leaves a panel of the hidden Explore alone while the assistant shows the conversation", async () => {
    act(() => useStatsStore.getState().setOpen(true));
    render(<SidePanel />);
    await waitFor(() =>
      expect(
        document.querySelector("[data-slot=panel-view] [data-slot=stats-choosers]"),
      ).not.toBeNull(),
    );

    pressEscape();

    expect(usePanelStore.getState().active).toBe("stats");
  });

  it("ends Follow first, whatever panel is on top, and keeps every card", async () => {
    useAppStore.setState({ selectedId: trainId, following: true });
    render(<SidePanel />);
    showLine();
    await waitFor(() => expect(objectLine()).not.toBeNull());

    const first = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.body.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(useAppStore.getState().following).toBe(false);
    expect(useAppStore.getState().selectedId).toBe(trainId);
    expect(useLinesStore.getState().lineId).toBe(LINE_FIXTURE.detail.line.id);

    pressEscape();
    expect(useLinesStore.getState().lineId).toBeNull();
    expect(useAppStore.getState().selectedId).toBe(trainId);
  });

  it("ends Follow first on the train the assistant shows, then closes the card", async () => {
    const train: ShownObject = { kind: "train", id: trainId, label: "ICE", chip: null };
    useAppStore.setState({ selectedId: trainId, following: true });
    useObjectView.setState({ shown: train, status: "done" });
    render(<SidePanel />);
    await waitFor(() => expect(exploreView()).not.toBeNull());

    pressEscape();
    expect(useAppStore.getState().following).toBe(false);
    expect(useAppStore.getState().selectedId).toBe(trainId);

    pressEscape();
    expect(useAppStore.getState().selectedId).toBeNull();
  });
});

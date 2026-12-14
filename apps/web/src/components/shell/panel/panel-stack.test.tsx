// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boundForPanels } from "../../../../test/helpers/load.ts";
import { showSearch } from "../../../a11y/focus.ts";
import { forgetAssistantReturn, leaveForExplore } from "../../../assistant/object-return.ts";
import { usePanelCardSwitch } from "../../../state/panel-cards.ts";
import { resetPanelStore, usePanelStore } from "../../../state/panel-store.ts";
import { resetPlaceStore, usePlaceStore } from "../../../state/place-store.ts";
import { initialState, useAppStore } from "../../../state/store.ts";
import { PanelStack } from "./PanelStack.tsx";

boundForPanels();

function Shell() {
  usePanelCardSwitch();
  return <PanelStack />;
}

const home = () => document.querySelector("[data-slot=panel-home]") as HTMLElement;
const view = () => document.querySelector("[data-slot=panel-view]") as HTMLElement | null;

beforeEach(async () => {
  await changeLocale("en", { persist: false });
  resetPanelStore();
  resetPlaceStore();
  useAppStore.setState(initialState());
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
});
afterEach(() => {
  cleanup();
  resetPanelStore();
  resetPlaceStore();
  forgetAssistantReturn();
  vi.unstubAllGlobals();
});

describe("PanelStack", () => {
  it("shows home alone, without a navigation row, while nothing is open", () => {
    render(<Shell />);
    expect(home().inert).toBe(false);
    expect(view()).toBeNull();
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Now in Germany" })).toBeTruthy();
  });

  it("puts a station above home with Back and Close, and takes home out of reach while it is covered", () => {
    render(<Shell />);
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    expect(view()?.getAttribute("data-view-move")).toBe("forward");
    expect(home().inert).toBe(true);
    const back = screen.getByRole("button", { name: "Back to Explore" });
    const close = screen.getByRole("button", { name: "Close" });
    expect(close.className).toBe(back.className);
    expect(screen.getByText("Station not found")).toBeTruthy();
  });

  it("gives the focus to the title of a view that covered the control which opened it", async () => {
    render(<Shell />);
    const opener = home().querySelector("button") as HTMLElement;
    opener.focus();
    act(() => usePanelStore.getState().open("lines"));
    expect(document.activeElement).toBe(view()?.querySelector("[data-slot=panel-nav] h2"));
  });

  it("takes the focus from a quick entry that stays on screen beside the phone sheet", () => {
    render(
      <>
        <nav data-slot="quick-entries">
          <button type="button">Opener</button>
        </nav>
        <PanelStack phone />
      </>,
    );
    screen.getByRole("button", { name: "Opener" }).focus();
    act(() => usePanelStore.getState().open("journeys"));
    expect(document.activeElement).toBe(view()?.querySelector("[data-slot=panel-nav] h2"));
  });

  it("closes the lines explorer with Escape, but not while its search still holds text", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    act(() => usePanelStore.getState().open("lines"));
    const field = await screen.findByRole("searchbox", { name: "Search lines" });
    await user.type(field, "RE");
    await user.keyboard("{Escape}");
    expect(view()).not.toBeNull();
    await user.clear(field);
    await user.keyboard("{Escape}");
    expect(view()).toBeNull();
  });

  it("leaves out the card's own close button, since the navigation row closes it", () => {
    render(<Shell />);
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    expect(screen.queryByRole("button", { name: "Close station card" })).toBeNull();
  });

  it("returns to home with Back, entering from the left, and keeps home mounted meanwhile", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    const before = home();
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    await user.click(screen.getByRole("button", { name: "Back to Explore" }));
    expect(view()).toBeNull();
    expect(home()).toBe(before);
    expect(home().inert).toBe(false);
    expect(home().getAttribute("data-view-move")).toBe("back");
    expect(usePlaceStore.getState().missingStation).toBeNull();
  });

  it("names the panel a card was opened from as the way back, and returns to it", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    act(() => usePanelStore.getState().open("inview"));
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    expect(usePanelStore.getState().active).toBe("inview");
    act(() =>
      usePlaceStore.getState().selectStation({
        id: "8000207",
        name: "Köln Hbf",
        lon: 6.96,
        lat: 50.94,
        lines: [],
        trainsToday: 0,
      } as never),
    );
    expect(screen.getByRole("button", { name: "Back to Trains in view" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back to Trains in view" }));
    expect(usePlaceStore.getState().station).toBeNull();
    expect(usePanelStore.getState().active).toBe("inview");
    expect(screen.getByRole("button", { name: "Back to Explore" })).toBeTruthy();
  });

  it("offers the way back to the assistant only on the view it opened, and Back on the views above it", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    act(() => {
      usePanelStore.getState().open("inview");
      leaveForExplore();
    });
    expect(screen.getByRole("button", { name: "Back to assistant" })).toBeTruthy();
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    expect(screen.queryByRole("button", { name: "Back to assistant" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back to Trains in view" }));
    expect(usePanelStore.getState().active).toBe("inview");
    expect(screen.getByRole("button", { name: "Back to assistant" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to Explore" })).toBeNull();
  });

  it("closes every view at once with Close", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    act(() => usePanelStore.getState().open("inview"));
    act(() =>
      usePlaceStore.getState().selectStation({
        id: "8000207",
        name: "Köln Hbf",
        lon: 6.96,
        lat: 50.94,
        lines: [],
        trainsToday: 0,
      } as never),
    );
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(view()).toBeNull();
    expect(usePlaceStore.getState().station).toBeNull();
    expect(usePanelStore.getState().active).toBeNull();
    expect(usePanelStore.getState().returnTo).toBeNull();
  });

  it("names a panel in the navigation row as its heading", () => {
    render(<Shell />);
    act(() => usePanelStore.getState().open("stats"));
    expect(screen.getByRole("heading", { level: 2, name: "Statistics" })).toBeTruthy();
  });

  it("returns to home when the slash key or the skip link asks for the search, which a view covers", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    await user.keyboard("/");
    expect(view()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Search" }));
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    showSearch()?.focus();
    expect(view()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Search" }));
  });

  it("speaks German in the navigation row", async () => {
    await changeLocale("de", { persist: false });
    render(<Shell />);
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    expect(screen.getByRole("button", { name: "Zurück zu Entdecken" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Schließen" })).toBeTruthy();
  });
});

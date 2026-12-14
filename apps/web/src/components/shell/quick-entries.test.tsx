// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { usePlaybackStore } from "../../playback/store.ts";
import { useSearchHint } from "../../search/search-hint.ts";
import { resetPanelStore, usePanelStore } from "../../state/panel-store.ts";
import { usePlaceStore } from "../../state/place-store.ts";
import { useSideStore } from "../../state/side-store.ts";
import { initialState, useAppStore } from "../../state/store.ts";
import { QuickEntries } from "./QuickEntries.tsx";
import { useExploreForCards } from "./use-explore-for-cards.ts";

beforeEach(async () => {
  await changeLocale("en", { persist: false });
  resetPanelStore();
  useAppStore.setState(initialState());
  useSideStore.getState().setSide("explore");
});
afterEach(() => {
  cleanup();
  resetPanelStore();
});

function withSearchField() {
  render(
    <>
      <div data-slot="search-card">
        <input role="combobox" aria-label="Search" aria-expanded="false" />
      </div>
      <button type="button">Elsewhere</button>
      <QuickEntries />
    </>,
  );
  return screen.getByRole("combobox", { name: "Search" });
}

describe("quick entries", () => {
  it("name Journey and Statistics with the words they show, inside a named navigation", () => {
    render(<QuickEntries />);
    expect(screen.getByRole("navigation", { name: "Quick entries" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Plan a journey" }).textContent).toBe("Journey");
    expect(screen.getByRole("button", { name: "Statistics" }).textContent).toBe("Statistics");
  });

  it("keep the visible German words inside the accessible names", async () => {
    await changeLocale("de", { persist: false });
    render(<QuickEntries />);
    const journey = screen.getByRole("button", { name: "Verbindung suchen" });
    expect(journey.getAttribute("aria-label")).toContain(journey.textContent ?? "");
  });

  it("press one panel at a time", async () => {
    const user = userEvent.setup();
    render(<QuickEntries />);
    const plan = screen.getByRole("button", { name: "Plan a journey" });
    const stats = screen.getByRole("button", { name: "Statistics" });
    await user.click(stats);
    expect([plan, stats].map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
    await user.click(plan);
    expect([plan, stats].map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    await user.click(plan);
    expect([plan, stats].map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
  });

  it("send Departures to the search with a hint that describes the field until the focus leaves it", async () => {
    const user = userEvent.setup();
    const field = withSearchField();
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");

    await user.click(screen.getByRole("button", { name: "Departures" }));
    expect(document.activeElement).toBe(field);
    expect(status.textContent).toBe("Search for a station to open its departures");
    expect(field.getAttribute("aria-describedby")).toBe(status.id);
    expect(status.className).toContain("sr-only");
    expect(useSearchHint.getState().placeholder).toBe("Search for a station");
    expect(useSearchHint.getState().errand).toBe("departures");

    await user.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(status.textContent).toBe("");
    expect(field.getAttribute("aria-describedby")).toBeNull();
    expect(useSearchHint.getState().placeholder).toBeNull();
    expect(useSearchHint.getState().errand).toBeNull();
  });

  it("scroll a chip that takes the focus into view on the phone, clear of the edge fade", async () => {
    const user = userEvent.setup();
    const scrolled: Element[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this);
    };
    try {
      render(<QuickEntries compact />);
      expect(screen.getByRole("navigation").className).toContain("scroll-px-10");
      for (let step = 0; step < 4; step++) await user.tab();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Statistics" }));
      expect(scrolled.at(-1)).toBe(document.activeElement);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("open the lines explorer from Lines", async () => {
    const user = userEvent.setup();
    withSearchField();
    await user.click(screen.getByRole("button", { name: "Lines" }));
    expect(usePanelStore.getState().active).toBe("lines");
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("offer History only once a live map can play the past, and open and close the timeline with it", async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    render(<QuickEntries />);
    const history = screen.getByRole("button", { name: "History" }) as HTMLButtonElement;
    expect(history.disabled).toBe(true);
    act(() =>
      usePlaybackStore.setState({ send: (command) => sent.push(command), listStatus: "ready" }),
    );
    expect(history.disabled).toBe(false);
    await user.click(history);
    expect(usePlaybackStore.getState().panelOpen).toBe(true);
    expect(history.getAttribute("aria-pressed")).toBe("true");
    await user.click(history);
    expect(usePlaybackStore.getState().panelOpen).toBe(false);
    expect(sent).toEqual([]);
    act(() => usePlaybackStore.setState({ send: null, panelOpen: false }));
  });
});

describe("explore for cards", () => {
  function Probe() {
    useExploreForCards();
    return null;
  }

  it.each([
    [
      "a selected train",
      () => useAppStore.getState().select("4eda9b92-2ddf-5610-b59b-ed665a8b2610"),
    ],
    [
      "a station",
      () =>
        usePlaceStore.getState().selectStation({
          id: "7caf6c52-407d-3f0f-ae57-e324480e9bf3",
          name: "Nürnberg Hbf",
        } as never),
    ],
    ["the statistics", () => usePanelStore.getState().open("stats")],
    ["the trains in view", () => usePanelStore.getState().open("inview")],
    ["the planner", () => usePanelStore.getState().open("journeys")],
  ])("brings Explore back when %s opens on the assistant side", (_, open) => {
    render(<Probe />);
    act(() => useSideStore.getState().setSide("assistant"));
    act(open);
    expect(useSideStore.getState().side).toBe("explore");
  });
});

// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boundForPanels } from "../../../test/helpers/load.ts";
import { usePlaybackStore } from "../../playback/store.ts";
import { resetPanelStore } from "../../state/panel-store.ts";
import { resetPlaceStore, usePlaceStore } from "../../state/place-store.ts";
import { useSideStore } from "../../state/side-store.ts";
import { initialState, useAppStore } from "../../state/store.ts";
import { DesktopShell } from "./DesktopShell.tsx";

boundForPanels();

beforeEach(async () => {
  await changeLocale("en", { persist: false });
  useAppStore.setState(initialState());
  resetPanelStore();
  resetPlaceStore();
  useSideStore.getState().setSide("explore");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as never,
  );
});
afterEach(() => {
  cleanup();
  usePlaybackStore.setState({ panelOpen: false, state: null });
  vi.unstubAllGlobals();
});

const slot = (name: string) => document.querySelector(`[data-slot=${name}]`) as HTMLElement | null;

describe("DesktopShell", () => {
  it("is one side panel under the switch, with the page's one h1 naming the product", () => {
    render(<DesktopShell onZoom={() => undefined} />);
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "GerLines",
    ]);
    const column = slot("left-column") as HTMLElement;
    expect([...column.children].map((child) => child.getAttribute("data-slot"))).toEqual([
      "side-switch",
      "side-panel",
    ]);
    expect(document.querySelectorAll("[data-slot=side-panel]")).toHaveLength(1);
    expect(slot("legend-card")).toBeNull();
    expect(slot("style-picker")).toBeNull();
  });

  it("ties the switch to the panel as tabs to their panel", () => {
    render(<DesktopShell onZoom={() => undefined} />);
    const panel = screen.getByRole("tabpanel");
    expect(panel).toBe(slot("side-panel"));
    const explore = screen.getByRole("tab", { name: "Explore" });
    expect(explore.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(explore.id);
  });

  it("writes the panel width as one custom property, 360 px up to 1100 px wide, in literal classes Tailwind can find", () => {
    const source = readFileSync(resolve(import.meta.dirname, "DesktopShell.tsx"), "utf8");
    expect(source).toContain("[--gl-panel-w:400px]");
    expect(source).toContain("max-[1100px]:[--gl-panel-w:360px]");
    const { container } = render(<DesktopShell onZoom={() => undefined} />);
    const column = container.querySelector("[data-slot=left-column]") as HTMLElement;
    expect(column.className).toContain("w-(--gl-panel-w)");
    expect(column.className).toContain("left-3");
    expect(column.className).toContain("top-3");
  });

  it("keeps Explore mounted behind the assistant and brings it back when a card opens", () => {
    render(<DesktopShell onZoom={() => undefined} />);
    const home = slot("panel-home");
    act(() => useSideStore.getState().setSide("assistant"));
    expect(slot("assistant-panel")).toBeTruthy();
    expect(slot("panel-home")).toBe(home);
    expect((home?.closest(".hidden") ?? null) !== null).toBe(true);
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    expect(useSideStore.getState().side).toBe("explore");
    expect(screen.getByText("Station not found")).toBeTruthy();
  });

  it("opens the layers card from the layers button and closes it from its own button, focus back on the layers button", async () => {
    const user = userEvent.setup();
    render(<DesktopShell onZoom={() => undefined} />);
    const button = screen.getByRole("button", { name: "Map layers" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(slot("layers-card")).toBeNull();
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const card = await waitFor(() => {
      const found = slot("layers-card");
      if (found === null) throw new Error("the layers card has not loaded");
      return found;
    });
    expect(button.getAttribute("aria-controls")).toBe(card.id);
    expect(screen.getByRole("heading", { level: 2, name: "Map layers" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close the layers" }));
    expect(slot("layers-card")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("offers the language and the settings as two buttons, the language one press away", async () => {
    const user = userEvent.setup();
    render(<DesktopShell onZoom={() => undefined} />);
    const settings = screen.getByRole("button", { name: "Settings" });
    expect(settings.getAttribute("data-slot")).toBe("settings-button");
    await user.click(screen.getByRole("button", { name: "Language, EN" }));
    await user.click(await screen.findByRole("button", { name: "Deutsch" }));
    await waitFor(() => expect(document.documentElement.lang).toBe("de-DE"));
    expect(screen.getByRole("button", { name: "Sprache, DE" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Einstellungen" })).toBeTruthy();
  });

  it("zooms and faces north from the map buttons", async () => {
    const user = userEvent.setup();
    const onZoom = vi.fn();
    const onNorth = vi.fn();
    render(<DesktopShell onZoom={onZoom} onNorth={onNorth} />);
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    await user.click(screen.getByRole("button", { name: "Zoom out" }));
    await user.click(screen.getByRole("button", { name: "Reset the view to north up" }));
    expect(onZoom.mock.calls).toEqual([[1], [-1]]);
    expect(onNorth).toHaveBeenCalledTimes(1);
  });
});

describe("LayersCard", () => {
  async function openCard() {
    const user = userEvent.setup();
    render(<DesktopShell onZoom={() => undefined} />);
    await user.click(screen.getByRole("button", { name: "Map layers" }));
    await screen.findByRole("heading", { level: 2, name: "Map layers" });
    return user;
  }

  it("takes the focus when its button opens it and gives it back on Escape", async () => {
    const user = await openCard();
    const heading = screen.getByRole("heading", { level: 2, name: "Map layers" });
    expect(document.activeElement).toBe(heading);
    await user.keyboard("{Escape}");
    expect(slot("layers-card")).toBeNull();
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Map layers" })),
    );
  });

  it("offers the four map styles and switches the style and the theme", async () => {
    const user = await openCard();
    const card = slot("layers-card") as HTMLElement;
    const light = Array.from(card.querySelectorAll("button")).find(
      (button) => button.textContent === "Light",
    ) as HTMLElement;
    await user.click(light);
    expect(useAppStore.getState().mapStyle).toBe("light");
    expect(useAppStore.getState().theme).toBe("light");
  });

  it("hides and shows a category with its row and counts the shown ones", async () => {
    const user = await openCard();
    const trains = document.querySelector("[data-drawer=layer-trains]") as HTMLElement;
    expect(trains.querySelector("h2")?.textContent).toContain("7 of 7");
    const row = Array.from(trains.querySelectorAll("li button")).find((button) =>
      button.textContent?.startsWith("RB"),
    ) as HTMLElement;
    await user.click(row);
    expect(useAppStore.getState().hiddenCategories).toEqual(["reg"]);
    expect(row.getAttribute("aria-pressed")).toBe("false");
    expect(trains.querySelector("h2")?.textContent).toContain("6 of 7");
  });

  it("sets the train labels and hints to zoom in while the map is too far out", async () => {
    const user = await openCard();
    const head = Array.from(document.querySelectorAll("[data-drawer=layer-labels] h2 button"))[0];
    await user.click(head as HTMLElement);
    const group = screen.getByRole("radiogroup", { name: "Train labels" });
    await user.click(Array.from(group.querySelectorAll("input"))[1] as HTMLElement);
    expect(useAppStore.getState().labelMode).toBe("line");
    expect(group.parentElement?.querySelector("[role=status]")?.textContent).not.toBe("");
  });
});

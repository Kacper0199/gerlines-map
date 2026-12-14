// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { axeViolations } from "../../../test/helpers/axe.ts";
import { SkipLink } from "../../a11y/SkipLink.tsx";
import { SHORTCUTS_STORAGE_KEY, useShortcutsStore } from "../../a11y/shortcuts.ts";
import { useSideStore } from "../../state/side-store.ts";
import { initialState, useAppStore } from "../../state/store.ts";
import { useGlassStore } from "../../theme/glass.ts";
import { MAP_STYLE_STORAGE_KEY, THEME_STORAGE_KEY } from "../../theme/preference.ts";
import { SidePanel as AssistantPanel } from "./panel/SidePanel.tsx";
import { SettingsMenu } from "./SettingsMenu.tsx";
import { SideSwitch } from "./SideSwitch.tsx";

beforeEach(async () => {
  await changeLocale("en");
  useAppStore.setState(initialState());
  useShortcutsStore.getState().setEnabled(true);
  useSideStore.getState().setSide("explore");
  useGlassStore.setState({ wanted: true, available: false, setWanted: () => undefined });
});
afterEach(() => {
  cleanup();
  for (const key of [SHORTCUTS_STORAGE_KEY, MAP_STYLE_STORAGE_KEY, THEME_STORAGE_KEY]) {
    window.localStorage.removeItem(key);
  }
});

async function openMenu(name = "Language and settings, EN") {
  const user = userEvent.setup();
  render(<SettingsMenu />);
  await user.click(screen.getByRole("button", { name }));
  return { user, menu: await screen.findByRole("dialog") };
}

describe("settings menu", () => {
  it("holds the language, the theme, the keyboard shortcuts and the data sources", async () => {
    const { menu } = await openMenu();
    expect(within(menu).getByRole("group", { name: "Language" })).toBeTruthy();
    expect(within(menu).getByRole("group", { name: "Theme" })).toBeTruthy();
    expect(within(menu).getByRole("link", { name: "Sources and licences" })).toBeTruthy();
    const toggle = within(menu).getByRole("switch", { name: "Keyboard shortcuts" });
    const description = document.getElementById(toggle.getAttribute("aria-describedby") ?? "");
    expect(description?.textContent).toBe("The slash key jumps to the search.");
  });

  it("offers the glass switch only where the device can draw glass, on by default, with what it does", async () => {
    const hidden = await openMenu();
    expect(within(hidden.menu).queryByRole("switch", { name: "Glass effect" })).toBeNull();
    cleanup();
    useGlassStore.setState({ available: true });
    const { menu } = await openMenu();
    const toggle = within(menu).getByRole("switch", { name: "Glass effect" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    const description = document.getElementById(toggle.getAttribute("aria-describedby") ?? "");
    expect(description?.textContent).toBe("Panels and menus let the blurred map show through.");
  });

  it("hands the glass switch to the gate, which stores and applies it", async () => {
    const asked: boolean[] = [];
    useGlassStore.setState({
      available: true,
      setWanted: (wanted) => {
        asked.push(wanted);
        useGlassStore.setState({ wanted });
      },
    });
    const { user, menu } = await openMenu();
    const toggle = within(menu).getByRole("switch", { name: "Glass effect" });
    await user.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await user.click(toggle);
    expect(asked).toEqual([false, true]);
  });

  it("turns the shortcuts off and on again and remembers the choice", async () => {
    const { user, menu } = await openMenu();
    const toggle = within(menu).getByRole("switch", { name: "Keyboard shortcuts" });
    await user.click(toggle);
    expect(useShortcutsStore.getState().enabled).toBe(false);
    expect(window.localStorage.getItem(SHORTCUTS_STORAGE_KEY)).toBe("off");
    await user.click(toggle);
    expect(window.localStorage.getItem(SHORTCUTS_STORAGE_KEY)).toBe("on");
  });

  it("stores a chosen theme and forgets it again for System", async () => {
    const { user, menu } = await openMenu();
    const theme = within(menu).getByRole("group", { name: "Theme" });
    await user.click(within(theme).getByRole("button", { name: "Light" }));
    expect(useAppStore.getState().mapStyle).toBe("light");
    expect(window.localStorage.getItem(MAP_STYLE_STORAGE_KEY)).toBe("light");
    await user.click(within(theme).getByRole("button", { name: "System" }));
    expect(window.localStorage.getItem(MAP_STYLE_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it("selects the theme the address asks for instead of System", async () => {
    window.history.replaceState(null, "", "/?theme=dark");
    useAppStore.setState({ mapStyle: "dark" });
    try {
      const { menu } = await openMenu();
      const theme = within(menu).getByRole("group", { name: "Theme" });
      expect(within(theme).getByRole("button", { name: "Dark" }).getAttribute("aria-pressed")).toBe(
        "true",
      );
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("keeps a light style the visitor chose when the theme is already light", async () => {
    act(() => useAppStore.getState().setMapStyle("terrain"));
    const { user, menu } = await openMenu();
    await user.click(
      within(within(menu).getByRole("group", { name: "Theme" })).getByRole("button", {
        name: "Light",
      }),
    );
    expect(useAppStore.getState().mapStyle).toBe("terrain");
  });

  it("has no axe violations and reads in German", async () => {
    await openMenu();
    expect(await axeViolations(document.body)).toEqual([]);
    cleanup();
    await changeLocale("de");
    const { menu } = await openMenu("Sprache und Einstellungen, DE");
    expect(within(menu).getByRole("switch", { name: "Tastenkürzel" })).toBeTruthy();
  });
});

describe("side switch", () => {
  it("names the group and selects Explore first", () => {
    render(<SideSwitch />);
    const tabs = screen.getByRole("tablist", { name: "Side panel" });
    expect(within(tabs).getByRole("tab", { name: "Explore" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("moves to the assistant with the arrow keys and back", async () => {
    const user = userEvent.setup();
    render(<SideSwitch />);
    screen.getByRole("tab", { name: "Explore" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(useSideStore.getState().side).toBe("assistant");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "AI Assistant" }));
    await user.keyboard("{ArrowLeft}");
    expect(useSideStore.getState().side).toBe("explore");
  });

  it("brings Explore back from the assistant side with the slash key", async () => {
    const user = userEvent.setup();
    useSideStore.getState().setSide("assistant");
    render(<AssistantPanel />);
    await user.keyboard("/");
    expect(useSideStore.getState().side).toBe("explore");
  });

  it("lets the skip links choose Explore first", async () => {
    const user = userEvent.setup();
    useSideStore.getState().setSide("assistant");
    render(<SkipLink />);
    await user.click(screen.getByRole("button", { name: "Skip to search" }));
    expect(useSideStore.getState().side).toBe("explore");
  });

  it("reads in German and Polish", async () => {
    await changeLocale("de");
    const { unmount } = render(<SideSwitch />);
    expect(screen.getByRole("tab", { name: "KI-Assistent" })).toBeTruthy();
    unmount();
    await changeLocale("pl");
    render(<SideSwitch />);
    expect(screen.getByRole("tab", { name: "Odkrywaj" })).toBeTruthy();
  });
});

// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axeViolations } from "../../../test/helpers/axe.ts";
import { boundForPanels } from "../../../test/helpers/load.ts";
import { initialState, useAppStore } from "../../state/store.ts";
import { BOARD_NOW, boardAnswer, boardRow, KOELN } from "../fixtures.ts";
import { useBoardStore } from "../store.ts";
import { HallDisplay } from "./HallDisplay.tsx";

const STATION = {
  id: KOELN,
  name: "Köln Hbf",
  lon: 6.95,
  lat: 50.94,
  eva: 8000207,
  dhid: null,
  lines: [],
  trainsToday: 1207,
};

const rows = [
  boardRow({ minute: 0, delay: 0, train: { title: "S12", category: "sbahn" } }),
  boardRow({ minute: 3, delay: 7, train: { title: "ICE 28", category: "hsr" } }),
  boardRow({ minute: 8, delay: null, state: "cancelled" }),
];

boundForPanels();

let page: HTMLElement;

beforeEach(async () => {
  await changeLocale("en");
  page = document.createElement("div");
  page.id = "root";
  document.body.append(page);
  useAppStore.setState(initialState());
  useAppStore.setState(({ status }) => ({
    status: { ...status, state: "recorded", dataTimeMs: BOARD_NOW },
  }));
  useBoardStore.setState({ stationId: null });
  useBoardStore.getState().enter(KOELN);
  useBoardStore.getState().setHall(true);
  vi.stubGlobal("fetch", async (input: string) =>
    input.includes("/board")
      ? new Response(JSON.stringify(boardAnswer(rows)))
      : new Response("{}", { status: 503 }),
  );
});
afterEach(() => {
  cleanup();
  page.remove();
  vi.unstubAllGlobals();
});

describe("HallDisplay", () => {
  it("shows the map's time and the trains, readable without the flaps", async () => {
    render(<HallDisplay station={STATION} />);
    const display = screen.getByRole("dialog", { name: "Köln Hbf, Departures" });
    expect(await within(display).findByText("ICE 28")).toBeTruthy();
    const lines = within(display).getAllByRole("listitem");
    expect(lines[1]?.textContent).toContain("16:10");
    expect(lines[1]?.textContent).toContain("planned 16:03");
    expect(lines[1]?.textContent).toContain("7 minutes late");
    expect(lines[2]?.textContent).toContain("Cancelled");
    expect(within(display).getAllByText("16:00").length).toBeGreaterThan(0);
  });

  it("has no axe violations", async () => {
    render(<HallDisplay station={STATION} />);
    await screen.findByText("ICE 28");
    expect(await axeViolations(screen.getByRole("dialog"))).toEqual([]);
  });

  it("covers the page and gives it back on Escape", async () => {
    const { rerender } = render(<HallDisplay station={STATION} />);
    expect(page.inert).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(useBoardStore.getState().hall).toBe(false);
    rerender(<span />);
    expect(page.inert).toBe(false);
  });

  it("keeps the filters of the panel, as for the display of one platform", async () => {
    useBoardStore.getState().toggleGroup("long");
    render(<HallDisplay station={STATION} />);
    expect(await screen.findByText("ICE 28")).toBeTruthy();
    expect(screen.queryByText("S12")).toBeNull();
    expect(screen.getByText("Departures, Long distance")).toBeTruthy();
  });

  it("switches to the arrivals", async () => {
    render(<HallDisplay station={STATION} />);
    await userEvent.click(screen.getByRole("radio", { name: "Arrivals" }));
    expect(screen.getByRole("dialog", { name: "Köln Hbf, Arrivals" })).toBeTruthy();
  });
});

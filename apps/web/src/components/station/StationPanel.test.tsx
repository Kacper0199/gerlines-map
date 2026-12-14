// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBoardStore } from "../../board/store.ts";
import { resetPlaceStore, usePlaceStore } from "../../state/place-store.ts";
import { StationPanel } from "./StationPanel.tsx";

const KOELN = {
  id: "4eda9b92-2ddf-5610-b59b-ed665a8b2610",
  name: "Köln Hbf",
  lon: 6.958729,
  lat: 50.94303,
  eva: 8000207,
  dhid: "de:05315:11201",
  lines: ["RB24", "RE1", "S11"],
  trainsToday: 1207,
};

beforeEach(async () => {
  await changeLocale("en");
  resetPlaceStore();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
  usePlaceStore.getState().selectStation(KOELN);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("StationPanel", () => {
  it("shows the name, the trains of the day and the three views, departures first", () => {
    render(<StationPanel phone={false} />);
    expect(screen.getByRole("heading", { level: 2, name: "Köln Hbf" })).toBeTruthy();
    expect(screen.getByText("1,207 trains today")).toBeTruthy();
    const views = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(views.map(({ value, checked }) => [value, checked])).toEqual([
      ["departures", true],
      ["arrivals", false],
      ["station", false],
    ]);
    expect(screen.getByRole("button", { name: "Share station" })).toBeTruthy();
  });

  it("offers the full-screen board on large screens only", () => {
    const { unmount } = render(<StationPanel phone={false} />);
    expect(screen.getByRole("button", { name: "Full-screen board" })).toBeTruthy();
    unmount();
    render(<StationPanel phone />);
    expect(screen.queryByRole("button", { name: "Full-screen board" })).toBeNull();
  });

  it("writes the open full-screen board into the address and opens it from there", async () => {
    const { unmount } = render(<StationPanel phone={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Full-screen board" }));
    expect(window.location.search).toBe("?hall=departures");
    unmount();
    expect(window.location.search).toBe("");
    window.history.replaceState(null, "", "/?hall=arrivals");
    render(<StationPanel phone={false} />);
    expect(useBoardStore.getState()).toMatchObject({ hall: true, view: "arrivals" });
  });

  it("closes with the close button and with Escape", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<StationPanel phone={false} />);
    await user.click(screen.getByRole("button", { name: "Close station card" }));
    expect(usePlaceStore.getState().station).toBeNull();
    usePlaceStore.getState().selectStation({ ...KOELN });
    rerender(<StationPanel phone={false} />);
    await user.keyboard("{Escape}");
    expect(usePlaceStore.getState().station).toBeNull();
  });
});

describe("StationPanel for a station that did not load", () => {
  beforeEach(() => resetPlaceStore());

  it("says a station that does not exist is not found, without Try again", () => {
    usePlaceStore.getState().markStationMissing(KOELN.id, "not-found");
    render(<StationPanel phone={false} retry={vi.fn()} />);
    expect(screen.getByRole("heading", { level: 2, name: "Station not found" })).toBeTruthy();
    expect(screen.getByText("The link names a station that is not in the timetable.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers Try again when the station could not be loaded, and waits while it loads", async () => {
    const user = userEvent.setup();
    const retry = vi.fn((id: string) => usePlaceStore.getState().setPendingStation(id));
    usePlaceStore.getState().markStationMissing(KOELN.id, "error");
    const { rerender } = render(<StationPanel phone retry={retry} />);
    expect(
      screen.getByRole("heading", {
        level: 2,
        name: "Station details are not available right now",
      }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledWith(KOELN.id);
    rerender(<StationPanel phone retry={retry} />);
    const waiting = screen.getByRole("button", { name: "Loading station" });
    expect(waiting.hasAttribute("disabled")).toBe(true);
  });

  it("closes the not found card with Escape", async () => {
    const user = userEvent.setup();
    usePlaceStore.getState().markStationMissing(KOELN.id, "not-found");
    render(<StationPanel phone={false} retry={vi.fn()} />);
    await user.keyboard("{Escape}");
    expect(usePlaceStore.getState().missingStation).toBeNull();
  });
});

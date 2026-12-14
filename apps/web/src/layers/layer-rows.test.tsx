// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LayerRows } from "./LayerRows.tsx";
import { DEFAULT_LAYERS } from "./layer-state.ts";
import { NO_DATA, useLayers } from "./store.ts";

beforeEach(() => {
  useLayers.setState({
    on: DEFAULT_LAYERS,
    weatherValue: "temperature",
    data: { stations: NO_DATA, warnings: NO_DATA, weather: NO_DATA, works: NO_DATA },
  });
});
afterEach(cleanup);

describe("LayerRows", () => {
  it("switches a layer and shows its legend only while it is on", () => {
    render(<LayerRows />);
    expect(screen.queryByText("Moderate")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Weather warnings" }));
    expect(useLayers.getState().on.warnings).toBe(true);
    expect(screen.getByText("Moderate")).toBeTruthy();
    expect(screen.getByText("Source: Deutscher Wetterdienst")).toBeTruthy();
  });

  it("tells no warning in force apart from no data for the time", () => {
    useLayers.setState({ on: { ...DEFAULT_LAYERS, warnings: true } });
    const { setData } = useLayers.getState();
    setData("warnings", { phase: "ready", count: 0, at: "2026-11-13T17:00:00Z" });
    const { rerender } = render(<LayerRows />);
    expect(screen.getByText("No warning in force at 18:00")).toBeTruthy();
    setData("warnings", { phase: "missing", count: 0, at: null });
    rerender(<LayerRows />);
    expect(screen.getByText("No data for the time shown")).toBeTruthy();
  });

  it("says that nothing was recorded for the shown time and names the source of the works", () => {
    useLayers.setState({ on: { ...DEFAULT_LAYERS, works: true } });
    useLayers.getState().setData("works", { phase: "missing", count: 0, at: null });
    render(<LayerRows />);
    expect(screen.getByText("Nothing was recorded for the shown time")).toBeTruthy();
    expect(screen.getByText(/strecken\.info \(DB InfraGO\)/)).toBeTruthy();
  });

  it("says when the stations could not be loaded, and keeps the explanation behind its info button", () => {
    render(<LayerRows />);
    expect(screen.queryByText("Smaller stations appear closer in")).toBeNull();
    expect(screen.getByRole("button", { name: "About the stations" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "About the rail lines" })).toBeTruthy();
    act(() => useLayers.getState().setData("stations", { phase: "error", count: 0, at: null }));
    expect(screen.getByRole("status").textContent).not.toBe("");
  });

  it("chooses the weather value", () => {
    useLayers.setState({ on: { ...DEFAULT_LAYERS, weather: true } });
    render(<LayerRows />);
    const choice = screen.getByRole("group", { name: "Value shown" });
    fireEvent.click(within(choice).getByRole("radio", { name: "Gusts" }));
    expect(useLayers.getState().weatherValue).toBe("gust");
  });
});

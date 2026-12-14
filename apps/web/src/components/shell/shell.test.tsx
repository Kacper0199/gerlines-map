// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialState, useAppStore } from "../../state/store.ts";
import { LocaleSwitch } from "./LocaleSwitch.tsx";
import { MapButtons } from "./MapButtons.tsx";
import { StyleSwitches, StyleThumbs } from "./StyleControls.tsx";

function Styles() {
  return (
    <>
      <StyleThumbs wide />
      <StyleSwitches />
    </>
  );
}

beforeEach(async () => {
  await changeLocale("en");
  useAppStore.setState(initialState());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("MapButtons", () => {
  function buttons(layersOpen = true, zoom = true) {
    const calls = { zoom: vi.fn(), north: vi.fn(), layers: vi.fn() };
    render(
      <MapButtons
        onZoom={calls.zoom}
        onNorth={calls.north}
        layersOpen={layersOpen}
        onLayers={calls.layers}
        zoom={zoom}
      />,
    );
    return calls;
  }

  it("zooms by one level in each direction, faces north and toggles the layers area", () => {
    const calls = buttons();

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset the view to north up" }));
    const layers = screen.getByRole("button", { name: "Map layers" });
    fireEvent.click(layers);

    expect(calls.zoom.mock.calls).toEqual([[1], [-1]]);
    expect(calls.north).toHaveBeenCalledTimes(1);
    expect(calls.layers).toHaveBeenCalledTimes(1);
    expect(layers.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("group", { name: "Map controls" })).toBeTruthy();
  });

  it("leaves the zoom buttons out on the phone, where two fingers zoom", () => {
    buttons(false, false);
    expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
    expect(screen.getByRole("button", { name: "Map layers" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  it("shows the 3D button only in the Terrain style, pressed while 3D terrain is on", () => {
    buttons();
    expect(screen.queryByRole("button", { name: "3D terrain" })).toBeNull();
    cleanup();

    act(() => useAppStore.getState().setMapStyle("terrain"));
    buttons();
    const button = screen.getByRole("button", { name: "3D terrain" });
    fireEvent.click(button);
    expect(useAppStore.getState().terrain3d).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("the map style controls of the layers card", () => {
  it("offers all four styles and switches the map style, the theme and the stored choice", () => {
    render(<Styles />);
    expect(screen.getByRole("button", { name: "Dark" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText("Soon")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Satellite" }));
    expect(useAppStore.getState()).toMatchObject({ mapStyle: "satellite", theme: "dark" });
    expect(window.localStorage.getItem("gerlines-map-style")).toBe("satellite");

    fireEvent.click(screen.getByRole("button", { name: "Terrain" }));
    expect(useAppStore.getState()).toMatchObject({ mapStyle: "terrain", theme: "light" });
    expect(window.localStorage.getItem("gerlines-theme")).toBe("light");
    expect(screen.getByRole("button", { name: "Terrain" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("shows the 3D terrain switch only in the terrain style and remembers the choice", () => {
    render(<Styles />);
    expect(screen.queryByRole("switch", { name: "3D terrain" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Terrain" }));
    fireEvent.click(screen.getByRole("switch", { name: "3D terrain" }));

    expect(useAppStore.getState().terrain3d).toBe(true);
    expect(window.localStorage.getItem("gerlines-terrain-3d")).toBe("on");
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    expect(useAppStore.getState().terrain3d).toBe(false);
    expect(screen.queryByRole("switch", { name: "3D terrain" })).toBeNull();
  });

  it("offers the 3D terrain switch in production builds too, since trains now sit on the relief", () => {
    vi.stubEnv("DEV", false);
    act(() => useAppStore.getState().setMapStyle("terrain"));
    render(<Styles />);

    expect(screen.getByRole("switch", { name: "3D terrain" })).toBeTruthy();
    vi.unstubAllEnvs();
  });

  it("offers the 3D buildings switch only while the relief is on, and remembers the choice", () => {
    render(<Styles />);
    expect(screen.queryByRole("switch", { name: "3D buildings" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Terrain" }));
    expect(screen.queryByRole("switch", { name: "3D buildings" })).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "3D terrain" }));
    fireEvent.click(screen.getByRole("switch", { name: "3D buildings" }));

    expect(useAppStore.getState().buildings).toBe(true);
    expect(window.localStorage.getItem("gerlines-buildings-3d")).toBe("on");
    fireEvent.click(screen.getByRole("switch", { name: "3D terrain" }));
    expect(screen.queryByRole("switch", { name: "3D buildings" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(screen.queryByRole("switch", { name: "3D buildings" })).toBeNull();
  });

  it("says 3D can be slow only on a low GPU tier and only while a 3D switch is on", () => {
    const { unmount } = render(<Styles />);
    expect(screen.queryByText("3D can run slowly on this device")).toBeNull();
    unmount();

    act(() => useAppStore.setState({ gpuTier: "low" }));
    const low = render(<Styles />);
    expect(screen.queryByText("3D can run slowly on this device")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Terrain" }));
    expect(screen.queryByText("3D can run slowly on this device")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "3D terrain" }));
    expect(screen.getByText("3D can run slowly on this device")).toBeTruthy();
    low.unmount();
  });

  it("names the 3D switch in German", async () => {
    await act(() => changeLocale("de"));
    act(() => useAppStore.getState().setMapStyle("terrain"));
    render(<Styles />);

    expect(screen.getByRole("switch", { name: "Gelände in 3D" })).toBeTruthy();
  });
});

describe("LocaleSwitch", () => {
  it("changes the language of the interface without a reload", async () => {
    render(<LocaleSwitch />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Polski" }));
    });

    expect(document.documentElement.lang).toBe("pl-PL");
    expect(
      within(screen.getByRole("group", { name: "Język" }))
        .getByRole("button", {
          name: "Polski",
        })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("offers English, German, then every other language by its own name", () => {
    render(<LocaleSwitch />);
    const names = within(screen.getByRole("group"))
      .getAllByRole("button")
      .map((button) => [button.textContent, button.getAttribute("lang")]);
    expect(names).toEqual([
      ["English", "en"],
      ["Deutsch", "de"],
      ["Čeština", "cs"],
      ["Dansk", "da"],
      ["Español", "es"],
      ["Français", "fr"],
      ["Italiano", "it"],
      ["Nederlands", "nl"],
      ["Polski", "pl"],
    ]);
  });
});

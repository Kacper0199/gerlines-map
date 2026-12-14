// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TILES_LOST, type WatchedMap, watchBaseMap } from "../../map/base-map-watch.ts";
import { BaseMapNotice } from "./BaseMapNotice.tsx";

beforeEach(() => changeLocale("en"));
afterEach(cleanup);

function fakeMap() {
  const listeners = new Map<string, (event: object) => void>();
  const setUrl = vi.fn();
  const map = {
    on: (type: string, listener: (event: object) => void) => listeners.set(type, listener),
    getSource: () => ({ type: "vector", url: "https://tiles.example/planet", setUrl }),
  } as unknown as WatchedMap;
  watchBaseMap(map);
  const fire = (type: string, event: object) => act(() => listeners.get(type)?.(event));
  return { fire, setUrl };
}

it("says once that the base map is missing, asks again on request and goes when a tile comes", () => {
  const { fire, setUrl } = fakeMap();
  render(<BaseMapNotice />);
  fire("error", { sourceId: "openmaptiles", tile: {} });
  expect(screen.queryByRole("status")).toBeNull();
  for (let lost = 1; lost < TILES_LOST * 3; lost++) {
    fire("error", { sourceId: "openmaptiles", tile: {} });
  }
  expect(screen.getAllByRole("status")).toHaveLength(1);
  expect(screen.getByText("The base map is missing. The trains are still drawn.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(setUrl).toHaveBeenCalledWith("https://tiles.example/planet");
  expect(screen.getByRole("status")).toBeTruthy();
  fire("sourcedata", { sourceId: "openmaptiles", tile: { state: "loaded" } });
  expect(screen.queryByRole("status")).toBeNull();
});

it("speaks at once when the description of the tiles does not load, and never for the relief", () => {
  const { fire } = fakeMap();
  render(<BaseMapNotice />);
  fire("error", { sourceId: "hillshade" });
  expect(screen.queryByRole("status")).toBeNull();
  fire("error", { sourceId: "openmaptiles" });
  expect(screen.getByRole("status")).toBeTruthy();
});

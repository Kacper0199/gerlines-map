import type { Map as MapLibreMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import { WARNING_AREA_LAYER } from "../map/signals/warning-layers.ts";
import { WORKS_MARK_LAYERS } from "../map/signals/works-layers.ts";
import { REACH_SOURCE } from "../map/stations/reach-layer.ts";
import { type GroundActions, groundTargets } from "./ground-targets.ts";

const station = (id: string, x: number) => ({
  source: "stations-1",
  properties: { id, name: id, z: 4, trains: 10 },
  geometry: { type: "Point", coordinates: [x, 0] },
});
const warning = (id: string) => ({ properties: { id }, geometry: { type: "MultiPolygon" } });

function setup(
  stations: unknown[],
  warnings: unknown[] = [],
  labels: unknown[] = [],
  works: unknown[] = [],
) {
  const map = {
    getLayer: () => ({}),
    getSource: () => ({}),
    project: ([x, y]: [number, number]) => ({ x, y }),
    queryRenderedFeatures: vi.fn((place: unknown, options?: { layers: string[] }) => {
      if (!options) return labels;
      if (options.layers.includes(WORKS_MARK_LAYERS[0])) return works;
      return Array.isArray(place) && options.layers.includes(WARNING_AREA_LAYER)
        ? warnings
        : stations;
    }),
    setFeatureState: vi.fn(),
  };
  const actions = {
    station: vi.fn(),
    reached: vi.fn(),
    warnings: vi.fn(),
    works: vi.fn(),
    nothing: vi.fn(),
    hover: vi.fn(),
  } satisfies GroundActions;
  const targets = groundTargets(map as unknown as MapLibreMap, actions, () => false);
  return { map, actions, targets };
}

describe("groundTargets", () => {
  it("takes the station nearest to the pointer, before any warning", () => {
    const { actions, targets } = setup([station("far", 6), station("near", 2)], [warning("w")]);
    expect(targets.click(1, 0)).toBe(true);
    expect(actions.station).toHaveBeenCalledWith(expect.objectContaining({ id: "near" }));
    expect(actions.warnings).not.toHaveBeenCalled();
  });

  it("gives every warning under the click once", () => {
    const { actions, targets } = setup([], [warning("a"), warning("b"), warning("a")]);
    expect(targets.click(5, 5)).toBe(true);
    expect(actions.warnings).toHaveBeenCalledWith(["a", "b"], { x: 5, y: 5 });
  });

  it("gives the works within reach before the warnings under them, each once", () => {
    const { actions, targets } = setup([], [warning("w")], [], [warning("a"), warning("a")]);
    expect(targets.click(5, 5)).toBe(true);
    expect(actions.works).toHaveBeenCalledWith(["a"], { x: 5, y: 5 });
    expect(actions.warnings).not.toHaveBeenCalled();
  });

  it("leaves an empty click to the map", () => {
    const { actions, targets } = setup([]);
    expect(targets.click(5, 5)).toBe(false);
    expect(actions.nothing).toHaveBeenCalled();
  });

  it("gives the name only where the map does not write it", () => {
    const hidden = setup([station("one", 2)]);
    hidden.targets.hover({ x: 1, y: 0 });
    expect(hidden.actions.hover).toHaveBeenLastCalledWith({ name: "one", x: 2, y: 0 });
    const written = setup([station("one", 2)], [], [station("one", 2)]);
    expect(written.targets.hover({ x: 1, y: 0 })).toBe(true);
    expect(written.actions.hover).toHaveBeenLastCalledWith(null);
  });

  it("gives a reached station with its time, and its own click", () => {
    const reached = {
      ...station("one", 2),
      source: REACH_SOURCE,
      properties: { id: "one", name: "one", minutes: 75, changes: 1 },
    };
    const { actions, targets } = setup([reached]);
    targets.hover({ x: 1, y: 0 });
    expect(actions.hover).toHaveBeenLastCalledWith({
      name: "one",
      x: 2,
      y: 0,
      reach: { minutes: 75, changes: 1 },
    });
    expect(targets.click(1, 0)).toBe(true);
    expect(actions.reached).toHaveBeenCalledWith(expect.objectContaining({ id: "one" }));
    expect(actions.station).not.toHaveBeenCalled();
  });

  it("lights one mark at a time and lets go when the pointer leaves", () => {
    const { map, actions, targets } = setup([station("one", 2)]);
    expect(targets.hover({ x: 1, y: 0 })).toBe(true);
    targets.hover({ x: 2, y: 0 });
    expect(map.setFeatureState).toHaveBeenCalledTimes(1);
    expect(targets.hover(null)).toBe(false);
    expect(map.setFeatureState).toHaveBeenLastCalledWith(expect.objectContaining({ id: "one" }), {
      hover: false,
    });
    expect(actions.hover).toHaveBeenLastCalledWith(null);
  });
});

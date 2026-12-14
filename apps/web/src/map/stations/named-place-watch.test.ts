import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type NamedPlaceMap, watchNamedPlaces } from "./named-place-watch.ts";

interface Point {
  readonly name: string;
  readonly at: [number, number];
  readonly z?: number;
}

const feature = ({ name, at, z }: Point) => ({
  properties: z === undefined ? { name } : { name, z },
  geometry: { type: "Point", coordinates: at },
});

function fakeMap(places: Point[], stations: Partial<Record<string, Point[]>>) {
  const listeners: Array<() => void> = [];
  const idlers: Array<() => void> = [];
  let moving = false;
  const view = { zoom: 13, drawn: null as Set<string> | null };
  const map: NamedPlaceMap = {
    getSource: (id) => (id in stations ? {} : undefined),
    getLayer: (id) => (id.replace(/-name(-close)?$/, "") in stations ? {} : undefined),
    getZoom: () => view.zoom,
    getBounds: () => ({ contains: () => true }),
    queryRenderedFeatures: () =>
      Object.values(stations)
        .flat()
        .filter((point): point is Point => point !== undefined)
        .filter((point) => view.drawn === null || view.drawn.has(point.name))
        .map(feature),
    querySourceFeatures: (id, params) => {
      if (id === "openmaptiles") return params?.sourceLayer === "place" ? places.map(feature) : [];
      return (stations[id] ?? []).map(feature);
    },
    isMoving: () => moving,
    on: (type, listener) => {
      (type === "idle" ? idlers : listeners).push(listener);
      return map;
    },
  };
  return {
    map,
    fire: () => {
      for (const listener of listeners) listener();
    },
    idle: () => {
      for (const listener of idlers) listener();
    },
    setMoving: (value: boolean) => {
      moving = value;
    },
    stations,
    places,
    view,
  };
}

const MITTENWALD: Point = { name: "Mittenwald", at: [11.26552, 47.44014], z: 7 };
const ST_GOAR: Point = { name: "St. Goar", at: [7.71459, 50.15016], z: 9 };
const MITTENWALD_PLACE: Point = { name: "Mittenwald", at: [11.2628, 47.4427] };
const SANKT_GOAR_PLACE: Point = { name: "Sankt Goar", at: [7.7172, 50.1502] };

describe("watchNamedPlaces", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("tells once the tiles settle which places the shown stations name, and only when that grows", () => {
    const fake = fakeMap([MITTENWALD_PLACE], { "stations-1": [MITTENWALD] });
    const publish = vi.fn();
    watchNamedPlaces(fake.map, publish, 100);
    fake.fire();
    fake.fire();
    expect(publish).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(publish.mock.calls[0]?.[0])).toContain('"Mittenwald"');
    fake.fire();
    vi.advanceTimersByTime(100);
    expect(publish).toHaveBeenCalledTimes(1);
    fake.places.push(SANKT_GOAR_PLACE);
    fake.stations["stations-3"] = [ST_GOAR];
    fake.fire();
    vi.advanceTimersByTime(100);
    expect(publish).toHaveBeenCalledTimes(2);
    const both = JSON.stringify(publish.mock.calls[1]?.[0]);
    expect(both).toContain('"Mittenwald"');
    expect(both).toContain('"Sankt Goar"');
  });

  it("leaves a place its name while the station's own label is not drawn, and hides it once it is", () => {
    const fake = fakeMap([MITTENWALD_PLACE, SANKT_GOAR_PLACE], {
      "stations-1": [MITTENWALD],
      "stations-3": [ST_GOAR],
    });
    fake.view.drawn = new Set(["Mittenwald"]);
    const publish = vi.fn();
    watchNamedPlaces(fake.map, publish, 100);
    fake.fire();
    vi.advanceTimersByTime(100);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(publish.mock.calls[0]?.[0])).not.toContain("Goar");
    fake.view.drawn = new Set(["St. Goar"]);
    fake.fire();
    vi.advanceTimersByTime(100);
    const now = JSON.stringify(publish.mock.lastCall?.[0]);
    expect(now).toContain('"Sankt Goar"');
    expect(now).not.toContain("Mittenwald");
  });

  it("gives a town its name back for good once hiding it cost the station its label, so the two never take turns", () => {
    const fake = fakeMap([MITTENWALD_PLACE], { "stations-1": [MITTENWALD] });
    const publish = vi.fn();
    watchNamedPlaces(fake.map, publish, 100);
    fake.fire();
    vi.advanceTimersByTime(100);
    expect(publish).toHaveBeenCalledTimes(1);
    fake.view.drawn = new Set();
    vi.advanceTimersByTime(5000);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenLastCalledWith(null);
    fake.view.drawn = null;
    fake.fire();
    vi.advanceTimersByTime(5000);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("looks again once the map is idle", () => {
    const fake = fakeMap([MITTENWALD_PLACE], { "stations-1": [MITTENWALD] });
    const publish = vi.fn();
    watchNamedPlaces(fake.map, publish, 100);
    fake.idle();
    vi.advanceTimersByTime(100);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("does not judge a place below the zoom its station's name shows from", () => {
    const fake = fakeMap([SANKT_GOAR_PLACE], { "stations-3": [ST_GOAR] });
    fake.view.zoom = 10.6;
    const publish = vi.fn();
    watchNamedPlaces(fake.map, publish, 100);
    fake.fire();
    vi.advanceTimersByTime(100);
    expect(publish).not.toHaveBeenCalled();
  });

  it("waits while the map moves", () => {
    const fake = fakeMap([MITTENWALD_PLACE], { "stations-1": [MITTENWALD] });
    const publish = vi.fn();
    watchNamedPlaces(fake.map, publish, 100);
    fake.setMoving(true);
    fake.fire();
    vi.advanceTimersByTime(500);
    expect(publish).not.toHaveBeenCalled();
    fake.setMoving(false);
    vi.advanceTimersByTime(100);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("gives every place back once no station is shown", () => {
    const fake = fakeMap([MITTENWALD_PLACE], { "stations-1": [MITTENWALD] });
    const publish = vi.fn();
    watchNamedPlaces(fake.map, publish, 100);
    fake.fire();
    vi.advanceTimersByTime(100);
    delete fake.stations["stations-1"];
    fake.fire();
    vi.advanceTimersByTime(100);
    expect(publish).toHaveBeenLastCalledWith(null);
    fake.fire();
    vi.advanceTimersByTime(100);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("stops when asked", () => {
    const fake = fakeMap([MITTENWALD_PLACE], { "stations-1": [MITTENWALD] });
    const publish = vi.fn();
    const stop = watchNamedPlaces(fake.map, publish, 100);
    fake.fire();
    stop();
    vi.advanceTimersByTime(500);
    fake.fire();
    vi.advanceTimersByTime(500);
    expect(publish).not.toHaveBeenCalled();
  });
});

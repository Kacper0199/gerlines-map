import { describe, expect, it } from "vitest";
import { bandsOf } from "../bands.ts";
import { runningAt, secondsOfDay } from "../marey.ts";
import { LINE_FIXTURE } from "../test-fixtures.ts";
import type { LonLat, Track } from "../track.ts";
import {
  chipShift,
  clearRunChips,
  lineScene,
  namedOnScreen,
  placeNamesOf,
  placeTrains,
} from "./line-scene.ts";

const { detail, profile, trips } = LINE_FIXTURE;

function metresOff(track: Track, [lon, lat]: LonLat | readonly number[]): number {
  const scale = Math.cos((lat as number) * (Math.PI / 180)) * 111_320;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < track.coordinates.length - 1; i++) {
    const [lon0, lat0] = track.coordinates[i] as LonLat;
    const [lon1, lat1] = track.coordinates[i + 1] as LonLat;
    const ax = (lon0 - (lon as number)) * scale;
    const ay = (lat0 - (lat as number)) * 111_320;
    const bx = (lon1 - (lon as number)) * scale;
    const by = (lat1 - (lat as number)) * 111_320;
    const dx = bx - ax;
    const dy = by - ay;
    const length = dx * dx + dy * dy;
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length));
    best = Math.min(best, Math.hypot(ax + dx * t, ay + dy * t));
  }
  return best;
}

function sceneOf(directionIndex: number) {
  const direction = detail.directions[directionIndex];
  const figures = profile.directions[directionIndex];
  if (!direction || !figures) throw new Error("the example has no such direction");
  const scene = lineScene(direction, bandsOf(figures, "shares"));
  if (!scene) throw new Error("the example has a measured track");
  return { scene, direction, figures };
}

describe("lineScene", () => {
  it("gives every section a wall or a gap, in running order", () => {
    const { scene, figures } = sceneOf(0);
    const indices = [...scene.walls, ...scene.gaps]
      .map((piece) => piece.index)
      .sort((a, b) => a - b);
    expect(indices).toEqual(figures.sections.map((section) => section.index));
    expect(scene.walls.length).toBe(
      figures.sections.filter((section) => section.status === "known").length,
    );
  });

  it("keeps every wall and gap on the measured track", () => {
    const { scene } = sceneOf(0);
    for (const piece of [...scene.walls, ...scene.gaps]) {
      for (const point of piece.foot) expect(metresOff(scene.track, point)).toBeLessThan(1);
    }
    for (const wall of scene.walls) {
      for (const point of wall.ring) expect(metresOff(scene.track, point)).toBeLessThan(6);
      for (const point of wall.top) expect(point[2]).toBe(wall.height);
    }
  });

  it("joins neighbouring sections without a hole", () => {
    const { scene } = sceneOf(1);
    const pieces = [...scene.walls, ...scene.gaps].sort((a, b) => a.index - b.index);
    for (let i = 1; i < pieces.length; i++) {
      const before = pieces[i - 1]?.foot.at(-1);
      const after = pieces[i]?.foot[0];
      expect(before?.[0]).toBeCloseTo(after?.[0] ?? 0, 9);
      expect(before?.[1]).toBeCloseTo(after?.[1] ?? 0, 9);
    }
  });

  it("names both ends and only the stops between whose names are clear of each other on screen", () => {
    const { scene, direction } = sceneOf(0);
    expect(scene.stops).toHaveLength(direction.stops.length);
    const along = (pxPerMetre: number) => (position: readonly number[]) => {
      const stop = scene.stops.find((entry) => entry.position === position);
      return { x: (stop?.alongM ?? 0) * pxPerMetre, y: 0 };
    };
    const wide = namedOnScreen(scene.stops, along(0.02)).map((named) => named.stop);
    const narrow = namedOnScreen(scene.stops, along(0.0005)).map((named) => named.stop);
    expect(narrow.map((stop) => stop.name)).toEqual([
      direction.stops[0]?.name,
      direction.stops.at(-1)?.name,
    ]);
    expect(wide.length).toBeGreaterThan(narrow.length);
    const places = wide.map((stop) => ({
      x: (stop.alongM ?? 0) * 0.02,
      width: stop.name.length * 6.8 + 14,
    }));
    for (let i = 1; i < places.length - 1; i++) {
      const here = places[i];
      const before = places[i - 1];
      if (!here || !before) continue;
      expect(here.x - before.x).toBeGreaterThanOrEqual((here.width + before.width) / 2);
    }
  });

  it("keeps names of a line that winds back when they stand above each other", () => {
    const { scene } = sceneOf(0);
    const stacked = namedOnScreen(scene.stops, (position) => ({
      x: 100,
      y: scene.stops.findIndex((entry) => entry.position === position) * 30,
    }));
    expect(stacked).toHaveLength(scene.stops.length);
  });

  it("moves the name of an end back onto the free map when its chip would run under the panel", () => {
    const { scene } = sceneOf(0);
    const first = scene.stops[0];
    const last = scene.stops.at(-1);
    if (!first || !last) throw new Error("the example has stops");
    const free = { left: 424, right: 1372 };
    const project = (position: readonly number[]) => ({
      x: position === first.position ? 440 : position === last.position ? 1360 : 900,
      y: scene.stops.findIndex((entry) => entry.position === position) * 30,
    });
    const named = namedOnScreen(scene.stops, project, free);
    const width = (name: string) => name.length * 6.8 + 14;
    const left = named.find((entry) => entry.stop === first);
    const right = named.find((entry) => entry.stop === last);
    expect(440 + (left?.shiftPx ?? 0) - width(first.name) / 2).toBeGreaterThanOrEqual(free.left);
    expect(1360 + (right?.shiftPx ?? 0) + width(last.name) / 2).toBeLessThanOrEqual(free.right);
    expect(left?.shiftPx).toBeGreaterThan(0);
    expect(right?.shiftPx).toBeLessThan(0);
    expect(namedOnScreen(scene.stops, project).every((entry) => entry.shiftPx === 0)).toBe(true);
  });

  it("leaves a chip alone that is clear of the edges, or whose stop is not on the free map", () => {
    const free = { left: 424, right: 1372 };
    expect(chipShift(900, 120, free)).toBe(0);
    expect(chipShift(300, 120, free)).toBe(0);
    expect(chipShift(1500, 120, free)).toBe(0);
    expect(chipShift(430, 120, free)).toBe(60);
    expect(chipShift(430, 120, undefined)).toBe(0);
    expect(chipShift(200, 400, { left: 12, right: 378 })).toBe(0);
  });

  it("draws nothing on a line that only joins its stops", () => {
    const direction = detail.directions[0];
    const figures = profile.directions[0];
    if (!direction || !figures) throw new Error("the example has no direction");
    const straight = {
      ...direction,
      geometry: { ...direction.geometry, kind: "straight" as const },
    };
    expect(lineScene(straight, bandsOf(figures, "shares"))).toBeNull();
  });
});

describe("placeTrains", () => {
  it("stands every run under way on the measured track", () => {
    const { scene } = sceneOf(0);
    const axisLength = trips.axis.at(-1)?.distanceM ?? 0;
    let placed = 0;
    for (let hour = 5; hour <= 23; hour++) {
      const at = Date.parse(trips.dayStart) + hour * 3_600_000;
      const trains = placeTrains(
        scene.track,
        axisLength,
        runningAt(trips, secondsOfDay(trips, at)),
      );
      placed += trains.length;
      for (const train of trains) expect(metresOff(scene.track, train.position)).toBeLessThan(1);
    }
    expect(placed).toBeGreaterThan(0);
  });
});

describe("clearRunChips", () => {
  const run = (id: string, x: number, delayS: number) => ({
    id,
    position: [x, 0] as LonLat,
    delayS,
  });
  const project = ([lon, lat]: LonLat) => ({ x: lon, y: lat });
  const label = (train: { delayS: number | null }) =>
    train.delayS === null ? "" : `+${Math.trunc(train.delayS / 60)}`;

  it("keeps one chip where chips would touch: the one of the latest run", () => {
    const trains = [run("a", 100, 8 * 60), run("b", 104, 14 * 60), run("c", 300, 16 * 60)];
    expect(clearRunChips(trains, project, label, null)).toEqual(["c", "b"]);
  });

  it("always keeps the chip of the run pointed at and drops what it would cover", () => {
    const trains = [run("a", 100, 8 * 60), run("b", 104, 14 * 60)];
    expect(clearRunChips(trains, project, label, "a")).toEqual(["a"]);
  });

  it("keeps chips that stand apart on screen, in a row or above each other", () => {
    const trains = [
      run("a", 100, 8 * 60),
      run("b", 160, 14 * 60),
      { ...run("c", 100, 5 * 60), position: [100, 40] as LonLat },
    ];
    expect(clearRunChips(trains, project, label, null).sort()).toEqual(["a", "b", "c"]);
  });

  it("keeps at most one chip a section, the one with the most delay", () => {
    const trains = [run("a", 100, 8 * 60), run("b", 300, 14 * 60), run("c", 500, 16 * 60)];
    const sectionOf = (train: { id: string }) => (train.id === "c" ? 2 : 1);
    expect(clearRunChips(trains, project, label, null, { sectionOf })).toEqual(["c", "b"]);
  });

  it("never puts a chip over a station name", () => {
    const trains = [run("a", 100, 8 * 60), run("b", 300, 14 * 60)];
    const blocked = [{ x: 300, y: -24, width: 80, height: 24 }];
    expect(clearRunChips(trains, project, label, null, { blocked })).toEqual(["a"]);
  });

  it("gives no chip to a run without a label", () => {
    expect(clearRunChips([run("a", 0, 0)], project, () => "", null)).toEqual([]);
  });
});

describe("placeNamesOf", () => {
  it("gives the place a stop stands in: its name up to the station word, a bracket or a hyphen", () => {
    expect(
      placeNamesOf([
        "Magdeburg Hbf",
        "Hannover Hbf",
        "Frankfurt (Main) Hbf",
        "Berlin-Spandau",
        "Berlin Hbf",
        "Baden-Baden",
      ]),
    ).toEqual(["Magdeburg", "Hannover", "Frankfurt", "Berlin", "Baden"]);
  });

  it("takes two words where the first alone would name half the country", () => {
    expect(
      placeNamesOf(["Bad Hersfeld", "Neu Isenburg", "St. Georgen (Schwarzw)", "Ulm Hbf"]),
    ).toEqual(["Bad Hersfeld", "Neu Isenburg", "St. Georgen", "Ulm Hbf"]);
  });

  it("gives nothing for no stops and leaves out empty names", () => {
    expect(placeNamesOf([])).toEqual([]);
    expect(placeNamesOf(["", "  "])).toEqual([]);
  });
});

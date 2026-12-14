import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuestCamera, GuestLayers } from "../../map/train-map.ts";
import { bandsOf } from "../bands.ts";
import { lineCamera } from "../camera.ts";
import type { WorldClock } from "../clock.ts";
import { LINE_FIXTURE } from "../test-fixtures.ts";
import { trackOf } from "../track.ts";
import {
  bandRoomPx,
  LineLayers,
  lineWallPx,
  ringPx,
  runLabel,
  screenLength,
  WALL_PX,
  wallPxFor,
} from "./line-layers.ts";
import {
  GROUND_PAUSE_MS,
  guestCameraOf,
  LineMapController,
  type LineMapTarget,
  RISE_MS,
  wallMetres,
} from "./line-map-controller.ts";
import { type DrawnGround, LineRelief } from "./line-relief.ts";
import { type LineScene, lineScene, type PlacedTrain, placeNamesOf } from "./line-scene.ts";

const { detail, profile, trips } = LINE_FIXTURE;

function scene(): LineScene {
  const direction = detail.directions[0];
  const figures = profile.directions[0];
  if (!direction || !figures) throw new Error("the fixture has a direction");
  const built = lineScene(direction, bandsOf(figures, "shares"));
  if (!built) throw new Error("the fixture has a measured track");
  return built;
}

const TRAIN: PlacedTrain = {
  id: "9a50b337-963c-5c8c-8792-3b6e9669ead6",
  title: "RE1",
  trainNumber: "73794",
  direction: 0,
  distanceM: 1000,
  delayS: 420,
  tone: "major",
  position: [11.6, 52.1],
  z: 0,
};

function build(over: Partial<Parameters<LineLayers["build"]>[0]> = {}): GuestLayers {
  return new LineLayers().build({
    scene: scene(),
    trains: [TRAIN],
    named: scene()
      .stops.filter((stop) => stop.end)
      .map((stop) => ({ stop, shiftPx: 0 })),
    theme: "dark",
    hover: { section: null, run: null },
    wallM: 9000,
    metresPerPx: 150,
    onHover: () => undefined,
    onPickRun: () => undefined,
    ...over,
  });
}

function layerOf(layers: GuestLayers["under"], id: string) {
  const layer = layers.find((entry) => entry.id === id);
  if (!layer) throw new Error(`no layer ${id}`);
  return layer;
}

describe("LineLayers", () => {
  it("draws the bands under the trains and the runs over everything", () => {
    const layers = build();
    const under = layers.under.map((layer) => layer.id);
    const over = layers.over.map((layer) => layer.id);
    expect(under[0]).toBe("line-veil");
    expect(under).not.toContain("line-track");
    expect(under).toContain("line-foot");
    expect(under).toContain("line-gap");
    expect(under).toContain("line-stops");
    expect(over).toEqual(["line-run-casing", "line-runs", "line-stop-names", "line-run-text"]);
  });

  it("leaves out every layer that has nothing to draw", () => {
    const empty = build({ scene: { ...scene(), walls: [], gaps: [] }, trains: [] });
    const ids = [...empty.under, ...empty.over].map((layer) => layer.id);
    for (const id of ["line-wall", "line-ghost", "line-top", "line-gap", "line-runs"]) {
      expect(ids).not.toContain(id);
    }
    expect(ids).toContain("line-track");
  });

  it("draws one wall per section and no second, ghost wall over it", () => {
    const ids = [...build().under, ...build().over].map((layer) => layer.id);
    expect(ids).toContain("line-wall");
    expect(ids.some((id) => id.includes("ghost"))).toBe(false);
  });

  it("draws the track as a broad skeleton while the figures load, and as a thin line once a line has none", () => {
    const bare = { ...scene(), walls: [], gaps: [] };
    const width = (loading: boolean) => {
      const layers = build({ scene: bare, trains: [], loading });
      const track = [...layers.under, ...layers.over].find((layer) => layer.id === "line-track");
      if (!track) throw new Error("no track layer");
      return (track.props as unknown as { getWidth: number }).getWidth;
    };
    expect(width(true)).toBe(6);
    expect(width(false)).toBe(1.5);
  });

  it("draws every section as a ribbon in its tone on a casing, and walls only as a quiet accent without posts", () => {
    const layers = build();
    const ids = [...layers.under, ...layers.over].map((layer) => layer.id);
    expect(ids).not.toContain("line-posts");
    const foot = layers.under.find((layer) => layer.id === "line-foot");
    const casing = layers.under.find((layer) => layer.id === "line-casing");
    const top = layers.under.find((layer) => layer.id === "line-top");
    if (!foot || !casing || !top) throw new Error("layers missing");
    const width = (layer: typeof foot) =>
      (layer.props as unknown as { getWidth: number | ((d: unknown) => number) }).getWidth;
    const footWidth = width(foot);
    const ribbon = typeof footWidth === "function" ? footWidth({ index: -1 }) : footWidth;
    expect(ribbon).toBeGreaterThanOrEqual(5);
    expect(ribbon).toBeLessThanOrEqual(7);
    expect(width(casing)).toBe(ribbon + 2);
    const topWidth = width(top);
    expect(typeof topWidth === "function" ? topWidth({ index: -1 }) : topWidth).toBe(1.5);
  });

  it("fills a wall so its two faces together show 22 % in light and 28 % in dark", () => {
    const alpha = (theme: "light" | "dark") => {
      const wall = build({ theme }).under.find((layer) => layer.id === "line-wall");
      if (!wall) throw new Error("no wall");
      const fill = (wall.props as unknown as { getFillColor: (d: unknown) => number[] })
        .getFillColor;
      return fill(scene().walls[0])[3] ?? 0;
    };
    const seen = (face: number) => 1 - (1 - face / 255) ** 3;
    expect(seen(alpha("light"))).toBeCloseTo(0.22, 2);
    expect(seen(alpha("dark"))).toBeCloseTo(0.28, 2);
  });

  it("leaves out the walls of sections too short on screen", () => {
    const walls = scene().walls;
    const first = walls[0];
    if (!first) throw new Error("no wall");
    const layers = build({ shownWalls: new Set(walls.slice(1).map((wall) => wall.index)) });
    const wallLayer = layers.under.find((layer) => layer.id === "line-wall");
    if (!wallLayer) throw new Error("no wall layer");
    const data = (wallLayer.props as unknown as { data: { index: number }[] }).data;
    expect(data.map((wall) => wall.index)).not.toContain(first.index);
  });

  it("scales the walls by the metres of a full wall", () => {
    const wall = layerOf(build().under, "line-wall");
    expect((wall.props as unknown as { elevationScale: number }).elevationScale).toBe(9000);
  });

  it("hands deck the same data arrays for a scene from frame to frame, whatever the camera does", () => {
    const layers = new LineLayers();
    const input = {
      scene: scene(),
      trains: [TRAIN],
      named: [],
      theme: "dark" as const,
      hover: { section: null, run: null },
      wallM: 9000,
      metresPerPx: 150,
      onHover: () => undefined,
      onPickRun: () => undefined,
    };
    const first = layers.build(input);
    const second = layers.build({ ...input, wallM: 9100, hover: { section: 2, run: null } });
    const dataOf = (built: GuestLayers) =>
      new Map(
        [...built.under, ...built.over].map((layer) => [
          layer.id,
          (layer.props as unknown as { data: unknown }).data,
        ]),
      );
    const before = dataOf(first);
    const after = dataOf(second);
    for (const id of [
      "line-veil",
      "line-casing",
      "line-ghost",
      "line-wall",
      "line-gap",
      "line-foot",
      "line-top",
      "line-stops",
      "line-runs",
      "line-run-text",
    ]) {
      if (!before.has(id)) continue;
      expect(after.get(id), id).toBe(before.get(id));
    }
    expect(before.has("line-wall")).toBe(true);
    const other = dataOf(layers.build({ ...input, scene: scene() }));
    expect(other.get("line-wall")).not.toBe(before.get("line-wall"));
  });

  it("draws a line on the relief over the ground and raises its tops without scaling the relief", () => {
    const lifted = new LineRelief().of(scene(), () => 300, 150, 0);
    const layers = build({ scene: lifted });
    const top = layerOf(layers.under, "line-top").props as unknown as {
      parameters: { depthCompare?: string };
      extensions: unknown[];
      modelMatrix: unknown;
      wallM: number;
    };
    expect(top.parameters.depthCompare).toBe("always");
    expect(top.extensions).toHaveLength(1);
    expect(top.modelMatrix ?? null).toBeNull();
    expect(top.wallM).toBe(9000);
    const flatTop = layerOf(build().under, "line-top").props as unknown as {
      parameters: { depthCompare?: string };
      extensions: unknown[];
    };
    expect(flatTop.parameters.depthCompare).toBeUndefined();
    expect(flatTop.extensions).toHaveLength(0);
  });

  it("moves the name of a stop sideways by the shift it was given", () => {
    const stop = scene().stops[0];
    if (!stop) throw new Error("the fixture has stops");
    const names = layerOf(build({ named: [{ stop, shiftPx: 40 }] }).over, "line-stop-names");
    const { getPixelOffset } = names.props as unknown as {
      getPixelOffset: (named: { shiftPx: number }) => number[];
    };
    expect(getPixelOffset({ shiftPx: 40 })).toEqual([40, 20]);
  });

  it("takes a click on a run itself and passes the run on", () => {
    const picked: string[] = [];
    const runs = layerOf(build({ onPickRun: (id) => picked.push(id) }).over, "line-runs");
    const { onClick, onHover } = runs.props as unknown as {
      onClick: (info: { object?: PlacedTrain }) => boolean;
      onHover: (info: { object?: PlacedTrain }) => boolean;
    };
    expect(onClick({ object: TRAIN })).toBe(true);
    expect(picked).toEqual([TRAIN.id]);
    expect(onHover({ object: TRAIN })).toBe(false);
  });
});

describe("ringPx", () => {
  it("draws smaller rings where many runs share the track", () => {
    expect(ringPx(6)).toBe(9.5);
    expect(ringPx(15)).toBe(7.5);
    expect(ringPx(36)).toBe(6);
  });
});

describe("runLabel", () => {
  it("shows the delay of a late run, nothing for one on time, the name while pointed at", () => {
    expect(runLabel(TRAIN, false)).toBe("+7");
    expect(runLabel({ ...TRAIN, delayS: 60, tone: "ok" }, false)).toBe("");
    expect(runLabel({ ...TRAIN, delayS: null, tone: null }, false)).toBe("");
    expect(runLabel(TRAIN, true)).toBe("RE1 +7");
    expect(runLabel({ ...TRAIN, delayS: null, tone: null }, true)).toBe("RE1");
  });
});

describe("lineWallPx", () => {
  it("stands a full wall at about 15 % of the line's length on screen, never under 24 px nor over the cap", () => {
    expect(lineWallPx(200, 120)).toBe(30);
    expect(lineWallPx(40, 120)).toBe(10);
    expect(lineWallPx(2000, 120)).toBe(48);
    expect(lineWallPx(2000, 30)).toBe(30);
  });

  it("measures a line on screen along its stops, so a line that bends is not cut short", () => {
    const at = (position: readonly [number, number]) => ({ x: position[0], y: position[1] });
    const stops = [
      [0, 0],
      [30, 40],
      [30, 0],
    ] as const;
    expect(screenLength(stops, at)).toBe(90);
    expect(screenLength([], at)).toBe(0);
  });
});

describe("wallMetres", () => {
  it("keeps a full wall as tall on screen at every zoom", () => {
    const near = wallMetres(10, 50, 62);
    const far = wallMetres(8, 50, 62);
    expect(far / near).toBeCloseTo(4, 6);
    const metresPerPx = (40_075_016.686 * Math.cos((50 * Math.PI) / 180)) / (512 * 2 ** 10);
    expect((near * Math.sin((62 * Math.PI) / 180)) / metresPerPx).toBeCloseTo(WALL_PX, 0);
  });

  it("grows the walls with a tall screen, up to 1.6 times", () => {
    expect(wallPxFor(700)).toBe(WALL_PX);
    expect(wallPxFor(900)).toBe(WALL_PX);
    expect(wallPxFor(1194)).toBe(Math.round(WALL_PX * (1194 / 900)));
    expect(wallPxFor(2160)).toBe(Math.round(WALL_PX * 1.6));
    expect(bandRoomPx(900)).toBe(48 + 36);
    expect(wallMetres(8, 50, 62, 240) / wallMetres(8, 50, 62)).toBeCloseTo(240 / WALL_PX, 9);
  });

  it("does not let the walls vanish in a flat view", () => {
    expect(Number.isFinite(wallMetres(8, 50, 0))).toBe(true);
    expect(wallMetres(8, 50, 0)).toBeGreaterThan(wallMetres(8, 50, 62));
  });
});

describe("guestCameraOf", () => {
  it("hands over the centre the line camera placed, with no offset of its own", () => {
    const camera = lineCamera({
      coordinates: detail.directions[0]?.geometry.coordinates ?? [],
      viewport: { width: 1440, height: 900 },
      padding: { top: 24, right: 68, bottom: 104, left: 424 },
      bandPx: 156,
    });
    const guest = guestCameraOf(camera);
    expect(guest.offset).toEqual([0, 0]);
    expect(guest.center).toEqual(camera.center);
    expect(guest.pitch).toBe(camera.pitch);
  });
});

describe("LineMapController", () => {
  let frames: (() => void)[];
  let layers: (GuestLayers | null)[];
  let flights: (GuestCamera | null)[];
  let fits: unknown[][];
  let moves: (() => void)[];
  let target: LineMapTarget;
  let quiet: (readonly string[])[];
  let wall: number;
  let reduced: boolean;
  let ground: DrawnGround | null;
  let groundChanged: (() => void) | undefined;
  const clock: WorldClock = { observe: () => undefined, read: () => LINE_FIXTURE.nowMs };

  beforeEach(() => {
    vi.useFakeTimers();
    wall = 10_000;
    reduced = false;
    ground = null;
    frames = [];
    layers = [];
    flights = [];
    fits = [];
    moves = [];
    quiet = [];
    target = {
      maplibre: {
        getZoom: () => 8,
        getPitch: () => 62,
        getCenter: () => ({ lat: 52 }),
        project: ([lon, lat]) => ({ x: lon * 1000, y: lat * 1000 }),
        on: (_type, listener) => moves.push(listener),
        off: (_type, listener) => {
          moves = moves.filter((entry) => entry !== listener);
        },
      },
      setGuestLayers: (_key, next) => layers.push(next),
      drawnGround: () => ground,
      onGroundChange: (listener) => {
        groundChanged = listener;
        return () => {
          groundChanged = undefined;
        };
      },
      flyGuestCamera: (camera) => flights.push(camera),
      fitGuestBounds: (...fit) => fits.push(fit),
      quietPlaces: (names) => quiet.push(names),
    };
  });
  afterEach(() => vi.useRealTimers());

  /** A full wall for the example as the controller sizes it: by the line's length on the test projection. */
  function fullWall(): number {
    const project = ([lon, lat]: readonly [number, number]) => ({ x: lon * 1000, y: lat * 1000 });
    const length = screenLength(
      scene().stops.map((stop) => stop.position),
      project,
    );
    return wallMetres(8, 52, 62, lineWallPx(length, WALL_PX));
  }

  function controller(): LineMapController {
    return new LineMapController(target, {
      clock,
      onHover: () => undefined,
      onPickRun: () => undefined,
      frame: (callback) => frames.push(callback),
      cancelFrame: () => undefined,
      now: () => wall,
      reducedMotion: () => reduced,
    });
  }

  function wallScale(): number {
    const layer = layers.at(-1)?.under.find((entry) => entry.id === "line-wall");
    return (
      (layer?.props as unknown as { elevationScale: number } | undefined)?.elevationScale ?? -1
    );
  }

  function flush(): void {
    for (const frame of frames.splice(0)) frame();
  }

  it("asks the base map to leave out the names of the places the line stops in, once, and gives them back", () => {
    reduced = true;
    const map = controller();
    map.set({ scene: scene() });
    flush();
    for (const move of moves) move();
    flush();
    expect(quiet).toHaveLength(1);
    expect(quiet[0]?.length).toBeGreaterThan(1);
    expect(quiet[0]).toEqual(placeNamesOf(scene().stops.map((stop) => stop.name)));
    map.dispose();
    expect(quiet.at(-1)).toEqual([]);
  });

  it("draws once per frame however often its state changes", () => {
    reduced = true;
    const map = controller();
    map.set({ scene: scene() });
    map.set({ theme: "light" });
    expect(frames).toHaveLength(1);
    flush();
    expect(layers).toHaveLength(1);
    expect(layers[0]?.under.length).toBeGreaterThan(3);
  });

  it("draws the same runs and names while only the camera moves within a second", () => {
    reduced = true;
    const map = controller();
    const track = trackOf(detail.directions[0]?.geometry.coordinates ?? []);
    if (!track) throw new Error("the example has a track");
    map.set({ scene: scene(), axis: { track, lengthM: trips.axis.at(-1)?.distanceM ?? 0 }, trips });
    flush();
    for (const move of moves) move();
    flush();
    const dataOf = (index: number, id: string) =>
      (
        layers[index]?.over.find((entry) => entry.id === id)?.props as unknown as
          | { data: unknown }
          | undefined
      )?.data;
    expect(layers).toHaveLength(2);
    expect(dataOf(0, "line-runs")).toBeDefined();
    expect(dataOf(1, "line-runs")).toBe(dataOf(0, "line-runs"));
    expect(dataOf(1, "line-stop-names")).toBe(dataOf(0, "line-stop-names"));
  });

  it("frames a line without a measured track flat, as the line's own view", () => {
    const map = controller();
    const fit = {
      padding: { top: 24, bottom: 132, left: 468, right: 112 },
      maxZoom: 13.5,
      durationMs: 900,
    };
    map.fit(
      [
        [8.6, 50.1],
        [9.9, 53.6],
      ],
      fit,
    );
    expect(fits).toEqual([
      [
        [
          [8.6, 50.1],
          [9.9, 53.6],
        ],
        fit,
        "line",
      ],
    ]);
    expect(flights).toEqual([]);
  });

  it("clears what was pointed at when the line view ends", () => {
    const hovers: unknown[] = [];
    const map = new LineMapController(target, {
      clock,
      onHover: (hover) => hovers.push(hover),
      onPickRun: () => undefined,
      frame: (callback) => frames.push(callback),
      cancelFrame: () => undefined,
      now: () => wall,
    });
    map.dispose();
    expect(hovers).toEqual([{ section: null, run: null }]);
  });

  it("places the runs under way on the track of the axis", () => {
    const map = controller();
    const track = trackOf(detail.directions[0]?.geometry.coordinates ?? []);
    if (!track) throw new Error("the example has a track");
    map.set({ scene: scene(), trips, axis: { track, lengthM: trips.axis.at(-1)?.distanceM ?? 0 } });
    expect(map.trains().length).toBeGreaterThan(0);
    map.set({ axis: null });
    expect(map.trains()).toEqual([]);
  });

  it("lets the walls rise from the ground when the bands change, frame after frame", () => {
    const map = controller();
    const full = fullWall();
    map.set({ scene: scene() });
    flush();
    expect(wallScale()).toBe(0);
    expect(frames).toHaveLength(1);
    wall += RISE_MS / 2;
    flush();
    expect(wallScale()).toBeGreaterThan(full / 2);
    expect(wallScale()).toBeLessThan(full);
    wall += RISE_MS;
    flush();
    expect(wallScale()).toBeCloseTo(full, 6);
    expect(frames).toHaveLength(0);
    map.set({ hover: { section: 1, run: null } });
    flush();
    expect(wallScale()).toBeCloseTo(full, 6);
    map.dispose();
  });

  it("stands the walls at once for a reader who asked for less motion", () => {
    reduced = true;
    const map = controller();
    map.set({ scene: scene() });
    flush();
    expect(wallScale()).toBeCloseTo(fullWall(), 6);
    map.dispose();
  });

  it("redraws when the camera moves and once a second", () => {
    reduced = true;
    const map = controller();
    map.set({ scene: scene() });
    flush();
    moves[0]?.();
    flush();
    vi.advanceTimersByTime(1000);
    flush();
    expect(layers).toHaveLength(3);
    map.dispose();
  });

  it("takes its layers off the map and lays the camera flat again when it ends", () => {
    reduced = true;
    const map = controller();
    map.set({ scene: scene() });
    flush();
    map.dispose();
    expect(layers.at(-1)).toBeNull();
    expect(flights.at(-1)).toBeNull();
    expect(moves).toHaveLength(0);
    vi.advanceTimersByTime(5000);
    expect(frames).toHaveLength(0);
  });

  it("stands the line on the relief once its heights arrive, and flat again without it", () => {
    reduced = true;
    const map = controller();
    const footZ = () => {
      const foot = layers.at(-1)?.under.find((entry) => entry.id === "line-foot");
      const props = foot?.props as unknown as { data: { foot: number[][] }[] } | undefined;
      return props?.data[0]?.foot[0]?.[2];
    };
    ground = () => undefined;
    map.set({ scene: scene() });
    flush();
    expect(footZ()).toBe(0);
    ground = () => 450;
    groundChanged?.();
    groundChanged?.();
    expect(frames).toHaveLength(0);
    vi.advanceTimersByTime(GROUND_PAUSE_MS);
    expect(frames).toHaveLength(1);
    flush();
    expect(footZ()).toBe(450);
    ground = null;
    map.set({ theme: "light" });
    flush();
    expect(footZ()).toBe(0);
    map.dispose();
    expect(groundChanged).toBeUndefined();
  });

  it("clears the map when the line has no measured track", () => {
    const map = controller();
    map.set({ scene: null });
    flush();
    expect(layers).toEqual([null]);
  });
});

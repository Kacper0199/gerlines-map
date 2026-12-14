import { describe, expect, it } from "vitest";
import {
  headOfPath,
  ownTrackLayers,
  pointAhead,
  pointBehind,
  selectedTrainLength,
  tailOfPath,
} from "./selection-ground.ts";

const LAT = 51;
const METRES_PER_DEG_LON = 111_195 * Math.cos((LAT * Math.PI) / 180);
const east = (metres: number) => 10 + metres / METRES_PER_DEG_LON;

function fleet(cars: readonly { metresBehind: number; selected: boolean }[]) {
  return {
    count: cars.length,
    positions: Float64Array.from(cars.flatMap((car) => [east(-car.metresBehind), LAT, 0])),
    selected: Float32Array.from(cars.map((car) => (car.selected ? 1 : 0))),
  };
}

describe("selectedTrainLength", () => {
  it("reaches from the head to behind the last bogie of the selected train", () => {
    const cars = [13, 39, 65, 91].map((metresBehind) => ({ metresBehind, selected: true }));
    const other = { metresBehind: 400, selected: false };
    expect(selectedTrainLength(fleet([...cars, other]), { lon: east(0), lat: LAT })).toBeCloseTo(
      91 + 4,
      0,
    );
  });

  it("is nothing without cars of the selected train", () => {
    const head = { lon: east(0), lat: LAT };
    expect(selectedTrainLength(undefined, head)).toBe(0);
    expect(selectedTrainLength(fleet([{ metresBehind: 30, selected: false }]), head)).toBe(0);
  });
});

describe("pointBehind", () => {
  const route = Float32Array.from([
    east(-300),
    LAT,
    east(-200),
    LAT,
    east(-50),
    LAT,
    east(200),
    LAT,
  ]);
  const behind = (metres: number) =>
    (east(0) - pointBehind(route, 2.2, east(0), LAT, metres).lon) * METRES_PER_DEG_LON;

  it("walks back along the track from the head, across vertices", () => {
    expect(behind(30)).toBeCloseTo(30, 0);
    expect(behind(120)).toBeCloseTo(120, 0);
    expect(behind(0)).toBeCloseTo(0, 3);
  });

  it("stops at the start of the route", () => {
    expect(behind(5000)).toBeCloseTo(300, 0);
  });

  it("moves no further than the head moves: no step when the head passes a vertex", () => {
    let previous = pointBehind(route, 1.99, east(-51), LAT, 80).lon;
    for (let metres = -50; metres <= 60; metres += 1) {
      const vertex = metres < -50 ? 1.99 : 2 + (metres + 50) / 250;
      const now = pointBehind(route, vertex, east(metres), LAT, 80).lon;
      expect(Math.abs((now - previous) * METRES_PER_DEG_LON)).toBeLessThan(1.6);
      previous = now;
    }
  });
});

describe("headOfPath", () => {
  const ahead = Float32Array.from([
    east(0),
    LAT,
    9,
    east(50),
    LAT,
    7,
    east(200),
    LAT,
    5,
    east(300),
    LAT,
    5,
  ]);

  it("keeps the start of the path ahead of the train, ending part of the way along a segment", () => {
    const head = headOfPath(ahead, 120);
    expect(head.length).toBe(9);
    expect([...head.subarray(0, 6)]).toEqual([...ahead.subarray(0, 6)]);
    expect(((head[6] as number) - east(0)) * METRES_PER_DEG_LON).toBeCloseTo(120, -1);
    expect(head[8]).toBeGreaterThanOrEqual(5);
    expect(head[8]).toBeLessThanOrEqual(7);
  });

  it("gives the whole path when it is shorter, and nothing for no length or no segment", () => {
    expect([...headOfPath(ahead, 5000)]).toEqual([...ahead]);
    expect(headOfPath(ahead, 0).length).toBe(0);
    expect(headOfPath(ahead.subarray(0, 3), 100).length).toBe(0);
  });
});

describe("pointAhead", () => {
  const bent = Float32Array.from([east(0), LAT, 5, east(100), LAT, 5, east(100), LAT + 0.01, 5]);

  it("walks the track ahead of the head, round a bend", () => {
    const on = pointAhead(bent, 40, { lon: east(0), lat: LAT, bearing: 90 });
    expect(on.lon).toBeCloseTo(east(40), 6);
    expect(on.lat).toBeCloseTo(LAT, 6);
    const round = pointAhead(bent, 150, { lon: east(0), lat: LAT, bearing: 90 });
    expect(round.lon).toBeCloseTo(east(100), 6);
    expect((round.lat - LAT) * 111_195).toBeCloseTo(50, 0);
  });

  it("goes straight on along the train's bearing where no route is known or it ends", () => {
    const head = { lon: east(0), lat: LAT, bearing: 90 };
    const straight = pointAhead(undefined, 30, head);
    expect(straight.lon).toBeCloseTo(east(30), 6);
    expect(straight.lat).toBeCloseTo(LAT, 6);
    const north = pointAhead(new Float32Array(0), 30, { ...head, bearing: 0 });
    expect(north.lon).toBeCloseTo(east(0), 6);
    expect((north.lat - LAT) * 111_195).toBeCloseTo(30, 1);
  });

  it("is the head itself for no distance", () => {
    expect(pointAhead(bent, 0, { lon: east(0), lat: LAT, bearing: 90 })).toEqual({
      lon: east(0),
      lat: LAT,
    });
  });
});

describe("the ground under a followed train", () => {
  it("has no mark in the selection colour: the module draws only the train's own track", async () => {
    const module = await import("./selection-ground.ts");
    expect(Object.keys(module)).not.toContain("selectionGroundLayers");
  });
});

describe("ownTrackLayers", () => {
  const path = Float32Array.from([east(0), LAT, 0, east(200), LAT, 0]);
  const props = (layer: unknown) => (layer as { props: Record<string, unknown> }).props;

  it("draws a bed of 2.4 m and two rails 1.435 m apart under the train, in metres on the ground", () => {
    const layers = ownTrackLayers([path], { rail: "#A7A39B", bed: "#3A3C41" }, 1, false);
    expect(layers.map((layer) => layer.id)).toEqual([
      "own-track-bed",
      "own-track-rails",
      "own-track-gauge",
    ]);
    const [bed, rails, gauge] = layers.map(props);
    expect(bed?.widthUnits).toBe("meters");
    expect(bed?.getWidth).toBe(2.4);
    expect(bed?.getColor).toEqual([58, 60, 65, 255]);
    expect(rails?.getColor).toEqual([167, 163, 155, 255]);
    expect((rails?.getWidth as number) - (gauge?.getWidth as number)).toBeCloseTo(0.4, 6);
    expect(((rails?.getWidth as number) + (gauge?.getWidth as number)) / 2).toBeCloseTo(1.435, 6);
    expect(gauge?.getColor).toEqual(bed?.getColor);
    expect(rails?.widthMinPixels).toBe(0);
  });

  it("draws nothing without a path of two points, and fades with the cars", () => {
    expect(ownTrackLayers([], { rail: "#A7A39B", bed: "#3A3C41" }, 1, false)).toEqual([]);
    expect(
      ownTrackLayers([new Float32Array(3)], { rail: "#A7A39B", bed: "#3A3C41" }, 1, false),
    ).toEqual([]);
    const faded = ownTrackLayers([path], { rail: "#A7A39B", bed: "#3A3C41" }, 0.25, false);
    expect(props(faded[0]).opacity).toBe(0.25);
  });
});

describe("tailOfPath", () => {
  const passed = Float32Array.from([
    east(-300),
    LAT,
    5,
    east(-200),
    LAT,
    5,
    east(-50),
    LAT,
    7,
    east(0),
    LAT,
    9,
  ]);

  it("keeps the end of the path the train covers, starting part of the way along a segment", () => {
    const tail = tailOfPath(passed, 120);
    expect(tail.length).toBe(9);
    expect((east(0) - (tail[0] as number)) * METRES_PER_DEG_LON).toBeCloseTo(120, -1);
    expect(tail[2]).toBeGreaterThanOrEqual(5);
    expect(tail[2]).toBeLessThanOrEqual(7);
    expect([...tail.subarray(3)]).toEqual([...passed.subarray(6)]);
  });

  it("gives the whole path when the train is longer than what lies behind it", () => {
    expect([...tailOfPath(passed, 5000)]).toEqual([...passed]);
  });

  it("gives nothing for no length or a path without a segment", () => {
    expect(tailOfPath(passed, 0).length).toBe(0);
    expect(tailOfPath(passed.subarray(0, 3), 100).length).toBe(0);
  });
});

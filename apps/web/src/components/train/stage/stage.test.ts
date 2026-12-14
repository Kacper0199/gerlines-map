import { describe, expect, it } from "vitest";
import { parseCatalog } from "../../../cars/catalog.ts";
import { liveryManifest } from "../../../cars/test-catalog.ts";
import { stageView, wholeTurn } from "./stage-camera.ts";
import { isIdentified, STAGE_MODEL_OF, stageNote, stageTrain } from "./stage-model.ts";
import { GROUND_M, SOLID_STRIDE, trackGeometry } from "./stage-track.ts";

const catalog = parseCatalog(liveryManifest());
const ICE = {
  seriesId: "db-412" as string | null,
  category: "hsr" as const,
  typical: false,
  units: null,
  operatorId: "db-fernverkehr-ag",
  line: "11",
  day: "2026-11-13",
};

describe("isIdentified", () => {
  it("takes an observed series and a rule that leaves one, and no guess", () => {
    expect(isIdentified({ layer: "L0", confidence: 0.97 })).toBe(true);
    expect(isIdentified({ layer: "L2", confidence: 0.8 })).toBe(true);
    expect(isIdentified({ layer: "L2", confidence: 0.5 })).toBe(false);
    expect(isIdentified({ layer: "L3", confidence: 0.9 })).toBe(false);
    expect(isIdentified({ layer: "L4", confidence: 0.9 })).toBe(false);
    expect(isIdentified(null)).toBe(false);
  });
});

describe("stageTrain", () => {
  it("places the cars and their bogies behind the nose in the livery of the operator", () => {
    const train = stageTrain(catalog, {}, ICE);
    expect(train).toMatchObject({ shownCars: 2, cars: 2, lengthM: 40.5, liveryRow: 2 });
    expect(train?.parts.slice(0, 2)).toEqual([
      { mesh: "db-412-7/end", x: -10, reversed: false },
      { mesh: "db-412-7/end", x: -30.5, reversed: true },
    ]);
    expect(train?.parts.slice(2).map(({ x }) => x)).toEqual([-3, -17, -23.5, -37.5]);
  });

  it("cuts a long train behind the last car that fits, with the bogies of the cars it shows", () => {
    const train = stageTrain(catalog, {}, ICE, 30);
    expect(train).toMatchObject({ shownCars: 1, cars: 2, lengthM: 20.25 });
    expect(train?.parts).toHaveLength(3);
    expect(stageTrain(catalog, {}, ICE, 5)?.shownCars).toBe(1);
  });

  it("takes the body the table names for a series without a model as the series itself", () => {
    const unknown = { ...ICE, seriesId: "db-999", category: "sbahn" as const };
    const bodies = { "db-999": { relatedSeriesId: "db-423", relatedName: "DB Class 423" } };
    expect(stageTrain(catalog, bodies, unknown)).toMatchObject({ liveryRow: 0, typical: false });
    expect(stageTrain(catalog, bodies, unknown)?.parts[0]?.mesh).toBe("db-423/end");
  });

  it("draws the generic model of the category for a series the forge does not have, and says it is typical", () => {
    const unknown = { ...ICE, seriesId: "db-999", category: "sbahn" as const };
    const train = stageTrain(catalog, {}, unknown);
    expect(train).toMatchObject({ typical: true, generic: true, unmodelled: true, liveryRow: 1 });
    expect(train?.parts[0]?.mesh).toBe("generic-sbahn/end");
  });

  it("draws the generic model a category rule names, and the category's one without any series", () => {
    const named = stageTrain(catalog, {}, { ...ICE, seriesId: "generic-reg-emu", typical: true });
    expect(named).toMatchObject({ typical: true, generic: true, unmodelled: false });
    expect(named?.parts[0]?.mesh).toBe("generic-reg-emu/end");
    const none = stageTrain(
      catalog,
      {},
      { ...ICE, seriesId: null, category: "hsr", typical: true },
    );
    expect(none?.parts[0]?.mesh).toBe("generic-hsr/end");
  });

  it("keeps the series model of a guessed series but calls it typical", () => {
    const guessed = stageTrain(catalog, {}, { ...ICE, typical: true });
    expect(guessed).toMatchObject({ typical: true, generic: false, liveryRow: 2 });
    expect(guessed?.parts[0]?.mesh).toBe("db-412-7/end");
  });

  it("draws no train for a bus and nothing when the build lacks the generic model", () => {
    expect(
      stageTrain(catalog, {}, { ...ICE, seriesId: null, category: "bus", typical: true }),
    ).toBeNull();
    const ld = stageTrain(catalog, {}, { ...ICE, seriesId: null, category: "ld", typical: true });
    expect(ld).toBeNull();
  });

  it("says in the caption whether the model is this train's series, a typical series or a typical kind", () => {
    const card = {
      stageNote: "series",
      stageTypicalSeries: "usual",
      stageTypicalKind: "kind",
      stageTypicalUnmodelled: "no model yet",
    };
    const plain = { typical: false, generic: false, unmodelled: false };
    expect(stageNote(plain, card)).toBe("series");
    expect(stageNote({ ...plain, typical: true }, card)).toBe("usual");
    expect(stageNote({ ...plain, typical: true, generic: true }, card)).toBe("kind");
    const unmodelled = { typical: true, generic: true, unmodelled: true };
    expect(stageNote(unmodelled, card)).toBe("no model yet");
  });

  it("names a generic model for every category of a train", () => {
    expect(STAGE_MODEL_OF).toEqual({
      hsr: "generic-hsr",
      ld: "generic-ld",
      night: "generic-ld",
      rfast: "generic-reg-dd",
      reg: "generic-reg-emu",
      sbahn: "generic-sbahn",
      urban: "generic-sbahn",
      bus: null,
      other: "generic-reg-emu",
    });
  });
});

function project(clip: Float32Array, [x, y, z]: readonly [number, number, number]) {
  const row = (r: number) =>
    (clip[r] as number) * x +
    (clip[4 + r] as number) * y +
    (clip[8 + r] as number) * z +
    (clip[12 + r] as number);
  const w = row(3);
  return { x: row(0) / w, y: row(1) / w, z: row(2) / w, w };
}

describe("stageView", () => {
  it("holds the whole train in the picture at every angle and touches its margin at one corner", () => {
    for (let turn = 0; turn < 360; turn += 15) {
      const { clip } = stageView(turn, 56, 2);
      const corners = [-28, 28].flatMap((x) =>
        [-1.9, 1.9].flatMap((y) => [0, 4.6].map((z) => project(clip, [x, y, z]))),
      );
      const reach = Math.max(...corners.flatMap(({ x, y }) => [Math.abs(x), Math.abs(y)]));
      expect(reach).toBeLessThanOrEqual(1);
      expect(reach).toBeGreaterThan(0.85);
      for (const corner of corners) {
        expect(corner.w).toBeGreaterThan(0);
        expect(Math.abs(corner.z)).toBeLessThan(1);
      }
    }
  });

  it("puts the train upright and its nose on the left when seen from the side", () => {
    const { clip } = stageView(90, 56, 2);
    expect(project(clip, [0, 0, 4]).y).toBeGreaterThan(project(clip, [0, 0, 0]).y);
    expect(project(clip, [28, 0, 1]).x).toBeLessThan(0);
  });

  it("names an angle in whole degrees of one turn", () => {
    expect([wholeTurn(-15.2), wholeTurn(359.6), wholeTurn(725)]).toEqual([345, 0, 5]);
  });
});

describe("trackGeometry", () => {
  it("lies between the ground and the top of the rails", () => {
    const grey = [0.5, 0.5, 0.5] as const;
    const vertices = trackGeometry(5, { bed: grey, sleeper: grey, rail: grey });
    expect(vertices.length % (3 * SOLID_STRIDE)).toBe(0);
    const heights = Array.from(vertices).filter((_, index) => index % SOLID_STRIDE === 2);
    expect(Math.max(...heights)).toBe(0);
    expect(Math.min(...heights)).toBeCloseTo(GROUND_M, 5);
  });
});

import { describe, expect, it } from "vitest";
import { PACK_FLAG, SECTION, VERSION_MINOR } from "../src/constants.ts";
import { readContainer } from "../src/container.ts";
import {
  decodeShapePack,
  encodeShapePack,
  FrameDecodeError,
  openShapePack,
  peekHeader,
  type ShapePack,
  type ShapeRecord,
  shapePackToObject,
  shapePolyline,
} from "../src/index.ts";
import { rebuilt, sectionsOf, u32 } from "./craft.ts";
import { PACK, PACK_NUMBERED, PACK_SIMPLIFIED, PACK_STUBS } from "./fixtures.ts";

/** The section ids a 1.4 decoder knew. */
const KNOWN_1_4 = new Set<number>(
  Object.entries(SECTION)
    .filter(([name]) => name !== "packTolerance")
    .map(([, id]) => id),
);

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof FrameDecodeError) return error.code;
    throw error;
  }
  return undefined;
}

const plain = (pack: ShapePack): ShapePack => {
  const { coding: _, ...rest } = pack;
  return rest;
};

describe("simplified shapes (FORMAT.md 5.6, version 1.5)", () => {
  it("round-trips the mark and the limits in both vertex codings as version 1.5", () => {
    expect(VERSION_MINOR).toBe(5);
    for (const pack of [PACK_SIMPLIFIED, plain(PACK_SIMPLIFIED)]) {
      const bytes = encodeShapePack(pack);
      expect(peekHeader(bytes).versionMinor).toBe(5);
      const view = decodeShapePack(bytes);
      expect(shapePackToObject(view)).toEqual(pack);
      expect(Array.from(view.flags, (flags) => flags & PACK_FLAG.simplified)).toEqual([2, 0]);
      expect(shapePolyline(view, 0).simplified).toEqual({ distance: 5, height: 2 });
      expect(shapePolyline(view, 1).simplified).toBeUndefined();
    }
  });

  it("reads the mark shape by shape", () => {
    for (const pack of [PACK_SIMPLIFIED, plain(PACK_SIMPLIFIED)]) {
      const cursor = openShapePack(encodeShapePack(pack));
      expect(cursor.read().simplified).toEqual({ distance: 5, height: 2 });
      expect(cursor.read().simplified).toBeUndefined();
      cursor.finish();
    }
  });

  it("leaves a pack without simplified shapes byte for byte as it was", () => {
    const unmarked = {
      ...PACK_STUBS,
      shapes: PACK_STUBS.shapes.map((shape) => ({ ...shape, simplified: false })),
    };
    expect(encodeShapePack(unmarked)).toEqual(encodeShapePack(PACK_STUBS));
    expect(peekHeader(encodeShapePack({ ...PACK_STUBS, coding: "compact" })).versionMinor).toBe(4);
    expect(peekHeader(encodeShapePack(PACK_NUMBERED)).versionMinor).toBe(0);
    expect(decodeShapePack(encodeShapePack(PACK)).tolerance).toBeUndefined();
  });

  it("changes no other column, so a 1.4 decoder reads the same shapes", () => {
    const marked = encodeShapePack(PACK_SIMPLIFIED);
    const { tolerance: _, ...rest } = PACK_SIMPLIFIED;
    const exact = encodeShapePack({
      ...rest,
      shapes: rest.shapes.map((shape) => ({ ...shape, simplified: false })),
    });
    expect(() => readContainer(marked, "shapePack", KNOWN_1_4)).not.toThrow();
    const old = sectionsOf(marked);
    for (const [id, bytes] of sectionsOf(exact)) {
      if (id !== SECTION.packFlags) expect(old.get(id)).toEqual(bytes);
    }
    expect(old.get(SECTION.packTolerance)).toEqual(new Uint8Array(u32(500, 200).buffer));
  });

  it("refuses to write a mark without limits, limits without a mark and limits below 1 cm", () => {
    const { tolerance: _, ...unlimited } = PACK_SIMPLIFIED;
    expect(() => encodeShapePack(unlimited)).toThrow(RangeError);
    expect(() => encodeShapePack({ ...PACK_STUBS, tolerance: { distance: 5, height: 2 } })).toThrow(
      RangeError,
    );
    expect(() =>
      encodeShapePack({ ...PACK_SIMPLIFIED, tolerance: { distance: 0.001, height: 2 } }),
    ).toThrow(RangeError);
    expect(() =>
      encodeShapePack({ ...PACK_SIMPLIFIED, tolerance: { distance: 5, height: Number.NaN } }),
    ).toThrow(RangeError);
  });

  it("rejects a mark without limits, limits without a mark and limits that are not two values above 0", () => {
    const bytes = encodeShapePack(PACK_SIMPLIFIED);
    expect(codeOf(() => decodeShapePack(rebuilt(bytes, { [SECTION.packTolerance]: null })))).toBe(
      "corrupt",
    );
    expect(codeOf(() => openShapePack(rebuilt(bytes, { [SECTION.packTolerance]: null })))).toBe(
      "corrupt",
    );
    const exact = encodeShapePack({ ...PACK_STUBS, coding: "compact" });
    expect(
      codeOf(() => decodeShapePack(rebuilt(exact, { [SECTION.packTolerance]: u32(500, 200) }))),
    ).toBe("corrupt");
    for (const limits of [u32(500), u32(500, 200, 1), u32(0, 200), u32(500, 0)]) {
      expect(
        codeOf(() => decodeShapePack(rebuilt(bytes, { [SECTION.packTolerance]: limits }))),
      ).toBe("corrupt");
    }
  });

  it("keeps the mark of a shape without elevation", () => {
    const flat: ShapePack = {
      ...PACK_NUMBERED,
      shapes: PACK_NUMBERED.shapes.map(
        (shape): ShapeRecord => ({ ...shape, z: null, simplified: true }),
      ),
      tolerance: { distance: 12.5, height: 0.01 },
    };
    const view = decodeShapePack(encodeShapePack(flat));
    expect(Array.from(view.flags)).toEqual([2, 2]);
    expect(shapePolyline(view, 1)).toMatchObject({ simplified: { distance: 12.5, height: 0.01 } });
    expect(shapePolyline(view, 1).z).toBeUndefined();
    expect(shapePackToObject(view)).toEqual(flat);
  });
});

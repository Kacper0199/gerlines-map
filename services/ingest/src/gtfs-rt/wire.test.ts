import { describe, expect, it } from "vitest";
import { bytesField, intField, textField, varint } from "./encode.test-support.ts";
import {
  WIRE_FIXED32,
  WIRE_FIXED64,
  WIRE_LENGTH_DELIMITED,
  WIRE_VARINT,
  WireError,
  WireReader,
} from "./wire.ts";

const reader = (bytes: readonly number[]) => new WireReader(Uint8Array.from(bytes));

function budget(maxMessages: number, maxStringBytes = 1024) {
  return { messages: maxMessages, maxMessages, maxStringBytes };
}

describe("WireReader varints", () => {
  it("reads unsigned values across every byte length up to 2^53", () => {
    for (const value of [
      0,
      1,
      127,
      128,
      300,
      2 ** 28 - 1,
      2 ** 28,
      2 ** 32 - 1,
      2 ** 32,
      2 ** 35 + 7,
      2 ** 53 - 1,
    ]) {
      const wire = reader(varint(value));
      expect(wire.uint()).toBe(value);
      expect(wire.done).toBe(true);
    }
  });

  it("reads negative int64 values from their ten-byte two's complement", () => {
    for (const value of [-1, -2, -128, -(2 ** 31), -(2 ** 32), -(2 ** 32) - 1, -(2 ** 53) + 1]) {
      expect(reader(varint(value)).int64()).toBe(value);
    }
    expect(reader(varint(2 ** 40 + 3)).int64()).toBe(2 ** 40 + 3);
  });

  it("reads int32 values, negatives sign-extended to ten bytes", () => {
    for (const value of [0, 1, -1, 2 ** 31 - 1, -(2 ** 31), -300]) {
      const bytes = varint(value);
      if (value < 0) expect(bytes).toHaveLength(10);
      expect(reader(bytes).int32()).toBe(value);
    }
  });

  it("reads a bool as any non-zero varint", () => {
    expect(reader([0]).bool()).toBe(false);
    expect(reader([1]).bool()).toBe(true);
    expect(reader([0x80, 0x01]).bool()).toBe(true);
  });

  it("refuses a varint cut off before its last byte", () => {
    expect(() => reader([0x80]).uint()).toThrow(WireError);
    expect(() => reader([0xff, 0xff, 0xff]).int64()).toThrow(/past the end/);
    expect(() => reader([]).uint()).toThrow(WireError);
  });

  it("refuses a varint longer than ten bytes", () => {
    expect(() => reader([...Array(10).fill(0x80), 0x01]).uint()).toThrow(/longer than 10 bytes/);
  });

  it("stops at the reader's end, not at the end of the buffer", () => {
    const bytes = Uint8Array.from([0x96, 0x01, 0x05]);
    expect(() => new WireReader(bytes, 0, 1).uint()).toThrow(WireError);
    expect(new WireReader(bytes, 2).uint()).toBe(5);
  });
});

describe("WireReader fixed-width fields", () => {
  it("reads little-endian floats and doubles from a buffer that starts inside a larger one", () => {
    const backing = new Uint8Array(32);
    const view = new DataView(backing.buffer);
    view.setFloat32(5, 52.52, true);
    view.setFloat64(9, 13.405_012_345, true);
    const wire = new WireReader(backing.subarray(5, 17));
    expect(wire.float()).toBeCloseTo(52.52, 5);
    expect(wire.double()).toBe(13.405_012_345);
    expect(wire.done).toBe(true);
  });

  it("refuses a float or double that runs past the end", () => {
    expect(() => reader([0, 0, 0]).float()).toThrow(/fixed-width/);
    expect(() => reader([0, 0, 0, 0, 0, 0, 0]).double()).toThrow(/fixed-width/);
    const bytes = new Uint8Array(8);
    expect(() => new WireReader(bytes, 0, 4).double()).toThrow(/fixed-width/);
  });
});

describe("WireReader tags and skipping", () => {
  it("splits a tag into field number and wire type", () => {
    expect(reader(varint(1 * 8 + WIRE_LENGTH_DELIMITED)).tag()).toEqual({ field: 1, wireType: 2 });
    expect(reader(varint(536_870_911 * 8 + WIRE_FIXED32)).tag()).toEqual({
      field: 536_870_911,
      wireType: 5,
    });
  });

  it("skips each supported wire type to the next field", () => {
    const bytes = [
      ...varint(1 * 8 + WIRE_VARINT),
      ...varint(-1),
      ...varint(2 * 8 + WIRE_FIXED64),
      ...Array(8).fill(7),
      ...textField(3, "skipped"),
      ...varint(4 * 8 + WIRE_FIXED32),
      ...Array(4).fill(9),
      ...intField(5, 42),
    ];
    const wire = reader(bytes);
    for (let field = 1; field <= 4; field += 1) {
      const tag = wire.tag();
      expect(tag.field).toBe(field);
      wire.skip(tag.wireType);
    }
    expect(wire.tag()).toEqual({ field: 5, wireType: WIRE_VARINT });
    expect(wire.uint()).toBe(42);
    expect(wire.done).toBe(true);
  });

  it("refuses the group wire types and unknown ones", () => {
    for (const wireType of [3, 4, 6, 7]) {
      expect(() => reader([0, 0, 0, 0, 0, 0, 0, 0]).skip(wireType)).toThrow(
        /unsupported wire type/,
      );
    }
  });

  it("refuses to skip past the end", () => {
    expect(() => reader([1, 2, 3]).skip(WIRE_FIXED32)).toThrow(WireError);
    expect(() => reader([1, 2, 3, 4, 5, 6, 7]).skip(WIRE_FIXED64)).toThrow(WireError);
    expect(() => reader([5, 1, 2]).skip(WIRE_LENGTH_DELIMITED)).toThrow(/runs past the end/);
  });
});

describe("WireReader length-delimited fields", () => {
  it("reads text as UTF-8 and replaces broken sequences instead of throwing", () => {
    expect(reader([...varint(9), ...Buffer.from("Köln Hbf")]).text()).toBe("Köln Hbf");
    expect(reader([2, 0xc3, 0x28]).text()).toBe("�(");
    expect(reader([0]).text()).toBe("");
  });

  it("refuses a length that runs past the end of its own message", () => {
    const outer = reader([...bytesField(1, [...varint(3), 0x41, 0x42]), ...textField(2, "next")]);
    outer.tag();
    const inner = outer.message();
    expect(() => inner.text()).toThrow(/runs past the end/);
  });

  it("refuses a length too large for any buffer", () => {
    expect(() => reader([...varint(2 ** 50), 0x41]).text()).toThrow(/runs past the end/);
  });

  it("refuses a string longer than the budget allows", () => {
    const bytes = Uint8Array.from([...varint(5), ...Buffer.from("abcde")]);
    expect(new WireReader(bytes, 0, bytes.length, budget(10, 5)).text()).toBe("abcde");
    expect(() => new WireReader(bytes, 0, bytes.length, budget(10, 4)).text()).toThrow(
      /string longer than 4 bytes/,
    );
  });

  it("reads a nested message within its own bounds", () => {
    const bytes = Uint8Array.from([...bytesField(1, intField(2, 7)), ...intField(3, 9)]);
    const outer = new WireReader(bytes);
    expect(outer.tag()).toEqual({ field: 1, wireType: WIRE_LENGTH_DELIMITED });
    const inner = outer.message();
    expect(inner.tag()).toEqual({ field: 2, wireType: WIRE_VARINT });
    expect(inner.uint()).toBe(7);
    expect(inner.done).toBe(true);
    expect(outer.tag()).toEqual({ field: 3, wireType: WIRE_VARINT });
    expect(outer.uint()).toBe(9);
  });

  it("counts every nested message, at any depth, against one budget", () => {
    const nested = bytesField(1, bytesField(1, bytesField(1, [])));
    const shared = budget(3);
    const outer = new WireReader(Uint8Array.from(nested), 0, nested.length, shared);
    outer.tag();
    const one = outer.message();
    one.tag();
    const two = one.message();
    two.tag();
    two.message();
    expect(shared.messages).toBe(0);
    const again = new WireReader(Uint8Array.from(nested), 0, nested.length, budget(2));
    again.tag();
    const first = again.message();
    first.tag();
    const second = first.message();
    second.tag();
    expect(() => second.message()).toThrow(/more than 2 messages/);
  });

  it("does not count a skipped field or a string as a message", () => {
    const bytes = Uint8Array.from([...bytesField(1, [1, 2, 3]), ...textField(2, "x")]);
    const shared = budget(0);
    const wire = new WireReader(bytes, 0, bytes.length, shared);
    wire.skip(wire.tag().wireType);
    wire.tag();
    expect(wire.text()).toBe("x");
    expect(shared.messages).toBe(0);
  });
});

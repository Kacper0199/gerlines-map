import { inflateSync } from "node:zlib";

/** A screenshot as rows of red, green, blue and alpha bytes. */
export interface Picture {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export type Rgb = readonly [number, number, number];

const SIGNATURE_BYTES = 8;

function paeth(left: number, up: number, upLeft: number): number {
  const guess = left + up - upLeft;
  const byLeft = Math.abs(guess - left);
  const byUp = Math.abs(guess - up);
  const byUpLeft = Math.abs(guess - upLeft);
  if (byLeft <= byUp && byLeft <= byUpLeft) return left;
  return byUp <= byUpLeft ? up : upLeft;
}

function predicted(filter: number, left: number, up: number, upLeft: number): number {
  if (filter === 1) return left;
  if (filter === 2) return up;
  if (filter === 3) return (left + up) >> 1;
  return filter === 4 ? paeth(left, up, upLeft) : 0;
}

/** Undoes the row filters of a PNG in place; `stride` is the bytes of a row without its filter byte. */
function unfilter(raw: Uint8Array, stride: number, channels: number, height: number): Uint8Array {
  const out = new Uint8Array(stride * height);
  for (let row = 0; row < height; row++) {
    const filter = raw[row * (stride + 1)] as number;
    for (let at = 0; at < stride; at++) {
      const left = at >= channels ? (out[row * stride + at - channels] as number) : 0;
      const up = row > 0 ? (out[(row - 1) * stride + at] as number) : 0;
      const upLeft =
        row > 0 && at >= channels ? (out[(row - 1) * stride + at - channels] as number) : 0;
      const value =
        (raw[row * (stride + 1) + 1 + at] as number) + predicted(filter, left, up, upLeft);
      out[row * stride + at] = value & 0xff;
    }
  }
  return out;
}

interface Header {
  readonly width: number;
  readonly height: number;
  readonly channels: number;
}

function headerOf(body: Uint8Array): Header {
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const colourType = body[9] as number;
  if (body[8] !== 8 || (colourType !== 2 && colourType !== 6) || body[12] !== 0) {
    throw new Error("only 8 bit RGB or RGBA PNGs without interlace are read");
  }
  return {
    width: view.getUint32(0),
    height: view.getUint32(4),
    channels: colourType === 6 ? 4 : 3,
  };
}

function chunksOf(file: Uint8Array): { type: string; body: Uint8Array }[] {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const chunks: { type: string; body: Uint8Array }[] = [];
  for (let at = SIGNATURE_BYTES; at < file.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
    chunks.push({ type, body: file.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return chunks;
}

function joined(parts: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    whole.set(part, offset);
    offset += part.length;
  }
  return whole;
}

/** Decodes a PNG as Playwright writes it: eight bits a channel, RGB or RGBA, not interlaced. */
export function decodePng(file: Uint8Array): Picture {
  const chunks = chunksOf(file);
  const first = chunks.find((chunk) => chunk.type === "IHDR");
  if (!first) throw new Error("not a PNG: no header");
  const { width, height, channels } = headerOf(first.body);
  const packed = joined(chunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.body));
  const rows = unfilter(inflateSync(packed), width * channels, channels, height);
  if (channels === 4) return { width, height, data: rows };
  const data = new Uint8Array(4 * width * height).fill(255);
  for (let pixel = 0; pixel < width * height; pixel++) {
    data.set(rows.subarray(3 * pixel, 3 * pixel + 3), 4 * pixel);
  }
  return { width, height, data };
}

/** How far the pixel at a place is from a colour, as the sum over the three channels; far off outside the picture. */
export function colourDistance(picture: Picture, x: number, y: number, colour: Rgb): number {
  if (x < 0 || y < 0 || x >= picture.width || y >= picture.height) return 765;
  const at = 4 * (y * picture.width + x);
  return (
    Math.abs((picture.data[at] as number) - colour[0]) +
    Math.abs((picture.data[at + 1] as number) - colour[1]) +
    Math.abs((picture.data[at + 2] as number) - colour[2])
  );
}

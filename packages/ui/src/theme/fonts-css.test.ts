import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  CENTRED_METRICS,
  FONT_SOURCES,
  fontsCss,
  KEPT_SUBSETS,
  NUMERAL_FAMILY,
  NUMERAL_RANGE,
  parseFontsourceFaces,
} from "./fonts-css.ts";
import { themeCss } from "./theme-css.ts";

const KNOWN_TAGS = [
  "cmap",
  "head",
  "hhea",
  "hmtx",
  "maxp",
  "name",
  "OS/2",
  "post",
  "cvt ",
  "fpgm",
  "glyf",
  "loca",
];

function base128(bytes: Buffer, at: number): [number, number] {
  let value = 0;
  for (let index = 0; index < 5; index++) {
    const byte = bytes[at + index] ?? 0;
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return [value, at + index + 1];
  }
  throw new Error("bad UIntBase128");
}

/** The vertical metrics of a WOFF2 file, read from its hhea, OS/2 and head tables. */
function woff2Metrics(file: Buffer) {
  expect(file.toString("latin1", 0, 4)).toBe("wOF2");
  const count = file.readUInt16BE(12);
  const compressed = file.readUInt32BE(20);
  let at = 48;
  const tables: { tag: string; length: number }[] = [];
  for (let index = 0; index < count; index++) {
    const flags = file[at] ?? 0;
    at += 1;
    let tag = KNOWN_TAGS[flags & 0x3f] ?? "";
    if ((flags & 0x3f) === 63) {
      tag = file.toString("latin1", at, at + 4);
      at += 4;
    }
    const version = flags >> 6;
    const [original, next] = base128(file, at);
    at = next;
    const transformed = tag === "glyf" || tag === "loca" ? version === 0 : version !== 0;
    let length = original;
    if (transformed) {
      [length, at] = base128(file, at);
    }
    tables.push({ tag, length });
  }
  const data = brotliDecompressSync(file.subarray(at, at + compressed));
  const offsets = new Map<string, number>();
  let offset = 0;
  for (const table of tables) {
    offsets.set(table.tag, offset);
    offset += table.length;
  }
  const head = offsets.get("head") ?? 0;
  const hhea = offsets.get("hhea") ?? 0;
  const os2 = offsets.get("OS/2") ?? 0;
  return {
    unitsPerEm: data.readUInt16BE(head + 18),
    hheaAscent: data.readInt16BE(hhea + 4),
    hheaDescent: data.readInt16BE(hhea + 6),
    hheaLineGap: data.readInt16BE(hhea + 8),
    typoAscender: data.readInt16BE(os2 + 68),
    typoDescender: data.readInt16BE(os2 + 70),
    typoLineGap: data.readInt16BE(os2 + 72),
    useTypoMetrics: (data.readUInt16BE(os2 + 62) & 0x80) !== 0,
    capHeight: data.readInt16BE(os2 + 88),
  };
}

const generated = readFileSync(new URL("../styles/fonts.generated.css", import.meta.url), "utf8");

function readWeight(packageName: string, weight: number): string {
  return readFileSync(
    new URL(`../../node_modules/@fontsource/${packageName}/${weight}.css`, import.meta.url),
    "utf8",
  );
}

describe("fonts.generated.css", () => {
  it("is what the generator produces from the installed Fontsource packages", () => {
    expect(generated).toBe(fontsCss(readWeight));
  });

  it("declares Overpass 400, 600 and 800 and Overpass Mono 400 and 600 in two subsets each, plus the numerals", () => {
    const faces = generated.match(/@font-face/g)?.length;
    const expected = FONT_SOURCES.reduce(
      (sum, source) => sum + source.weights.length * KEPT_SUBSETS.length,
      0,
    );
    expect(faces).toBe(expected + 2);
    expect(expected).toBe(10);
  });

  it("gives every face a unicode range and swap display so the subsets do not shadow each other", () => {
    const blocks = generated.split("@font-face").slice(1);
    for (const block of blocks) {
      expect(block).toContain("unicode-range: U+");
      expect(block).toContain("font-display: swap;");
      expect(block).toContain(".woff2");
    }
  });

  it("loads every face from the centred files and leaves the CSS metric overrides out, which Safari ignores", () => {
    const blocks = generated.split("@font-face").slice(1);
    for (const block of blocks) {
      expect(block).toMatch(
        /src: url\("\.\.\/fonts\/overpass(-mono)?-latin(-ext)?-\d00-normal\.woff2"\)/,
      );
      expect(block).not.toContain("-override");
    }
  });

  it("writes the centred metrics into every font file it loads, for every engine", () => {
    const files = new Set(
      [...generated.matchAll(/url\("\.\.\/fonts\/([^"]+)"\)/g)].map((match) => match[1] ?? ""),
    );
    expect(files.size).toBe(10);
    for (const file of files) {
      const metrics = woff2Metrics(readFileSync(new URL(`../fonts/${file}`, import.meta.url)));
      const em = metrics.unitsPerEm;
      const ascent = Math.round(CENTRED_METRICS.ascent * em);
      const descent = -Math.round(CENTRED_METRICS.descent * em);
      expect(metrics, file).toMatchObject({
        hheaAscent: ascent,
        hheaDescent: descent,
        hheaLineGap: 0,
        typoAscender: ascent,
        typoDescender: descent,
        typoLineGap: 0,
        useTypoMetrics: true,
      });
      expect(metrics.capHeight / em, file).toBeCloseTo(0.7, 2);
    }
  });

  it("puts the centre of the caps on the centre of the line box", () => {
    const capCentre = 0.7 / 2;
    const boxCentre = (CENTRED_METRICS.ascent - CENTRED_METRICS.descent) / 2;
    expect(Math.abs(capCentre - boxCentre)).toBeLessThan(0.035);
  });

  it("covers the Polish diacritics through the latin ext range", () => {
    const faces = parseFontsourceFaces(readWeight("overpass", 400), "overpass");
    const latinExt = faces.find((face) => face.subset === "latin-ext");
    const covered = (codePoint: number) =>
      (latinExt?.unicodeRange ?? "").split(",").some((range) => {
        const [from, to] = range.replace("U+", "").split("-");
        const start = Number.parseInt(from ?? "", 16);
        const end = Number.parseInt(to ?? from ?? "", 16);
        return codePoint >= start && codePoint <= end;
      });
    for (const letter of ["ł", "ń", "ś", "ź", "ż", "ą", "ę", "ć"]) {
      expect(covered(letter.codePointAt(0) ?? 0), letter).toBe(true);
    }
  });

  it("sets only the characters of a number in mono, so units and words fall back to Overpass", () => {
    const blocks = generated
      .split("@font-face")
      .slice(1)
      .filter((block) => block.includes(`"${NUMERAL_FAMILY}"`));
    expect(blocks.map((block) => /font-weight: (\d+)/.exec(block)?.[1])).toEqual(["400", "600"]);
    for (const block of blocks) {
      expect(block).toContain("overpass-mono-latin-");
      expect(block).toContain(`unicode-range: ${NUMERAL_RANGE};`);
    }
    const covered = (character: string) => {
      const code = character.codePointAt(0) ?? 0;
      return NUMERAL_RANGE.split(",").some((range) => {
        const [from, to] = range.replace("U+", "").split("-");
        return (
          code >= Number.parseInt(from ?? "", 16) && code <= Number.parseInt(to ?? from ?? "", 16)
        );
      });
    };
    for (const character of "0123456789+−") expect(covered(character), character).toBe(true);
    for (const character of "hminkmsICE %.,:-/") expect(covered(character), character).toBe(false);
  });

  it("puts the numerals face first in the mono stack and falls back to Overpass, not a monospace font", () => {
    const stack = /--gl-font-mono: ([^;]+);/.exec(themeCss())?.[1] ?? "";
    expect(stack.startsWith(`"${NUMERAL_FAMILY}", "Overpass"`)).toBe(true);
    expect(stack).not.toContain("monospace");
  });
});

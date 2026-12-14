import type { PhosphorPick, PhosphorWeight } from "./phosphor-set.ts";

export type ReadGlyph = (glyph: string, weight: PhosphorWeight) => string;

const SVG_BODY = /^<svg[^>]*viewBox="0 0 256 256"[^>]*>(.*)<\/svg>\s*$/s;
const PATH = /<path d="([^"]+)"( opacity="0\.2")?\/>/g;

function pathsOf(svg: string, glyph: string): string {
  const body = SVG_BODY.exec(svg)?.[1] ?? "";
  const paths = [...body.matchAll(PATH)];
  if (paths.length === 0 || body.replace(PATH, "").trim() !== "") {
    throw new Error(`Phosphor glyph ${glyph} is not made of plain paths on the 256 grid`);
  }
  const joined = (shaded: boolean) =>
    paths
      .filter((path) => (path[2] !== undefined) === shaded)
      .map((path) => path[1])
      .join("");
  const shade = joined(true);
  const outline = JSON.stringify(joined(false));
  return shade === "" ? outline : `[${JSON.stringify(shade)}, ${outline}]`;
}

export function phosphorModule(
  set: Readonly<Record<string, PhosphorPick>>,
  read: ReadGlyph,
): string {
  const icons = Object.entries(set).map(([name, { glyph, weights }]) => {
    const drawn = weights.map((weight) => `  ${weight}: ${pathsOf(read(glyph, weight), glyph)},\n`);
    return `export const ${name}Icon = /* @__PURE__ */ createIcon("${name}Icon", {\n${drawn.join("")}});\n`;
  });
  return [
    "// Written by `pnpm --filter @gerlines/ui icons` from @phosphor-icons/core, MIT, Copyright (c) 2023 Phosphor Icons.",
    'import { createIcon } from "./create-icon.tsx";',
    "",
    icons.join("\n"),
  ].join("\n");
}

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OPAQUE_QUERY, themeCss } from "./theme-css.ts";
import {
  COLOR_TOKENS,
  categoryColor,
  colorValue,
  PHONE_MAX_WIDTH,
  ROUNDED_TOKENS,
  SPACING_TOKENS,
  TYPOGRAPHY_TOKENS,
} from "./tokens.ts";

const designMarkdown = readFileSync(new URL("../../../../DESIGN.md", import.meta.url), "utf8");
const indexCss = readFileSync(new URL("../styles/index.css", import.meta.url), "utf8");
const generatedCss = readFileSync(
  new URL("../styles/theme.generated.css", import.meta.url),
  "utf8",
);

type Section = "colors" | "typography" | "rounded" | "spacing" | "other";

interface FrontMatter {
  colors: Map<string, string>;
  typography: Map<string, Record<string, string>>;
  rounded: Map<string, number>;
  spacing: Map<string, number>;
}

function sectionOf(line: string): Section {
  const name = line.replace(":", "").trim();
  return name === "colors" || name === "typography" || name === "rounded" || name === "spacing"
    ? name
    : "other";
}

function parseInlineMap(body: string): Record<string, string> {
  return Object.fromEntries(
    body.split(",").map((pair) => {
      const [key, ...rest] = pair.split(":");
      return [(key ?? "").trim(), rest.join(":").trim()];
    }),
  );
}

function readEntry(section: Section, line: string): [string, string] | undefined {
  const patterns: Partial<Record<Section, RegExp>> = {
    colors: /^\s+([a-z0-9-]+):\s*"(#[0-9A-Fa-f]{6})"/,
    typography: /^\s+([a-z0-9-]+):\s*\{(.*)\}\s*$/,
    rounded: /^\s+([a-z0-9-]+):\s*(\d+)px/,
    spacing: /^\s+([a-z0-9-]+):\s*(\d+)px/,
  };
  const match = patterns[section]?.exec(line);
  return match?.[1] && match[2] ? [match[1], match[2]] : undefined;
}

function parseFrontMatter(markdown: string): FrontMatter {
  const block = /^---\n([\s\S]*?)\n---/.exec(markdown)?.[1] ?? "";
  const result: FrontMatter = {
    colors: new Map(),
    typography: new Map(),
    rounded: new Map(),
    spacing: new Map(),
  };
  let section: Section = "other";
  for (const line of block.split("\n")) {
    if (/^\S/.test(line)) {
      section = sectionOf(line);
      continue;
    }
    const entry = readEntry(section, line);
    if (!entry) {
      continue;
    }
    const [name, value] = entry;
    if (section === "colors") {
      result.colors.set(name, value.toUpperCase());
    } else if (section === "typography") {
      result.typography.set(name, parseInlineMap(value));
    } else if (section === "rounded" || section === "spacing") {
      result[section].set(name, Number(value));
    }
  }
  return result;
}

const design = parseFrontMatter(designMarkdown);

/**
 * Token values (D-070) that DESIGN.md does not hold yet. An entry goes once DESIGN.md holds its value, which this
 * test demands.
 */
const PENDING_IN_DESIGN: Readonly<Record<string, string>> = {};

describe("token parity with DESIGN.md", () => {
  it("lists only values DESIGN.md has not taken over yet", () => {
    for (const [name, value] of Object.entries(PENDING_IN_DESIGN)) {
      expect(design.colors.get(name)).not.toBe(value);
    }
  });

  it("reads every section of the front matter", () => {
    expect(design.colors.size).toBeGreaterThan(70);
    expect(design.typography.size).toBe(10);
    expect(design.rounded.size).toBe(5);
    expect(design.spacing.size).toBe(9);
  });

  it("holds every light colour and its dark counterpart", () => {
    const names = [...design.colors.keys()].filter((name) => !name.endsWith("-dark"));
    expect(Object.keys(COLOR_TOKENS).sort()).toEqual(names.sort());
    for (const name of names) {
      const token: { light: string; dark?: string } =
        COLOR_TOKENS[name as keyof typeof COLOR_TOKENS];
      expect(token.light.toUpperCase()).toBe(PENDING_IN_DESIGN[name] ?? design.colors.get(name));
      expect(token.dark?.toUpperCase()).toBe(
        PENDING_IN_DESIGN[`${name}-dark`] ?? design.colors.get(`${name}-dark`),
      );
    }
  });

  it("holds every typography token", () => {
    expect(Object.keys(TYPOGRAPHY_TOKENS).sort()).toEqual([...design.typography.keys()].sort());
    for (const [name, token] of Object.entries(TYPOGRAPHY_TOKENS)) {
      const source = design.typography.get(name);
      expect(source?.fontFamily).toBe(token.family);
      expect(Number.parseInt(source?.fontSize ?? "", 10)).toBe(token.size);
      expect(Number(source?.fontWeight)).toBe(token.weight);
      expect(Number(source?.lineHeight)).toBe(token.lineHeight);
      expect(source?.letterSpacing).toBe(
        "letterSpacing" in token ? token.letterSpacing : undefined,
      );
    }
  });

  it("holds the radius and spacing scales", () => {
    expect(Object.fromEntries(design.rounded)).toEqual(ROUNDED_TOKENS);
    expect(Object.fromEntries(design.spacing)).toEqual(SPACING_TOKENS);
  });
});

describe("theme.generated.css", () => {
  it("is what the generator produces from the tokens (run pnpm theme to refresh it)", () => {
    expect(generatedCss).toBe(themeCss());
  });

  it("makes dark the default and light an explicit theme", () => {
    expect(generatedCss).toContain(':root,\n:root[data-theme="dark"] {');
    expect(generatedCss).toContain(':root[data-theme="light"] {');
    expect(generatedCss).toContain("--gl-sheet-peek: 304px;");
    expect(generatedCss).toContain("--gl-surface: #111214;");
    expect(generatedCss).toContain("--gl-surface: #FFFFFF;");
  });

  it("draws every surface opaque until the root says glass is on", () => {
    expect(generatedCss).toContain(
      ":root {\n  --gl-panel-fill: var(--gl-panel-tint);\n  --gl-popover-fill: var(--gl-surface);\n  --gl-glass-fill: var(--gl-glass);",
    );
    expect(generatedCss).toContain("  --gl-backdrop: none;\n  --gl-float-edge: var(--gl-edge);");
    expect(generatedCss).toContain("  --gl-panel-bg: var(--gl-panel-tint);");
  });

  it("keeps the thumb of an off switch in the page's muted ink, which no glass surface darkens", () => {
    const switchSource = readFileSync(
      new URL("../components/ui/switch.tsx", import.meta.url),
      "utf8",
    );
    expect(generatedCss).toContain("  --gl-switch-off: var(--gl-ink-muted);\n}");
    expect(generatedCss.match(/--gl-switch-off:/g)).toHaveLength(1);
    expect(switchSource).toContain("bg-(--gl-switch-off)");
    expect(switchSource).not.toContain("bg-ink-muted");
  });

  it("turns the tiers translucent and the filter on per theme under data-glass", () => {
    expect(generatedCss).toContain(
      ':root[data-glass="on"],\n:root[data-theme="dark"][data-glass="on"] {\n  --gl-panel-fill: rgb(15 16 18 / 0.58);',
    );
    expect(generatedCss).toContain("  --gl-backdrop: blur(24px) saturate(1.8) brightness(0.6);");
    expect(generatedCss).toContain(
      ':root[data-theme="light"][data-glass="on"] {\n  --gl-panel-fill: rgb(255 255 255 / 0.78);',
    );
    expect(generatedCss).toContain(
      "  --gl-backdrop: blur(24px) saturate(1.8) contrast(0.8) brightness(1.15);",
    );
    expect(generatedCss).toContain("  --gl-on-glass-muted: var(--gl-ink-muted-glass);");
  });

  it("draws every tier opaque again on phones, under reduced transparency, under more contrast and without backdrop filters, after the glass rules", () => {
    const glassAt = generatedCss.indexOf(':root[data-theme="light"][data-glass="on"]');
    const mediaAt = generatedCss.indexOf(
      `@media ${OPAQUE_QUERY} {\n  :root,\n  :root[data-theme] {\n    --gl-panel-bg: var(--gl-surface);\n  }\n\n  :root[data-glass],`,
    );
    const supportsAt = generatedCss.indexOf(
      "@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {\n  :root[data-glass],",
    );
    expect(glassAt).toBeGreaterThan(0);
    expect(mediaAt).toBeGreaterThan(glassAt);
    expect(supportsAt).toBeGreaterThan(mediaAt);
    expect(generatedCss.slice(mediaAt, supportsAt)).toContain("    --gl-backdrop: none;");
    expect(OPAQUE_QUERY).toContain(`(max-width: ${PHONE_MAX_WIDTH}px)`);
  });

  it.each([
    "popup-surface",
    "float-surface",
    "panel-surface",
    "glass-strip",
    "glass-chrome",
    "glass-chrome-icon",
    "glass-track",
  ])(
    "draws %s with the backdrop variable, the WebKit prefix first so the build keeps the plain property",
    (utility) => {
      const start = indexCss.indexOf(`@utility ${utility} {`);
      const block = indexCss.slice(start, indexCss.indexOf("\n}", start));
      expect(start).toBeGreaterThanOrEqual(0);
      expect(block).toContain(
        "  -webkit-backdrop-filter: var(--gl-backdrop);\n  backdrop-filter: var(--gl-backdrop);",
      );
      expect(block).toMatch(/background-color: var\(--gl-[a-z-]+-fill\);/);
    },
  );

  it.each(["popup-surface", "float-surface", "panel-surface", "glass-strip"])(
    "gives muted text on %s the muted ink on glass while glass is on",
    (utility) => {
      expect(indexCss).toMatch(
        new RegExp(`@utility ${utility} \\{\\n  --gl-ink-muted: var\\(--gl-on-glass-muted\\);`),
      );
    },
  );

  it("keeps the system colours under forced colours", () => {
    expect(indexCss).toContain("@media (forced-colors: active)");
    expect(indexCss).toContain("background-color: Canvas;");
  });

  it.each(["glass-chrome", "glass-chrome-icon", "glass-track"])(
    "gives muted text on %s the muted ink on glass",
    (utility) => {
      const block = new RegExp(
        `@utility ${utility} \\{\\n  --gl-ink-muted: var\\(--gl-ink-muted-glass\\);`,
      );
      expect(indexCss).toMatch(block);
    },
  );

  it("lifts muted ink and the rules under more contrast", () => {
    expect(generatedCss).toContain("--gl-ink-muted: var(--gl-ink-muted-glass);");
    expect(generatedCss).toContain("--gl-hairline: var(--gl-hairline-strong);");
    expect(generatedCss).toContain("--gl-control-ring: var(--gl-hairline-strong);");
  });

  it("gives raised controls the control ring of the DESIGN.md polish rules in both themes", () => {
    expect(generatedCss).toContain("--gl-control-ring: rgba(255, 255, 255, 0.09);");
    expect(generatedCss).toContain("--gl-control-ring-hover: rgba(255, 255, 255, 0.16);");
    expect(generatedCss).toContain("--gl-control-ring: rgba(27, 26, 24, 0.12);");
    expect(generatedCss).toContain("--gl-control-ring-hover: rgba(27, 26, 24, 0.2);");
    expect(generatedCss).toContain("--color-control-ring: var(--gl-control-ring);");
    expect(generatedCss).toContain("--color-control-ring-hover: var(--gl-control-ring-hover);");
  });

  it("puts every transition utility on the design curve and the hover duration", () => {
    expect(generatedCss).toContain("--default-transition-timing-function: var(--gl-ease-out);");
    expect(generatedCss).toContain("--default-transition-duration: var(--gl-duration-hover);");
    expect(generatedCss).toContain("--gl-duration-hover: 150ms;");
    expect(generatedCss).toContain("--gl-duration-section: 200ms;");
  });
});

describe("colour helpers", () => {
  it("resolves a category colour per theme", () => {
    expect(categoryColor("dark", "sbahn")).toBe("#5FC08A");
    expect(categoryColor("light", "sbahn")).toBe("#17814C");
    expect(categoryColor("dark", "night")).toBe(categoryColor("dark", "hsr"));
  });

  it("falls back to the light value for a token without a dark counterpart", () => {
    expect(colorValue("secondary", "dark")).toBe(colorValue("secondary", "light"));
  });
});

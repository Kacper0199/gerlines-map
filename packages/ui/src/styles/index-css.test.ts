import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./index.css", import.meta.url), "utf8");

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let index = css.indexOf("{", start); index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    if (css[index] === "}") depth -= 1;
    if (depth === 0) return css.slice(start, index + 1);
  }
  return css.slice(start);
}

describe("index.css, the polish rules of 2026-12-07", () => {
  it("shows the pointer on every pressable that is not disabled", () => {
    const base = block("@layer base");
    expect(base).toContain('button:not(:disabled, [aria-disabled="true"])');
    expect(base).toContain('[role="button"]:not([aria-disabled="true"])');
    expect(base).toContain("summary");
    expect(base).toContain("cursor: pointer;");
  });

  it("presses with colours and scale on the design curve", () => {
    const press = block("@utility press-feedback");
    expect(press).not.toMatch(/\bease\b,/);
    expect(press).toContain("background-color var(--gl-duration-hover) var(--gl-ease-out)");
    expect(press).toContain("box-shadow var(--gl-duration-hover) var(--gl-ease-out)");
    expect(press).toContain("scale: 0.97;");
  });

  it("presses list rows by darkening them, never by scaling", () => {
    const row = block("@utility press-row");
    expect(row).toContain("background-color: var(--gl-raised-active);");
    expect(row).not.toContain("scale");
  });

  it("skips the fade of a popup Base UI marks as instant", () => {
    const fade = block("@utility popup-fade");
    expect(fade).toContain("&:is([data-instant], [data-warm])");
    expect(fade).toContain("transition-duration: 0ms;");
  });

  it("draws the control ring inset and lifts it on hover only where a pointer hovers", () => {
    const ring = block("@utility control-ring");
    expect(ring).toContain("box-shadow: inset 0 0 0 1px var(--gl-control-ring);");
    expect(ring).toContain("@media (hover: hover)");
    expect(ring).toContain("var(--gl-control-ring-hover)");
  });

  it("lifts a glass control on hover with an ink veil under its content, never by swapping its glass fill", () => {
    const veil = block("@utility glass-hover");
    expect(veil).toContain("z-index: -1;");
    expect(veil).toContain("isolation: isolate;");
    expect(veil).toContain("opacity: 0.08;");
  });

  it("opens sections with height and fade, and fades swapped content in", () => {
    const reveal = block("@utility section-reveal");
    expect(reveal).toContain("grid-template-rows var(--gl-duration-section) var(--gl-ease-out)");
    expect(reveal).toContain('&[data-open="false"]');
    expect(reveal).toContain("grid-template-rows: 0fr;");
    const enter = block("@utility content-enter");
    expect(enter).toContain("@starting-style");
    expect(enter).toContain("opacity: 0;");
  });
});

describe("the control-label utility", () => {
  const start = css.indexOf("@utility control-label {");
  const rule = css.slice(start, css.indexOf("\n}\n", start));

  it("trims the line box to the caps only where the browser can, so other engines keep the line box", () => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(rule).toContain("@supports (text-box: trim-both cap alphabetic)");
    expect(rule).toContain("text-box: trim-both cap alphabetic;");
  });

  it("puts half the trimmed leading back on each side, so the label keeps the height of its line", () => {
    expect(rule).toContain("padding-block: calc((1lh - 1cap) / 2);");
  });
});

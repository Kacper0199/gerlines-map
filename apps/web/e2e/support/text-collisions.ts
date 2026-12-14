import type { Page } from "@playwright/test";

/**
 * Where text that grew (a longer language, a sort mark, a wide figure) runs into something:
 * - overlap: the glyphs of two texts that are not nested in one another cover each other;
 * - spill: a text runs out of the side of the box that lays it out (into a neighbour or out of its cell);
 * - clipped: a box with hidden overflow cuts a text off, and the nearest clipping or interactive box does not carry
 *   exactly that text as its aria-label or title; text hidden from assistive technology is drawn on purpose (a
 *   split-flap digit is two clipped halves) and not counted;
 * - overflow: a flex row that does not wrap, or a scroller that is not one, is wider inside than outside
 *   (scrollWidth over clientWidth), so its content runs out of it or makes it scroll sideways.
 * Texts are compared only within one layer (a scroller, or a fixed or sticky box), so a sticky head over a scrolled list
 * or a popover over a panel is not a collision; a badge raised by a z-index is compared with the text under it. While it
 * measures, the detector draws every `content-visibility: auto` box, so an off-screen row is measured at its real size,
 * and text inside a scroller is measured where it is laid out, so a whole panel is audited in one pass.
 */
export interface TextCollision {
  readonly kind: "overlap" | "spill" | "clipped" | "overflow";
  readonly text: string;
  readonly other: string;
  /** The covered, spilled, cut or overflowing width in CSS pixels, rounded. */
  readonly px: number;
  /** The nearest named ancestors (data-slot, role or tag), outermost first. */
  readonly where: string;
}

export interface LanguageCollision extends TextCollision {
  readonly language: string;
}

export interface CollisionOptions {
  /** CSS selectors of the parts to audit; the whole page when empty. */
  readonly scope?: readonly string[];
  /** Pixels a text may cover or pass before it counts. */
  readonly tolerance?: number;
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface Piece {
  readonly element: Element;
  readonly text: string;
  readonly layer: Element;
  readonly lines: Box[];
}

interface Measure {
  style(element: Element): CSSStyleDeclaration;
  shown(element: Element | null): boolean;
  clip(element: Element): Box;
}

interface DetectArgs {
  readonly scope: readonly string[];
  readonly tolerance: number;
}

const UNBOUNDED: Box = { left: -1e9, right: 1e9, top: -1e9, bottom: 1e9 };
const DRAW_ALL = "*, *::before, *::after { content-visibility: visible !important; }";
const INTERACTIVE =
  "button, a[href], label, summary, [role=button], [role=link], [role=tab], [role=radio], [role=option], [role=menuitem]";

function intersect(a: Box, b: Box): Box {
  return {
    left: Math.max(a.left, b.left),
    right: Math.min(a.right, b.right),
    top: Math.max(a.top, b.top),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

function scrolls(css: CSSStyleDeclaration): boolean {
  return /(auto|scroll)/.test(css.overflowX) || /(auto|scroll)/.test(css.overflowY);
}

function hides(css: CSSStyleDeclaration): boolean {
  return /(hidden|clip)/.test(css.overflowX) || /(hidden|clip)/.test(css.overflowY);
}

function ownShown(css: CSSStyleDeclaration): boolean {
  return (
    css.display !== "none" &&
    css.visibility !== "hidden" &&
    css.visibility !== "collapse" &&
    Number(css.opacity) > 0.05 &&
    css.contentVisibility !== "hidden"
  );
}

function measure(): Measure {
  const styles = new Map<Element, CSSStyleDeclaration>();
  const shown = new Map<Element, boolean>();
  const clips = new Map<Element, Box>();
  const style = (element: Element): CSSStyleDeclaration => {
    const found = styles.get(element) ?? getComputedStyle(element);
    styles.set(element, found);
    return found;
  };
  const isShown = (element: Element | null): boolean => {
    if (element === null) return true;
    const known = shown.get(element);
    if (known !== undefined) return known;
    const result = ownShown(style(element)) && isShown(element.parentElement);
    shown.set(element, result);
    return result;
  };
  const clip = (element: Element): Box => {
    const known = clips.get(element);
    if (known !== undefined) return known;
    let box = UNBOUNDED;
    for (let at: Element | null = element; at !== null; at = at.parentElement) {
      const css = style(at);
      if (scrolls(css)) break;
      if (hides(css)) box = intersect(box, at.getBoundingClientRect());
    }
    clips.set(element, box);
    return box;
  };
  return { style, shown: isShown, clip };
}

function layerOf(m: Measure, element: Element): Element {
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    const css = m.style(at);
    if (css.position === "fixed" || css.position === "sticky" || scrolls(css)) return at;
  }
  return document.documentElement;
}

function blockOf(m: Measure, element: Element): Element {
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    const display = m.style(at).display;
    if (display !== "inline" && display !== "contents") return at;
  }
  return document.documentElement;
}

function nameOf(element: Element): string {
  return (
    element.getAttribute("data-slot") ??
    element.getAttribute("role") ??
    element.tagName.toLowerCase()
  );
}

function whereOf(element: Element): string {
  const names: string[] = [];
  for (let at: Element | null = element; at !== null && names.length < 3; at = at.parentElement) {
    if (at === element || at.hasAttribute("data-slot") || at.hasAttribute("role")) {
      names.unshift(nameOf(at));
    }
  }
  return names.join(" > ");
}

function plain(text: string | null): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

/** The nearest box that clips the text or that a reader acts on names exactly that text in its aria-label or title. */
function namedFully(m: Measure, element: Element, text: string): boolean {
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    if (!(hides(m.style(at)) || at.matches(INTERACTIVE))) continue;
    return (
      plain(at.getAttribute("aria-label")) === text || plain(at.getAttribute("title")) === text
    );
  }
  return false;
}

/** The glyph band of each line: the line box narrowed to most of the font size, so tight leading is not an overlap. */
function linesOf(m: Measure, node: Text, element: Element): Box[] {
  const size = Number.parseFloat(m.style(element).fontSize) || 12;
  const range = document.createRange();
  range.selectNodeContents(node);
  const rects =
    element instanceof SVGElement ? [element.getBoundingClientRect()] : [...range.getClientRects()];
  return rects
    .filter((rect) => rect.width > 0.5 && rect.height > 0.5)
    .map((rect) => {
      const middle = (rect.top + rect.bottom) / 2;
      const half = Math.min(rect.height, size * 0.8) / 2;
      return { left: rect.left, right: rect.right, top: middle - half, bottom: middle + half };
    });
}

/** Text nobody sees: not drawn, not page content, or inside a closed disclosure (laid out but not drawn). */
function unseen(m: Measure, element: Element): boolean {
  if (!m.shown(element) || element.closest("script, style, noscript, template, title")) return true;
  const details = element.closest("details");
  return details !== null && !details.open && element.closest("summary") === null;
}

function piecesOf(m: Measure, roots: readonly Element[]): Piece[] {
  const pieces: Piece[] = [];
  const seen = new Set<Node>();
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const element = node.parentElement;
      const text = plain(node.textContent);
      if (seen.has(node) || text === "" || element === null || unseen(m, element)) continue;
      seen.add(node);
      const lines = linesOf(m, node as Text, element);
      if (lines.length > 0) pieces.push({ element, text, layer: layerOf(m, element), lines });
    }
  }
  return pieces;
}

function visibleLines(m: Measure, piece: Piece): Box[] {
  return piece.lines
    .map((line) => intersect(line, m.clip(piece.element)))
    .filter((line) => line.right - line.left > 0.5 && line.bottom - line.top > 0.5);
}

function edgeCollision(m: Measure, piece: Piece, tolerance: number): TextCollision | null {
  const block = blockOf(m, piece.element);
  const box = block.getBoundingClientRect();
  const clip = m.clip(piece.element);
  let spill = 0;
  let cut = 0;
  for (const line of piece.lines) {
    spill = Math.max(spill, box.left - line.left, line.right - box.right);
    cut = Math.max(cut, clip.left - line.left, line.right - clip.right);
    cut = Math.max(cut, clip.top - line.top, line.bottom - clip.bottom);
  }
  const where = whereOf(piece.element);
  if (cut > tolerance && cut < 1e8) {
    const hidden = visibleLines(m, piece).every(
      (line) => line.right - line.left < 2 || line.bottom - line.top < 2,
    );
    const decorative = piece.element.closest("[aria-hidden=true]") !== null;
    if (hidden || decorative || namedFully(m, piece.element, piece.text)) return null;
    return { kind: "clipped", text: piece.text, other: "", px: Math.round(cut), where };
  }
  if (spill > tolerance && m.style(block).overflowX === "visible") {
    return { kind: "spill", text: piece.text, other: nameOf(block), px: Math.round(spill), where };
  }
  return null;
}

function coveredWidth(a: readonly Box[], b: readonly Box[], tolerance: number): number {
  let worst = 0;
  for (const one of a) {
    for (const two of b) {
      const both = intersect(one, two);
      const wide = both.right - both.left;
      if (wide > tolerance && both.bottom - both.top > tolerance) worst = Math.max(worst, wide);
    }
  }
  return worst;
}

function overlapsOf(m: Measure, pieces: readonly Piece[], tolerance: number): TextCollision[] {
  const found: TextCollision[] = [];
  const visible = pieces
    .map((piece) => ({ piece, lines: visibleLines(m, piece) }))
    .filter((entry) => entry.lines.length > 0);
  visible.forEach((a, i) => {
    for (const b of visible.slice(i + 1)) {
      const one = a.piece.element;
      const two = b.piece.element;
      if (a.piece.layer !== b.piece.layer || one.contains(two) || two.contains(one)) continue;
      const px = Math.round(coveredWidth(a.lines, b.lines, tolerance));
      if (px > 0) {
        found.push({
          kind: "overlap",
          text: a.piece.text,
          other: b.piece.text,
          px,
          where: whereOf(one),
        });
      }
    }
  });
  return found;
}

/**
 * How far the in-flow items of a row reach out of its inner box, by their margin box: a hit area drawn by a positioned
 * pseudo-element (an info button's 8 px halo) is not an item, and a ghost button pulled to the edge by a negative
 * margin reaches out on purpose.
 */
function itemsOverflow(m: Measure, element: Element): number {
  const left = element.getBoundingClientRect().left + element.clientLeft;
  const right = left + element.clientWidth;
  let worst = 0;
  for (const child of element.children) {
    const css = m.style(child);
    if (css.position === "absolute" || css.position === "fixed" || css.display === "none") continue;
    const box = child.getBoundingClientRect();
    const start = box.left - Number.parseFloat(css.marginLeft);
    const end = box.right + Number.parseFloat(css.marginRight);
    if (box.width > 0) worst = Math.max(worst, left - start, end - right);
  }
  return worst;
}

/** Drawn somewhere a reader can see: not clipped to nothing (an sr-only box is 1 px wide). */
function drawn(m: Measure, element: Element): boolean {
  const box = intersect(element.getBoundingClientRect(), m.clip(element));
  return box.right - box.left >= 2 && box.bottom - box.top >= 2;
}

/**
 * A row that does not wrap must hold its items, and a scroller must not scroll sideways; a row that scrolls sideways on
 * purpose (a chip row) is a scroller and a flex row at once.
 */
function overflowOf(m: Measure, element: Element, tolerance: number): TextCollision | null {
  const css = m.style(element);
  const row =
    /flex/.test(css.display) && !/column/.test(css.flexDirection) && css.flexWrap === "nowrap";
  const scroller = scrolls(css);
  if (!((row && css.overflowX === "visible") || (scroller && !row))) return null;
  if (element.clientWidth === 0 || unseen(m, element) || !drawn(m, element)) return null;
  const px = scroller ? element.scrollWidth - element.clientWidth : itemsOverflow(m, element);
  if (px <= tolerance) return null;
  const text = plain(element.textContent).slice(0, 60);
  return { kind: "overflow", text, other: "", px: Math.round(px), where: whereOf(element) };
}

function detect(args: DetectArgs): TextCollision[] {
  const drawAll = document.createElement("style");
  drawAll.textContent = DRAW_ALL;
  document.head.append(drawAll);
  try {
    const m = measure();
    const roots =
      args.scope.length === 0
        ? [document.body]
        : args.scope.flatMap((selector) => [...document.querySelectorAll(selector)]);
    const boxes = roots.flatMap((root) => [root, ...root.querySelectorAll("*")]);
    const overflows = boxes.flatMap((box) => overflowOf(m, box, args.tolerance) ?? []);
    const pieces = piecesOf(m, roots);
    const edges = pieces.flatMap((piece) => edgeCollision(m, piece, args.tolerance) ?? []);
    return [...overflows, ...edges, ...overlapsOf(m, pieces, args.tolerance)];
  } finally {
    drawAll.remove();
  }
}

/** Waits two frames, then until every finite animation has ended (at most 3 s). */
async function settle(): Promise<void> {
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  await frame();
  await frame();
  const until = performance.now() + 3_000;
  const running = () =>
    document
      .getAnimations()
      .some(
        (run) =>
          run.playState === "running" && run.effect?.getComputedTiming().iterations !== Infinity,
      );
  while (running() && performance.now() < until) await frame();
}

/** Switches the interface through each language in place and audits it in each, in one call. */
async function auditLanguages(
  args: DetectArgs & { languages: readonly string[] },
): Promise<LanguageCollision[]> {
  const probe = (window as { gerlines?: { language?: (code: string) => Promise<void> } }).gerlines;
  if (typeof probe?.language !== "function") {
    throw new Error("The page has no language probe: open it with ?probe=1 or on a dev server.");
  }
  const start = document.documentElement.lang || "en";
  const found: LanguageCollision[] = [];
  for (const language of args.languages) {
    await probe.language(language);
    await settle();
    for (const collision of detect(args)) found.push({ ...collision, language });
  }
  await probe.language(start);
  return found;
}

const PAGE_FUNCTIONS = [
  intersect,
  scrolls,
  hides,
  ownShown,
  measure,
  layerOf,
  blockOf,
  nameOf,
  whereOf,
  plain,
  namedFully,
  linesOf,
  unseen,
  piecesOf,
  visibleLines,
  edgeCollision,
  coveredWidth,
  overlapsOf,
  itemsOverflow,
  drawn,
  overflowOf,
  detect,
  settle,
  auditLanguages,
];

const PAGE_CONSTANTS = { UNBOUNDED, DRAW_ALL, INTERACTIVE };

/**
 * The detector as one page script taking one argument; `entry` is `detect` (one language) or `auditLanguages`. A page
 * function the list above misses fails with its name instead of a bare ReferenceError.
 */
export function detectorSource(entry: "detect" | "auditLanguages" = "detect"): string {
  const constants = Object.entries(PAGE_CONSTANTS)
    .map(([name, value]) => `const ${name} = ${JSON.stringify(value)};`)
    .join("\n");
  const body = PAGE_FUNCTIONS.map((part) => part.toString()).join("\n");
  return `(async (args) => {
${constants}
${body}
try { return await ${entry}(args); }
catch (error) {
  if (error instanceof ReferenceError) {
    throw new Error("The text collision detector misses a page function or constant (" + error.message + "): add it to PAGE_FUNCTIONS or PAGE_CONSTANTS in e2e/support/text-collisions.ts.");
  }
  throw error;
}
})`;
}

export function collisionKey(collision: TextCollision): string {
  return `${collision.kind}|${collision.where}|${collision.text}|${collision.other}`;
}

function argsOf(options: CollisionOptions): DetectArgs {
  return { scope: options.scope ?? [], tolerance: options.tolerance ?? 1 };
}

export async function textCollisions(
  page: Page,
  options: CollisionOptions = {},
): Promise<TextCollision[]> {
  return page.evaluate(`${detectorSource()}(${JSON.stringify(argsOf(options))})`) as Promise<
    TextCollision[]
  >;
}

/** The audit in every given language, switched in place through the page's probe, settled after each switch. */
export async function textCollisionsIn(
  page: Page,
  languages: readonly string[],
  options: CollisionOptions = {},
): Promise<LanguageCollision[]> {
  const args = { ...argsOf(options), languages };
  return page.evaluate(`${detectorSource("auditLanguages")}(${JSON.stringify(args)})`) as Promise<
    LanguageCollision[]
  >;
}

import type { Page } from "@playwright/test";
import { COMPONENTS, type Component, SHELL_SELECTORS } from "./shots.ts";
import { expect } from "./test.ts";

type Edge = "top" | "right" | "bottom" | "left" | "centre";

/**
 * How long a check may wait for the shell to settle. In CI a shot before it has already waited for a stable picture,
 * so a check that still fails after 20 s fails for good, and the slow component tests keep room for every shot.
 */
const SETTLE_MS = process.env.CI ? 20_000 : 15_000;

interface Stack {
  /** A column runs top to bottom, a row left to right. */
  readonly axis: "column" | "row";
  /** The space between two shown neighbours (DESIGN.md, Layout: 8 px on the phone, 12 px wider). */
  readonly gap: number;
  /** In their order on the screen; a component that is not shown is skipped. */
  readonly items: readonly Component[];
}

interface Layout {
  /** The page padding: an anchored component keeps this distance to its edges. */
  readonly margin: number;
  /** The components the page shows as it opens, with the window edges each one sits at (DESIGN.md, Layout). */
  readonly anchors: Partial<Record<Component, readonly Edge[]>>;
  /** Components that follow one another, in order and with their gap. */
  readonly stacks: readonly Stack[];
}

/** The one layout of desktop and tablet: the switch over the side panel at the left, the buttons at the right. */
const WIDE: Layout = {
  margin: 12,
  anchors: {
    "side-switch": ["top", "left"],
    "side-panel": ["left"],
    "settings-button": ["top", "right"],
    "map-buttons": ["right"],
    attribution: ["right"],
  },
  stacks: [
    { axis: "column", gap: 8, items: ["side-switch", "side-panel"] },
    { axis: "row", gap: 8, items: ["language-button", "settings-button"] },
    { axis: "column", gap: 12, items: ["settings-button", "map-buttons"] },
  ],
};

export const LAYOUTS: Readonly<Record<string, Layout>> = {
  phone: {
    margin: 12,
    anchors: {
      "search-card": ["top", "left", "right"],
      attribution: ["left", "right"],
    },
    stacks: [{ axis: "column", gap: 8, items: ["time-dock", "attribution", "phone-sheet"] }],
  },
  "tablet-portrait": WIDE,
  desktop: WIDE,
};

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface WindowSize {
  readonly width: number;
  readonly height: number;
}

function shownBoxes(selectors: readonly string[]): Record<string, Box[]> {
  return Object.fromEntries(
    selectors.map((selector) => [
      selector,
      [...document.querySelectorAll(selector)]
        .filter((element) =>
          element.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
        )
        .map((element) => element.getBoundingClientRect().toJSON() as Box)
        .filter((box) => box.right > box.left && box.bottom > box.top),
    ]),
  );
}

/**
 * Which components hold others, and which ones another element covers at their centre. A component that lets clicks
 * through (`pointer-events: none`) is hit-tested as if it took them, since covering is about drawing, not clicks.
 */
function nesting(selectors: readonly string[]) {
  const shown = selectors.flatMap((selector) => {
    const element = [...document.querySelectorAll(selector)].find(
      (candidate) =>
        candidate.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
        candidate.getBoundingClientRect().width > 0,
    );
    return element instanceof HTMLElement ? [[selector, element] as const] : [];
  });
  const nested = shown.flatMap(([outer, a]) =>
    shown.filter(([, b]) => a !== b && a.contains(b)).map(([inner]) => `${outer} ${inner}`),
  );
  const coveredAtCentre = (element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    const before = element.style.pointerEvents;
    element.style.pointerEvents = "auto";
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    element.style.pointerEvents = before;
    return !(hit && element.contains(hit));
  };
  const underneath = shown
    .filter(([, element]) => coveredAtCentre(element))
    .map(([selector]) => selector);
  return { nested, underneath, width: innerWidth, height: innerHeight };
}

/**
 * The painted things outside the map that lie outside every component box: elements without children and runs of
 * text, each cut to what its scrolling ancestors and the window let show. Text that overflows its card is found too.
 */
function paintedOutside(boxes: readonly Box[]): string[] {
  const map = document.querySelector(".maplibregl-map");
  const screen: Box = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const clip = (box: Box, by: Box): Box => ({
    left: Math.max(box.left, by.left),
    top: Math.max(box.top, by.top),
    right: Math.min(box.right, by.right),
    bottom: Math.min(box.bottom, by.bottom),
  });
  const hides = (style: CSSStyleDeclaration) =>
    style.clipPath === "inset(50%)" || style.clip === "rect(0px, 0px, 0px, 0px)";
  const clipsChildren = (style: CSSStyleDeclaration) =>
    style.overflowX !== "visible" || style.overflowY !== "visible";
  const shownPart = (from: Element, painted: Box, clippedByFrom: boolean): Box | null => {
    let box = clip(painted, screen);
    for (
      let node: Element | null = from;
      node && node !== document.body;
      node = node.parentElement
    ) {
      const style = getComputedStyle(node);
      if (hides(style)) return null;
      if ((node !== from || clippedByFrom) && clipsChildren(style))
        box = clip(box, node.getBoundingClientRect());
    }
    const width = box.right - box.left;
    const height = box.bottom - box.top;
    return width >= 0 && height >= 0 && width + height > 0 ? box : null;
  };
  const covered = (box: Box) =>
    boxes.some(
      (outer) =>
        box.left >= outer.left - 1 &&
        box.top >= outer.top - 1 &&
        box.right <= outer.right + 1 &&
        box.bottom <= outer.bottom + 1,
    );
  const visible = (element: Element) =>
    !map?.contains(element) &&
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const describe = (element: Element, text: string) => {
    const names: string[] = [];
    for (let node: Element | null = element; node && names.length < 4; node = node.parentElement) {
      const slot = node.getAttribute("data-slot");
      names.push(`${node.tagName.toLowerCase()}${slot ? `[data-slot=${slot}]` : ""}`);
    }
    return `${names.join(" < ")} "${text.trim().slice(0, 40)}"`;
  };
  const paintsNothing = (element: Element) =>
    element instanceof HTMLElement && element.offsetWidth * element.offsetHeight === 0;
  const leaves = [...document.body.querySelectorAll("*")]
    .filter(
      (element) => element.children.length === 0 && visible(element) && !paintsNothing(element),
    )
    .map((element) => ({
      element,
      text: element.textContent ?? "",
      shown: shownPart(element, element.getBoundingClientRect(), false),
    }));
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts: typeof leaves = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!(parent && node.textContent?.trim() && visible(parent))) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    texts.push({
      element: parent,
      text: node.textContent,
      shown: shownPart(parent, range.getBoundingClientRect(), true),
    });
  }
  return [...leaves, ...texts]
    .filter(({ shown }) => shown !== null && !covered(shown))
    .map(({ element, text }) => describe(element, text));
}

const overlap = (a: Box, b: Box) =>
  Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

const insideWindow = (box: Box, window: WindowSize) =>
  box.left >= -1 &&
  box.top >= -1 &&
  box.right <= window.width + 1 &&
  box.bottom <= window.height + 1;

function edgeGap(edge: Edge, box: Box, window: WindowSize): number {
  if (edge === "top") return box.top;
  if (edge === "left") return box.left;
  if (edge === "right") return window.width - box.right;
  if (edge === "bottom") return window.height - box.bottom;
  return (box.left + box.right) / 2 - window.width / 2;
}

function overlapping(shown: [string, Box][], nested: readonly string[]): string[] {
  return shown.flatMap(([a, boxA], index) =>
    shown
      .slice(index + 1)
      .filter(([b]) => !(nested.includes(`${a} ${b}`) || nested.includes(`${b} ${a}`)))
      .filter(([, boxB]) => overlap(boxA, boxB))
      .map(([b]) => `overlap: ${a} and ${b}`),
  );
}

function misplaced(
  layout: Layout,
  boxes: Record<string, Box | undefined>,
  window: WindowSize,
  opening: boolean,
): string[] {
  return (Object.entries(layout.anchors) as [Component, Edge[]][]).flatMap(([component, edges]) => {
    const box = boxes[COMPONENTS[component]];
    if (!box) return opening ? [`missing: ${component}`] : [];
    return edges.flatMap((edge) => {
      const gap = edgeGap(edge, box, window);
      const wanted = edge === "centre" ? 0 : layout.margin;
      return Math.abs(gap - wanted) <= 1
        ? []
        : [`anchor: ${component} at the ${edge} is ${gap.toFixed(1)} px, wanted ${wanted}`];
    });
  });
}

function outOfStack(layout: Layout, boxes: Record<string, Box | undefined>): string[] {
  return layout.stacks.flatMap((stack) => {
    const shown = stack.items.flatMap((component) => {
      const box = boxes[COMPONENTS[component]];
      return box ? [[component, box] as const] : [];
    });
    return shown.slice(1).flatMap(([component, box], index) => {
      const [before, previous] = shown[index] as (typeof shown)[number];
      const gap = stack.axis === "column" ? box.top - previous.bottom : box.left - previous.right;
      return Math.abs(gap - stack.gap) <= 1
        ? []
        : [`stack: ${component} ${gap.toFixed(1)} px after ${before}, wanted ${stack.gap}`];
    });
  });
}

async function layoutProblems(page: Page, layout: Layout, opening: boolean): Promise<string[]> {
  const all = await page.evaluate(shownBoxes, SHELL_SELECTORS);
  const { nested, underneath, ...window } = await page.evaluate(nesting, SHELL_SELECTORS);
  const outside = await page.evaluate(paintedOutside, Object.values(all).flat());
  const shown = Object.entries(all).flatMap(([selector, [box]]) =>
    box ? [[selector, box] as [string, Box]] : [],
  );
  const boxes = Object.fromEntries(shown);
  return [
    ...outside.map((element) => `outside every component: ${element}`),
    ...underneath.map((selector) => `covered: ${selector}`),
    ...Object.entries(all)
      .filter(([, found]) => found.length > 1)
      .map(([selector, found]) => `${found.length} shown: ${selector}`),
    ...shown
      .filter(([, box]) => !insideWindow(box, window))
      .map(([name]) => `off the window: ${name}`),
    ...overlapping(shown, nested),
    ...misplaced(layout, boxes, window, opening),
    ...outOfStack(layout, boxes),
  ];
}

/**
 * The arrangement the whole-page shots used to hold, checked without pixels, so a component's own baselines are the
 * only files its restyle changes: every visible element and text of the shell lies inside a component that has
 * baselines, and the components sit inside the window, apart, above the map, at the edges `LAYOUTS` names and in the
 * order and with the gaps of its stacks. `opening` also requires every anchored component to be shown, as on the page
 * that has just opened. Retried until the shell has settled, since a card that has just opened is measured before its
 * first layout. Soft, so the shots after it are still taken (and written in a baseline run).
 */
export async function expectShellLayout(page: Page, viewport: string, opening = false) {
  const layout = LAYOUTS[viewport];
  if (!layout) throw new Error(`no layout for the viewport ${viewport}`);
  await expect
    .soft(async () => {
      expect(await layoutProblems(page, layout, opening), "the shell layout").toEqual([]);
    })
    .toPass({ timeout: SETTLE_MS });
}

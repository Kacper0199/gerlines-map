import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "./test.ts";

const HIDE_MAP = fileURLToPath(new URL("./hide-map.css", import.meta.url));
const HIDE_CHROME = fileURLToPath(new URL("./hide-chrome.css", import.meta.url));

export interface Look {
  readonly style: "dark" | "light";
  readonly lang: "en" | "de";
}

/** Every shot is taken in two looks: the dark theme in English and the light theme in German, the longest copy. */
export const LOOKS: readonly [Look, Look] = [
  { style: "dark", lang: "en" },
  { style: "light", lang: "de" },
];

/**
 * The CI workflow makes baselines by running `visual.spec.ts` alone, and a baseline's path does not name its spec, so a
 * shot taken in another spec would never get a baseline.
 */
function inVisualSpec(): void {
  if (!test.info().file.endsWith("visual.spec.ts")) {
    throw new Error(
      "component and page shots belong in visual.spec.ts: the workflow's baseline run makes baselines for that spec only",
    );
  }
}

const PANEL_VIEW = "[data-slot=panel-view]";

/**
 * Every part of the shell that has baselines of its own, by the selector of its outer element. The side panel is one
 * component on desktop and tablet and sits inside the sheet on the phone; the views of its navigation stack share one
 * selector and are named by what they show.
 */
export const COMPONENTS = {
  "side-switch": "[data-slot=side-switch]",
  "side-panel": "[data-slot=side-panel]",
  "phone-sheet": "[data-slot=phone-sheet]",
  "search-card": "[data-slot=search-card]",
  "quick-entries": "[data-slot=quick-entries]",
  "assistant-panel": "[data-slot=assistant-panel]",
  "layers-button": "[data-slot=layers-button]",
  "language-button": "[data-slot=language-button]",
  "settings-button": "[data-slot=settings-button]",
  "time-dock": "[data-slot=time-dock]",
  attribution: "[data-slot=attribution]",
  "map-buttons": "[data-slot=map-buttons]",
  "train-card": PANEL_VIEW,
  planner: PANEL_VIEW,
} as const;

export type Component = keyof typeof COMPONENTS;

export const SHELL_SELECTORS: readonly string[] = [...new Set(Object.values(COMPONENTS))];

/**
 * Compares one component in one state with its baseline `component/<name>/<state>-<theme>-<lang>-<viewport>`, the
 * map hidden behind it. Components it holds that have baselines of their own are masked, so a change to one of them
 * changes only its own files. Soft: every component of a test is compared even when an earlier one differs. The
 * limit is the smaller of 50 pixels and the config's 0.4 % of the shot, so a small part gets the tighter one.
 */
export async function expectComponent(
  page: Page,
  component: Component,
  state: string,
  look: Look,
): Promise<void> {
  inVisualSpec();
  const selector = COMPONENTS[component];
  const element = page.locator(selector).filter({ visible: true });
  await expect(element, `${component} is on the page`).toBeVisible();
  const nested = await element.evaluate(
    (outer, others) => others.filter((other) => outer.querySelector(other) !== null),
    SHELL_SELECTORS.filter((other) => other !== selector),
  );
  await expect
    .soft(element, `${component}, ${state}`)
    .toHaveScreenshot(["component", component, `${state}-${look.style}-${look.lang}.webp`], {
      stylePath: HIDE_MAP,
      mask: nested.map((other) => element.locator(other)),
      threshold: 0.05,
      maxDiffPixels: 50,
    });
}

/** Compares each of these components that the window shows; which ones a window must show is in `layout.ts`. */
export async function expectShownComponents(
  page: Page,
  components: readonly Component[],
  state: string,
  look: Look,
): Promise<void> {
  for (const component of components) {
    if (await page.locator(COMPONENTS[component]).filter({ visible: true }).count()) {
      await expectComponent(page, component, state, look);
    }
  }
}

/**
 * Compares the map alone with its baseline `page/<view>/<theme>-<lang>-<viewport>`: the shell is hidden, so only the
 * basemap, the trains and the camera are in the shot. Loose, because software GL varies between runs.
 */
export async function expectPage(page: Page, view: string, look: Look): Promise<void> {
  inVisualSpec();
  await expect(page).toHaveScreenshot(["page", view, `${look.style}-${look.lang}.webp`], {
    stylePath: HIDE_CHROME,
  });
}

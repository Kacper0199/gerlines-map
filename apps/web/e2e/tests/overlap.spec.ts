/**
 * Text collisions in the nine languages (`support/text-collisions.ts`), switched in place through the page's probe.
 *
 * Always on: the phone and the desktop, dark, the screens where text collided on those shells before (statistics with
 * every ranking column sorted, a train, a line, the planner, a station opened from the assistant), in all nine
 * languages: one page per screen, the nine languages audited in one call (about 0.3 s a screen against 0.2 s for the
 * six worst, measured on an M1; the page load costs the time, so no language is left out).
 *
 * Full sweep, on request: every view of `support/views.ts` plus the settings and language menus, on the phone, the
 * tablet and the desktop, dark and light:
 *   E2E_COLLISIONS=1 pnpm --filter @gerlines/web e2e overlap
 * `E2E_COLLISIONS_OUT=<folder>` writes every collision found as JSON, one file per test.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/test.ts";
import {
  collisionKey,
  type LanguageCollision,
  textCollisionsIn,
} from "../support/text-collisions.ts";
import { settled, VIEWS, type View } from "../support/views.ts";

const LANGUAGES = ["en", "de", "cs", "da", "es", "fr", "it", "nl", "pl"] as const;
const FULL = process.env.E2E_COLLISIONS === "1";
const REPORT_DIR = process.env.E2E_COLLISIONS_OUT;
const STYLES = FULL ? (["dark", "light"] as const) : (["dark"] as const);
const SHELLS = FULL ? ["phone", "tablet-portrait", "desktop"] : ["phone", "desktop"];
const CORE = new Set([
  "train",
  "line",
  "journey planner",
  "assistant with a station open over the answer",
]);

const EXTRA_VIEWS: readonly View[] = [
  {
    name: "settings menu",
    show: async (page) => {
      await page.locator("[data-slot=settings-button]:visible").first().click();
      await expect(page.locator("[data-slot=popover-content]")).toBeVisible();
    },
  },
  {
    name: "language menu",
    wideOnly: true,
    show: async (page) => {
      await page.locator("[data-slot=language-button]").click();
      await expect(page.locator("[data-slot=locale-switch]")).toBeVisible();
    },
  },
];

/** A view as a reader sees it: the board on a wall shows no controls once nobody moves (after 3 s). */
async function asSeen(page: Page, view: View): Promise<void> {
  await view.show(page);
  await settled(page);
  if (view.name === "full-screen board") {
    await expect(page.locator("[data-slot=hall-controls]")).toHaveCSS("opacity", "0", {
      timeout: 10_000,
    });
  }
}

function report(name: string, found: readonly LanguageCollision[]): void {
  if (REPORT_DIR === undefined) return;
  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(
    join(REPORT_DIR, `${name.replace(/[^a-z0-9]+/gi, "-")}.json`),
    JSON.stringify(found, null, 1),
  );
}

function lines(found: readonly LanguageCollision[]): string[] {
  return found.map(
    (collision) => `${collision.language} ${collisionKey(collision)} ${collision.px} px`,
  );
}

/**
 * Sorts every column of every ranking table in every language, all in the page: each head label lies inside its cell,
 * at least 4 px clear of what the head before it shows (its label, or its sort mark when that column is sorted), and
 * no column changes width when another one is sorted.
 */
function rankingProblems(languages: readonly string[]): Promise<string[]> {
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  const rightOf = (
    head: Element,
  ): { label: string; left: number; right: number; inside: boolean } => {
    const button = head.querySelector("button");
    const range = document.createRange();
    if (button?.firstChild) range.selectNodeContents(button.firstChild);
    const text = range.getBoundingClientRect();
    const cell = head.getBoundingClientRect();
    const mark = head.querySelector("[data-slot=sort-mark]");
    const markShown = mark !== null && getComputedStyle(mark).visibility === "visible";
    const right = markShown ? Math.max(text.right, mark.getBoundingClientRect().right) : text.right;
    const inside = text.left >= cell.left - 0.5 && right <= cell.right + 0.5;
    return { label: button?.firstChild?.textContent ?? "", left: text.left, right, inside };
  };
  const placement = (heads: readonly Element[], where: string): string[] => {
    const shown = heads.map(rightOf);
    return shown.flatMap((one, at) => {
      const before = shown[at - 1];
      return [
        ...(one.inside ? [] : [`${where}: ${one.label} leaves its cell`]),
        ...(before !== undefined && one.left < before.right + 4
          ? [
              `${where}: ${one.label} is ${Math.round(one.left - before.right)} px from ${before.label}`,
            ]
          : []),
      ];
    });
  };
  const sortEach = async (table: Element, where: string): Promise<string[]> => {
    const heads = [...table.querySelectorAll("thead th")];
    const problems: string[] = [];
    let first: number[] | null = null;
    for (const [column, head] of heads.entries()) {
      head.querySelector("button")?.click();
      await frame();
      await frame();
      const sorted = `${where}, column ${column + 1} sorted`;
      problems.push(...placement(heads, sorted));
      const widths = heads.map((cell) => cell.getBoundingClientRect().width);
      first ??= widths;
      const before = first;
      if (widths.some((width, at) => Math.abs(width - (before[at] ?? width)) > 0.5)) {
        problems.push(
          `${sorted}: widths ${before.map(Math.round)} became ${widths.map(Math.round)}`,
        );
      }
    }
    return problems;
  };
  const run = async (): Promise<string[]> => {
    const problems: string[] = [];
    for (const language of languages) {
      await window.gerlines?.language(language);
      await frame();
      const tables = [...document.querySelectorAll("[data-slot=rank-table]")];
      for (const [index, table] of tables.entries()) {
        problems.push(...(await sortEach(table, `${language}, table ${index + 1}`)));
      }
    }
    await window.gerlines?.language("en");
    return problems;
  };
  return run();
}

test("statistics: ranking heads stay apart with any column sorted and no text collides, in every language", async ({
  app,
  page,
}, testInfo) => {
  test.skip(!SHELLS.includes(testInfo.project.name), "the tablet runs in the full sweep");
  await app.open();
  await page.locator("[data-slot=stats-button]").click();
  await expect(page.locator("[data-slot=rank-table]").first()).toBeAttached();
  await settled(page);
  expect(await page.evaluate(rankingProblems, [...LANGUAGES])).toEqual([]);
  const found = await textCollisionsIn(page, LANGUAGES);
  report(`${testInfo.project.name}-statistics-dark`, found);
  expect(lines(found)).toEqual([]);
});

for (const style of STYLES) {
  for (const view of [...VIEWS, ...EXTRA_VIEWS]) {
    if (!(FULL || CORE.has(view.name)) || (view.name === "statistics" && style === "dark"))
      continue;
    test(`no text collides in any language: ${view.name}, ${style}`, async ({
      app,
      page,
    }, testInfo) => {
      test.skip(!SHELLS.includes(testInfo.project.name), "the tablet runs in the full sweep");
      test.skip(view.wideOnly === true && testInfo.project.name === "phone", "not on the phone");
      await app.open({ style, ...(view.query ? { query: view.query } : {}) });
      await asSeen(page, view);
      const found = await textCollisionsIn(page, LANGUAGES);
      report(`${testInfo.project.name}-${view.name}-${style}`, found);
      expect(lines(found)).toEqual([]);
    });
  }
}

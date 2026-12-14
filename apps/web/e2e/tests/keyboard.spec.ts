import type { Locator, Page } from "@playwright/test";
import { INVENTED_STATION as STATION } from "../server/invented.ts";
import { FIXTURE } from "../support/fixture.ts";
import { expect, test } from "../support/test.ts";

const MOST_STOPS = 60;
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);

/** Presses Tab until the target has the focus; a control the keyboard cannot reach fails the test. */
async function tabTo(page: Page, target: Locator, key: "Tab" | "Shift+Tab" = "Tab"): Promise<void> {
  for (let step = 0; step < MOST_STOPS; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target, `reached within ${MOST_STOPS} stops`).toBeFocused();
}

test("search, station, train and back without a pointer", async ({ app, page }) => {
  await app.open();
  await page.keyboard.press("/");
  const search = page.getByRole("combobox", { name: "Search" });
  await expect(search).toBeFocused();
  await page.keyboard.type("Musterstadt");
  await expect(page.getByRole("option", { name: /Musterstadt Hbf/ })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const station = page.getByRole("article", { name: "Station" });
  await expect(station.getByRole("heading", { name: STATION.name })).toBeVisible();

  const row = station.locator("li[data-row]").filter({ hasText: "RB58" }).first();
  await tabTo(page, row.getByRole("button"));
  await page.keyboard.press("Enter");
  await expect.poll(() => param(page, "train")).toBe(FIXTURE.tripInstanceIds.regional);
  await expect(page.getByRole("article").filter({ hasText: "24349" })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(row.getByRole("button")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-slot=panel-stack]")).toHaveAttribute("data-view", "home");
});

test("lines: the explorer, a line, its measure and back without a pointer", async ({
  app,
  page,
}) => {
  await app.open();
  await page.keyboard.press("/");
  await tabTo(
    page,
    page.locator("[data-slot=quick-entries]").getByRole("button", { name: "Lines", exact: true }),
  );
  await page.keyboard.press("Enter");
  const row = page
    .locator("[data-slot=panel-view]")
    .getByRole("button", { name: /^Open line RE 99/ });
  await expect(row).toBeVisible();
  await tabTo(page, row);
  await page.keyboard.press("Enter");
  const line = page.locator("[data-slot=line-view]");
  await expect(line).toContainText("Beispielheim to Testhausen");
  const shares = line.getByRole("radio", { name: "Lose or make up" });
  await expect(shares).toBeChecked();
  await tabTo(page, shares);
  await page.keyboard.press("ArrowRight");
  await expect(line.getByRole("radio", { name: "Minutes" })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(row).toBeVisible();
});

test("planner, statistics and layers open and close without a pointer", async ({ app, page }) => {
  await app.open();
  const stack = page.locator("[data-slot=panel-stack]");
  const entry = async (slot: string, view: string, title: string) => {
    const button = page.locator(`[data-slot=${slot}]`);
    await page.keyboard.press("/");
    await tabTo(page, button);
    await page.keyboard.press("Enter");
    await expect(stack).toHaveAttribute("data-view", view);
    await expect(page.getByRole("article", { name: title })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(stack).toHaveAttribute("data-view", "home");
    await expect(button).toBeFocused();
  };
  await entry("planner-button", "journeys", "Journey planner");
  await entry("stats-button", "stats", "Statistics");

  const layers = page.getByRole("button", { name: "Map layers" });
  await tabTo(page, layers);
  await page.keyboard.press("Enter");
  const works = page.getByRole("switch", { name: "Works and disruptions" });
  await tabTo(page, works);
  await page.keyboard.press("Space");
  await expect(works).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Space");
  await page.keyboard.press("Escape");
  await expect(layers).toBeFocused();
});

test("the History quick entry hands the focus to the time dock it grows and gets it back on Escape", async ({
  app,
  page,
}) => {
  await app.open();
  const entry = page.locator("[data-slot=history-entry]");
  await page.keyboard.press("/");
  await tabTo(page, entry);
  await page.keyboard.press("Enter");
  const dock = page.locator("[data-slot=time-dock]");
  await expect(dock).toHaveAttribute("data-grown", "true");
  await expect(dock.locator("[data-slot=playback-panel] > h2")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dock).toHaveAttribute("data-grown", "false");
  await expect(entry).toBeFocused();
});

test("the map shows the 2 px focus ring when the keyboard reaches it", async ({ app, page }) => {
  await app.open();
  const map = page.locator("canvas.maplibregl-canvas");
  await tabTo(page, map);
  const ring = await map.evaluate((canvas) => {
    const style = getComputedStyle(canvas);
    return {
      style: style.outlineStyle,
      width: style.outlineWidth,
      visible: canvas.matches(":focus-visible"),
    };
  });
  expect(ring).toEqual({ style: "solid", width: "2px", visible: true });
});

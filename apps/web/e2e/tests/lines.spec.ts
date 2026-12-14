import type { Page } from "@playwright/test";
import { INVENTED_STATION as STATION } from "../server/invented.ts";
import { FIXTURE } from "../support/fixture.ts";
import { expect, test } from "../support/test.ts";

const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const view = (page: Page) => page.locator("[data-slot=panel-stack]");

/** On the phone the drawers of home lie in the sheet, which rests at its peek. */
async function openDrawer(page: Page, id: string): Promise<void> {
  const handle = page.locator("[data-slot=sheet-handle]");
  if (await handle.isVisible()) {
    await handle.click();
    await handle.click();
    await expect(page.locator("[data-slot=phone-sheet]")).toHaveAttribute("data-detent", "full");
  }
  await page.locator(`[data-drawer=${id}] h2 button`).click();
}

test("a line from the search: its measure, its sections, a run opens its train and Back returns to the line", async ({
  app,
  page,
}) => {
  await app.open();
  await page.getByRole("combobox", { name: "Search" }).fill("RE99");
  await page.getByRole("option", { name: /RE99/ }).click();
  const line = page.locator("[data-slot=line-view]");
  await expect(line).toContainText("Beispielheim to Testhausen");
  await expect(line).toContainText("Beispielbahn");
  await expect.poll(() => param(page, "line")).toBe("re99.beispielbahn");

  await line.getByRole("button", { name: "Show every section" }).click();
  const sections = line.getByRole("list", { name: "Sections of the line" });
  await expect(sections).toContainText("Beispielheim to Musterstadt Hbf");
  await expect(sections).toContainText("25% lose a minute, 10% make up more");
  await line.getByRole("radio", { name: "Minutes" }).click({ force: true });
  await expect(sections).toContainText("Average change +0.9 min");
  await expect(sections).not.toContainText("lose a minute");

  await line.getByRole("radio", { name: "To Beispielheim" }).click({ force: true });
  await expect(sections.getByRole("listitem").first()).toContainText(
    "Testhausen to Musterstadt Hbf",
  );
  await line.getByRole("radio", { name: "To Testhausen" }).click({ force: true });

  await line.getByRole("button", { name: /^Open RB58 24349 to Testhausen\s*\+2\s?min$/ }).click();
  await expect(view(page)).toHaveAttribute("data-view", "train");
  await expect.poll(() => param(page, "train")).toBe(FIXTURE.tripInstanceIds.regional);
  const back = page.locator("[data-slot=panel-back]");
  await expect(back).toHaveAccessibleName("Back to RE 99");
  await back.click();
  await expect(line).toContainText("Beispielheim to Testhausen");
  await expect(line.getByRole("radio", { name: "Minutes" })).toBeChecked();
  expect(param(page, "line")).toBe("re99.beispielbahn");
});

test("the lines explorer filters by category and name, Back from a line finds the list as it was", async ({
  app,
  page,
}) => {
  await app.open();
  await page.getByRole("button", { name: "Lines", exact: true }).first().click();
  const explorer = page.locator("[data-slot=panel-view] [data-slot=lines-explorer]");
  const rows = explorer.locator("[data-slot=line-row]");
  await expect(explorer).toContainText("Lines: 2");
  await expect(rows).toHaveCount(2);
  expect(param(page, "lines")).toBe("1");

  const chips = explorer.getByRole("radiogroup", { name: "Category" });
  await chips.locator("label", { hasText: "S-Bahn" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAccessibleName(
    /^Open line S 99, Beispielheim to Testhausen\s*Runs today: 34$/,
  );
  await rows.click();
  const line = page.locator("[data-slot=line-view]");
  await expect(line).toContainText(/The track of this line is not known, so nothing is drawn/);
  await expect(line.locator("[data-slot=line-no-figures]")).toContainText("20 observed runs");
  await expect(line.getByRole("radiogroup", { name: "Measure" })).toHaveCount(0);

  await page.locator("[data-slot=panel-back]").click();
  await expect(explorer.getByRole("radio", { name: /^S-Bahn/ })).toBeChecked();
  await expect(rows).toHaveCount(1);
  await chips.locator("label", { hasText: /^All$/ }).click();
  await expect(chips.getByRole("radio", { name: "All", exact: true })).toBeChecked();
  await explorer.getByRole("searchbox", { name: "Search lines" }).fill("re 99");
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAccessibleName(
    /^Open line RE 99, Beispielheim to Testhausen\s*Runs today: 34\s*12\s?km$/,
  );
  await explorer.getByRole("searchbox", { name: "Search lines" }).fill("U 1");
  await expect(explorer).toContainText("No line matches.");
});

test("a link to a line opens it, Close leaves it for home", async ({ app, page }) => {
  await app.open({ query: { line: "re99.beispielbahn" } });
  await expect(page.locator("[data-slot=line-view]")).toContainText("Beispielheim to Testhausen");
  await page.locator("[data-slot=panel-close]").click();
  await expect(view(page)).toHaveAttribute("data-view", "home");
  await expect.poll(() => param(page, "line")).toBeNull();
});

test("the train picker finds by number and sorts by delay, a row opens its train", async ({
  app,
  page,
}) => {
  await app.open();
  await openDrawer(page, "pickTrain");
  const picker = page.locator("[data-slot=pick-train]");
  const rows = picker.locator("[data-slot=pick-train-row]");
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toHaveAccessibleName(
    /^Open ICE 9901 to Testhausen\s*Next: Musterstadt Hbf at 16:02\s*\+7 min$/,
  );
  const offMap = rows.filter({ hasText: "RB77" });
  await expect(offMap).toHaveAccessibleName(/^Open RB77 77001 to Testhausen.*Not on the map/);
  await expect(picker.locator("[data-slot=pick-train-off-map]")).toHaveCount(1);
  await picker.getByRole("button", { name: "Why is RB77 77001 not on the map?" }).click();
  await expect(page.locator("[data-slot=info-tip-content]")).toContainText("not matched");
  await page.keyboard.press("Escape");
  await picker.getByRole("combobox", { name: "Sort by" }).selectOption({ label: "Most delayed" });
  await expect(rows.first()).toHaveAccessibleName(
    /^Open RE99 99004 to Testhausen\s*Next: Musterstadt Hbf at 16:02\s*\+25 min$/,
  );
  await picker.getByRole("searchbox", { name: "Search running trains" }).fill("24349");
  await expect(rows).toHaveCount(1);
  await rows.click();
  await expect(view(page)).toHaveAttribute("data-view", "train");
  await expect.poll(() => param(page, "train")).toBe(FIXTURE.tripInstanceIds.regional);
});

test("the station picker lists the biggest first or from A to Z, a row opens its station", async ({
  app,
  page,
}) => {
  await app.open();
  await openDrawer(page, "pickStation");
  const picker = page.locator("[data-slot=pick-station]");
  const rows = picker.locator("[data-slot=pick-station-row]");
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toHaveAccessibleName(
    /^Open station Musterstadt Hbf\s*Trains a day: 120$/,
  );
  await picker.getByRole("combobox", { name: "Sort by" }).selectOption({ label: "A to Z" });
  await expect(rows.first()).toHaveAccessibleName(/^Open station Beispielheim\s*Trains a day: 40$/);
  await rows.filter({ hasText: STATION.name }).click();
  await expect(page.getByRole("heading", { name: STATION.name })).toBeVisible();
  await expect.poll(() => param(page, "station")).toBe(STATION.id);
});

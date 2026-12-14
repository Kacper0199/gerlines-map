import type { Page } from "@playwright/test";
import { LONG_LINE_ID } from "../server/invented-lines.ts";
import {
  INVENTED_STATION,
  LONG_END,
  LONG_OPERATOR,
  LONG_STATION,
} from "../server/invented-places.ts";
import { dwellingTrain, FIXTURE } from "../support/fixture.ts";
import { type App, expect, test } from "../support/test.ts";
import { textCollisions } from "../support/text-collisions.ts";

/** The edges of the flows: a language switched mid-flow, the longest names, and links that name nothing. */

const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const panelView = (page: Page) => page.locator("[data-slot=panel-view]");

async function pick(page: Page, label: string, typed: string, name: string): Promise<void> {
  await page.getByRole("combobox", { name: label, exact: true }).fill(typed);
  await page
    .getByRole("option", { name: new RegExp(name.replace(/[()]/g, "\\$&")) })
    .first()
    .click();
}

async function openPlanner(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Plan a journey" }).click();
  await expect(page.getByRole("article", { name: "Journey planner" })).toBeVisible();
}

/** Clicks the recorded regional train where it stands, moved into the upper part of the map so no sheet covers it. */
async function clickRegionalTrain(app: App, page: Page): Promise<void> {
  const { lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
  await app.view(lon, lat, 14);
  const centre = await app.project(lon, lat);
  await page.evaluate(
    (dy) => window.gerlinesMap?.panBy([0, dy], { animate: false }),
    centre.y - 160,
  );
  await app.view(
    ...(await page.evaluate(() => {
      const c = window.gerlinesMap?.getCenter();
      return [c?.lng ?? 0, c?.lat ?? 0, window.gerlinesMap?.getZoom() ?? 14] as const;
    })),
  );
  const at = await app.project(lon, lat);
  await page.mouse.click(at.x, at.y);
}

async function switchLanguage(page: Page, menuLabel: RegExp, language: string): Promise<void> {
  await page.getByRole("button", { name: menuLabel }).click();
  await page.getByRole("button", { name: language, exact: true }).click();
  await page.keyboard.press("Escape");
}

test("the language switched en, de, pl with the planner filled and a train open keeps the address, the inputs and the panels", async ({
  app,
  page,
}) => {
  test.slow();
  await app.open();
  await openPlanner(page);
  await pick(page, "From", "Musterstadt", INVENTED_STATION.name);
  await pick(page, "To", "Oberbeisp", LONG_STATION.name);
  await clickRegionalTrain(app, page);
  await expect(panelView(page).getByText("Train 24349")).toBeVisible();
  const stack = page.locator("[data-slot=panel-stack]");
  await expect(stack).toHaveAttribute("data-view", "train");
  await expect(page.getByRole("button", { name: "Back to Journey" })).toBeVisible();
  const address = page.url();
  expect(param(page, "plan")).toBe("1");
  expect(param(page, "train")).not.toBeNull();

  const steps = [
    {
      menu: /^Language(?: and settings)?, EN/,
      to: "Deutsch",
      lang: "de",
      train: "Zug 24349",
      back: "Zurück zu Verbindung",
    },
    {
      menu: /^Sprache(?: und Einstellungen)?, DE/,
      to: "Polski",
      lang: "pl",
      train: "Pociąg 24349",
      back: "Wróć: Podróż",
    },
  ];
  for (const step of steps) {
    await switchLanguage(page, step.menu, step.to);
    await expect(page.locator("html")).toHaveAttribute("lang", new RegExp(`^${step.lang}`));
    await expect(panelView(page).getByText(step.train)).toBeVisible();
    await expect(page.getByRole("button", { name: step.back })).toBeVisible();
    await expect(stack).toHaveAttribute("data-view", "train");
    expect(page.url(), `the address after ${step.to}`).toBe(address);
  }

  await page.getByRole("button", { name: "Wróć: Podróż" }).click();
  await expect(stack).toHaveAttribute("data-view", "journeys");
  await expect(page.getByRole("combobox", { name: "Skąd", exact: true })).toHaveValue(
    INVENTED_STATION.name,
  );
  await expect(page.getByRole("combobox", { name: "Dokąd", exact: true })).toHaveValue(
    LONG_STATION.name,
  );
  await expect.poll(() => param(page, "train")).toBeNull();
  expect(param(page, "plan")).toBe("1");
});

async function expectNoCollisions(page: Page, scope: string, what: string): Promise<void> {
  const found = await textCollisions(page, { scope: [scope] });
  expect(found, `${what}: text collisions`).toEqual([]);
}

const sidePanel = (project: string) =>
  project === "phone" ? "[data-slot=phone-sheet]" : "[data-slot=side-panel]";

test.describe("the longest names fit", () => {
  test("a 60-character station on its card and its board rows, trains to a place as long", async ({
    app,
    page,
  }, testInfo) => {
    expect(LONG_STATION.name).toHaveLength(60);
    await app.open({ query: { station: LONG_STATION.stopPlaceId } });
    const station = page.getByRole("article", { name: "Station" });
    await expect(station.getByRole("heading", { name: LONG_STATION.name })).toBeVisible();
    await expect(station.locator("li[data-row]").getByText(LONG_END.name).first()).toBeVisible();
    await expectNoCollisions(page, sidePanel(testInfo.project.name), "station card");
  });

  test("a line of a long-named operator through it", async ({ app, page }, testInfo) => {
    await app.open({ query: { line: LONG_LINE_ID } });
    await expect(panelView(page).getByText(LONG_OPERATOR.name).first()).toBeVisible();
    await expect(panelView(page).getByText("RE 98").first()).toBeVisible();
    await expectNoCollisions(page, sidePanel(testInfo.project.name), "line card");
  });

  test("the planner's fields", async ({ app, page }, testInfo) => {
    await app.open();
    await openPlanner(page);
    await pick(page, "From", "Oberbeisp", LONG_STATION.name);
    await pick(page, "To", "Musterstadt", INVENTED_STATION.name);
    await expect(page.getByRole("combobox", { name: "From", exact: true })).toHaveValue(
      LONG_STATION.name,
    );
    await expectNoCollisions(page, sidePanel(testInfo.project.name), "planner");
  });
});

const NOT_A_TRAIN = "00000000-0000-4000-8000-0000000000aa";
const NO_STATION = ["00000000-0000-4000-8000-0000000000b1", "00000000-0000-4000-8000-0000000000b2"];
const NO_LINE = "zz99.nowhere";
const OVER_LONG = 4_000;

interface BadLink {
  readonly name: string;
  readonly search: string;
  /** The parameters the address must no longer hold once the page has read the link. */
  readonly leaves: readonly string[];
  /**
   * The parameters the address keeps: a line is read for the instant the map shows, so its 404 does not say the line
   * is unknown on every day, and the link stays for another day.
   */
  readonly keeps?: readonly string[];
  /** What the page says about it. */
  readonly says: string;
}

const TRAIN_NOT_FOUND = "Train not found";
const LINE_NOT_FOUND = "Line not found";
const STATION_NOT_FOUND = "A station of this search is not in the timetable";

const BAD_LINKS: readonly BadLink[] = [
  {
    name: "an unknown train",
    search: `train=${NOT_A_TRAIN}`,
    leaves: ["train"],
    says: TRAIN_NOT_FOUND,
  },
  {
    name: "a malformed train",
    search: "train=not-a-train",
    leaves: ["train"],
    says: TRAIN_NOT_FOUND,
  },
  {
    name: "an over-long train",
    search: `train=${"a".repeat(OVER_LONG)}`,
    leaves: ["train"],
    says: TRAIN_NOT_FOUND,
  },
  {
    name: "an unknown line",
    search: `line=${NO_LINE}`,
    leaves: [],
    keeps: ["line"],
    says: "This line is not in the timetable of this day.",
  },
  { name: "a malformed line", search: "line=%25%25%25", leaves: ["line"], says: LINE_NOT_FOUND },
  {
    name: "an over-long line",
    search: `line=re1.${"b".repeat(OVER_LONG)}`,
    leaves: ["line"],
    says: LINE_NOT_FOUND,
  },
  {
    name: "a journey between unknown stations",
    search: `plan=1&jfrom=${NO_STATION[0]}&jto=${NO_STATION[1]}&jsel=ffffffffffffffff`,
    leaves: ["jfrom", "jto", "jsel"],
    says: STATION_NOT_FOUND,
  },
  {
    name: "a malformed journey",
    search: "plan=1&jfrom=x&jto=y&jsel=zz",
    leaves: ["jfrom", "jto", "jsel"],
    says: STATION_NOT_FOUND,
  },
  {
    name: "an over-long journey",
    search: `plan=1&jfrom=${"c".repeat(OVER_LONG)}&jto=${"d".repeat(OVER_LONG)}`,
    leaves: ["jfrom", "jto"],
    says: STATION_NOT_FOUND,
  },
];

/** Unknown ids answer 404, as our API does for them. */
async function unknownAnswers(app: App, page: Page): Promise<void> {
  app.tolerate(/\/api\/v1\/(trains|stations|lines)\//);
  await page.route(`**/api/v1/trains/${NOT_A_TRAIN}`, (route) =>
    route.fulfill({ status: 404, json: { error: "not_found" } }),
  );
  for (const id of NO_STATION) {
    await page.route(`**/api/v1/stations/${id}`, (route) =>
      route.fulfill({ status: 404, json: { error: "not_found" } }),
    );
  }
  await page.route(new RegExp(`/api/v1/lines/${NO_LINE.replace(".", "\\.")}`), (route) =>
    route.fulfill({ status: 404, json: { error: "not_found" } }),
  );
}

async function followBadLink(app: App, page: Page, link: BadLink): Promise<string> {
  await unknownAnswers(app, page);
  await app.open();
  const before = new URL(page.url()).search;
  await page.goto(`${before}&${link.search}`);
  await expect(page.getByRole("heading", { name: "GerLines" })).toBeAttached();
  return before;
}

test.describe("a link that names nothing", () => {
  for (const link of BAD_LINKS) {
    test(`${link.name}: the address lets go of it unless the day decides, the page says it is not found, and Back works`, async ({
      app,
      page,
    }) => {
      const before = await followBadLink(app, page, link);
      await expect(page.getByText(link.says).first()).toBeVisible();
      for (const name of link.leaves) {
        await expect.poll(() => param(page, name), `${name} leaves the address`).toBeNull();
      }
      for (const name of link.keeps ?? []) {
        expect(param(page, name), `${name} stays in the address`).not.toBeNull();
      }
      await page.goBack();
      await expect.poll(() => new URL(page.url()).search).toBe(before);
      await expect(page.getByText(link.says)).toHaveCount(0);
      await expect(page.locator("[data-slot=panel-view]")).toHaveCount(0);
    });
  }
});

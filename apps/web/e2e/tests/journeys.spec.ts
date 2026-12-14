import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { FIXTURE } from "../support/fixture.ts";
import { expect, test } from "../support/test.ts";

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(new URL(`../../src/journeys/fixtures/${name}.json`, import.meta.url), "utf8"),
  );

const first = fixture("journeys-bremen-hamburg");
const later = fixture("journeys-bremen-hamburg-later");
const reliability = fixture("reliability-bremen-hamburg");
const viaErfurt = fixture("journeys-via-erfurt") as { journeys: { legs: { kind: string }[] }[] };
const regional = fixture("journeys-regional");
const directFromErfurt = {
  ...viaErfurt,
  journeys: viaErfurt.journeys.map((journey) => ({ ...journey, legs: journey.legs.slice(-1) })),
};

// Test doubles, not recordings: the station records (made-up ids) and the earlier page (the first page moved
// two hours back); the journeys and the reliability answer are recorded fixtures of src/journeys.
const station = (id: string, name: string, dhid: string, lon: number, lat: number) => ({
  kind: "station",
  id,
  name,
  lon,
  lat,
  eva: null,
  dhid,
  stopId: dhid,
  lines: [],
  trainsToday: 0,
});
const STATIONS = [
  station(
    "11111111-1111-4111-8111-111111111111",
    "Bremen Hbf",
    "de:04011:13927",
    8.81418,
    53.083501,
  ),
  station(
    "22222222-2222-4222-8222-222222222222",
    "Hamburg Hbf",
    "de:02000:10950",
    10.006909,
    53.552736,
  ),
  station(
    "33333333-3333-4333-8333-333333333333",
    "Erfurt Hbf",
    "de:16051:8010101",
    11.037993,
    50.972356,
  ),
];

const TWO_HOURS_MS = 7_200_000;
const ISO_SECONDS = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;

function earlierPage(): unknown {
  return JSON.parse(
    JSON.stringify(first, (key, value) => {
      if (typeof value === "string" && ISO_SECONDS.test(value)) {
        return new Date(Date.parse(value) - TWO_HOURS_MS).toISOString().replace(".000Z", "Z");
      }
      if (key === "id" && typeof value === "string" && /^[0-9a-f]{16}$/.test(value))
        return `e${value.slice(1)}`;
      return value;
    }),
  );
}

/** The recorded answer to the options of a request: other trains of one leg, a stop on the way, the regional preset. */
function optionAnswer(params: URLSearchParams): unknown {
  if (params.get("maxChanges") === "0") return directFromErfurt;
  if (params.get("via")) return viaErfurt;
  return params.get("preset") === "regional" ? regional : null;
}

async function mockRouter(page: Page): Promise<void> {
  const earlier = earlierPage();
  await page.route(/\/api\/v1\/search\?/, (route) => {
    const q = new URL(route.request().url()).searchParams.get("q") ?? "";
    const results = STATIONS.filter((item) =>
      item.name.toLowerCase().startsWith(q.slice(0, 4).toLowerCase()),
    );
    return route.fulfill({
      json: { query: q, serviceDate: "2026-11-10", timetableVersion: "fixture", results },
    });
  });
  await page.route(/\/api\/v1\/stations\//, (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
    const found = STATIONS.find((item) => item.id === id);
    return found
      ? route.fulfill({ json: found })
      : route.fulfill({ status: 404, json: { error: "not_found" } });
  });
  await page.route(/\/api\/v1\/journeys\/reliability/, (route) =>
    route.fulfill({ json: reliability }),
  );
  await page.route(/\/api\/v1\/journeys\?/, (route) => {
    const params = new URL(route.request().url()).searchParams;
    const option = optionAnswer(params);
    if (option !== null) return route.fulfill({ json: option });
    const cursor = params.get("cursor") ?? "";
    const answer = cursor.startsWith("LATER")
      ? later
      : cursor.startsWith("EARLIER")
        ? earlier
        : first;
    return route.fulfill({ json: answer });
  });
}

async function pick(page: Page, label: string, name: string): Promise<void> {
  await page.getByRole("combobox", { name: label, exact: true }).fill(name);
  await page
    .getByRole("option", { name: new RegExp(name) })
    .first()
    .click();
}

const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);

const DAY_LABEL = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "Europe/Berlin",
});

/** Sets the planner's Berlin day and time the way a visitor does: the day from its menu, the time typed. */
async function setTime(page: Page, local: string): Promise<void> {
  const [day, clock] = local.split("T") as [string, string];
  const label = `${DAY_LABEL.format(Date.parse(`${day}T12:00:00Z`))} ${day.slice(0, 4)}`;
  await page.locator("[data-slot=planner-day]").click();
  const calendar = page.locator("[data-slot=planner-calendar]");
  const target = calendar.getByRole("button", { name: label, exact: true });
  const shown = (await calendar.locator("[data-day]").first().getAttribute("data-day")) ?? day;
  const step = day < shown ? "Previous month" : "Next month";
  for (let turn = 0; turn < 12 && (await target.count()) === 0; turn += 1) {
    await page.getByRole("button", { name: step }).click();
  }
  await target.click();
  const time = page.getByLabel("Time", { exact: true });
  await time.fill(clock);
  await time.press("Enter");
}

test("plan, pick, page, switch to statistics and back, reload, history and a link", async ({
  app,
  page,
}) => {
  app.tolerate(/\/api\/v1\/stats/);
  await page.route(/\/api\/v1\/stats/, (route) =>
    route.fulfill({ status: 503, json: { error: "stats_unavailable" } }),
  );
  await mockRouter(page);
  await app.open();

  await page.getByRole("button", { name: "Plan a journey" }).click();
  const panel = page.getByRole("article", { name: "Journey planner" });
  await expect(panel).toBeVisible();

  await pick(page, "From", "Bremen Hbf");
  await pick(page, "To", "Hamburg Hbf");
  await setTime(page, "2026-11-10T07:00");
  await page.getByRole("button", { name: "Find journeys" }).click();

  const rows = page.locator("[data-slot=journey-row]");
  await expect(rows.first()).toBeVisible();
  const firstCount = await rows.count();
  expect(firstCount).toBeGreaterThanOrEqual(3);
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => param(page, "jsel")).not.toBeNull();
  expect(decodeURIComponent(page.url())).toMatch(/jfrom=.*jto=.*jtime=2026-11-10T07/);

  await expect
    .poll(() =>
      page.evaluate(() => {
        const map = window.gerlinesMap;
        if (!(map?.getLayer("gl-journey-line") && map.getLayer("gl-journey-stops"))) return 0;
        return map
          .querySourceFeatures("gl-journey")
          .filter((feature) => feature.geometry.type === "LineString")
          .reduce(
            (total, feature) => total + (feature.geometry as GeoJSON.LineString).coordinates.length,
            0,
          );
      }),
    )
    .toBeGreaterThan(10);

  const hint = page.locator("[data-slot=journey-reliability]").first();
  await expect(hint).not.toContainText("Loading");
  const hintText = (await hint.textContent()) ?? "";
  expect(hintText).toMatch(
    /on time since|too few to rate|No recorded|not available|Several operators|No train number/,
  );
  const runs = Number(hintText.match(/(\d+) recorded run/)?.[1] ?? Number.NaN);
  if (runs < 5) expect(hintText).not.toMatch(/%/);

  const historyBefore = await page.evaluate(() => history.length);
  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => history.length)).toBe(historyBefore);
  const selectedAfterPick = param(page, "jsel");

  const firstDeparture = (await rows.first().locator(".num").first().textContent()) ?? "";
  await page.getByRole("button", { name: "Later journeys" }).click();
  await expect.poll(() => rows.count()).toBeGreaterThan(firstCount);
  const afterLater = await rows.count();
  await page.getByRole("button", { name: "Earlier journeys" }).click();
  await expect.poll(() => rows.count()).toBeGreaterThan(afterLater);
  const earliest = (await rows.first().locator(".num").first().textContent()) ?? "";
  expect(earliest < firstDeparture).toBe(true);
  expect(param(page, "jsel")).toBe(selectedAfterPick);

  const stats = page.getByRole("button", { name: "Statistics" });
  const back = page.locator("[data-slot=panel-back]");
  await back.click();
  await stats.click();
  await expect(page.getByRole("article", { name: "Statistics" })).toBeVisible();
  await expect(page.locator("[data-slot=planner-panel]")).toHaveCount(0);
  expect(await page.evaluate(() => Boolean(window.gerlinesMap?.getLayer("gl-journey-line")))).toBe(
    false,
  );
  expect(param(page, "plan")).toBeNull();
  expect(param(page, "jfrom") && param(page, "jto") && param(page, "jsel")).toBeTruthy();

  const reopenPlanner = async () => {
    if (await back.isVisible()) await back.click();
    await page.getByRole("button", { name: "Plan a journey" }).click();
    await expect(panel).toBeVisible();
    await expect(rows.first()).toBeVisible();
    await expect(page.locator("article[aria-label=Statistics]")).toHaveCount(0);
    await expect(page.locator("[data-slot=planner-panel] [role=combobox]").first()).toHaveValue(
      "Bremen Hbf",
    );
    await expect(page.locator("[data-slot=journey-row][aria-pressed=true]")).toHaveCount(1);
    await expect.poll(() => param(page, "jsel")).toBe(selectedAfterPick);
    expect(param(page, "plan")).toBe("1");
    await expect
      .poll(() => page.evaluate(() => Boolean(window.gerlinesMap?.getLayer("gl-journey-line"))))
      .toBe(true);
  };
  await reopenPlanner();

  await back.click();
  await stats.click();
  await expect(page.getByRole("article", { name: "Statistics" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("article", { name: "Statistics" })).toBeVisible();
  expect(param(page, "panel")).toBe("stats");
  expect(param(page, "plan")).toBeNull();
  expect(param(page, "jsel")).toBe(selectedAfterPick);
  await reopenPlanner();
  expect(param(page, "panel")).toBeNull();

  await page.reload();
  await expect(rows.first()).toBeVisible();
  await expect(page.locator("[data-slot=journey-row][aria-pressed=true]")).toHaveCount(1);
  expect(param(page, "plan")).toBe("1");

  const link = page.url();
  for (let step = 0; step < 24 && param(page, "jfrom"); step += 1) {
    const before = page.url();
    await page.goBack();
    await expect.poll(() => page.url()).not.toBe(before);
  }
  await expect.poll(() => page.url().includes("jfrom=")).toBe(false);
  await expect(rows).toHaveCount(0);

  await page.goto(link);
  await expect(rows.first()).toBeVisible();
  await expect(page.locator("[data-slot=journey-row][aria-pressed=true]")).toHaveCount(1);
  expect(param(page, "jsel")).toBe(selectedAfterPick);

  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect.poll(() => page.url().includes("plan=1")).toBe(false);
  expect(await page.evaluate(() => Boolean(window.gerlinesMap?.getLayer("gl-journey-line")))).toBe(
    false,
  );
});

test("a preset, a stop on the way with its stay, the details beside the list and another train for one leg", async ({
  app,
  page,
}) => {
  await mockRouter(page);
  await app.open();
  await page.getByRole("button", { name: "Plan a journey" }).click();
  await pick(page, "From", "Bremen Hbf");
  await pick(page, "To", "Hamburg Hbf");
  await setTime(page, "2026-11-17T07:00");
  await page.getByRole("button", { name: "Find journeys" }).click();
  const rows = page.locator("[data-slot=journey-row]");
  await expect(rows.first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Find journeys" })).toHaveCount(0);

  const details = page.getByRole("complementary", { name: "Journey details" });
  await page.getByRole("radio", { name: "Regional only" }).check({ force: true });
  await expect(details).toContainText("Walk 2 min from platform 2 to platform 3");
  expect(param(page, "jpre")).toBe("regional");
  await page.getByRole("radio", { name: "All trains", exact: true }).check({ force: true });
  await expect.poll(() => param(page, "jpre")).toBeNull();

  await page.getByRole("button", { name: "Add a stop" }).click();
  await pick(page, "Via", "Erfurt Hbf");
  for (let step = 0; step < 4; step += 1) {
    await page.getByRole("button", { name: "Longer stay" }).click();
  }
  await expect.poll(() => param(page, "jstay")).toBe("60");
  await expect(details).toContainText("Your stop on the way, 1 h 41 min");
  await expect(details).toContainText("14:21");

  await details.getByRole("button", { name: "Other trains here" }).last().click();
  await details.locator("[data-slot=leg-alternative]").first().click();
  await expect(details).toContainText("You swapped a train");
  await expect(rows.first()).toContainText("You swapped a train");
  await expect(details).not.toContainText("14:21");
  await details.getByRole("button", { name: "Undo" }).click();
  await expect(details).toContainText("14:21");

  await page.getByRole("radio", { name: "Most reliable" }).check({ force: true });
  await expect.poll(() => param(page, "jsort")).toBe("reliable");
  await details.getByRole("button", { name: "Close journey details" }).click();
  await expect(details).toHaveCount(0);
  await expect(rows.first()).toBeFocused();
});

const DELAY_S = 75 * 60;
const LATE_JOURNEY = "8ff276d9245e3393";
const later75 = (instant: string) =>
  new Date(Date.parse(instant) + DELAY_S * 1000).toISOString().replace(".000Z", "Z");

/** The recorded regional journeys, the first train of one of them made 75 minutes late for this test. */
function withInventedDelay(): unknown {
  const answer = structuredClone(regional) as {
    journeys: { id: string; departure: string; legs: Record<string, unknown>[] }[];
  };
  const journey = answer.journeys.find(({ id }) => id === LATE_JOURNEY);
  const leg = journey?.legs[0];
  if (!journey || !leg) throw new Error("the recorded answer lost the journey of this test");
  journey.departure = later75(journey.departure);
  Object.assign(leg, {
    realtime: true,
    departure: later75(leg.departure as string),
    arrival: later75(leg.arrival as string),
    live: {
      tripInstanceId: FIXTURE.tripInstanceIds.regional,
      serviceDate: "2026-11-17",
      sourceId: "invented",
      knownAt: "2026-11-17T06:00:00Z",
      ageSeconds: 0,
      departureDelayS: DELAY_S,
      arrivalDelayS: DELAY_S,
    },
  });
  return answer;
}

test("a late train is named with its delay, and the change it misses makes the journey not possible", async ({
  app,
  page,
}) => {
  await mockRouter(page);
  await page.route(/\/api\/v1\/journeys\?/, (route) =>
    route.fulfill({ json: withInventedDelay() }),
  );
  await app.open();
  await page.getByRole("button", { name: "Plan a journey" }).click();
  await pick(page, "From", "Bremen Hbf");
  await pick(page, "To", "Hamburg Hbf");
  await setTime(page, "2026-11-17T07:00");
  await page.getByRole("button", { name: "Find journeys" }).click();
  const rows = page.locator("[data-slot=journey-row]");
  await expect(rows).toHaveCount(5);
  const broken = rows.filter({ hasText: "Not possible as listed" });
  await expect(broken).toHaveCount(1);
  await expect(broken).toContainText("+75");
  await broken.click();
  const details = page.getByRole("complementary", { name: "Journey details" });
  await expect(details).toContainText(
    /Change missed by 14\s?min, one of the two times is from the timetable/,
  );
  await expect(details).toContainText(/Realtime data from 0?7:00/);
});

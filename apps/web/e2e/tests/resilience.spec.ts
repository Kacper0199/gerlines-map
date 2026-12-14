import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { FAULT_HEADER } from "../server/faults.ts";
import { INVENTED_STATION as STATION } from "../server/invented.ts";
import { MADE_AT } from "../server/invented-places.ts";
import { FIXTURE } from "../support/fixture.ts";
import { expect, test } from "../support/test.ts";

/**
 * The live feed and the API failing under a running page, switched in the fixture server for this test's own requests
 * (`server/faults.ts`). The page runs its replay clock at speed 1 so the head is read every second, as a live page
 * reads it; the fixture's head never moves on, so the frozen head is the stale case itself.
 */

const TRAIN = FIXTURE.tripInstanceIds.regional;
const RECORDED = "Recorded sample";
const MAX_OUTAGE_POLL_MS = 15_000;
const HEAD_TIMEOUT_MS = 10_000;
const API_DELAY_MS = 3_000;

interface Continuity {
  jumps: number;
  stalls: number;
  backwardSteps: number;
  drawnBackSteps: number;
  visibleSwaps: number;
  offTrackFrames: number;
  judgedPairs: number;
}

type Probe = { continuity(action: "start" | "report", sample?: number): Promise<Continuity> };

const continuity = (page: Page, action: "start" | "report") =>
  page.evaluate(
    (asked) => (window as unknown as { gerlinesLive: Probe }).gerlinesLive.continuity(asked, 1),
    action,
  );

test.beforeEach(async ({ app, context }, testInfo) => {
  const key = `${testInfo.testId}:${testInfo.repeatEachIndex}:${testInfo.retry}`;
  await context.setExtraHTTPHeaders({ "x-e2e-test": testInfo.testId, [FAULT_HEADER]: key });
  app.tolerate(/\/live\/v1\/head$/);
});

test.afterEach(async ({ page }) => {
  await page.request.get("/__e2e/fault");
});

async function fault(page: Page, switches: Record<string, string>): Promise<void> {
  const response = await page.request.get(`/__e2e/fault?${new URLSearchParams(switches)}`);
  expect(response.ok(), "the fault switch").toBe(true);
}

const status = (page: Page) => page.locator("[data-slot=status-trigger]").first();
const trainsDrawn = (page: Page) =>
  page.evaluate(async () => (await window.gerlinesLive?.diagnostics())?.trains ?? -1);

/** Marks this document, so a reload (which starts a new one) shows as the mark gone. */
async function markDocument(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { e2eSameDocument: boolean }).e2eSameDocument = true;
  });
}
const sameDocument = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { e2eSameDocument?: boolean }).e2eSameDocument === true,
  );

function expectContinuous(report: Continuity): void {
  expect(report.judgedPairs, "frames judged").toBeGreaterThan(100);
  expect(
    {
      jumps: report.jumps,
      stalls: report.stalls,
      backwardSteps: report.backwardSteps,
      drawnBackSteps: report.drawnBackSteps,
      visibleSwaps: report.visibleSwaps,
      offTrackFrames: report.offTrackFrames,
    },
    "continuity of every train across the outage",
  ).toEqual({
    jumps: 0,
    stalls: 0,
    backwardSteps: 0,
    drawnBackSteps: 0,
    visibleSwaps: 0,
    offTrackFrames: 0,
  });
}

test.describe("the live feed fails under a running page", () => {
  test("a head answering 503 for 30 s: the status says so, the trains stay, they come back without a reload or a jump", async ({
    app,
    page,
  }) => {
    test.setTimeout(150_000);
    await app.open({ query: { replay: "1" } });
    await expect(status(page)).toHaveText(RECORDED);
    await markDocument(page);
    await continuity(page, "start");
    const outage = 30_000;
    const started = Date.now();
    await fault(page, { head: "503", for: String(outage) });

    await expect(status(page)).toHaveText("The data source does not answer");
    await expect(page.locator("[data-slot=now-held]")).toHaveText(
      "The data source does not answer. Trains on the map move by their last known times.",
    );
    const counts: number[] = [];
    await expect
      .poll(
        async () => {
          counts.push(await trainsDrawn(page));
          return status(page).textContent();
        },
        {
          intervals: [2_000],
          timeout: outage + MAX_OUTAGE_POLL_MS + 10_000 - (Date.now() - started),
        },
      )
      .toBe(RECORDED);
    expect(Date.now() - started, "the outage lasted its 30 s").toBeGreaterThanOrEqual(
      outage - 2_000,
    );
    expect(new Set(counts), "trains drawn through the outage").toEqual(
      new Set([FIXTURE.trainCount]),
    );
    await expect(page.locator("[data-slot=now-held]")).toHaveCount(0);
    expect(await trainsDrawn(page)).toBe(FIXTURE.trainCount);
    expect(await sameDocument(page), "recovered without a reload").toBe(true);
    expectContinuous(await continuity(page, "report"));
  });

  test("a head that stops moving on: the data is called stale and the selected train stays open and drawn", async ({
    app,
    page,
  }) => {
    test.setTimeout(90_000);
    await app.open({ query: { replay: "1", stale: "8", train: TRAIN } });
    const card = page.locator("[data-slot=card-actions]").first();
    await expect(card).toBeVisible();
    await markDocument(page);
    await expect(status(page)).toHaveText("Data is stale", { timeout: 30_000 });
    await expect(card).toBeVisible();
    await expect(page.getByText("24349").first()).toBeVisible();
    expect(new URL(page.url()).searchParams.get("train")).toBe(TRAIN);
    expect(await page.evaluate(() => window.gerlinesLive?.drawnRoute() !== null)).toBe(true);
    expect(await trainsDrawn(page)).toBe(FIXTURE.trainCount);
    expect(await sameDocument(page)).toBe(true);
  });

  test("a head that never answers: the server cannot be reached, the selection stays, and it comes back", async ({
    app,
    page,
  }) => {
    test.setTimeout(150_000);
    await app.open({ query: { replay: "1", train: TRAIN } });
    const card = page.locator("[data-slot=card-actions]").first();
    await expect(card).toBeVisible();
    await expect(status(page)).toHaveText(RECORDED);
    await markDocument(page);
    await continuity(page, "start");
    const outage = 30_000;
    const started = Date.now();
    await fault(page, { head: "stall", for: String(outage) });

    await expect(status(page)).toHaveText("Could not reach the server", {
      timeout: 2 * HEAD_TIMEOUT_MS + 10_000,
    });
    await expect(card).toBeVisible();
    expect(new URL(page.url()).searchParams.get("train")).toBe(TRAIN);
    expect(await page.evaluate(() => window.gerlinesLive?.drawnRoute() !== null)).toBe(true);
    expect(await trainsDrawn(page)).toBe(FIXTURE.trainCount);

    await expect(status(page)).toHaveText(RECORDED, {
      timeout: outage + MAX_OUTAGE_POLL_MS + HEAD_TIMEOUT_MS + 10_000 - (Date.now() - started),
    });
    await expect(card).toBeVisible();
    expect(await sameDocument(page)).toBe(true);
    expectContinuous(await continuity(page, "report"));
  });

  test("a keyframe without trains: the count says 0, and the search and a station still work", async ({
    app,
    page,
  }) => {
    await fault(page, { keyframe: "empty" });
    await app.open({ query: { replay: "1" }, waitForTrains: false });
    await expect(status(page)).toHaveText(RECORDED);
    await expect(page.locator("[data-slot=now-total]")).toContainText("0");
    await expect.poll(() => trainsDrawn(page)).toBe(0);
    await expect(page.getByRole("button", { name: /^Pick a train/ })).toContainText("0 running");

    const field = page.getByRole("combobox", { name: "Search" });
    await field.click();
    await field.fill("Musterstadt");
    await page
      .getByRole("option", { name: new RegExp(STATION.name) })
      .first()
      .click();
    const station = page.getByRole("article", { name: "Station" });
    await expect(station.getByRole("heading", { name: STATION.name })).toBeVisible();
    await expect(station.locator("li[data-row]").first()).toBeVisible();
    expect(await trainsDrawn(page)).toBe(0);
  });
});

interface Frame {
  readonly t: number;
  readonly text: number;
  readonly skeletons: number;
  readonly content: number;
}

/** How long the content must stay on screen before the sampler stops. */
const CONTENT_KEPT_MS = 1_500;
/** The sampler stops here even when the content never came. */
const SAMPLE_LIMIT_MS = API_DELAY_MS + 12_000;

/** Records every frame of the side panel until the content has stayed for a while: whether it shows any text, its visible skeletons and the content asked for; a view that fades in counts as shown from its first frame. */
async function sampleFrames(page: Page, content: string): Promise<void> {
  await page.evaluate(
    ({ content, keptMs, limitMs }) => {
      const frames: Frame[] = [];
      (window as unknown as { e2eFrames: Frame[] }).e2eFrames = frames;
      (window as unknown as { e2eFramesDone: boolean }).e2eFramesDone = false;
      const entering = (node: Element) =>
        node.getAnimations().some((animation) => animation.playState !== "finished");
      const shown = (element: Element, root: Element | null) => {
        for (let node: Element | null = element; node && node !== root; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.visibility === "hidden" || style.display === "none") return false;
          if (style.opacity === "0" && !entering(node)) return false;
        }
        return true;
      };
      const hasText = (root: Element) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const parent = node.parentElement;
          if (!(parent && (node.textContent ?? "").trim())) continue;
          const box = parent.getBoundingClientRect();
          if (box.width > 1 && box.height > 1 && shown(parent, root)) return 1;
        }
        return 0;
      };
      const start = performance.now();
      let contentSince: number | undefined;
      const tick = () => {
        const root = document.querySelector("[data-slot=side-panel]");
        const count = (selector: string) =>
          [...(root?.querySelectorAll(selector) ?? [])].filter((node) => shown(node, root)).length;
        const t = performance.now() - start;
        const frame = {
          t,
          text: root ? hasText(root) : 0,
          skeletons: count("[data-slot=skeleton]"),
          content: count(content),
        };
        frames.push(frame);
        if (frame.content > 0) contentSince ??= t;
        const kept = contentSince !== undefined && t - contentSince >= keptMs;
        if (kept || t >= limitMs)
          (window as unknown as { e2eFramesDone: boolean }).e2eFramesDone = true;
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    { content, keptMs: CONTENT_KEPT_MS, limitMs: SAMPLE_LIMIT_MS },
  );
}

/** The frames, once the sampler has run its time. */
async function sampled(page: Page): Promise<Frame[]> {
  await page.waitForFunction(
    () => (window as unknown as { e2eFramesDone?: boolean }).e2eFramesDone === true,
    null,
    { timeout: SAMPLE_LIMIT_MS + 5_000 },
  );
  return page.evaluate(() => (window as unknown as { e2eFrames: Frame[] }).e2eFrames);
}

/** The longest mean frame interval the sampler accepts, independent of the renderer: CI's software renderer drew one about every 275 ms. */
const SLOWEST_MEAN_FRAME_MS = 500;

/** No frame without text and skeleton, a skeleton before the content, the content after the delay, kept to the end. */
function expectSkeletonThenContent(frames: readonly Frame[], what: string): void {
  const span = frames.at(-1)?.t ?? 0;
  expect(span, `${what}: sampled through the delay`).toBeGreaterThanOrEqual(API_DELAY_MS);
  expect(frames.length, `${what}: frames sampled in ${Math.round(span)} ms`).toBeGreaterThanOrEqual(
    Math.ceil(span / SLOWEST_MEAN_FRAME_MS),
  );
  const blank = frames.filter((frame) => frame.text === 0 && frame.skeletons === 0);
  expect(
    blank.map((frame) => Math.round(frame.t)),
    `${what}: blank frames at ms`,
  ).toEqual([]);
  const firstContent = frames.findIndex((frame) => frame.content > 0);
  expect(firstContent, `${what}: the content arrived`).toBeGreaterThan(0);
  const before = frames.slice(0, firstContent);
  expect(
    before.some((frame) => frame.skeletons > 0),
    `${what}: a skeleton while the answer is on its way`,
  ).toBe(true);
  expect(
    (frames[firstContent] as Frame).t,
    `${what}: the content waited for the delayed answer`,
  ).toBeGreaterThanOrEqual(API_DELAY_MS - 500);
  expect(
    frames.slice(firstContent).every((frame) => frame.content > 0),
    `${what}: the content stays`,
  ).toBe(true);
  expect(
    span - (frames[firstContent] as Frame).t,
    `${what}: the content was watched for its whole stay`,
  ).toBeGreaterThanOrEqual(CONTENT_KEPT_MS);
}

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(new URL(`../../src/journeys/fixtures/${name}.json`, import.meta.url), "utf8"),
  );

const stationRecord = (id: string, name: string, dhid: string, lon: number, lat: number) => ({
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
const PLANNER_STATIONS = [
  stationRecord(
    "11111111-1111-4111-8111-111111111111",
    "Bremen Hbf",
    "de:04011:13927",
    8.81418,
    53.083501,
  ),
  stationRecord(
    "22222222-2222-4222-8222-222222222222",
    "Hamburg Hbf",
    "de:02000:10950",
    10.006909,
    53.552736,
  ),
];

/** The journey planner's test doubles (as in the journeys flow), the journeys answered after the delay. */
async function slowRouter(page: Page): Promise<void> {
  const journeys = fixture("journeys-bremen-hamburg");
  const reliability = fixture("reliability-bremen-hamburg");
  await page.route(/\/api\/v1\/search\?/, (route) => {
    const q = new URL(route.request().url()).searchParams.get("q") ?? "";
    const results = PLANNER_STATIONS.filter((item) =>
      item.name.toLowerCase().startsWith(q.slice(0, 4).toLowerCase()),
    );
    return route.fulfill({
      json: { query: q, serviceDate: "2026-11-10", timetableVersion: "fixture", results },
    });
  });
  await page.route(/\/api\/v1\/journeys\/reliability/, (route) =>
    route.fulfill({ json: reliability }),
  );
  await page.route(/\/api\/v1\/journeys\?/, async (route) => {
    await new Promise((done) => setTimeout(done, API_DELAY_MS));
    await route.fulfill({ json: journeys }).catch(() => undefined);
  });
}

async function pick(page: Page, label: string, name: string): Promise<void> {
  await page.getByRole("combobox", { name: label, exact: true }).fill(name);
  await page
    .getByRole("option", { name: new RegExp(name) })
    .first()
    .click();
}

test.describe("the API answers 3 s late: a skeleton, then the content, never a blank frame", () => {
  test.use({ reducedMotion: "no-preference" });

  test("a train's details", async ({ app, page }) => {
    await fault(page, { delay: String(API_DELAY_MS), paths: "/api/v1/trains/" });
    await app.open({ query: { replay: "1" } });
    await page.getByRole("button", { name: /^Pick a train/ }).click();
    const open = page.getByRole("button", { name: /^Open RB58 24349/ });
    await expect(open).toBeVisible();
    await sampleFrames(page, "[data-slot=card-actions]");
    await open.click();
    expectSkeletonThenContent(await sampled(page), "train card");
    await expect(page.locator("[data-slot=panel-view]").getByText("24349").first()).toBeVisible();
  });

  test("a station's board", async ({ app, page }) => {
    await fault(page, { delay: String(API_DELAY_MS), paths: "/api/v1/stations/" });
    await app.open({ query: { replay: "1" } });
    const field = page.getByRole("combobox", { name: "Search" });
    await field.click();
    await field.fill("Musterstadt");
    const option = page.getByRole("option", { name: new RegExp(STATION.name) }).first();
    await expect(option).toBeVisible();
    await sampleFrames(page, "li[data-row]");
    await option.click();
    expectSkeletonThenContent(await sampled(page), "station board");
    await expect(page.getByRole("article", { name: "Station" })).toBeVisible();
  });

  test("the journey planner's answer", async ({ app, page }) => {
    app.tolerate(/\/api\/v1\/stats/);
    await slowRouter(page);
    await app.open({ query: { replay: "1" } });
    await page.getByRole("button", { name: "Plan a journey" }).click();
    await expect(page.getByRole("article", { name: "Journey planner" })).toBeVisible();
    await pick(page, "From", "Bremen Hbf");
    await pick(page, "To", "Hamburg Hbf");
    await sampleFrames(page, "[data-slot=journey-row]");
    await page.getByRole("button", { name: "Find journeys" }).click();
    expectSkeletonThenContent(await sampled(page), "journey results");
  });
});

test.describe("the live feed out from the first load", () => {
  const PANEL_WAIT_MS = 10_000;
  const boardReads = (page: Page) => {
    const reads: URL[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith("/board")) reads.push(url);
    });
    return reads;
  };

  test("the station board reads at the API's present after the wait, not for ever a skeleton", async ({
    app,
    page,
  }) => {
    test.setTimeout(90_000);
    const reads = boardReads(page);
    await fault(page, { head: "503" });
    await app.open({ query: { replay: "1", station: STATION.id }, waitForTrains: false });
    const station = page.getByRole("article", { name: "Station" });
    await expect(station.getByRole("heading", { name: STATION.name })).toBeVisible();
    await expect(station.locator("li[data-row]").first()).toBeVisible({
      timeout: PANEL_WAIT_MS + 20_000,
    });
    expect(reads[0]?.searchParams.get("at")).toBe(new Date(MADE_AT).toISOString());
    await expect(station.getByText("The time on the map is not known")).toHaveCount(0);
  });

  test("with the API silent too, the board says the time is not known, and Try again reads it", async ({
    app,
    page,
  }) => {
    test.setTimeout(90_000);
    app.tolerate(/\/api\/v1\/status$/);
    let statusUp = false;
    await page.route("**/api/v1/status", (route) =>
      statusUp ? route.fallback() : route.fulfill({ status: 503, body: "{}" }),
    );
    await fault(page, { head: "503" });
    await app.open({ query: { replay: "1", station: STATION.id }, waitForTrains: false });
    const station = page.getByRole("article", { name: "Station" });
    await expect(station.getByText("The time on the map is not known")).toBeVisible({
      timeout: PANEL_WAIT_MS + 20_000,
    });
    statusUp = true;
    await station.getByRole("button", { name: "Try again" }).click();
    await expect(station.locator("li[data-row]").first()).toBeVisible();
  });
});

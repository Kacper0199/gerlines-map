import type { Page } from "@playwright/test";
import { serveElevation } from "../support/elevation.ts";
import { FIXTURE } from "../support/fixture.ts";
import {
  cameraPictures,
  hasStepping,
  type Picture,
  readPace,
  releaseSteps,
  speedOf,
  steppedFrames,
  trainPictures,
} from "../support/pace.ts";
import { type App, expect, test } from "../support/test.ts";

/**
 * Motion as the reader sees it under Follow. The other flows freeze the trains (`replay=0.0001`); these let the
 * fixture's clock run, so its long-distance train travels, and read the camera, which Follow keeps on the train, and
 * the train itself in every frame the map makes. The frames are stepped (`gerlinesStep`): the display's own beat is
 * held, and the map's motion clock and the worker's clock move on by one 30 Hz frame per step, so a slow renderer
 * (the CI runner draws a picture every third of a second) makes the run slower, not different. Each step runs the
 * map's frame loop as the display would: it asks the worker for a frame a few frames ahead and shows the one made for
 * its own instant.
 */
test.use({ reducedMotion: "no-preference" });

const follow = (page: Page) => page.getByRole("button", { name: "Follow" });

/**
 * Opens the fixture with its clock running and follows its long-distance train. The fixture holds the details of
 * that train and no notices for it, so that one request is answered here as a service that is down.
 */
async function followRunningTrain(app: App, page: Page): Promise<void> {
  app.tolerate(/\/trains\/(manifest\.json|palette\.png)$/);
  app.tolerate(/\/notices/);
  await page.route(/\/api\/v1\/trains\/[^/]+\/notices/, (route) => route.fulfill({ status: 503 }));
  await app.open({
    query: { replay: "1", train: FIXTURE.tripInstanceIds.ice },
    waitForTrains: false,
  });
  await expect(page.getByRole("article").first()).toBeVisible({ timeout: 60_000 });
  await expect(follow(page)).toBeVisible({ timeout: 60_000 });
  if ((await follow(page).getAttribute("aria-pressed")) !== "true") await follow(page).click();
  await expect(follow(page)).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => page.evaluate(() => window.gerlinesLive?.cameraOwner() ?? ""), { timeout: 30_000 })
    .toBe("follow");
}

/** Switches to the Terrain style with its 3D relief on, in the layers card. */
async function showRelief(page: Page): Promise<void> {
  const open = async () => {
    const layers = page.getByRole("button", { name: "Map layers" });
    if ((await layers.getAttribute("aria-expanded")) !== "true") await layers.click();
    await expect(page.locator("[data-slot=layers-card]")).toBeVisible();
  };
  await open();
  await page.getByRole("button", { name: "Terrain", exact: true }).click();
  await open();
  const relief = page.getByRole("switch", { name: "3D terrain" });
  await expect(relief).toBeVisible();
  if ((await relief.getAttribute("aria-checked")) !== "true") await relief.click();
  await expect
    .poll(() => page.evaluate(() => Boolean(window.gerlinesMap?.getTerrain())), { timeout: 60_000 })
    .toBe(true);
}

/**
 * The long-distance train of the fixture where the pace is read: 24.7 m/s on the map in every stepped run (126 of 126
 * measured). A replay at another speed, or frames that move the clock by other than their frame time, misses it.
 */
const ICE_SPEED_M_S = 24.7;
const SPEED_TOLERANCE = 0.1;
/** Steps the pace is read over: four seconds of a 30 Hz display. */
const PACE_STEPS = 120;
/**
 * The ground the long-distance train of the fixture runs on near Frankfurt, metres: its shape carries the heights of
 * the real relief, about 110 m. The hills served for the relief rise and fall 20 m about it, so the train runs in
 * cuttings and on banks of the made-up ground, and Follow takes the height over from a map that stands near it.
 */
const GROUND_UNDER_TRAIN_M = 110;
/** A second of a 30 Hz display. */
const SECOND = 30;

/** How long a stepped frame took the page, for the report: the renderer's speed shows here, not in the frames. */
function annotateSteps(began: number): void {
  const each = (Date.now() - began) / PACE_STEPS;
  test
    .info()
    .annotations.push({ type: "steps", description: `${each.toFixed(0)} ms a stepped frame` });
}

async function steppable(page: Page): Promise<void> {
  expect(
    await hasStepping(page),
    "the build carries the stepping hook: build with GERLINES_E2E_HOOKS=on (pnpm e2e and the CI build do)",
  ).toBe(true);
}

/** Steps until Follow has closed on the train: the camera then moves with it and no longer towards it. */
async function settledOnTrain(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const rows = cameraPictures(await steppedFrames(page, SECOND));
        return rows.length < 4 ? Number.POSITIVE_INFINITY : speedOf(rows);
      },
      { timeout: 120_000, intervals: [0] },
    )
    .toBeLessThan(95);
  await steppedFrames(page, SECOND);
}

test("a followed train runs on at an even pace: no picture shows it further back, standing or leaping", async ({
  app,
  page,
}) => {
  test.slow();
  await followRunningTrain(app, page);
  await steppable(page);
  await settledOnTrain(page);
  const began = Date.now();
  const rows = await steppedFrames(page, PACE_STEPS);
  await releaseSteps(page);
  annotateSteps(began);

  const train = trainPictures(rows);
  expect(train.length, "every stepped frame draws the followed train").toBe(PACE_STEPS);
  const drawn = readPace(train);
  expect(
    Math.abs(drawn.speed - ICE_SPEED_M_S) / ICE_SPEED_M_S,
    `the train runs at the fixture's own pace, ${ICE_SPEED_M_S} m/s, not ${drawn.speed.toFixed(1)}`,
  ).toBeLessThan(SPEED_TOLERANCE);
  expect(drawn.backwards, "frames that draw the train further back").toEqual([]);
  expect(drawn.judged, drawn.why).toBe(true);
  expect(drawn.offBeat, `the train drawn: ${drawn.why}`).toBeLessThan(drawn.bound);
  expect(drawn.worst, "every stepped frame draws the train on its beat").toBeLessThan(drawn.bound);

  const camera = readPace(cameraPictures(rows));
  test.info().annotations.push({
    type: "pace",
    description: `train ${drawn.speed.toFixed(1)} m/s, off beat ${drawn.offBeat.toFixed(2)} (worst ${drawn.worst.toFixed(2)}) of ${drawn.bound.toFixed(1)} ms; camera ${camera.offBeat.toFixed(2)} (worst ${camera.worst.toFixed(2)}) ms`,
  });
  expect(camera.speed, "the camera keeps up with the train").toBeCloseTo(drawn.speed, -1);
  expect(camera.backwards, "pictures that show the train further back").toEqual([]);
  expect(camera.offBeat, `the camera: ${camera.why}`).toBeLessThan(camera.bound);
  expect(camera.worst, "every stepped frame moves the camera on its beat").toBeLessThan(
    camera.bound,
  );
});

test("on the relief Follow holds the height its camera looks at, steadily, and gives it back to the map when it ends", async ({
  app,
  page,
}) => {
  test.slow();
  await serveElevation(page, true, GROUND_UNDER_TRAIN_M);
  await followRunningTrain(app, page);
  await steppable(page);
  await showRelief(page);
  await expect
    .poll(
      async () => {
        const rows = await steppedFrames(page, SECOND / 3);
        return rows[rows.length - 1]?.clamped;
      },
      { timeout: 60_000, intervals: [0] },
    )
    .toBe(false);
  await settledOnTrain(page);
  const began = Date.now();
  const rows = cameraPictures(await steppedFrames(page, PACE_STEPS));
  annotateSteps(began);
  expect(rows.every((row) => !row.clamped)).toBe(true);
  const heights = rows.map((row) => row.elevation);
  expect(
    Math.max(...heights) - Math.min(...heights),
    "the camera looks at the hills",
  ).toBeGreaterThan(0);
  for (let i = 1; i < rows.length; i += 1) {
    const dt = ((rows[i] as Picture).time - (rows[i - 1] as Picture).time) / 1000;
    const rise = Math.abs((rows[i] as Picture).elevation - (rows[i - 1] as Picture).elevation);
    expect(rise, `the height stepped by ${rise.toFixed(2)} m in picture ${i}`).toBeLessThanOrEqual(
      0.05 + 12 * dt,
    );
  }
  await releaseSteps(page);

  await follow(page).click();
  await expect(follow(page)).toHaveAttribute("aria-pressed", "false");
  await expect
    .poll(() => page.evaluate(() => window.gerlinesMap?.getCenterClampedToGround()))
    .toBe(true);
});

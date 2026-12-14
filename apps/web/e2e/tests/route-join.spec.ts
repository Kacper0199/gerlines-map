import type { Page } from "@playwright/test";
import { dwellingTrain, FIXTURE } from "../support/fixture.ts";
import { decodePng } from "../support/pixels.ts";
import { type App, expect, test } from "../support/test.ts";

/**
 * A followed train's route parts at the train without turning back, and the passed route draws as a line, never as
 * a band or a wedge across the map. Selected at zoom 11.5 and followed at once, as a reader does: for the three
 * seconds after, while a train that took its full shape glides onto it, every drawn frame is read for the two joints
 * next to the train (the shape's own joints may turn back, as at a terminus), and one picture with the passed route
 * is compared with one without it. The line covers about 0.12 % of the map here; a band from the train to the edge of
 * the map covers about 1 %.
 */
const MAX_TURN_DEG = 150;
const PASSED_SHARE_MAX = 0.005;
const PASSED_LAYER = "selected-route-past";
const WATCH_MS = 3_000;

async function nextFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

/** The share of the map's pixels the passed route changes: a picture with it against one without it. */
async function passedRouteShare(page: Page): Promise<number> {
  const canvas = page.locator("canvas.maplibregl-canvas");
  await nextFrames(page);
  const withRoute = decodePng(await canvas.screenshot());
  await page.evaluate((id) => window.gerlinesLive?.hideLayer(id), PASSED_LAYER);
  await nextFrames(page);
  const without = decodePng(await canvas.screenshot());
  await page.evaluate(() => window.gerlinesLive?.hideLayer(null));
  let changed = 0;
  for (let at = 0; at < withRoute.data.length; at += 4) {
    const difference =
      Math.abs((withRoute.data[at] as number) - (without.data[at] as number)) +
      Math.abs((withRoute.data[at + 1] as number) - (without.data[at + 1] as number)) +
      Math.abs((withRoute.data[at + 2] as number) - (without.data[at + 2] as number));
    if (difference > 24) changed += 1;
  }
  return changed / (withRoute.width * withRoute.height);
}

async function selectAndFollow(app: App, page: Page, style: "dark"): Promise<void> {
  app.tolerate(/\/trains\/(manifest\.json|palette\.png)$/);
  const { train, lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
  await app.open({ style, waitForTrains: false });
  await page.waitForFunction(() => window.gerlinesMap?.loaded() === true, null, {
    timeout: 60_000,
  });
  await app.view(lon, lat, 11.5);
  const near = await page.waitForFunction(
    ([x, y]) => {
      const first = window.gerlinesLive?.trainsNear([x as number, y as number], 1)[0];
      return first !== undefined &&
        Math.hypot(first.lon - (x as number), first.lat - (y as number)) < 1e-3
        ? { lon: first.lon, lat: first.lat }
        : null;
    },
    [lon, lat],
    { timeout: 40_000 },
  );
  const drawn = (await near.jsonValue()) as { lon: number; lat: number };
  await expect.poll(() => page.evaluate(() => window.gerlinesMap?.isMoving())).toBe(false);
  const at = await app.project(drawn.lon, drawn.lat);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByText(`Train ${train.trainNumber}`)).toBeVisible();
  const follow = page.getByRole("button", { name: "Follow" });
  await follow.click();
  await expect(follow).toHaveAttribute("aria-pressed", "true");
}

test("a followed train's route never turns back at the train and its passed route stays a line", async ({
  app,
  page,
}, testInfo) => {
  await selectAndFollow(app, page, "dark");
  const turns = await page.evaluate(
    (watchMs) =>
      new Promise<{ frames: number; largest: number }>((resolve) => {
        const turnAt = (path: number[], i: number) => {
          const cos = Math.cos(((path[i + 1] as number) * Math.PI) / 180);
          const ax = ((path[i] as number) - (path[i - 3] as number)) * cos;
          const ay = (path[i + 1] as number) - (path[i - 2] as number);
          const bx = ((path[i + 3] as number) - (path[i] as number)) * cos;
          const by = (path[i + 4] as number) - (path[i + 1] as number);
          const a = Math.hypot(ax, ay);
          const b = Math.hypot(bx, by);
          if (a === 0 || b === 0) return 0;
          return (
            (Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (a * b)))) * 180) / Math.PI
          );
        };
        let frames = 0;
        let largest = 0;
        const started = performance.now();
        const atTrain = (route: { passed: number[]; ahead: number[] }) =>
          Math.max(
            route.passed.length >= 9 ? turnAt(route.passed, route.passed.length - 6) : 0,
            route.ahead.length >= 9 ? turnAt(route.ahead, 3) : 0,
          );
        const step = () => {
          const route = window.gerlinesLive?.drawnRoute();
          frames += route ? 1 : 0;
          largest = Math.max(largest, route ? atTrain(route) : 0);
          if (performance.now() - started < watchMs) requestAnimationFrame(step);
          else resolve({ frames, largest });
        };
        requestAnimationFrame(step);
      }),
    WATCH_MS,
  );
  const share = await passedRouteShare(page);
  testInfo.annotations.push({
    type: "passed route",
    description: `${turns.frames} frames, largest turn at the train ${turns.largest.toFixed(1)} degrees, pixel share ${share.toFixed(4)}`,
  });
  expect(turns.frames, "frames with the route drawn").toBeGreaterThan(0);
  expect(turns.largest).toBeLessThanOrEqual(MAX_TURN_DEG);
  expect(share, "the passed route is drawn").toBeGreaterThan(0);
  expect(share).toBeLessThan(PASSED_SHARE_MAX);
});

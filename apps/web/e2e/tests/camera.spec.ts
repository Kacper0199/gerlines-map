import type { Page } from "@playwright/test";
import { dwellingTrain, FIXTURE } from "../support/fixture.ts";
import { type App, AUTO_FOLLOW_KEY, expect, test } from "../support/test.ts";

/**
 * The suite runs under reduced motion, where Follow stays north up and nothing travels by itself: these flows are
 * about the camera in motion. Where a flow asks what Follow does, it reads where Follow is heading (`aim`: its view
 * and the zoom it eases to) and that the camera has set off, not that the springs have arrived: under software GL a
 * frame takes a third of a second and the rig steps at most 100 ms a frame, so an arrival takes three times as long.
 */
test.use({ reducedMotion: "no-preference" });

function aim(page: Page) {
  return page.evaluate(
    () =>
      window.gerlinesLive?.follow() ?? { following: false, view: "behind" as const, zoom: null },
  );
}

test("the map stays with a selected train the reader zoomed in on, until they drag it away", async ({
  app,
  page,
}) => {
  await page.addInitScript((key) => window.localStorage.setItem(key, "on"), AUTO_FOLLOW_KEY);
  const { lon, lat } = await select(app, page);
  await page.waitForTimeout(600);
  expect((await pose(page)).owner).toBe("selection");
  await expect(follow(page)).toHaveAttribute("aria-pressed", "false");

  await page.evaluate(
    (target) => window.gerlinesMap?.jumpTo({ center: [target.lon, target.lat], zoom: 16 }),
    { lon, lat },
  );
  await expect(follow(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("radio", { name: "North up" })).toBeChecked();
  const travelling = await pose(page);
  expect(travelling.owner).toBe("follow");
  expect(travelling.zoom).toBeCloseTo(16, 1);
  expect(Math.abs(travelling.bearing)).toBeLessThan(0.5);
  expect(await page.evaluate(() => window.localStorage.getItem("gerlines-follow-view"))).toBeNull();

  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  const from = { x: Math.round(size.width * 0.62), y: Math.round(size.height * 0.45) };
  await page.mouse.move(from.x, from.y);
  await page.mouse.wheel(0, -200);
  await expect.poll(async () => (await aim(page)).zoom ?? 0).toBeGreaterThan(16.3);
  await expect.poll(async () => (await pose(page)).zoom).toBeGreaterThan(travelling.zoom + 0.02);
  expect((await pose(page)).owner).toBe("follow");

  await page.mouse.down();
  for (let step = 1; step <= 4; step += 1) await page.mouse.move(from.x - step * 20, from.y);
  await page.mouse.up();
  await expect(follow(page)).toHaveAttribute("aria-pressed", "false");
  await page.waitForTimeout(500);
  await expect(follow(page)).toHaveAttribute("aria-pressed", "false");
  expect((await pose(page)).owner).toBe("selection");
});

interface Pose {
  readonly owner: string;
  readonly zoom: number;
  readonly bearing: number;
  readonly pitch: number;
  readonly lng: number;
  readonly lat: number;
  readonly maxZoom: number;
}

function pose(page: Page): Promise<Pose> {
  return page.evaluate(() => {
    const map = window.gerlinesMap;
    const centre = map?.getCenter();
    return {
      owner: window.gerlinesLive?.cameraOwner() ?? "",
      zoom: map?.getZoom() ?? Number.NaN,
      bearing: map?.getBearing() ?? Number.NaN,
      pitch: map?.getPitch() ?? Number.NaN,
      lng: centre?.lng ?? Number.NaN,
      lat: centre?.lat ?? Number.NaN,
      maxZoom: map?.getMaxZoom() ?? Number.NaN,
    };
  });
}

async function rested(page: Page): Promise<void> {
  await page.waitForFunction(() => window.gerlinesMap?.isMoving() === false);
}

/**
 * A point of the free map area, clear of the panel, the map buttons and the dock, where a click picks nothing: the
 * map's own picking finds no train or car there. It starts 260 px right of and 120 px above `near` and looks on a
 * grid from there, since a train of the fixture can stand at the first spot.
 */
async function bareSpot(page: Page, near: { x: number; y: number }) {
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  const spot = await page.evaluate(
    ({ near, size }) => {
      const free = {
        left: 424 + 48,
        right: size.width - 68 - 48,
        top: 24 + 48,
        bottom: size.height - 104 - 48,
      };
      const spots = [{ x: near.x + 260, y: near.y - 120 }];
      for (let y = free.top; y <= free.bottom; y += 60) {
        for (let x = free.left; x <= free.right; x += 60) spots.push({ x, y });
      }
      return (
        spots.find(
          ({ x, y }) =>
            x >= free.left &&
            x <= free.right &&
            y >= free.top &&
            y <= free.bottom &&
            Math.hypot(x - near.x, y - near.y) > 120 &&
            window.gerlinesLive?.pickedLayerAt(x, y) === null,
        ) ?? null
      );
    },
    { near, size },
  );
  expect(spot, "a spot of the free map area where a click picks nothing").not.toBeNull();
  return spot as { x: number; y: number };
}

/**
 * Selects the regional train of the fixture by a click on the map at zoom 14 and waits for its card and flight. It
 * does not wait for every train of the country first, only for the one it wants to be in the frame.
 */
async function select(app: App, page: Page) {
  app.tolerate(/\/trains\/(manifest\.json|palette\.png)$/);
  const { train, lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
  await app.open({ waitForTrains: false });
  await page.waitForFunction(() => window.gerlinesMap?.loaded() === true, null, {
    timeout: 60_000,
  });
  await app.view(lon, lat, 14);
  const before = await pose(page);
  await page.waitForFunction(
    ([x, y]) => {
      const near = window.gerlinesLive?.trainsNear([x as number, y as number], 1)[0];
      return (
        near !== undefined && Math.hypot(near.lon - (x as number), near.lat - (y as number)) < 1e-4
      );
    },
    [lon, lat],
    { timeout: 40_000 },
  );
  const at = await app.project(lon, lat);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByText(`Train ${train.trainNumber}`)).toBeVisible();
  await expect.poll(async () => (await pose(page)).owner).toBe("selection");
  await rested(page);
  return { lon, lat, before };
}

const follow = (page: Page) => page.getByRole("button", { name: "Follow" });

test("Follow comes close, its views turn the map, and closing the card returns the view of before", async ({
  app,
  page,
}) => {
  const { before } = await select(app, page);
  await follow(page).click();
  await expect(follow(page)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await pose(page)).owner).toBe("follow");
  await expect.poll(async () => (await aim(page)).zoom ?? 0).toBeCloseTo(18.2, 1);
  await expect.poll(async () => (await pose(page)).zoom).toBeGreaterThan(before.zoom + 0.2);
  expect((await pose(page)).maxZoom).toBe(20);
  expect((await aim(page)).view).toBe("behind");

  const views = page.getByRole("radiogroup", { name: "Camera" });
  await expect(views.getByRole("radio", { name: "Behind" })).toBeChecked();
  await expect.poll(async () => Math.abs((await pose(page)).bearing)).toBeGreaterThan(5);
  await views.getByText("North up").click();
  await expect(views.getByRole("radio", { name: "North up" })).toBeChecked();
  expect((await aim(page)).view).toBe("north");
  let furthest = 0;
  await expect
    .poll(async () => {
      const now = Math.abs((await pose(page)).bearing);
      furthest = Math.max(furthest, now);
      return furthest - now;
    })
    .toBeGreaterThan(1);

  await views.getByText("Around").click();
  await expect(views.getByRole("radio", { name: "Around" })).toBeChecked();
  expect((await aim(page)).view).toBe("around");
  const turning = await pose(page);
  await expect
    .poll(async () => Math.abs((await pose(page)).bearing - turning.bearing))
    .toBeGreaterThan(0.3);
  expect(await page.evaluate(() => window.localStorage.getItem("gerlines-follow-view"))).toBe(
    "around",
  );

  await follow(page).click();
  await expect(follow(page)).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await pose(page)).owner).toBe("selection");
  await expect
    .poll(async () => (await pose(page)).zoom, { timeout: 15_000 })
    .toBeLessThanOrEqual(17.01);
  await rested(page);

  await page.getByRole("button", { name: /^Back/ }).first().click();
  await expect.poll(async () => (await pose(page)).owner).toBe("free");
  await expect
    .poll(async () => (await pose(page)).zoom, { timeout: 15_000 })
    .toBeCloseTo(before.zoom, 2);
  await rested(page);
  const after = await pose(page);
  expect(after.lng).toBeCloseTo(before.lng, 5);
  expect(after.lat).toBeCloseTo(before.lat, 5);
  expect(after.pitch).toBe(0);
  expect(after.bearing).toBeCloseTo(0, 5);
  expect(after.maxZoom).toBe(17);
});

test("a Command drag turns the view around the selected train and a plain drag gives the map back", async ({
  app,
  page,
}) => {
  await select(app, page);
  await page.evaluate(() => {
    const counter = window as unknown as { dragStarts: number };
    counter.dragStarts = 0;
    window.gerlinesMap?.on("dragstart", () => {
      counter.dragStarts += 1;
    });
  });
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  const from = { x: Math.round(size.width * 0.62), y: Math.round(size.height * 0.45) };
  const drag = async (dx: number) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let step = 1; step <= 4; step += 1) {
      await page.mouse.move(from.x + (dx * step) / 4, from.y);
    }
    await page.waitForTimeout(150);
    await page.mouse.up();
  };

  await page.keyboard.down("Meta");
  await drag(100);
  await page.keyboard.up("Meta");
  await expect(follow(page)).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await pose(page)).bearing, { timeout: 10_000 })
    .toBeGreaterThan(45);
  const turned = await pose(page);
  expect(turned.owner).toBe("follow");
  expect(turned.zoom).toBeCloseTo(14, 1);
  expect(await page.evaluate(() => (window as unknown as { dragStarts: number }).dragStarts)).toBe(
    0,
  );
  await expect(page.getByRole("radio", { name: "North up" })).toBeChecked();

  await drag(-60);
  await expect(follow(page)).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await pose(page)).owner).toBe("selection");
  await expect
    .poll(async () => Math.abs((await pose(page)).bearing), { timeout: 10_000 })
    .toBeLessThan(0.5);
  expect(await page.evaluate(() => (window as unknown as { dragStarts: number }).dragStarts)).toBe(
    1,
  );
});

/**
 * The fixture's fastest train runs at about 31 m/s. Replayed at twice the speed of the plan it crosses the map at
 * 60 m/s and more, the pace of an ICE at 220 km/h, which is what the camera has to keep up with.
 */
const REPLAY_SPEED = 2;

/** The first train found at 55 m/s or more on the map; the fixture's fast runs brake and start, so it looks again. */
async function fastTrain(page: Page) {
  let found: Awaited<ReturnType<typeof movingTrains>>[number] | undefined;
  await expect
    .poll(
      async () => {
        found = (await movingTrains(page)).find((train) => train.speed >= 55);
        return found?.speed ?? 0;
      },
      { timeout: 60_000 },
    )
    .toBeGreaterThanOrEqual(55);
  if (!found) throw new Error("no train at 55 m/s in the fixture");
  return found;
}

/** The trains of a replay that runs, with the speed each made on the map over a second, fastest first. */
async function movingTrains(page: Page) {
  const sample = () => page.evaluate(() => window.gerlinesLive?.trainsNear([10, 51], 5000) ?? []);
  const first = new Map((await sample()).map((train) => [train.id, train]));
  const began = Date.now();
  await page.waitForTimeout(1000);
  const seconds = (Date.now() - began) / 1000;
  return (await sample())
    .flatMap((train) => {
      const before = first.get(train.id);
      if (!before) return [];
      const east = (train.lon - before.lon) * 111_195 * Math.cos((train.lat * Math.PI) / 180);
      const north = (train.lat - before.lat) * 111_195;
      return [{ ...train, speed: Math.hypot(east, north) / seconds }];
    })
    .sort((a, b) => b.speed - a.speed);
}

async function headOf(page: Page, id: string) {
  return page.evaluate((wanted) => {
    const map = window.gerlinesMap;
    const centre = map?.getCenter();
    const near = window.gerlinesLive?.trainsNear([centre?.lng ?? 0, centre?.lat ?? 0], 400) ?? [];
    const train = near.find((entry) => entry.id === wanted);
    const point = train ? map?.project([train.lon, train.lat]) : undefined;
    return point ? { x: point.x, y: point.y } : null;
  }, id);
}

/**
 * One turn of the wheel that the map counts as a whole zoom level. Under software GL each wheel event costs more than
 * a second, so the flow sends few and big ones: five take the map from zoom 11.5 past 15.5, as some twenty notches of
 * a mouse do.
 */
const LEVEL_NOTCH = -2400;

test("the wheel on a train at 55 m/s or more starts Follow while the map is still on its way in", async ({
  app,
  page,
}) => {
  app.tolerate(/\/trains\/(manifest\.json|palette\.png)$/);
  app.tolerate(/\/api\/v1\/live\/keys\/\d+$/);
  await page.addInitScript((key) => window.localStorage.setItem(key, "on"), AUTO_FOLLOW_KEY);
  await app.open({ query: { replay: String(REPLAY_SPEED) }, waitForTrains: false });
  await page.waitForFunction(() => window.gerlinesMap?.loaded() === true, null, {
    timeout: 60_000,
  });
  const fast = await fastTrain(page);
  test.info().annotations.push({ type: "train", description: `${fast.speed.toFixed(1)} m/s` });

  await app.view(fast.lon, fast.lat, 11.5);
  await expect(async () => {
    const at = await headOf(page, fast.id);
    if (!at) throw new Error("the train is not drawn");
    await page.mouse.click(at.x, at.y);
    await expect(follow(page)).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await expect.poll(async () => (await pose(page)).owner).toBe("selection");
  await rested(page);
  await expect(follow(page)).toHaveAttribute("aria-pressed", "false");
  const from = (await pose(page)).zoom;
  expect(from).toBeCloseTo(11.5, 1);

  await page.evaluate(() => {
    const seen = window as unknown as { followBeganAt?: number };
    const watch = window.setInterval(() => {
      if (!window.gerlinesLive?.follow().following) return;
      seen.followBeganAt = window.gerlinesMap?.getZoom() ?? Number.NaN;
      window.clearInterval(watch);
    }, 10);
  });
  const start = await headOf(page, fast.id);
  if (!start) throw new Error("the selected train is not drawn");
  await page.mouse.move(start.x, start.y);
  for (let notch = 0; notch < 5; notch += 1) await page.mouse.wheel(0, LEVEL_NOTCH);

  await expect(follow(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("radio", { name: "North up" })).toBeChecked();
  expect((await pose(page)).owner).toBe("follow");
  expect((await aim(page)).zoom ?? 0).toBeGreaterThanOrEqual(15.5);
  const beganAt = await page.evaluate(
    () => (window as unknown as { followBeganAt?: number }).followBeganAt ?? Number.NaN,
  );
  expect(beganAt).toBeGreaterThan(from + 1);
  expect(beganAt).toBeLessThan(15.5);

  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  for (let look = 0; look < 2; look += 1) {
    await page.waitForTimeout(600);
    const head = await headOf(page, fast.id);
    expect(head, `look ${look}`).not.toBeNull();
    expect(head?.x, `look ${look}`).toBeGreaterThan(424);
    expect(head?.x, `look ${look}`).toBeLessThan(size.width - 68);
    expect(head?.y, `look ${look}`).toBeGreaterThan(24);
    expect(head?.y, `look ${look}`).toBeLessThan(size.height - 104);
  }
  expect((await pose(page)).owner).toBe("follow");
});

test("a click on the followed train or on the empty map keeps Follow, the keys work from the page, and Escape ends Follow before it closes the card", async ({
  app,
  page,
}) => {
  const { lon, lat } = await select(app, page);
  await follow(page).click();
  await expect.poll(async () => (await pose(page)).owner).toBe("follow");
  await expect.poll(async () => (await aim(page)).zoom ?? 0).toBeCloseTo(18.2, 1);

  const at = await app.project(lon, lat);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(350);
  await expect(follow(page)).toHaveAttribute("aria-pressed", "true");
  const empty = await bareSpot(page, at);
  await page.mouse.click(empty.x, empty.y);
  await page.waitForTimeout(350);
  await expect(follow(page)).toHaveAttribute("aria-pressed", "true");
  expect((await pose(page)).owner).toBe("follow");
  await expect(page.getByText(/^Train \d+/).first()).toBeVisible();

  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  const views = page.getByRole("radiogroup", { name: "Camera" });
  const stored = () => page.evaluate(() => window.localStorage.getItem("gerlines-follow-view"));
  await page.keyboard.press("o");
  await expect(views.getByRole("radio", { name: "Around" })).toBeChecked();
  expect(await stored()).toBe("around");
  await page.keyboard.press("c");
  await expect(views.getByRole("radio", { name: "Behind" })).toBeChecked();
  await page.keyboard.press("n");
  await expect(views.getByRole("radio", { name: "North up" })).toBeChecked();
  expect((await aim(page)).view).toBe("north");
  expect(await stored()).toBe("around");
  await page.keyboard.press("n");
  await expect(views.getByRole("radio", { name: "Behind" })).toBeChecked();

  await page.evaluate(() => {
    const field = document.createElement("input");
    field.setAttribute("aria-label", "A field of the test");
    document.body.append(field);
    field.focus();
  });
  await page.keyboard.press("o");
  await page.keyboard.press("f");
  await page.waitForTimeout(300);
  await expect(views.getByRole("radio", { name: "Behind" })).toBeChecked();
  await expect(follow(page)).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => document.querySelector("body > input")?.remove());
  await page.keyboard.press("f");
  await expect(follow(page)).toHaveAttribute("aria-pressed", "false");

  await page.keyboard.press("f");
  await expect(follow(page)).toHaveAttribute("aria-pressed", "true");
  await follow(page).focus();
  await page.keyboard.press("Escape");
  await expect(follow(page)).toHaveAttribute("aria-pressed", "false");
  await expect(follow(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(follow(page)).toHaveCount(0);
});

test("Ctrl and the right button turn the view only once they drag, Shift with the wheel turns it too, and the menu stays away just for the drag", async ({
  app,
  page,
}) => {
  await select(app, page);
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  const from = { x: Math.round(size.width * 0.62), y: Math.round(size.height * 0.45) };
  const menuBlocked = () =>
    page.evaluate(() => {
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      window.gerlinesMap?.getContainer().dispatchEvent(event);
      return event.defaultPrevented;
    });
  expect(await menuBlocked()).toBe(false);

  await page.keyboard.down("Control");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.waitForTimeout(250);
  expect(await menuBlocked()).toBe(true);
  await page.mouse.up();
  await page.keyboard.up("Control");
  await page.waitForTimeout(700);
  await expect(follow(page)).toHaveAttribute("aria-pressed", "false");
  expect((await pose(page)).owner).toBe("selection");
  expect(await menuBlocked()).toBe(false);

  await page.keyboard.down("Control");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let step = 1; step <= 4; step += 1) await page.mouse.move(from.x + step * 20, from.y);
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect(follow(page)).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await pose(page)).bearing, { timeout: 10_000 })
    .toBeGreaterThan(35);

  const before = (await pose(page)).bearing;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button: "right" });
  for (let step = 1; step <= 4; step += 1) await page.mouse.move(from.x - step * 20, from.y);
  expect(await menuBlocked()).toBe(true);
  await page.waitForTimeout(150);
  await page.mouse.up({ button: "right" });
  expect(await menuBlocked()).toBe(true);
  await expect
    .poll(async () => (await pose(page)).bearing, { timeout: 10_000 })
    .toBeLessThan(before - 30);
  await expect(follow(page)).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(700);
  expect(await menuBlocked()).toBe(false);

  await rested(page);
  const still = await pose(page);
  await page.keyboard.down("Shift");
  for (let notch = 0; notch < 2; notch += 1) await page.mouse.wheel(0, 120);
  await page.keyboard.up("Shift");
  await expect
    .poll(async () => Math.abs((await pose(page)).bearing - still.bearing), { timeout: 10_000 })
    .toBeGreaterThan(15);
  expect((await pose(page)).zoom).toBeCloseTo(still.zoom, 1);
  expect((await pose(page)).owner).toBe("follow");
});

test("a selected train seen from zoom 14 stays on the map by a slow pan, without Follow, until the reader drags", async ({
  app,
  page,
}) => {
  app.tolerate(/\/trains\/(manifest\.json|palette\.png)$/);
  app.tolerate(/\/api\/v1\/live\/keys\/\d+$/);
  await page.addInitScript((key) => window.localStorage.setItem(key, "on"), AUTO_FOLLOW_KEY);
  await app.open({ query: { replay: String(REPLAY_SPEED) }, waitForTrains: false });
  await page.waitForFunction(() => window.gerlinesMap?.loaded() === true, null, {
    timeout: 60_000,
  });
  const fast = await fastTrain(page);
  await app.view(fast.lon, fast.lat, 14.4);
  await expect(async () => {
    const at = await headOf(page, fast.id);
    if (!at) throw new Error("the train is not drawn");
    await page.mouse.click(at.x, at.y);
    await expect(follow(page)).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await expect.poll(async () => (await pose(page)).owner).toBe("selection");
  await rested(page);
  const start = await pose(page);
  expect(start.zoom).toBeGreaterThan(13);
  expect(start.zoom).toBeLessThan(15.5);

  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  const free = { left: 424, right: size.width - 68, top: 24, bottom: size.height - 104 };
  const edge = free.right - 0.1 * (free.right - free.left);
  const head = await headOf(page, fast.id);
  if (!head) throw new Error("the selected train is not drawn");
  await page.evaluate(
    (by) => window.gerlinesMap?.panBy([by, 0], { duration: 0 }),
    head.x - (free.right - 12),
  );
  await expect
    .poll(async () => (await headOf(page, fast.id))?.x ?? Number.NaN, { timeout: 15_000 })
    .toBeLessThan(edge + 16);
  for (let look = 0; look < 2; look += 1) {
    await page.waitForTimeout(1000);
    const now = await headOf(page, fast.id);
    expect(now, `look ${look}`).not.toBeNull();
    expect(now?.x, `look ${look}`).toBeGreaterThan(free.left);
    expect(now?.x, `look ${look}`).toBeLessThan(edge + 16);
    expect(now?.y, `look ${look}`).toBeGreaterThan(free.top);
    expect(now?.y, `look ${look}`).toBeLessThan(free.bottom);
  }
  const kept = await pose(page);
  await expect(follow(page)).toHaveAttribute("aria-pressed", "false");
  expect(kept.owner).toBe("selection");
  expect(kept.zoom).toBeCloseTo(start.zoom, 3);
  expect(kept.bearing).toBeCloseTo(start.bearing, 3);

  const from = { x: Math.round(size.width * 0.62), y: Math.round(size.height * 0.45) };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let step = 1; step <= 4; step += 1) await page.mouse.move(from.x - step * 20, from.y);
  await page.mouse.up();
  await rested(page);
  await page.waitForTimeout(400);
  const dragged = await pose(page);
  await page.waitForTimeout(1500);
  const later = await pose(page);
  expect(later.lng).toBeCloseTo(dragged.lng, 6);
  expect(later.lat).toBeCloseTo(dragged.lat, 6);
});

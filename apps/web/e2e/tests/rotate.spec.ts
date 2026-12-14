import type { Page } from "@playwright/test";
import { dwellingTrain, FIXTURE } from "../support/fixture.ts";
import { type App, expect, test } from "../support/test.ts";

/**
 * The map turns by hand with Command (Mac) or Ctrl and the main button, flat or tilted, with no train selected; the
 * compass turns it back north and its needle shows the bearing. A tilted map comes as close as Follow does, a flat
 * one stays at its own closest zoom. The suite runs under reduced motion: a turn has no glide, so it ends where the
 * pointer let go.
 */

interface Pose {
  readonly owner: string;
  readonly zoom: number;
  readonly maxZoom: number;
  readonly bearing: number;
  readonly pitch: number;
  readonly lng: number;
  readonly lat: number;
  readonly needle: string;
}

function pose(page: Page): Promise<Pose> {
  return page.evaluate(() => {
    const map = window.gerlinesMap;
    const centre = map?.getCenter();
    const needle = document.querySelector<SVGElement>('[data-slot="compass-needle"]');
    return {
      owner: window.gerlinesLive?.cameraOwner() ?? "",
      zoom: map?.getZoom() ?? Number.NaN,
      maxZoom: map?.getMaxZoom() ?? Number.NaN,
      bearing: map?.getBearing() ?? Number.NaN,
      pitch: map?.getPitch() ?? Number.NaN,
      lng: centre?.lng ?? Number.NaN,
      lat: centre?.lat ?? Number.NaN,
      needle: needle?.style.transform ?? "",
    };
  });
}

async function rested(page: Page): Promise<void> {
  await page.waitForFunction(() => window.gerlinesMap?.isMoving() === false);
}

async function countDrags(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const counter = window as unknown as { dragStarts: number };
    counter.dragStarts = 0;
    window.gerlinesMap?.on("dragstart", () => {
      counter.dragStarts += 1;
    });
  });
  return () => page.evaluate(() => (window as unknown as { dragStarts: number }).dragStarts);
}

async function drag(page: Page, key: "Meta" | "Control" | null, dx: number, dy = 0) {
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  const from = { x: Math.round(size.width * 0.62), y: Math.round(size.height * 0.45) };
  if (key) await page.keyboard.down(key);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let step = 1; step <= 4; step += 1) {
    await page.mouse.move(from.x + (dx * step) / 4, from.y + (dy * step) / 4);
  }
  await page.waitForTimeout(150);
  await page.mouse.up();
  if (key) await page.keyboard.up(key);
}

async function openAt(app: App, page: Page, lon: number, lat: number, zoom: number) {
  app.tolerate(/\/trains\/(manifest\.json|palette\.png)$/);
  await app.open({ waitForTrains: false });
  await page.waitForFunction(() => window.gerlinesMap?.loaded() === true, null, {
    timeout: 60_000,
  });
  await app.view(lon, lat, zoom);
}

test("a Command drag turns a flat map with no train selected, the needle turns with it and the compass turns it back", async ({
  app,
  page,
}) => {
  await openAt(app, page, 8.68, 50.11, 11);
  const drags = await countDrags(page);
  const before = await pose(page);
  expect(before.owner).toBe("free");
  expect(before.needle).toBe("rotate(0deg)");

  await drag(page, "Meta", 80);
  await rested(page);
  const turned = await pose(page);
  expect(turned.bearing).toBeCloseTo(40, 0);
  expect(turned.pitch).toBe(0);
  expect(turned.owner).toBe("free");
  expect(turned.lng).toBeCloseTo(before.lng, 6);
  expect(turned.lat).toBeCloseTo(before.lat, 6);
  expect(turned.needle).toBe(`rotate(${-turned.bearing}deg)`);
  expect(await drags()).toBe(0);

  await drag(page, "Control", -40);
  await rested(page);
  expect((await pose(page)).bearing).toBeCloseTo(20, 0);

  await page.getByRole("button", { name: "North up" }).click();
  await expect.poll(async () => Math.abs((await pose(page)).bearing)).toBeLessThan(0.01);
  await rested(page);
  const north = await pose(page);
  expect(north.needle).toBe("rotate(0deg)");
  expect(north.pitch).toBe(0);
  expect(north.zoom).toBeCloseTo(11, 5);
});

test("a Command press that does not move turns nothing, and a plain drag still pans", async ({
  app,
  page,
}) => {
  await openAt(app, page, 8.68, 50.11, 11);
  const drags = await countDrags(page);
  await drag(page, "Meta", 2);
  await rested(page);
  expect((await pose(page)).bearing).toBe(0);
  const before = await pose(page);
  await drag(page, null, 120);
  await rested(page);
  const after = await pose(page);
  expect(after.bearing).toBe(0);
  expect(after.lng).toBeLessThan(before.lng);
  expect(await drags()).toBe(1);
});

test("a tilted map comes as close as Follow, and the closest zoom falls back without a jump once it lies flat", async ({
  app,
  page,
}) => {
  const { train, lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
  await openAt(app, page, lon, lat, 14);
  expect((await pose(page)).maxZoom).toBe(17);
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
  await expect.poll(async () => (await pose(page)).pitch).toBeGreaterThan(1);
  expect((await pose(page)).maxZoom).toBe(20);
  await rested(page);

  await page.evaluate(() => window.gerlinesMap?.jumpTo({ zoom: 19.5 }));
  const close = await pose(page);
  expect(close.zoom).toBeCloseTo(19.5, 5);
  expect(close.owner).toBe("selection");

  await page.keyboard.press("Escape");
  await expect.poll(async () => (await pose(page)).owner).toBe("free");
  await expect.poll(async () => (await pose(page)).pitch, { timeout: 10_000 }).toBe(0);
  await rested(page);
  const flat = await pose(page);
  expect(flat.zoom).toBeLessThanOrEqual(17.0001);
  expect(flat.maxZoom).toBe(17);

  await page.evaluate(() => window.gerlinesMap?.jumpTo({ pitch: 40 }));
  expect((await pose(page)).maxZoom).toBe(17);
});

test("the soft bounds hold a turned map: a drag past the edge comes back to it", async ({
  app,
  page,
}) => {
  await openAt(app, page, 14.6, 51.1, 8);
  await page.evaluate(() => window.gerlinesMap?.jumpTo({ bearing: 90 }));
  await rested(page);
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  // The drag lets go on the map, above the time dock: MapLibre ends a pan at a release over its own canvas.
  const from = { x: Math.round(size.width * 0.62), y: 100 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let step = 1; step <= 12; step += 1) await page.mouse.move(from.x, from.y + step * 50);
  const stretched = await pose(page);
  await page.mouse.up();
  await rested(page);
  const back = await pose(page);
  expect(stretched.lng).toBeGreaterThan(16);
  expect(back.lng).toBeLessThan(stretched.lng);
  expect(back.lng).toBeLessThan(15.99);
  expect(back.lng).toBeGreaterThan(15.9);
  expect(back.bearing).toBeCloseTo(90, 5);
});

test("a drag let go over the time dock ends there, with no move of the pointer after it", async ({
  app,
  page,
}) => {
  await openAt(app, page, 10.0, 51.0, 8);
  await rested(page);
  const dock = await page.locator("[data-slot=time-dock]").boundingBox();
  if (!dock) throw new Error("no time dock");
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  const from = { x: Math.round(dock.x + dock.width / 2), y: Math.round(size.height * 0.3) };
  const to = { x: from.x, y: Math.round(dock.y + dock.height / 2) };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step += 1) {
    await page.mouse.move(from.x, from.y + ((to.y - from.y) * step) / 10);
  }
  expect(await page.evaluate(() => window.gerlinesMap?.dragPan.isActive())).toBe(true);
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.gerlinesMap?.dragPan.isActive()), { timeout: 3_000 })
    .toBe(false);
  await rested(page);
});

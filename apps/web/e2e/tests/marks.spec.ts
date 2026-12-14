import type { Page } from "@playwright/test";
import { dwellingTrain, FIXTURE } from "../support/fixture.ts";
import { colourBox, hasSolidBlock, headingGap, readArrow } from "../support/mark-reader.ts";
import { decodePng, type Picture, type Rgb } from "../support/pixels.ts";
import { expect, test } from "../support/test.ts";

const LABEL_MODE_KEY = "gerlines.labelMode";
const SELECTION_RGB: Rgb = [255, 176, 0];
const SCALE = 2;
/** The left panel and the map's buttons cover the map's edges at 1440x900: marks are read between them. */
const CLEAR = { left: 600, top: 80, right: 1320, bottom: 780 };
/**
 * The most a single arrow read from a screenshot may stand off its track. The reader matches a shape of about 40
 * pixels and is good to a degree or two; a mark turned by the map's bearing, the fault this guards, is off by that
 * bearing. The median of a view has to stay within 1.5 degrees.
 */
const ARROW_GAP_DEGREES = 3;

test.use({ deviceScaleFactor: SCALE });

interface Camera {
  readonly lon: number;
  readonly lat: number;
  readonly zoom: number;
  readonly bearing: number;
  readonly pitch: number;
}

/** Places the camera at any bearing and tilt, as Follow and a tilted style do, and waits until the map has drawn it. */
async function look(page: Page, camera: Camera): Promise<void> {
  await page.evaluate((to) => {
    const map = window.gerlinesMap;
    map?.setMaxPitch(60);
    map?.jumpTo({ center: [to.lon, to.lat], zoom: to.zoom, bearing: to.bearing, pitch: to.pitch });
  }, camera);
  await page.waitForFunction(
    () => {
      const map = window.gerlinesMap;
      return map !== undefined && !map.isMoving() && map.areTilesLoaded();
    },
    null,
    { timeout: 60_000 },
  );
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

interface PlacedTrain {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  /** Where a step along the train's track lands on screen, degrees clockwise from up. */
  readonly heading: number;
  readonly colour: Rgb;
}

/** The opaque day trains between the panels, each with no other train within `alone` pixels. */
async function loneTrains(page: Page, alone: number): Promise<PlacedTrain[]> {
  const placed = await page.evaluate(() => {
    const map = window.gerlinesMap;
    const centre = map?.getCenter();
    const trains = window.gerlinesLive?.trainsNear([centre?.lng ?? 0, centre?.lat ?? 0], 400) ?? [];
    return trains.flatMap((train) => {
      const at = map?.project([train.lon, train.lat]);
      const turn = (train.bearing * Math.PI) / 180;
      const east = (Math.sin(turn) * 0.0003) / Math.cos((train.lat * Math.PI) / 180);
      const ahead = map?.project([train.lon + east, train.lat + Math.cos(turn) * 0.0003]);
      if (!(at && ahead)) return [];
      const heading = (Math.atan2(ahead.x - at.x, at.y - ahead.y) * 180) / Math.PI;
      const [red, green, blue, alpha] = train.colour;
      const colour: [number, number, number] = [red, green, blue];
      return [
        {
          id: train.id,
          x: at.x,
          y: at.y,
          heading,
          colour,
          plain: alpha === 255 && train.group === 0,
        },
      ];
    });
  });
  return placed.filter(
    (train) =>
      train.plain &&
      train.x > CLEAR.left &&
      train.x < CLEAR.right &&
      train.y > CLEAR.top &&
      train.y < CLEAR.bottom &&
      placed.every(
        (other) => other === train || Math.hypot(other.x - train.x, other.y - train.y) >= alone,
      ),
  );
}

async function picture(page: Page, clip?: { x: number; y: number; width: number; height: number }) {
  return decodePng(await page.screenshot({ scale: "device", ...(clip ? { clip } : {}) }));
}

function arrowSize(zoom: number): number {
  return zoom >= 13 ? 24 + ((zoom - 13) / 4) * 10 : 13 + ((zoom - 9.5) / 3.5) * 11;
}

test("every train arrow points along its track on screen at bearings 0, 90 and 217 and tilts 0, 45 and 60", async ({
  app,
  page,
}) => {
  test.setTimeout(480_000);
  const zoom = 12.6;
  await page.addInitScript((key) => window.localStorage.setItem(key, "off"), LABEL_MODE_KEY);
  await app.open();
  for (const pitch of [0, 45, 60]) {
    for (const bearing of [0, 90, 217]) {
      const view = `bearing ${bearing}, tilt ${pitch}`;
      await look(page, { ...FIXTURE.city, zoom, bearing, pitch });
      const trains = await loneTrains(page, arrowSize(zoom) * 1.5);
      const shot = await picture(page);
      const gaps = trains
        .flatMap((train) => {
          const place = { x: train.x * SCALE, y: train.y * SCALE };
          const arrow = readArrow(shot, place, arrowSize(zoom) * SCALE, train.colour);
          return arrow && arrow.fit >= 0.75 ? [headingGap(arrow.heading, train.heading)] : [];
        })
        .sort((a, b) => a - b);
      expect(gaps.length, `lone arrows read at ${view}`).toBeGreaterThanOrEqual(3);
      expect(gaps[Math.floor(gaps.length / 2)], `median gap at ${view}`).toBeLessThanOrEqual(1.5);
      expect(gaps.at(-1), `largest gap at ${view}`).toBeLessThanOrEqual(ARROW_GAP_DEGREES);
    }
  }
});

test("a train dot stays a round dot of several pixels on a map tilted to 60 degrees, near and far", async ({
  app,
  page,
}) => {
  test.slow();
  await app.open();
  const far = { lon: FIXTURE.city.lon, lat: FIXTURE.city.lat - 0.35 };
  const views = [
    { ...FIXTURE.city, bearing: 0 },
    { ...far, bearing: 0 },
    { ...FIXTURE.city, bearing: 140 },
  ];
  for (const view of views) {
    await look(page, { ...view, zoom: 8.6, pitch: 60 });
    const trains = await loneTrains(page, 14);
    const shot = await picture(page);
    expect(
      trains.length,
      `lone dots at ${view.lat}, bearing ${view.bearing}`,
    ).toBeGreaterThanOrEqual(2);
    for (const train of trains) {
      const place = { x: train.x * SCALE, y: train.y * SCALE };
      const box = colourBox(shot, place, 8 * SCALE, train.colour);
      const row = `${train.id} at screen row ${Math.round(train.y)}`;
      expect(box.height / SCALE, `${row} height`).toBeGreaterThanOrEqual(4);
      expect(Math.abs(box.width - box.height) / SCALE, `${row} is round`).toBeLessThanOrEqual(1.5);
    }
  }
});

/** Records the changes of the map's cursor from now on; the function returned reads them and the cursor now. */
async function watchCursor(
  page: Page,
): Promise<() => Promise<{ changes: string[]; cursor: string }>> {
  await page.evaluate(() => {
    const canvas = window.gerlinesMap?.getCanvas();
    if (!canvas) return;
    const log: string[] = [];
    let last = canvas.style.cursor;
    new MutationObserver(() => {
      if (canvas.style.cursor === last) return;
      last = canvas.style.cursor;
      log.push(last);
    }).observe(canvas, { attributes: true, attributeFilter: ["style"] });
    Object.assign(window, { marksCursorLog: log });
  });
  return () =>
    page.evaluate(() => ({
      changes: (window as unknown as { marksCursorLog: string[] }).marksCursorLog.slice(),
      cursor: window.gerlinesMap?.getCanvas().style.cursor ?? "",
    }));
}

const cursorOf = (page: Page) => page.evaluate(() => window.gerlinesMap?.getCanvas().style.cursor);

/** A place on the map 150 pixels from `from` with no train within 40 pixels. */
async function emptySpot(
  page: Page,
  from: { x: number; y: number },
): Promise<{ x: number; y: number }> {
  const trains = await loneTrains(page, 0);
  for (let turn = 0; turn < 12; turn++) {
    const x = from.x + 150 * Math.cos((turn * Math.PI) / 6);
    const y = from.y + 150 * Math.sin((turn * Math.PI) / 6);
    const onMap = x > CLEAR.left && x < CLEAR.right && y > CLEAR.top && y < CLEAR.bottom;
    if (onMap && trains.every((at) => Math.hypot(at.x - x, at.y - y) > 40)) return { x, y };
  }
  throw new Error("no empty place beside the train");
}

test("the cursor over a train is one steady hand while the pointer jiggles, and the map's own beside it", async ({
  app,
  page,
}) => {
  test.slow();
  const { lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
  await app.open();
  for (const zoom of [8, 11, 14]) {
    await page.mouse.move(700, 40);
    await app.view(lon, lat, zoom);
    const at = await app.project(lon, lat);
    await page.mouse.move(at.x, at.y);
    await expect.poll(() => cursorOf(page)).toBe("pointer");
    const read = await watchCursor(page);
    const until = Date.now() + 3000;
    for (let step = 0; Date.now() < until; step++) {
      await page.mouse.move(at.x + (step % 2), at.y);
      await page.waitForTimeout(30);
    }
    expect(await read(), `zoom ${zoom}`).toEqual({ changes: [], cursor: "pointer" });
    const empty = await emptySpot(page, at);
    await page.mouse.move(empty.x, empty.y);
    await expect.poll(() => cursorOf(page)).toBe("");
  }
});

test("a train that comes under a resting pointer and leaves it changes the cursor exactly twice", async ({
  app,
  page,
}) => {
  test.slow();
  const { lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
  await app.open();
  await app.view(lon, lat, 14);
  const empty = await emptySpot(page, await app.project(lon, lat));
  const aside = await page.evaluate(
    ([x, y]) => {
      const place = window.gerlinesMap?.unproject([x as number, y as number]);
      return { lon: place?.lng ?? 0, lat: place?.lat ?? 0 };
    },
    [empty.x, empty.y],
  );
  await app.view(aside.lon, aside.lat, 14);
  const rest = await app.project(aside.lon, aside.lat);
  await page.mouse.move(rest.x, rest.y);
  await page.waitForTimeout(400);
  expect(await cursorOf(page)).toBe("");
  const read = await watchCursor(page);

  await page.evaluate((to) => window.gerlinesMap?.jumpTo({ center: [to.lon, to.lat] }), {
    lon,
    lat,
  });
  await expect.poll(async () => (await read()).cursor).toBe("pointer");
  await page.waitForTimeout(600);
  await page.evaluate((to) => window.gerlinesMap?.jumpTo({ center: [to.lon, to.lat] }), aside);
  await expect.poll(async () => (await read()).cursor).toBe("");
  await page.waitForTimeout(600);
  expect((await read()).changes).toEqual(["pointer", ""]);
});

/**
 * Whether the mark of the selected train is drawn at a place: a solid block of six screen pixels in the selection
 * colour. The route is a line four pixels wide in that colour and never holds such a block.
 */
async function selectionMarkAt(page: Page, at: { x: number; y: number }): Promise<boolean> {
  const reach = 24;
  const clip = { x: at.x - reach, y: at.y - reach, width: 2 * reach, height: 2 * reach };
  const shot: Picture = await picture(page, clip);
  return hasSolidBlock(shot, SELECTION_RGB, 6 * SCALE);
}

test("a selected train shows its mark as a dot and as an arrow, on a map turned and tilted", async ({
  app,
  page,
}) => {
  test.slow();
  const { train, lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
  await app.open();
  await app.view(lon, lat, 14);
  const at = await app.project(lon, lat);
  expect(await selectionMarkAt(page, at), "no mark before the selection").toBe(false);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByText(`Train ${train.trainNumber}`)).toBeVisible();
  const views: Camera[] = [
    { lon, lat, zoom: 14, bearing: 0, pitch: 0 },
    { lon, lat, zoom: 14, bearing: 217, pitch: 60 },
    { lon, lat, zoom: 12, bearing: 90, pitch: 45 },
    { lon, lat, zoom: 8, bearing: 0, pitch: 0 },
    { lon, lat, zoom: 8, bearing: 140, pitch: 60 },
  ];
  for (const view of views) {
    await look(page, view);
    const place = await app.project(lon, lat);
    const name = `zoom ${view.zoom}, bearing ${view.bearing}, tilt ${view.pitch}`;
    await expect.poll(() => selectionMarkAt(page, place), { message: name }).toBe(true);
  }
});

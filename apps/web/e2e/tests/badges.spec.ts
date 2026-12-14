import type { Page } from "@playwright/test";
import { badgeBox, badgeTextPx } from "../../src/map/badge-look.ts";
import { badgeWidth, STACK_KEEP_PX } from "../../src/map/badge-stack.ts";
import { dwellingTrain, FIXTURE } from "../support/fixture.ts";
import { hasSolidBlock } from "../support/mark-reader.ts";
import { decodePng, type Rgb } from "../support/pixels.ts";
import { expect, test } from "../support/test.ts";

const LABEL_MODE_KEY = "gerlines.labelMode";
const SCALE = 2;
const SELECTION_RGB: Rgb = [255, 176, 0];
/** The left panel and the map's buttons cover the map's edges at 1440x900: badges are read between them. */
const CLEAR = { left: 600, top: 80, right: 1320, bottom: 780 };

test.use({ deviceScaleFactor: SCALE });

interface PlacedBadge {
  readonly id: string;
  readonly text: string;
  readonly x: number;
  /** The middle of the badge on screen. */
  readonly y: number;
  readonly fill: Rgb;
}

async function badgesOnScreen(page: Page): Promise<PlacedBadge[]> {
  return page.evaluate(() => {
    const map = window.gerlinesMap;
    return (window.gerlinesLive?.badges() ?? []).flatMap((badge) => {
      const at = map?.project([badge.lon, badge.lat]);
      if (!at || badge.fill[3] < 255) return [];
      const fill: [number, number, number] = [badge.fill[0], badge.fill[1], badge.fill[2]];
      return [
        { id: badge.id, text: badge.text, x: at.x + badge.asidePx, y: at.y - badge.liftPx, fill },
      ];
    });
  });
}

/**
 * The sign over a train's point: the drawn badge whose anchor is within a few pixels of it. Coupled trains (one text at one
 * spot) draw one sign, so the train's own badge may be its twin's.
 */
async function signAt(page: Page, at: { x: number; y: number }): Promise<PlacedBadge | undefined> {
  const anchors = await page.evaluate(() => {
    const map = window.gerlinesMap;
    return (window.gerlinesLive?.badges() ?? []).flatMap((badge) => {
      const p = map?.project([badge.lon, badge.lat]);
      return p && badge.fill[3] === 255 ? [{ id: badge.id, x: p.x, y: p.y }] : [];
    });
  });
  const near = anchors.find((anchor) => Math.hypot(anchor.x - at.x, anchor.y - at.y) <= 4);
  return near ? (await badgesOnScreen(page)).find((badge) => badge.id === near.id) : undefined;
}

/** Badges between the panels with no other badge within `alone` pixels. */
function lone(badges: readonly PlacedBadge[], alone: number): PlacedBadge[] {
  return badges.filter(
    (badge) =>
      badge.x > CLEAR.left &&
      badge.x < CLEAR.right &&
      badge.y > CLEAR.top &&
      badge.y < CLEAR.bottom &&
      badges.every(
        (other) => other === badge || Math.hypot(other.x - badge.x, other.y - badge.y) >= alone,
      ),
  );
}

async function plateAt(page: Page, badge: PlacedBadge, colour: Rgb): Promise<boolean> {
  const clip = { x: badge.x - 24, y: badge.y - 14, width: 48, height: 28 };
  const shot = decodePng(await page.screenshot({ scale: "device", clip }));
  return hasSolidBlock(shot, colour, 3 * SCALE);
}

async function settle(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const map = window.gerlinesMap;
    return map !== undefined && !map.isMoving() && map.areTilesLoaded();
  });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

for (const style of ["dark", "light"] as const) {
  test(`every labelled train carries a badge in the sign tone of its colour over its mark on ${style}`, async ({
    app,
    page,
  }) => {
    test.slow();
    await app.open({ style });
    for (const zoom of [12.6, 15]) {
      await app.view(FIXTURE.city.lon, FIXTURE.city.lat, zoom);
      await settle(page);
      const badges = await badgesOnScreen(page);
      const read = lone(badges, 70).slice(0, 4);
      expect(read.length, `lone badges at zoom ${zoom}`).toBeGreaterThanOrEqual(1);
      for (const badge of read) {
        expect(await plateAt(page, badge, badge.fill), `${badge.text} at zoom ${zoom}`).toBe(true);
      }
    }
  });
}

test("an S-Bahn badge is S-Bahn green with white letters on the dark map", async ({
  app,
  page,
}) => {
  await app.open({ style: "dark" });
  await app.view(FIXTURE.city.lon, FIXTURE.city.lat, 12.6);
  await settle(page);
  const sbahn = await page.evaluate(() =>
    (window.gerlinesLive?.badges() ?? []).filter((badge) => /^S\s?\d/.test(badge.text)),
  );
  expect(sbahn.length).toBeGreaterThan(0);
  for (const badge of sbahn) {
    expect(badge.fill.slice(0, 3)).toEqual([0x17, 0x81, 0x4c]);
    expect(badge.ink).toEqual([255, 255, 255]);
  }
});

test("the selected train's badge carries a keyline in the selection colour", async ({
  app,
  page,
}) => {
  test.slow();
  const { train, lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
  await app.open();
  await app.view(lon, lat, 14);
  await settle(page);
  const at = await app.project(lon, lat);
  const id = `live:${train.key}`;
  const before = await signAt(page, at);
  expect(before, "a badge over the train before the selection").toBeDefined();
  if (!before) return;
  const plain = { x: before.x - 30, y: before.y - 9, width: 60, height: 18 };
  expect(
    hasSolidBlock(
      decodePng(await page.screenshot({ scale: "device", clip: plain })),
      SELECTION_RGB,
      3,
    ),
    "no selection colour on the badge before the selection",
  ).toBe(false);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByText(`Train ${train.trainNumber}`)).toBeVisible();
  await app.view(lon, lat, 14);
  await settle(page);
  const selected = (await badgesOnScreen(page)).find((badge) => badge.id === id);
  expect(selected, "a badge over the selected train").toBeDefined();
  if (!selected) return;
  const clip = { x: selected.x - 30, y: selected.y - 9, width: 60, height: 18 };
  const shot = decodePng(await page.screenshot({ scale: "device", clip }));
  expect(hasSolidBlock(shot, SELECTION_RGB, 3)).toBe(true);
});

test("labels Off draws no badge", async ({ app, page }) => {
  await page.addInitScript((key) => window.localStorage.setItem(key, "off"), LABEL_MODE_KEY);
  await app.open();
  await app.view(FIXTURE.city.lon, FIXTURE.city.lat, 12.6);
  await settle(page);
  expect(await page.evaluate(() => window.gerlinesLive?.badges().length)).toBe(0);
});

/** Long enough for the badges to be placed again (four times a second) after the view settled. Badges off screen are not placed. */
const RESTACK_MS = 600;

test("badges that meet never cover each other by more than the keep margin", async ({
  app,
  page,
}) => {
  test.slow();
  await app.open();
  let seen = 0;
  for (const zoom of [11, 12.6, 13.5, 15]) {
    await app.view(FIXTURE.city.lon, FIXTURE.city.lat, zoom);
    await settle(page);
    await page.waitForTimeout(RESTACK_MS);
    const textPx = badgeTextPx(zoom);
    const box = badgeBox(textPx);
    const view = page.viewportSize() ?? { width: 0, height: 0 };
    const inView = (await badgesOnScreen(page)).filter(
      (badge) => badge.x >= 0 && badge.y >= 0 && badge.x <= view.width && badge.y <= view.height,
    );
    const plates = inView.map((badge) => {
      const half = badgeWidth(badge.text.length, textPx, box.padding[0]) / 2;
      return {
        text: badge.text,
        left: badge.x - half,
        right: badge.x + half,
        top: badge.y - box.height / 2,
        bottom: badge.y + box.height / 2,
      };
    });
    seen += plates.length;
    for (const [i, a] of plates.entries()) {
      for (const b of plates.slice(i + 1)) {
        const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        const cover = across > 0 && down > 0 ? Math.min(across, down) : 0;
        expect(cover, `${a.text} and ${b.text} at zoom ${zoom}`).toBeLessThanOrEqual(
          STACK_KEEP_PX + 0.5,
        );
      }
    }
  }
  expect(seen).toBeGreaterThan(0);
});

test("a click on the top of a badge selects the badge's own train", async ({ app, page }) => {
  test.slow();
  const { train, lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
  await app.open();
  await app.view(lon, lat, 14);
  await settle(page);
  await page.waitForTimeout(RESTACK_MS);
  const badge = await signAt(page, await app.project(lon, lat));
  expect(badge?.id, "the train's own badge over it").toBe(`live:${train.key}`);
  if (!badge) return;
  const top = badge.y - badgeBox(badgeTextPx(14)).height / 2 + 2;
  const met = await page.evaluate(
    ([x, y]) => window.gerlinesLive?.pickedLayerAt(x as number, y as number),
    [badge.x, top],
  );
  expect(met, `layer under the badge's top at ${badge.x}, ${top}`).toBe("train-badges");
  await page.mouse.click(badge.x, top);
  await expect(page.getByText(`Train ${train.trainNumber}`)).toBeVisible();
});

import type { Page } from "@playwright/test";
import { BASEMAP } from "../../src/map/style/palette.ts";
import { hexToRgb } from "../../src/theme/tokens.ts";
import { serveElevation } from "../support/elevation.ts";
import { expect, READY_MS, test } from "../support/test.ts";

const SPOT: [number, number] = [9.2, 50.9];
/** A loaded elevation tile is shaded and draped over the relief in the frames after it arrives. */
const TILE_DRAW_MS = 1500;
/**
 * The 90th over the 10th percentile luminance a view of gentle hills keeps: 1.52 to 1.58 measured, 1.20 to 1.22 with
 * the standard shade it replaced.
 */
const SHADED_FLOOR = 1.4;

/** The 10th and 90th percentile of the relative luminance of the map canvas, read in the frame that drew it. */
function luminanceSpread(page: Page): Promise<{ low: number; high: number; median: number }> {
  return page.evaluate(
    () =>
      new Promise<{ low: number; high: number; median: number }>((done) => {
        const map = window.gerlinesMap;
        if (!map) throw new Error("no map");
        map.once("render", () => {
          const canvas = map.getCanvas();
          const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
          if (!gl) throw new Error("no WebGL context");
          const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
          gl.readPixels(
            0,
            0,
            gl.drawingBufferWidth,
            gl.drawingBufferHeight,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            pixels,
          );
          const linear = (value: number) => {
            const unit = value / 255;
            return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
          };
          const values: number[] = [];
          for (let at = 0; at < pixels.length; at += 4 * 7) {
            values.push(
              0.2126 * linear(pixels[at] as number) +
                0.7152 * linear(pixels[at + 1] as number) +
                0.0722 * linear(pixels[at + 2] as number),
            );
          }
          values.sort((a, b) => a - b);
          const pick = (share: number) => values[Math.floor(share * (values.length - 1))] as number;
          done({ low: pick(0.1), high: pick(0.9), median: pick(0.5) });
        });
        map.triggerRepaint();
      }),
  );
}

async function look(page: Page, zoom: number, pitch: number, bearing: number): Promise<void> {
  await page.evaluate((camera) => window.gerlinesMap?.jumpTo(camera), {
    center: SPOT,
    zoom,
    pitch,
    bearing,
  });
  await page.waitForFunction(
    () => {
      const map = window.gerlinesMap;
      return map !== undefined && !map.isMoving() && map.areTilesLoaded() && map.loaded();
    },
    null,
    { timeout: 60_000 },
  );
  await page.waitForTimeout(TILE_DRAW_MS);
}

async function openRelief(page: Page, open: () => Promise<void>, hills: boolean): Promise<void> {
  await serveElevation(page, hills);
  await open();
  await page.evaluate(() => {
    localStorage.setItem("gerlines-terrain-3d", "on");
    localStorage.setItem("gerlines-buildings-3d", "off");
  });
  await page.reload();
  await page.waitForFunction(
    () =>
      window.gerlinesMap?.getTerrain() !== null &&
      window.gerlinesMap?.getLayer("hillshade") !== undefined &&
      window.gerlinesLive?.reliefSettled() === true,
    null,
    { timeout: 60_000 },
  );
}

function luminance(hex: string): number {
  const [red, green, blue] = hexToRgb(hex).map((value) => {
    const unit = value / 255;
    return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

const contrast = (spread: { low: number; high: number }) =>
  (spread.high + 0.05) / (spread.low + 0.05);

test.use({ reducedMotion: "no-preference" });

test("hills on the Terrain style keep their shading close in, at every bearing and tilt", async ({
  app,
  page,
}) => {
  test.slow();
  app.tolerate(/\/trains\/(manifest\.json|palette\.png)$/);
  await openRelief(page, () => app.open({ style: "terrain" }), true);
  const seen: [string, number][] = [];
  for (const [zoom, pitch, bearing] of [
    [13, 0, 0],
    [16, 0, 0],
    [16, 55, 0],
    [17, 60, 217],
  ] as const) {
    await look(page, zoom, pitch, bearing);
    seen.push([
      `zoom ${zoom} pitch ${pitch} bearing ${bearing}`,
      contrast(await luminanceSpread(page)),
    ]);
  }
  const report = seen.map(([view, value]) => `${view}: ${value.toFixed(3)}`).join(", ");
  test.info().annotations.push({ type: "relief contrast", description: report });
  for (const [view, value] of seen) {
    expect(value, `shading contrast at ${view} (${report})`).toBeGreaterThan(SHADED_FLOOR);
  }
  expect(app.errors).toEqual([]);
});

test("hills keep their shading close in after a switch from Dark to Terrain", async ({
  app,
  page,
}) => {
  test.slow();
  app.tolerate(/\/trains\/(manifest\.json|palette\.png)$/);
  await serveElevation(page, true);
  await app.open({ style: "dark" });
  await page.evaluate(() => {
    localStorage.setItem("gerlines-terrain-3d", "on");
    localStorage.setItem("gerlines-buildings-3d", "off");
  });
  await page.reload();
  await page.waitForFunction(
    () =>
      window.gerlinesMap?.getLayer("hillshade-faint") !== undefined &&
      window.gerlinesLive?.reliefSettled() === true,
    null,
    { timeout: READY_MS },
  );
  const layers = page.getByRole("button", { name: "Map layers" });
  if ((await layers.getAttribute("aria-expanded")) !== "true") await layers.click();
  await page
    .locator("[data-slot=layers-card]")
    .getByRole("button", { name: "Terrain", exact: true })
    .click();
  await page.waitForFunction(
    () =>
      window.gerlinesMap?.getLayer("hillshade") !== undefined &&
      window.gerlinesMap.getLayer("hillshade-faint") === undefined,
  );
  expect(
    await page.evaluate(() => window.gerlinesMap?.getLayer("hillshade")?.maxzoom ?? 24),
  ).toBeGreaterThanOrEqual(22);
  const seen: [string, number][] = [];
  for (const zoom of [13, 16]) {
    await look(page, zoom, 0, 0);
    seen.push([`zoom ${zoom}`, contrast(await luminanceSpread(page))]);
  }
  const report = seen.map(([view, value]) => `${view}: ${value.toFixed(3)}`).join(", ");
  test.info().annotations.push({ type: "relief contrast", description: report });
  for (const [view, value] of seen) {
    expect(value, `shading contrast at ${view} (${report})`).toBeGreaterThan(SHADED_FLOOR);
  }
  expect(app.errors).toEqual([]);
});

test("level ground on the Terrain style keeps its own colour under the hillshade", async ({
  app,
  page,
}) => {
  test.slow();
  await openRelief(page, () => app.open({ style: "terrain" }), false);
  await look(page, 14, 0, 0);
  const spread = await luminanceSpread(page);
  expect(contrast(spread)).toBeLessThan(1.05);
  expect(Math.abs(spread.median - luminance(BASEMAP.light.land))).toBeLessThan(0.02);
  expect(app.errors).toEqual([]);
});

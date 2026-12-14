import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { MISSING_COLOUR } from "../../src/profile/scale.ts";
import { FIXTURE } from "../support/fixture.ts";
import { expect, test } from "../support/test.ts";

const TRAIN = FIXTURE.tripInstanceIds.regional;
const GL_WARNING = /GL_INVALID|WebGL: /;
const COLOUR_TOLERANCE = 6;
const MIN_DASH_PIXELS = 200;
const DASH_RGB = [1, 3, 5].map((at) => Number.parseInt(MISSING_COLOUR.dark.slice(at, at + 2), 16));

interface FixtureStop {
  readonly stopPlaceId: string;
  readonly name: string;
}

const detail = JSON.parse(
  readFileSync(new URL(`../fixture/data/api/trains/${TRAIN}.json`, import.meta.url), "utf8"),
) as { readonly trainNumber: string; readonly stops: readonly FixtureStop[] };
const recorded = JSON.parse(
  readFileSync(
    new URL("../../src/profile/fixtures/segments-619-hsr.json", import.meta.url),
    "utf8",
  ),
) as Record<string, unknown>;

// A test double, not a recording: the envelope of the recorded profile fixture of src/profile with the legs of the
// fixture's regional train, each below the minimum of runs, as for a train recorded once.
function profileOfOneRun(): unknown {
  const place = (stop: FixtureStop) => ({ id: stop.stopPlaceId, name: stop.name });
  return {
    ...recorded,
    number: detail.trainNumber,
    operatorId: null,
    categories: ["reg"],
    groups: [{ category: "reg", operator: null, runs: 1, shown: true }],
    route: { runs: 1, patternRuns: 1 },
    segments: detail.stops.slice(1).map((stop, index) => ({
      position: index,
      onRoute: true,
      from: place(detail.stops[index] as FixtureStop),
      to: place(stop),
      train: { status: "missing", runs: 1, reason: "too_few_runs" },
      all: { status: "missing", runs: 1, reason: "too_few_runs" },
    })),
    truncated: false,
  };
}

test("a profile without measured legs draws its dashes and makes no WebGL error in a tilted view", async ({
  app,
  page,
}) => {
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (GL_WARNING.test(message.text())) warnings.push(message.text());
  });
  await page.route(/\/api\/v1\/stats\/trains\/\d+\/segments/, (route) =>
    route.fulfill({ json: profileOfOneRun() }),
  );
  await app.open({ query: { train: TRAIN } });
  const card = page.getByRole("article").first();
  await expect(card).toBeVisible();
  const profileRow = card.getByRole("button", { name: /^Time lost and made up/ });
  await profileRow.click();
  await expect(profileRow).toHaveAttribute("aria-expanded", "true");
  const about = card.getByRole("button", { name: "About the profile" });
  await about.click();
  await expect(page.locator("[data-slot=info-tip-content]")).toContainText("Profile of Regional");
  await about.click();
  await expect(page.locator("[data-slot=info-tip-content]")).toHaveCount(0);
  await expect(card.locator("[data-slot=profile-on-map]")).toBeAttached();
  const colours = card.getByRole("button", { name: "About the colours on the map" });
  await colours.click();
  await expect(page.locator("[data-slot=info-tip-content]")).toContainText(/Curtain height/);
  await colours.click();
  await expect(page.locator("[data-slot=info-tip-content]")).toHaveCount(0);
  await expect(card.getByText(/cannot be placed on the route/)).toHaveCount(0);

  await page.evaluate(() => window.gerlinesMap?.setPitch(50));
  await page.waitForFunction(() => window.gerlinesMap?.getPitch() === 50);
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        let frames = 0;
        const draw = () => {
          window.gerlinesMap?.triggerRepaint();
          frames += 1;
          if (frames < 60) requestAnimationFrame(draw);
          else done();
        };
        requestAnimationFrame(draw);
      }),
  );

  expect(warnings.length, `WebGL warnings with the profile open: ${warnings[0] ?? ""}`).toBe(0);

  const shown = await dashPixels(page);
  await profileRow.click();
  await expect(profileRow).toHaveAttribute("aria-expanded", "false");
  await expect
    .poll(() => dashPixels(page), {
      message: `the dashes drew pixels in the colour of a missing leg (${shown} while shown)`,
    })
    .toBeLessThan(shown - MIN_DASH_PIXELS);
  test.info().annotations.push({
    type: "dash pixels",
    description: `profile shown ${shown}, hidden ${await dashPixels(page)}`,
  });
});

/**
 * Pixels of the map canvas in the dark theme's colour of a missing leg, read in the frame that drew them (the canvas
 * keeps no drawing buffer after it is shown). The route behind the train has a similar grey, so the test asks for
 * the count to fall by at least MIN_DASH_PIXELS when the profile is hidden: it fails if the dashes never drew.
 */
function dashPixels(page: Page): Promise<number> {
  return page.evaluate(
    ([red, green, blue, tolerance]) =>
      new Promise<number>((done) => {
        const map = window.gerlinesMap;
        if (!map) {
          done(0);
          return;
        }
        map.once("render", () => {
          const canvas = map.getCanvas();
          const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
          if (!gl) {
            done(0);
            return;
          }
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
          let count = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            if (
              Math.abs((pixels[i] as number) - red) <= tolerance &&
              Math.abs((pixels[i + 1] as number) - green) <= tolerance &&
              Math.abs((pixels[i + 2] as number) - blue) <= tolerance
            ) {
              count += 1;
            }
          }
          done(count);
        });
        map.triggerRepaint();
      }),
    [...DASH_RGB, COLOUR_TOLERANCE] as [number, number, number, number],
  );
}

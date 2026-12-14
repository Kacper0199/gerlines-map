import type { Locator, Page } from "@playwright/test";
import { INVENTED_STATION as STATION } from "../server/invented.ts";
import { measureCentring } from "../support/centring.ts";
import { MIN_FADE_MS, readFade, recordFade } from "../support/fade.ts";
import { FIXTURE } from "../support/fixture.ts";
import { hasStepping, steppedFrames } from "../support/pace.ts";
import { expect, test } from "../support/test.ts";

/**
 * Caps sit within half a CSS pixel of the centre in every control kind. The label of a control is trimmed to its caps
 * (text-box) with half of the trimmed leading put back as padding on each side, so the line box keeps its height and
 * its rounding to whole pixels no longer moves the caps. Before the trim, 13 px labels sat 1 px high.
 */
const TOLERANCE_PX = 0.5;
const HALF_PIXEL = 0.5;
const PROBES = { caps: "HHH", digits: "808", diacritics: "ŚŹŻ" } as const;

async function expectCentred(kind: string, control: Locator, probes: readonly string[] = ["caps"]) {
  await expect(control, kind).toBeVisible();
  const caps = await measureCentring(control.page(), control, PROBES.caps);
  for (const probe of probes) {
    const measured =
      probe === "caps"
        ? caps
        : await measureCentring(control.page(), control, PROBES[probe as keyof typeof PROBES]);
    test.info().annotations.push({
      type: "centring",
      description: `${kind}, ${probe}, offset ${measured.offset}, baseline ${measured.baseline}`,
    });
    if (probe === "diacritics") {
      expect(
        Math.abs(measured.baseline - caps.baseline),
        `${kind}, ${caps.text}, baseline with diacritics`,
      ).toBeLessThanOrEqual(HALF_PIXEL);
    } else {
      expect(
        Math.abs(measured.offset),
        `${kind}, ${caps.text}, ${probe}, offset ${measured.offset}`,
      ).toBeLessThanOrEqual(TOLERANCE_PX);
    }
  }
}

test.describe("labels sit on the optical centre of their control", () => {
  test.use({ deviceScaleFactor: 2 });
  test.beforeEach(() => {
    test.skip(test.info().project.name !== "desktop", "one font metric for every shell");
  });

  test("in the shell: side switch, language pill, colour choice, category chips", async ({
    app,
    page,
  }) => {
    await app.open();
    await expectCentred("side switch tab", page.getByRole("tab", { name: "Explore" }), [
      "caps",
      "diacritics",
    ]);
    await expectCentred("glass pill", page.getByRole("button", { name: /^Language/ }));
    await expectCentred(
      "segmented option",
      page.getByRole("radiogroup", { name: "Train colours" }).locator("label").first(),
      ["caps", "digits", "diacritics"],
    );
    await expectCentred("category chip", page.getByRole("button", { name: /^RB \d/ }), [
      "caps",
      "digits",
    ]);
  });

  test("in the station card: views, buttons, filter chips, status pills", async ({ app, page }) => {
    await app.open({ query: { station: STATION.id } });
    const station = page.getByRole("article", { name: "Station" });
    await expect(station.getByRole("heading", { name: STATION.name })).toBeVisible();
    await expectCentred(
      "segmented view",
      station.getByRole("radiogroup").locator("label").first(),
      ["caps", "diacritics"],
    );
    await expectCentred("secondary button with icon", station.locator("[data-slot=reach-button]"));
    await expect(station.locator("li[data-row]").first()).toBeVisible();
    const status = station
      .locator("li[data-row]")
      .getByText(/^\+\d+$/)
      .first();
    await expectCentred("status pill", status.locator(".."), ["digits"]);
  });

  /**
   * A selected train makes the map draw every frame, and software GL takes about a second for one at this scale, so each
   * shot of a probe waited on the map. The map's frame loop is held on one stepped frame: the card it measures is the same.
   */
  test("in the train card: actions and line chip", async ({ app, page }) => {
    await app.open({ query: { train: FIXTURE.tripInstanceIds.regional } });
    expect(
      await hasStepping(page),
      "the build carries the stepping hook (GERLINES_E2E_HOOKS=on)",
    ).toBe(true);
    await steppedFrames(page, 1);
    const actions = page.locator("[data-slot=card-actions]").first();
    await expectCentred("selection button", actions.locator("[data-slot=button]").first(), [
      "caps",
      "diacritics",
    ]);
    await expectCentred("secondary button", actions.locator("[data-slot=button]").nth(1));
    await expectCentred("Follow button", actions.getByRole("button", { name: "Follow" }), [
      "caps",
      "digits",
    ]);
    await expectCentred("line chip", page.locator("[data-slot=line-chip]").first(), [
      "caps",
      "digits",
    ]);
  });
});

async function sampleFrames(page: Page, selector: string, ms: number) {
  await page.evaluate(
    ({ selector, ms }) => {
      const frames: { rows: number; skeletons: number }[] = [];
      (window as unknown as { frames_: typeof frames }).frames_ = frames;
      const root = document.querySelector(selector);
      const visible = (element: Element) => {
        for (let node: Element | null = element; node && node !== root; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") {
            return false;
          }
        }
        return true;
      };
      const start = performance.now();
      const tick = () => {
        frames.push({
          rows: [...(root?.querySelectorAll("li[data-row]") ?? [])].filter(visible).length,
          skeletons: [...(root?.querySelectorAll("[data-slot=skeleton]") ?? [])].filter(visible)
            .length,
        });
        if (performance.now() - start < ms) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    { selector, ms },
  );
}

const sampled = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { frames_: { rows: number; skeletons: number }[] }).frames_,
  );

test.describe("a change of view never shows a blank or a skeleton", () => {
  test.use({ reducedMotion: "no-preference" });

  test("Departures, Arrivals and back hold the rows on screen every frame", async ({
    app,
    page,
  }) => {
    await app.open({ query: { station: STATION.id } });
    const station = page.getByRole("article", { name: "Station" });
    await expect(station.locator("li[data-row]").first()).toBeVisible();
    for (const view of ["Arrivals", "Departures"]) {
      await sampleFrames(page, 'article[aria-label="Station"]', 1_200);
      const option = station.getByRole("radiogroup").locator("label").filter({ hasText: view });
      await option.hover();
      await option.click();
      await page.waitForTimeout(1_300);
      const frames = await sampled(page);
      expect(frames.length, view).toBeGreaterThan(10);
      expect(
        frames.filter((frame) => frame.rows === 0).length,
        `${view}, frames without rows`,
      ).toBe(0);
      expect(frames.filter((frame) => frame.skeletons > 0).length, `${view}, skeleton frames`).toBe(
        0,
      );
      await expect(station.getByRole("radio", { name: view })).toBeChecked();
    }
  });

  test("the pinned title of a train fades in and out instead of appearing", async ({
    app,
    page,
  }) => {
    test.skip(test.info().project.name !== "desktop", "the side panel");
    await app.open({ query: { train: FIXTURE.tripInstanceIds.regional } });
    const bar = page.locator("[data-slot=stuck-title]").first();
    const scroller = page.locator("[data-slot=card-actions]").first().locator("xpath=..");
    await expect(page.locator("[data-slot=card-actions]").first()).toBeVisible();
    await expect(bar).toHaveAttribute("data-state", "hidden");
    for (const [scrollTop, from, to, state] of [
      [300, 0, 1, "shown"],
      [0, 1, 0, "hidden"],
    ] as const) {
      const record = await recordFade(scroller, "[data-slot=stuck-title] > div", scrollTop);
      await expect(bar).toHaveAttribute("data-state", state);
      const fade = readFade(record, from, to);
      const shown = record.pictures.map((picture) => picture.opacity).join(" ");
      test.info().annotations.push({ type: "fade", description: `${state}: ${fade.why}` });
      expect(fade.transition, `${state}: ${fade.why}`).not.toBeNull();
      expect(fade.transition?.duration, state).toBeGreaterThanOrEqual(MIN_FADE_MS);
      expect(fade.ran, `${state}: ${fade.why}`).toBe(true);
      expect(fade.against, `${state}: opacities ${shown}`).toEqual([]);
      expect(fade.last, `${state}: opacities ${shown}`).toBe(to);
      if (fade.judged) {
        expect(fade.between, `${state}: opacities ${shown}`).toBeGreaterThanOrEqual(3);
      }
    }
    await expect(page.locator("[data-slot=card-actions] [data-slot=button]").first()).toBeVisible();
  });
});

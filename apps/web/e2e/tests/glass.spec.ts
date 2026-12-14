import { colorValue, GLASS_FILTER, type ThemeName, TRANSLUCENCY_TOKENS } from "@gerlines/ui/tokens";
import type { Page } from "@playwright/test";
import { INVENTED_WORKS as WORKS } from "../server/invented.ts";
import { expect, GLASS_KEY, test } from "../support/test.ts";

/** Turns the visitor's switch on for the first load of the tab only, so a choice made in the test survives a reload. */
async function glassOnAtFirstLoad(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    if (window.sessionStorage.getItem("glass-seeded") !== null) return;
    window.sessionStorage.setItem("glass-seeded", "1");
    window.localStorage.setItem(key, "on");
  }, GLASS_KEY);
}

const root = (page: Page) => page.evaluate(() => document.documentElement.dataset.glass);
const backdropOf = (page: Page, selector: string) =>
  page.evaluate((query) => {
    const element = document.querySelector(query);
    return element ? getComputedStyle(element).backdropFilter : "missing";
  }, selector);
const fillAlphaOf = (page: Page, selector: string) =>
  page.evaluate((query) => {
    const element = document.querySelector(query);
    if (!element) return Number.NaN;
    const parts = /rgba?\(([^)]+)\)/.exec(getComputedStyle(element).backgroundColor)?.[1];
    const alpha = parts?.split(/[,/]/)[3];
    return alpha === undefined ? 1 : Number(alpha);
  }, selector);

test("glass is on by default on a strong desktop, the settings switch turns it off and the choice is kept", async ({
  app,
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === "phone", "the phone draws every surface opaque");
  await glassOnAtFirstLoad(page);
  await app.open();
  expect(await root(page)).toBe("on");
  expect(await backdropOf(page, "[data-slot=side-panel]")).toContain("blur(24px)");
  expect(await fillAlphaOf(page, "[data-slot=side-panel]")).toBeLessThan(0.8);
  expect(await backdropOf(page, "[data-slot=layers-button]")).toContain("blur(24px)");

  await page.locator("[data-slot=settings-button]").click();
  const glass = page.getByRole("switch", { name: "Glass effect" });
  await expect(glass).toHaveAttribute("aria-checked", "true");
  const popover = "[data-slot=popover-content]";
  expect(await backdropOf(page, popover)).toContain("saturate(1.8)");

  await glass.click();
  await expect(glass).toHaveAttribute("aria-checked", "false");
  expect(await root(page)).toBe("off");
  expect(await backdropOf(page, "[data-slot=side-panel]")).toBe("none");
  expect(await fillAlphaOf(page, "[data-slot=side-panel]")).toBe(1);
  expect(await backdropOf(page, popover)).toBe("none");
  expect(await page.evaluate((key) => window.localStorage.getItem(key), GLASS_KEY)).toBe("off");

  await page.reload();
  await app.settle();
  expect(await root(page)).toBe("off");
  expect(await backdropOf(page, "[data-slot=side-panel]")).toBe("none");
});

test("glass gives way to more contrast and comes back with the system setting", async ({
  app,
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === "phone", "the phone draws every surface opaque");
  await glassOnAtFirstLoad(page);
  await app.open();
  expect(await root(page)).toBe("on");
  await page.emulateMedia({ contrast: "more" });
  await expect.poll(() => root(page)).toBe("off");
  expect(await backdropOf(page, "[data-slot=side-panel]")).toBe("none");
  await page.locator("[data-slot=settings-button]").click();
  await expect(page.getByRole("switch", { name: "Glass effect" })).toHaveCount(0);
  await page.emulateMedia({ contrast: "no-preference" });
  await expect.poll(() => root(page)).toBe("on");
});

test("the phone draws opaque surfaces and offers no glass switch", async ({
  app,
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "the phone only");
  await glassOnAtFirstLoad(page);
  await app.open();
  expect(await root(page)).toBe("off");
  await page.locator("[data-slot=settings-button]").click();
  await expect(page.getByRole("heading", { name: /settings/i })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Glass effect" })).toHaveCount(0);
});

test("the works card stays at the pressed place while the map moves, hides when the place leaves and returns with it", async ({
  app,
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name === "phone",
    "on the phone the card keeps its place and only the pin rides",
  );
  await glassOnAtFirstLoad(page);
  await app.open();
  await page.getByRole("button", { name: "Map layers" }).click();
  await page.getByRole("switch", { name: "Works and disruptions" }).click();
  await expect
    .poll(() => page.evaluate(() => Boolean(window.gerlinesMap?.getLayer("works-lines"))))
    .toBe(true);
  await page.keyboard.press("Escape");
  await app.view(WORKS.lon, WORKS.lat, 12);
  const at = await app.project(WORKS.lon, WORKS.lat);
  await expect
    .poll(() =>
      page.evaluate(
        ({ x, y }) =>
          window.gerlinesMap?.queryRenderedFeatures([x, y], { layers: ["works-lines"] }).length ??
          0,
        at,
      ),
    )
    .toBeGreaterThan(0);
  await page.mouse.click(at.x, at.y);
  const card = page.locator("[data-slot=works-card]");
  const pin = page.locator("[data-slot=ground-pin]");
  await expect(card).toBeVisible();
  await expect(card).toBeFocused();

  const centreOf = async () => {
    const box = await pin.boundingBox();
    return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
  };
  const cardAt = async () => {
    const box = await card.boundingBox();
    return box ? { x: box.x, y: box.y } : null;
  };
  const pressed = await centreOf();
  expect(Math.hypot((pressed?.x ?? 0) - at.x, (pressed?.y ?? 0) - at.y)).toBeLessThan(1.5);
  const before = await cardAt();

  await page.evaluate(() => {
    window.gerlinesMap?.panBy([30, 60], { duration: 0 });
  });
  await expect
    .poll(async () => Math.round(((await cardAt())?.x ?? 0) - (before?.x ?? 0)))
    .toBe(-30);
  expect(Math.round(((await cardAt())?.y ?? 0) - (before?.y ?? 0))).toBe(-60);
  expect(Math.round(((await centreOf())?.x ?? 0) - (pressed?.x ?? 0))).toBe(-30);

  const panel = await page.locator("[data-slot=side-panel]").boundingBox();
  expect(panel).not.toBeNull();
  const beside = (await centreOf())?.x ?? 0;
  const under = Math.round(beside - ((panel?.x ?? 0) + (panel?.width ?? 0) / 2));
  await page.evaluate((shift) => {
    window.gerlinesMap?.panBy([shift, 0], { duration: 0 });
  }, under);
  await expect.poll(async () => Math.round(((await centreOf())?.x ?? 0) - beside)).toBe(-under);
  await expect(card).toHaveAttribute("data-away", "false");
  expect((await cardAt())?.x ?? 0).toBeGreaterThanOrEqual((panel?.x ?? 0) + (panel?.width ?? 0));
  await page.evaluate((shift) => {
    window.gerlinesMap?.panBy([-shift, 0], { duration: 0 });
  }, under);
  await expect
    .poll(async () => Math.round(((await cardAt())?.x ?? 0) - (before?.x ?? 0)))
    .toBe(-30);

  await page.evaluate(() => {
    window.gerlinesMap?.jumpTo({ bearing: 70, pitch: 45 });
  });
  const turned = await app.project(WORKS.lon, WORKS.lat);
  await expect
    .poll(async () => {
      const now = await centreOf();
      return Math.hypot((now?.x ?? 0) - turned.x, (now?.y ?? 0) - turned.y);
    })
    .toBeLessThan(1.5);
  await expect(card).toBeVisible();

  await page.evaluate(() => {
    window.gerlinesMap?.jumpTo({ bearing: 0, pitch: 0 });
    window.gerlinesMap?.panBy([0, -3000], { duration: 0 });
  });
  await expect(card).toHaveAttribute("data-away", "true");
  await expect(card).toBeHidden();
  await expect(pin).toHaveCSS("opacity", "0");
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("CANVAS");

  await page.evaluate(() => {
    window.gerlinesMap?.panBy([0, 3000], { duration: 0 });
  });
  await expect(card).toHaveAttribute("data-away", "false");
  await expect(card).toBeVisible();
  await expect(card).toContainText("Construction works");

  await card.getByRole("button", { name: /close/i }).click();
  await expect(card).toHaveCount(0);
  await expect(pin).toHaveCount(0);
});

/** The popover tier over a grey of this level, as `contrast-table.test.ts` models the filter and the tint. */
function modelled(theme: ThemeName, level: number): number[] {
  const { contrast, brightness } = GLASS_FILTER[theme];
  const backdrop =
    Math.min(Math.min(Math.max((level / 255 - 0.5) * contrast + 0.5, 0), 1) * brightness, 1) * 255;
  const { base, alpha } = TRANSLUCENCY_TOKENS.popover;
  const tint = colorValue(base, theme);
  return [1, 3, 5].map(
    (start) =>
      Number.parseInt(tint.slice(start, start + 2), 16) * alpha[theme] +
      backdrop * (1 - alpha[theme]),
  );
}

async function pixelAt(page: Page, x: number, y: number): Promise<number[]> {
  const shot = await page.screenshot({ clip: { x, y, width: 2, height: 2 } });
  return page.evaluate(async (encoded) => {
    const bitmap = await createImageBitmap(
      await (await fetch(`data:image/png;base64,${encoded}`)).blob(),
    );
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    context?.drawImage(bitmap, 0, 0);
    return [...(context?.getImageData(0, 0, 1, 1).data ?? [])].slice(0, 3);
  }, shot.toString("base64"));
}

for (const [style, theme] of [
  ["dark", "dark"],
  ["light", "light"],
] as const) {
  test(`the browser filters a white and a black area under ${theme} glass as the contrast model expects`, async ({
    app,
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name === "phone", "the phone draws every surface opaque");
    await glassOnAtFirstLoad(page);
    await app.open({ style });
    await page.evaluate(() => {
      const place = (css: string, name = "") => {
        const element = document.createElement("div");
        element.className = name;
        element.style.cssText = `position:fixed;z-index:9998;${css}`;
        document.body.append(element);
      };
      place("left:500px;top:100px;width:300px;height:300px;background:#fff");
      place("left:500px;top:420px;width:300px;height:300px;background:#000");
      place(
        "left:600px;top:200px;width:100px;height:100px;z-index:9999;border-radius:0",
        "popup-surface",
      );
      place(
        "left:600px;top:520px;width:100px;height:100px;z-index:9999;border-radius:0",
        "popup-surface",
      );
    });
    const overWhite = await pixelAt(page, 650, 250);
    const overBlack = await pixelAt(page, 650, 570);
    for (const [seen, level] of [
      [overWhite, 255],
      [overBlack, 0],
    ] as const) {
      const expected = modelled(theme, level);
      for (const [index, channel] of seen.entries()) {
        expect(
          Math.abs(channel - (expected[index] ?? 0)),
          `${theme} over ${level}`,
        ).toBeLessThanOrEqual(4);
      }
    }
  });
}

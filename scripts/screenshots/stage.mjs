import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { ForbiddenText, inEveryLanguage, refused } from "../pictures/guard.mjs";

export const DESKTOP = { width: 1440, height: 900 };
export const PHONE = { width: 390, height: 844 };
const LOCALES = { en: "en-GB", de: "de-DE", pl: "pl-PL" };
const UNFINISHED = ["live_loading", "maplayer_loading", "maplayer_error", "lines_loading"].flatMap(
  inEveryLanguage,
);

const FAST_PNG = { format: "png", optimizeForSpeed: true };
const PATIENCE_MS = 15_000;

export async function launch() {
  const require = createRequire(new URL("../../apps/web/package.json", import.meta.url));
  const { default: playwright } = await import(
    pathToFileURL(require.resolve("@playwright/test")).href
  );
  return playwright.chromium.launch({
    ...(process.env.SHOTS_CHROMIUM ? { executablePath: process.env.SHOTS_CHROMIUM } : {}),
    args: ["--use-angle=metal", "--enable-gpu", "--hide-scrollbars"],
  });
}

/** One fresh browser context, so no theme or language of one picture reaches the next. */
export async function openStage(browser, { baseUrl, scale = 2, ...shot }) {
  const { view = DESKTOP, theme = "dark", lang = "en", motion = "reduce" } = shot;
  const phone = view.width < 600;
  const context = await browser.newContext({
    viewport: view,
    deviceScaleFactor: scale,
    isMobile: phone,
    hasTouch: phone,
    colorScheme: theme,
    locale: LOCALES[lang],
    timezoneId: "Europe/Berlin",
    reducedMotion: motion,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`${message.text()} ${message.location().url}`);
  });

  const devtools = await context.newCDPSession(page);
  const pause = (ms) => page.waitForTimeout(ms);
  const slot = (name) => page.locator(`[data-slot=${name}]`).filter({ visible: true }).first();

  /** Asked outside the page, so a 404 here is no console error of the page. */
  const api = async (path) => {
    const answer = await page.request.get(new URL(path, baseUrl).href);
    return answer.ok() ? answer.json() : null;
  };

  const textOf = () => page.locator("body").textContent();

  const inspect = async () => {
    const text = await textOf();
    if (refused(text)) throw new ForbiddenText();
    return UNFINISHED.find((state) => text.includes(state));
  };

  /** Waits until nothing on the page says that it is still loading. */
  const finished = async () => {
    const until = Date.now() + PATIENCE_MS;
    let unfinished = await inspect();
    while (unfinished && Date.now() < until) {
      await pause(100);
      unfinished = await inspect();
    }
    if (unfinished) throw new Error(`the page still says: ${unfinished}`);
  };

  const still = () =>
    page.waitForFunction(
      () => window.gerlinesMap?.areTilesLoaded() && !window.gerlinesMap.isMoving(),
      null,
      { timeout: 40_000 },
    );

  return {
    page,
    errors,
    pause,
    slot,
    api,
    still,
    async open(query = {}) {
      const search = new URLSearchParams({ replay: "1", intro: "0", lang, theme, ...query });
      await page.goto(`${baseUrl}/?${search}`);
      await page.waitForFunction(() => window.gerlinesMap?.loaded() && window.gerlinesLive, null, {
        timeout: 90_000,
      });
      await page.waitForFunction(
        () => window.gerlinesLive.trainsNear([10, 51], 1).length > 0,
        null,
        { timeout: 60_000 },
      );
      await still();
      await pause(1500);
    },
    /** Whether a picture may show the page as it is (rule 1). */
    allowed: async () => !refused(await textOf()),
    button: (name) => page.getByRole("button", { name }).filter({ visible: true }).first(),
    tab: (name) => page.getByRole("radio", { name, exact: true }).locator("..").first(),
    /** The map stays in the page: handing it back would cost seconds for each call. */
    camera: (camera) =>
      page.evaluate((to) => {
        window.gerlinesMap.jumpTo(to);
      }, camera),
    pan: (x, y) =>
      page.evaluate(
        (by) => {
          window.gerlinesMap.panBy(by, { duration: 0 });
        },
        [x, y],
      ),
    /** Lets the camera closer and lower than the app does by itself. */
    freeCamera: () =>
      page.evaluate(() => {
        window.gerlinesMap.setMaxZoom(20);
        window.gerlinesMap.setMaxPitch(78);
      }),
    mapStyle: (style, relief = false) =>
      page.evaluate(
        ([kind, terrain]) => {
          window.gerlines.mapStyle(kind);
          window.gerlines.terrain3d(terrain);
        },
        [style, relief],
      ),
    async station(name) {
      const found = await api(`/api/v1/search?q=${encodeURIComponent(name)}`);
      const station = found?.results.find((hit) => hit.kind === "station" && hit.name === name);
      if (!station) throw new Error(`no station ${name}`);
      return station.id;
    },
    async running(category, title) {
      const search = new URLSearchParams({
        category,
        limit: "100",
        ...(title ? { q: title } : {}),
      });
      return (await api(`/api/v1/trains/running?${search}`))?.trains ?? [];
    },
    /** Ends every movement, hover and focus, unless the picture needs the focus or a pointer that stays still. */
    async settle({ keepFocus = false, keepPointer = false } = {}) {
      if (!phone && !keepPointer) await page.mouse.move(view.width / 2, 2);
      await still();
      await pause(1500);
      if (!keepFocus) await page.evaluate(() => document.activeElement?.blur());
      await pause(250);
    },
    /** The same for one frame of an animation, compressed for speed and read again once it is taken. */
    async frame() {
      await finished();
      const { data } = await devtools.send("Page.captureScreenshot", FAST_PNG);
      await inspect();
      return Buffer.from(data, "base64");
    },
    /** A PNG of the page, or an error when the page shows something no picture may hold. */
    async picture(options = {}) {
      await finished();
      const png = await page.screenshot(options);
      await finished();
      return png;
    },
    /** The map's time as the dock shows it, null on a page without the dock. */
    time: () =>
      page.evaluate(() => {
        const dock = document.querySelector("[data-slot=dock-readout]")?.textContent ?? "";
        return dock.match(/\d\d:\d\d/)?.[0] ?? null;
      }),
    close: () => context.close(),
  };
}

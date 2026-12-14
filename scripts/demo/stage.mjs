import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { ForbiddenText } from "../pictures/guard.mjs";
import { handScript } from "./hand.mjs";
import { planGlide, pointOnGlide, randomFrom } from "./path.mjs";

const LOCALES = { en: "en-GB", de: "de-DE", pl: "pl-PL" };
const HOVER_MS = 60;
const PULL_MS = 16;
const WATCH_MS = 400;
const EDGE = 4;

/** Page sizes in CSS pixels and the size they are filmed in. */
export const VIEWS = {
  desktop: { width: 1440, height: 900, film: { width: 2560, height: 1600 }, touch: false },
  phone: { width: 390, height: 844, film: { width: 1170, height: 2532 }, touch: true },
};

/** A browser that draws the map on the graphics card; one browser serves one view, since the scale is set at its start. */
export async function launch(view) {
  const require = createRequire(new URL("../../apps/web/package.json", import.meta.url));
  const { default: playwright } = await import(
    pathToFileURL(require.resolve("@playwright/test")).href
  );
  const scale = view.film.width / view.width;
  return playwright.chromium.launch({
    channel: "chromium",
    ...(process.env.DEMO_CHROMIUM ? { executablePath: process.env.DEMO_CHROMIUM } : {}),
    args: [
      "--use-angle=metal",
      "--enable-gpu",
      "--ignore-gpu-blocklist",
      "--hide-scrollbars",
      `--force-device-scale-factor=${scale}`,
      `--window-size=${view.width},${view.height + 87}`,
    ],
  });
}

/**
 * A window cannot be as narrow as a phone, so the phone is emulated; its pictures are sharp only because the browser was
 * started at the same scale. The desktop page fills a real window.
 */
const screenOf = ({ width, height, film, touch }) =>
  touch
    ? {
        viewport: { width, height },
        deviceScaleFactor: film.width / width,
        isMobile: true,
        hasTouch: true,
      }
    : { viewport: null };

/** Makes the page area exactly the size of the view, whatever room the window itself takes. */
async function fitWindow(context, page, view) {
  const cdp = await context.newCDPSession(page);
  const { windowId, bounds } = await cdp.send("Browser.getWindowForTarget");
  const inner = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await cdp.send("Browser.setWindowBounds", {
    windowId,
    bounds: {
      width: bounds.width + view.width - inner.width,
      height: bounds.height + view.height - inner.height,
    },
  });
  await page
    .waitForFunction(
      ({ width, height }) => innerWidth === width && innerHeight === height,
      { width: view.width, height: view.height },
      { timeout: 5000 },
    )
    .catch(() => {
      throw new Error(`the page did not take the size ${view.width}x${view.height}`);
    });
  await cdp.detach();
}

/** Runs in the page: all its text, seen or not, and which of some words a viewer can see. */
function readPage(words) {
  const seen = (node) => {
    const box = node.parentElement;
    const { width, height } = box.getBoundingClientRect();
    return width > 2 && height > 2 && box.checkVisibility({ opacityProperty: true });
  };
  const waits = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.data.trim();
    if (words.includes(text) && seen(walker.currentNode)) waits.add(text);
  }
  return { text: document.body.textContent, waits: [...waits] };
}

/** One tab with a drawn hand. Every action goes through it, so whatever changes on the screen follows a visible move. */
export async function openStage(
  browser,
  { view, lang = "en", theme = "dark", baseUrl, seed = 1, forbidden = [], waiting = [] },
) {
  const context = await browser.newContext({
    ...screenOf(view),
    locale: LOCALES[lang],
    timezoneId: "Europe/Berlin",
    colorScheme: theme,
    reducedMotion: "no-preference",
  });
  const start = { x: view.width * 0.62, y: view.height * 0.58 };
  await context.addInitScript({ content: handScript({ touch: view.touch, start }) });
  const page = await context.newPage();
  if (!view.touch) await fitWindow(context, page, view);

  const random = randomFrom(seed);
  const errors = [];
  const events = [];
  const waitingSeen = new Set();
  const hand = { ...start };
  let filmingSince = null;

  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`${message.text()} ${message.location().url}`);
  });

  const hold = (ms) => page.waitForTimeout(ms);
  const log = (kind, more = {}) => {
    if (filmingSince === null) return;
    events.push({ at: (Date.now() - filmingSince) / 1000, kind, ...more });
  };

  /** Throws when the page holds a forbidden text, and also when it cannot be read: unread is not clean. */
  const inspect = async () => {
    const read = await page.evaluate(readPage, waiting);
    if (forbidden.some((words) => read.text.includes(words))) throw new ForbiddenText();
    for (const words of read.waits) waitingSeen.add(words);
  };

  const insideView = ({ x, y }) =>
    x > EDGE && y > EDGE && x < view.width - EDGE && y < view.height - EDGE;

  const placeOf = async (target, { dx = 0, dy = 0, fx = 0.5, fy = 0.5 } = {}) => {
    if (typeof target.x === "number") return { x: target.x + dx, y: target.y + dy };
    await target.waitFor({ state: "visible", timeout: 30_000 });
    const box = await target.boundingBox();
    if (!box) throw new Error(`no box for ${target}`);
    return { x: box.x + box.width * fx + dx, y: box.y + box.height * fy + dy };
  };

  /** The drawn hand moves by the page's own frames; the real pointer follows the same arc, so hover states show. */
  const follow = async (plan, every = HOVER_MS) => {
    const began = Date.now();
    let moving = true;
    const drawn = page
      .evaluate((arc) => window.__hand.glide(arc), plan)
      .finally(() => {
        moving = false;
      });
    while (moving && !view.touch) {
      const { x, y } = pointOnGlide(plan, Math.min(1, (Date.now() - began) / plan.ms));
      await page.mouse.move(x, y);
      await hold(every);
    }
    await drawn;
    if (!view.touch) await page.mouse.move(plan.to.x, plan.to.y);
  };

  const point = async (target, options = {}) => {
    const to = await placeOf(target, options);
    if (!insideView(to)) throw new Error(`a target outside the picture: ${to.x}, ${to.y}`);
    if (Math.hypot(to.x - hand.x, to.y - hand.y) < 2) return;
    const plan = planGlide(hand, to, random, options);
    const far = Math.round(Math.hypot(to.x - hand.x, to.y - hand.y));
    log("move", { x: to.x, y: to.y, ms: plan.ms, far });
    await follow(plan);
    Object.assign(hand, to);
  };

  const tap = async (target, options) => {
    const to = await placeOf(target, options);
    if (!insideView(to)) throw new Error(`a target outside the picture: ${to.x}, ${to.y}`);
    const from = { x: to.x + 14 + random() * 16, y: to.y + 26 + random() * 18 };
    await page.evaluate((at) => window.__hand.show(true, at), from);
    await follow(planGlide(from, to, random, { ms: 380 + random() * 120 }));
    Object.assign(hand, to);
    log("click", { x: to.x, y: to.y });
    await page.evaluate(() => window.__hand.press());
    await hold(60);
    await page.touchscreen.tap(to.x, to.y);
    await hold(260);
    await page.evaluate(() => window.__hand.show(false));
  };

  const press = async () => {
    await hold(110 + random() * 90);
    log("click", { x: hand.x, y: hand.y });
    await page.evaluate(() => window.__hand.press());
    await hold(50);
    await page.mouse.down();
    await hold(70);
    await page.mouse.up();
  };

  /** The app turns the map only from the fourth pixel on, so a drag starts briskly: a slow start would end in a small jump. */
  const drag = async (by, { turn = false, ms = 1500 } = {}) => {
    const to = { x: hand.x + by.x, y: hand.y + by.y };
    log("drag", { x: to.x, y: to.y, ms });
    await page.evaluate(
      ([plan, metaKey]) => window.__hand.drag(plan, metaKey),
      [{ ...planGlide(hand, to, random, { ms }), soft: true }, turn],
    );
    Object.assign(hand, to);
    await page.mouse.move(to.x, to.y);
  };

  return {
    page,
    view,
    lang,
    errors,
    events,
    hand,
    hold,
    log,
    point,
    drag,
    waitingSeen,
    /** Moves to a target and clicks it, or taps it on the phone. */
    async click(target, options = {}) {
      if (view.touch) await tap(target, options);
      else {
        await point(target, options);
        await press();
      }
      await hold(options.settle ?? 350);
    },
    async type(text) {
      log("type", { text, ms: text.length * 110 });
      for (const letter of text) {
        await page.keyboard.type(letter);
        await hold(62 + random() * 70);
      }
    },
    async wheel(distance, ms, keep) {
      log("wheel", { distance, ms });
      await page.evaluate((turn) => window.__hand.wheel(turn), { distance, ms, keep });
      Object.assign(hand, await page.evaluate(() => window.__hand.state));
      await page.mouse.move(hand.x, hand.y);
    },
    async scroll(distance, ms = 900) {
      log("scroll", { distance, ms });
      await page.evaluate((way) => window.__hand.scroll(way), { distance, ms });
    },
    /** Scrolls the list under the pointer until a target in it stands at a share of the height of the picture. */
    async bring(target, share, ms = 1300) {
      const { y } = await placeOf(target);
      const distance = Math.round(y - view.height * share);
      if (Math.abs(distance) < 40) return;
      log("scroll", { distance, ms });
      await page.evaluate((way) => window.__hand.scroll(way), { distance, ms });
    },
    /** Holds the real button on a control, as a slider needs it, and brings it to a place. */
    async pull(target, options = {}) {
      const to = await placeOf(target, options);
      const plan = planGlide(hand, to, random, options);
      await page.mouse.down();
      log("pull", { x: to.x, y: to.y, ms: plan.ms });
      await follow(plan, PULL_MS);
      Object.assign(hand, to);
      await page.mouse.up();
    },
    /** On the phone the finger goes with the list: up for what is below. */
    async swipe(distance, { x = view.width * 0.6, y = view.height * 0.78, ms = 900 } = {}) {
      const from = { x, y };
      const to = { x: x + 12 * (random() - 0.5), y: y - distance };
      log("swipe", { distance, ms });
      await page.evaluate((at) => window.__hand.show(true, at), from);
      await hold(160);
      const plan = { ...planGlide(from, to, random, { ms }), soft: true };
      await page.evaluate(
        ([arc, way]) => Promise.all([window.__hand.glide(arc), window.__hand.scroll(way)]),
        [plan, { distance, ms }],
      );
      Object.assign(hand, to);
      await page.evaluate(() => window.__hand.show(false));
      await hold(250);
    },
    async open(query = {}) {
      const address = new URLSearchParams({ replay: "1", lang, theme, intro: "0", ...query });
      await page.goto(`${baseUrl}/?${address}`);
      if (!view.touch) await page.mouse.move(hand.x, hand.y);
    },
    async place(at) {
      Object.assign(hand, at);
      await page.evaluate((to) => window.__hand.show(false, to), { x: hand.x, y: hand.y });
      if (!view.touch) await page.mouse.move(hand.x, hand.y);
    },
    show: (shown = true) => page.evaluate((on) => window.__hand.show(on), shown),
    /**
     * Films while `action` runs. The hand is there from the first picture on, at rest. The page is read all the while and
     * once more after the last picture, so nothing that came up at the end slips through.
     */
    async film(file, action) {
      if (!view.touch) await page.evaluate(() => window.__hand.show(true));
      await hold(400);
      await page.evaluate(() => window.__hand.take());
      await page.screencast.start({ path: file, size: view.film, fps: 60, quality: 100 });
      filmingSince = Date.now();
      let filming = true;
      const watch = async () => {
        while (filming) {
          await inspect();
          await hold(WATCH_MS);
        }
      };
      try {
        const acted = action().finally(() => {
          filming = false;
        });
        await Promise.all([acted, watch()]);
        log("end");
      } finally {
        filming = false;
        await page.screencast.stop();
        filmingSince = null;
      }
      await inspect();
      return page.evaluate(() => window.__hand.take());
    },
    inspect,
    clock: () =>
      page.evaluate(() => document.querySelector("[data-slot=dock-readout]")?.textContent ?? null),
    close: () => context.close(),
  };
}

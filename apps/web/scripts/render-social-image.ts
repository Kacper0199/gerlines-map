/**
 * Renders public/social.png (1200 by 630) from the running app and the component sheet:
 * `node scripts/render-social-image.ts <app url> <sheet url>`. The trains are those the app draws,
 * and the caption gives the data time its live bar shows at the capture.
 */
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const [app, sheet] = process.argv.slice(2);
if (app === undefined || sheet === undefined) {
  throw new Error("Give the app URL and the sheet URL");
}

const WINDOW = { width: 1660, height: 690 };
const CLIP = { x: 0, y: 12, width: 1200, height: 630 };
const PANEL_WIDTH = 470;
const MAP_SETTLE_MS = 15_000;

const CREDITS = [
  "Map data © OpenStreetMap contributors, OpenMapTiles, OpenFreeMap",
  "© BKG (2026) dl-de/by-2-0 (Daten verändert). Elevation © Mapterhorn",
  "Trains DELFI, gtfs.de",
];

const executablePath = process.env.CHROMIUM_PATH;
const browser = await chromium.launch(executablePath === undefined ? {} : { executablePath });
const page = await browser.newPage({ viewport: WINDOW });

await page.goto(sheet);
const wordmark = await page
  .locator('#brand [data-theme="dark"] [data-slot="wordmark"]')
  .nth(2)
  .evaluate((svg) => svg.outerHTML);

await page.goto(app);
await page.waitForSelector("canvas");
await page.waitForTimeout(MAP_SETTLE_MS);
const bar = (await page.locator('[data-slot="live-bar"]').first().textContent()) ?? "";
const shown = /(\d{2})\D{1,3}(\d{2})\s*(\d{1,2}\s[A-Z][a-z]+)/.exec(bar);
if (shown === null) throw new Error(`The live bar shows no data time: ${bar}`);
const moment = `${shown[3]} at ${shown[1]}:${shown[2]}`;
await page.addStyleTag({
  content: `
    body * { visibility: hidden !important; }
    canvas, #social, #social * { visibility: visible !important; }
    #social {
      position: fixed; z-index: 9999; left: 0; top: ${CLIP.y}px; width: ${PANEL_WIDTH}px;
      height: ${CLIP.height}px; box-sizing: border-box; padding: 48px 40px 36px 48px;
      display: flex; flex-direction: column; background: var(--gl-surface); color: var(--gl-ink);
      border-right: 1px solid var(--gl-edge); font-family: var(--gl-font-sans);
    }
    #social .brand { width: 374px; height: auto; margin-left: -1px; }
    #social h1 { margin: auto 0 0; font-size: 50px; line-height: 1.08; font-weight: 700; letter-spacing: -0.02em; }
    #social p { margin: 20px 0 auto; font-size: 22px; line-height: 1.35; color: var(--gl-ink-muted); }
    #social small { display: block; font-size: 11px; line-height: 1.5; color: var(--gl-ink-muted); }
  `,
});
await page.evaluate(
  ({ mark, credits, when }) => {
    const panel = document.createElement("div");
    panel.id = "social";
    panel.innerHTML = mark;
    const add = (tag: string, text: string) => {
      const element = document.createElement(tag);
      element.textContent = text;
      panel.append(element);
    };
    add("h1", "Every train in Germany, live");
    add("p", `The map on ${when}`);
    for (const line of credits) add("small", line);
    document.body.append(panel);
  },
  { mark: wordmark, credits: CREDITS, when: moment },
);
await page.screenshot({
  path: fileURLToPath(new URL("../public/social.png", import.meta.url)),
  clip: CLIP,
});
await browser.close();

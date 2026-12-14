import { ASSISTANT_PATHS } from "@gerlines/assistant-contract";
import {
  EXAMPLE_HEADERS,
  EXAMPLES,
  type ExampleStream,
  sseEvents,
} from "@gerlines/assistant-contract/examples";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/test.ts";

const LINE = "re99.beispielbahn";
const RECORDED = "How punctual are trains at Köln Hbf today?";

/** The middle of each drawn section of the strip on screen, by its index. */
async function sections(page: Page): Promise<{ index: number; x: number; y: number }[]> {
  return page.locator("[data-slot=band-strip]").evaluate((strip) => {
    const box = strip.getBoundingClientRect();
    return [...strip.querySelectorAll("g[data-section]")].map((bar) => {
      const shape = bar.firstElementChild as SVGGraphicsElement;
      const own = shape.getBoundingClientRect();
      return {
        index: Number(bar.getAttribute("data-section")),
        x: own.left + Math.max(1, own.width) / 2,
        y: box.top + box.height / 2,
      };
    });
  });
}

const lit = (page: Page) => page.locator("[data-slot=band-lit]");

test("the line view keeps the bars along the line and no chart of the runs of the day", async ({
  app,
  page,
}) => {
  await app.open({ query: { line: LINE } });
  const line = page.locator("[data-slot=line-view]");
  await expect(line.locator("[data-slot=band-strip]")).toBeVisible();
  await expect(line.getByRole("heading", { name: "Along the line" })).toBeVisible();
  await expect(line.getByRole("heading", { name: "Runs today" })).toHaveCount(0);
  await expect(line.getByRole("radiogroup", { name: "Hours in view" })).toHaveCount(0);
  await expect(line.getByRole("button", { name: "Jump to now" })).toHaveCount(0);
  await expect(line.locator("[data-slot=marey-scroller]")).toHaveCount(0);
});

test("pointing at the bars lights one section through quick moves, and lets go on leaving and switching", async ({
  app,
  page,
}) => {
  await app.open({ query: { line: LINE } });
  const line = page.locator("[data-slot=line-view]");
  await expect(line.locator("[data-slot=band-strip]")).toBeVisible();
  const drawn = await sections(page);
  expect(drawn.length).toBeGreaterThan(1);
  const readout = line.locator("[data-slot=line-readout]");
  const height = async () => (await readout.boundingBox())?.height ?? Number.NaN;
  const resting = await height();

  for (let i = 0; i < 30; i++) {
    const target = drawn[(i * 3) % drawn.length] as (typeof drawn)[number];
    await page.mouse.move(target.x, target.y, { steps: i % 2 === 0 ? 1 : 5 });
    await expect(lit(page)).toHaveCount(1);
    await expect(readout).not.toContainText("Stands out");
    expect(await height()).toBe(resting);
  }

  const first = drawn[0] as (typeof drawn)[number];
  const last = drawn[drawn.length - 1] as (typeof drawn)[number];
  for (let sweep = 0; sweep < 4; sweep++) {
    await page.mouse.move(first.x, first.y);
    await page.mouse.move(last.x, last.y, { steps: 4 });
  }
  await expect(lit(page)).toHaveCount(1);

  await page.mouse.move(last.x, last.y - 200, { steps: 1 });
  await expect(lit(page)).toHaveCount(0);
  await expect(readout).toContainText("Stands out");

  await page.mouse.move(first.x, first.y);
  await expect(lit(page)).toHaveCount(1);
  await line.getByRole("radio", { name: "Minutes" }).click({ force: true });
  await expect(lit(page)).toHaveCount(0);
  await page.mouse.move(first.x, first.y + 1);
  await expect(lit(page)).toHaveCount(1);
  await line.getByRole("radio", { name: "To Beispielheim" }).click({ force: true });
  await expect(lit(page)).toHaveCount(0);
  await expect(readout).toContainText("Stands out");
});

test("the camera views under Follow carry a heading that says what they are", async ({
  app,
  page,
}) => {
  app.tolerate(/\/trains\/(manifest\.json|palette\.png)$/);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await app.open({ query: { line: LINE } });
  await page
    .locator("[data-slot=line-view]")
    .getByRole("button", { name: /^Open RB58 24349 to Testhausen/ })
    .click();
  await page.getByRole("button", { name: "Follow" }).click();
  const row = page.locator("[data-slot=follow-view]");
  await expect(row.locator("[data-slot=follow-view-heading]")).toHaveText("Camera view");
  await expect(row.getByRole("radiogroup", { name: "Camera view" })).toBeVisible();
  await expect(row.getByRole("button", { name: "How to steer the camera" })).toBeVisible();
});

test("the assistant field says Ask AI, lists no prepared questions, and answers a typed one", async ({
  app,
  page,
}) => {
  await app.open();
  await page.getByRole("tab", { name: "AI Assistant" }).click();
  const panel = page.locator("[data-slot=chat-panel]");
  const field = panel.locator("[data-slot=chat-field]");
  await expect(field).toHaveAttribute("placeholder", "Ask AI");
  await expect(panel.getByRole("button", { name: RECORDED })).toHaveCount(0);
  await expect(panel.getByRole("listbox")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Earlier conversations" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Start a new conversation" })).toBeDisabled();

  await field.fill("how punctual are trains at koln hbf today");
  await field.press("Enter");
  await expect(panel).toContainText(/76\.2\s?% of observed arrivals today were punctual/);
  await expect(panel.getByRole("button", { name: "Start a new conversation" })).toBeEnabled();
});

test("a question with nothing prepared gets two short sentences, not a recording", async ({
  app,
  page,
}) => {
  const none = EXAMPLES["recorded-only.de"] as ExampleStream;
  await page.route(`**${ASSISTANT_PATHS.chat}`, (route) =>
    route.fulfill({ status: 200, headers: EXAMPLE_HEADERS, body: sseEvents(none.chunks).join("") }),
  );
  await app.open();
  await page.getByRole("tab", { name: "AI Assistant" }).click();
  const panel = page.locator("[data-slot=chat-panel]");
  const field = panel.locator("[data-slot=chat-field]");
  await field.fill("Which trains run to Leipzig tomorrow morning?");
  await field.press("Enter");
  await expect(panel.locator("[data-notice=recorded_only]")).toHaveText(
    "No answer to this question yet. Without a language model, only a few prepared questions get an answer.",
  );
  await expect(panel.getByText(/^Recorded/)).toHaveCount(0);
});

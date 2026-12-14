import type { Page } from "@playwright/test";
import { dwellingTrain, FIXTURE } from "../support/fixture.ts";
import { expectShellLayout } from "../support/layout.ts";
import {
  COMPONENTS,
  type Component,
  expectComponent,
  expectPage,
  expectShownComponents,
  LOOKS,
} from "../support/shots.ts";
import { expect, test } from "../support/test.ts";

const ON_OPENING: readonly Component[] = [
  "side-switch",
  "side-panel",
  "phone-sheet",
  "search-card",
  "quick-entries",
  "layers-button",
  "language-button",
  "settings-button",
  "time-dock",
  "attribution",
  "map-buttons",
];
/**
 * The states beyond the opening page are taken once per shell (the tablet shows the desktop shell), with the part
 * each shell shows the delay colours in and the element that says it has switched.
 */
const DELAY_LEGEND = "[data-slot=train-legend] [data-entry=ok]";
const SHELLS: Readonly<Record<string, { delay: Component; switched: string }>> = {
  phone: { delay: "phone-sheet", switched: DELAY_LEGEND },
  desktop: { delay: "side-panel", switched: DELAY_LEGEND },
};
/** The count of running trains stands once the first frame is in: the panel is complete. */
const COUNTED_NOTE = "[data-slot=now-total]";
const ASSISTANT = { en: "AI Assistant", de: "KI-Assistent" } as const;
const EXPLORE = { en: "Explore", de: "Entdecken" } as const;
const COLOURS = { en: "Train colours", de: "Farbe der Züge" } as const;
const MODE = {
  delay: { en: "Delay", de: "Verspätung" },
  category: { en: "Category", de: "Kategorie" },
} as const;

/** The assistant with a recorded answer, then with the station it names open over the conversation. */
async function answerShots(page: Page, look: (typeof LOOKS)[number]): Promise<void> {
  if (look.lang !== "en") return;
  const chat = page.locator("[data-slot=chat-panel]");
  await chat.locator("[data-slot=chat-field]").fill("How punctual are trains at Köln Hbf today?");
  await chat.locator("[data-slot=chat-field]").press("Enter");
  await expect(chat.locator("[data-slot=chat-sources]")).toBeVisible();
  await expectComponent(page, "assistant-panel", "answer", look);
  await chat.locator("[data-slot=chat-object]").first().click();
  await expect(chat.locator("[data-slot=chat-object-view]")).toBeVisible();
  await expectComponent(page, "assistant-panel", "object", look);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Start a new conversation" }).click();
  await page.getByRole("tab", { name: EXPLORE.en }).click();
  await page.locator("[data-slot=panel-close]").click();
}

test.describe("page shots: the map alone, the shell hidden (loose: software GL varies)", () => {
  test.use({ leanMap: false });

  test("overview, dark, en", async ({ app, page }) => {
    await app.open(LOOKS[0]);
    await expectPage(page, "overview", LOOKS[0]);
  });

  test("Frankfurt, light, de", async ({ app, page }) => {
    await app.open(LOOKS[1]);
    await app.view(FIXTURE.city.lon, FIXTURE.city.lat, 12);
    await expectPage(page, "frankfurt", LOOKS[1]);
  });
});

test.describe("component shots: each part of the shell alone, the map hidden (tight: a restyle must fail)", () => {
  for (const look of LOOKS) {
    test(`components, ${look.style}, ${look.lang}`, async ({ app, page }, testInfo) => {
      test.slow();
      const viewport = testInfo.project.name;
      await app.open(look);
      await expectShellLayout(page, viewport, true);
      await expect(page.locator(COUNTED_NOTE)).toBeAttached();
      await expectShownComponents(page, ON_OPENING, "idle", look);
      const shell = SHELLS[viewport];
      if (!shell) return;

      const searchCard = page.locator(COMPONENTS["search-card"]);
      if (look.lang === "en") {
        await searchCard.getByRole("combobox").fill("Bayern");
        await expect(page.getByRole("option", { name: /Bavaria/ }).first()).toBeVisible();
        await expectComponent(page, "search-card", "results", look);
        await expectShellLayout(page, viewport);
        await searchCard.getByRole("button", { name: "Clear search" }).click();
        await expect(page.getByRole("option")).toHaveCount(0);
      }

      const handle = page.locator("[data-slot=sheet-handle]");
      if (await handle.count()) {
        await handle.press("ArrowUp");
        await handle.press("ArrowUp");
      }
      const mode = (name: keyof typeof MODE) =>
        page
          .getByRole("radiogroup", { name: COLOURS[look.lang] })
          .getByRole("radio", { name: MODE[name][look.lang], exact: true });
      await mode("delay").click({ force: true });
      await expect(mode("delay")).toBeChecked();
      await expect(page.locator(shell.switched)).toBeVisible();
      await expectComponent(page, shell.delay, "delay", look);
      await expectShellLayout(page, viewport);
      await mode("category").click({ force: true });
      await expect(mode("category")).toBeChecked();
      if (await handle.count()) {
        await handle.press("ArrowDown");
        await handle.press("ArrowDown");
      }

      await page.locator("[data-slot=planner-button]").click();
      await expect(page.locator("[data-slot=planner-panel]")).toBeVisible();
      await expectComponent(page, "planner", "empty", look);
      await expectShellLayout(page, viewport);
      await page.locator("[data-slot=panel-close]").click();
      await expect(page.locator("[data-slot=planner-panel]")).toHaveCount(0);

      const assistant = page.getByRole("tab", { name: ASSISTANT[look.lang] });
      if (await assistant.isVisible()) {
        await assistant.click();
        await expectComponent(page, "assistant-panel", "empty", look);
        await expectShellLayout(page, viewport);
        await answerShots(page, look);
        await page.getByRole("tab", { name: EXPLORE[look.lang] }).click();
        await expect(page.locator(COMPONENTS["search-card"])).toBeVisible();
      }

      const { train, lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
      await app.view(lon, lat, 14);
      const at = await app.project(lon, lat);
      await page.mouse.click(at.x, at.y);
      await expect(
        page.locator(COMPONENTS["train-card"]).filter({ hasText: String(train.trainNumber) }),
      ).toBeVisible();
      await expectComponent(page, "train-card", "dwelling", look);
      await expectShellLayout(page, viewport);
    });
  }
});

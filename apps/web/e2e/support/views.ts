import type { Page } from "@playwright/test";
import { INVENTED_STATION as STATION } from "../server/invented.ts";
import { FIXTURE } from "./fixture.ts";
import { expect } from "./test.ts";

/** Endless animations (the live dot, a skeleton) never finish, so only the others are waited for. */
export async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (run) =>
          run.playState !== "running" || run.effect?.getComputedTiming().iterations === Infinity,
      ),
  );
}

/** The screens the page-wide audits (axe, text collisions) open, each from a fresh page. */
export interface View {
  readonly name: string;
  readonly query?: Record<string, string>;
  /** The phone has no full-screen board. */
  readonly wideOnly?: boolean;
  show(page: Page): Promise<void>;
}

export async function askRecorded(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "AI Assistant" }).click();
  await page.locator("[data-slot=chat-field]").fill("How punctual are trains at Köln Hbf today?");
  await page.locator("[data-slot=chat-field]").press("Enter");
  await expect(page.locator("[data-slot=action-trace]")).toContainText("Shown on the map");
  await expect(page.getByText(/^\d+ sources$/)).toBeVisible();
}

export const VIEWS: readonly View[] = [
  {
    name: "home",
    show: (page) => expect(page.locator("[data-slot=train-legend]")).toBeAttached(),
  },
  {
    name: "layers card",
    show: async (page) => {
      await page.getByRole("button", { name: "Map layers" }).click();
      const card = page.locator("[data-slot=layers-card]");
      await card.getByRole("switch", { name: "Weather warnings" }).click();
      await card.getByRole("switch", { name: "Weather now" }).click();
      await expect(card.getByText(/^1 in force at/)).toBeVisible();
    },
  },
  {
    name: "time dock with the day ruler",
    show: async (page) => {
      await page.locator("[data-slot=history-button]").click();
      await expect(page.getByRole("slider", { name: "Time of the day" })).toBeVisible();
    },
  },
  {
    name: "train",
    query: { train: FIXTURE.tripInstanceIds.regional },
    show: (page) => expect(page.getByRole("article").first()).toContainText("24349"),
  },
  {
    name: "station board",
    query: { station: STATION.id },
    show: (page) => expect(page.locator("li[data-row]").first()).toBeVisible(),
  },
  {
    name: "station sections",
    query: { station: STATION.id },
    show: async (page) => {
      await page.getByRole("radio", { name: "Station" }).click({ force: true });
      await expect(page.getByText("Erfundene Warnung vor Testböen in Musterstadt")).toBeVisible();
      const closed = page.locator("[data-slot=station-section][data-open=false] h3 button");
      while (await closed.count()) await closed.first().click();
    },
  },
  {
    name: "full-screen board",
    query: { station: STATION.id, hall: "departures" },
    wideOnly: true,
    show: (page) => expect(page.locator("[data-slot=hall-display]")).toContainText("ICE 9901"),
  },
  {
    name: "journey planner",
    show: async (page) => {
      await page.locator("[data-slot=planner-button]").click();
      await expect(page.locator("[data-slot=planner-panel]")).toBeVisible();
    },
  },
  {
    name: "statistics",
    show: async (page) => {
      await page.locator("[data-slot=stats-button]").click();
      await expect(page.getByRole("article", { name: "Statistics" })).toContainText("%");
    },
  },
  {
    name: "outlook",
    show: async (page) => {
      await page.locator("[data-slot=stats-button]").click();
      await page.getByRole("radio", { name: "Outlook" }).click({ force: true });
      await expect(page.locator("[data-slot=transfer-answer]")).toContainText("%");
    },
  },
  {
    name: "track record",
    show: async (page) => {
      await page.locator("[data-slot=stats-button]").click();
      await page.getByRole("radio", { name: "Track record" }).click({ force: true });
      await expect(page.locator("[data-model=invented-method]")).toBeVisible();
    },
  },
  {
    name: "pickers",
    show: async (page) => {
      for (const id of ["pickTrain", "pickStation"]) {
        const drawer = page.locator(`[data-drawer=${id}]`);
        // the phone's drawers lie under the peek of the sheet, where a press would raise it first
        await drawer.locator("h2 button").press("Enter");
        await expect(drawer.locator("li").first()).toBeVisible();
      }
    },
  },
  {
    name: "lines explorer",
    query: { lines: "1" },
    show: (page) =>
      expect(page.locator("[data-slot=panel-view] [data-slot=line-row]").first()).toBeVisible(),
  },
  {
    name: "line",
    query: { line: "re99.beispielbahn" },
    show: async (page) => {
      await page.getByRole("button", { name: "Show every section" }).click();
      await expect(page.getByRole("list", { name: "Sections of the line" })).toBeVisible();
    },
  },
  {
    name: "assistant",
    show: async (page) => {
      await page.getByRole("tab", { name: "AI Assistant" }).click();
      await expect(page.locator("[data-slot=chat-field]")).toBeVisible();
    },
  },
  { name: "assistant with an answer", show: askRecorded },
  {
    name: "assistant with a station open over the answer",
    show: async (page) => {
      await askRecorded(page);
      await page.locator("[data-slot=chat-object]").first().click();
      await expect(page.locator("[data-slot=chat-object-view] h2").first()).toBeVisible();
    },
  },
];

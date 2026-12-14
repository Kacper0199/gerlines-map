import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { FIXTURE } from "../support/fixture.ts";
import { expect, test } from "../support/test.ts";

const FORGE = fileURLToPath(new URL("../../../../tools/trainforge/dist/", import.meta.url));
const TRAIN = FIXTURE.tripInstanceIds.regional;

/** The recorded train names no vehicle, so the test names one; the source says that it is made up. */
async function inventVehicle(page: Page, overrides: object = {}): Promise<void> {
  await page.route(`**/api/v1/trains/${TRAIN}`, async (route) => {
    const response = await route.fetch();
    const vehicle = {
      seriesId: "db-1440",
      seriesName: "Invented vehicle of a test",
      br: null,
      variant: null,
      units: 1,
      cars: 4,
      lengthMetres: null,
      layer: "L0",
      confidence: 0.9,
      source: "invented",
      ...overrides,
    };
    await route.fulfill({ response, json: { ...(await response.json()), vehicle } });
  });
}

async function openVehicle(page: Page): Promise<void> {
  const row = page.getByRole("button", { name: /^Vehicle/ });
  await expect(row).toContainText("Invented vehicle of a test");
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
}

test("the vehicle stage stands still under reduced motion and turns by the arrow keys", async ({
  app,
  page,
}) => {
  test.skip(!existsSync(`${FORGE}manifest.json`), "the forge has not built its models here");
  await page.route("**/trains/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (!pathname.startsWith("/trains/")) return route.fallback();
    return route.fulfill({ path: `${FORGE}${pathname.slice("/trains/".length)}` });
  });
  await inventVehicle(page);
  await app.open({ query: { train: TRAIN } });
  await openVehicle(page);
  const stage = page.locator("[data-slot=vehicle-stage]");
  await expect(stage).toHaveAttribute("data-phase", "ready");
  await expect(stage).toContainText("GerLines model of the series, not a picture of this train.");
  const slider = stage.getByRole("slider");
  await expect(slider).toHaveAttribute("aria-valuenow", "34");
  await expect(stage.getByRole("button")).toHaveCount(0);
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuenow", "49");
  await slider.press("ArrowLeft");
  await slider.press("ArrowLeft");
  await expect(slider).toHaveAttribute("aria-valuenow", "19");
});

test("a train known only by its kind shows the generic model and says it is a typical vehicle", async ({
  app,
  page,
}) => {
  test.skip(!existsSync(`${FORGE}manifest.json`), "the forge has not built its models here");
  await page.route("**/trains/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (!pathname.startsWith("/trains/")) return route.fallback();
    return route.fulfill({ path: `${FORGE}${pathname.slice("/trains/".length)}` });
  });
  await page.route(`**/api/v1/trains/${TRAIN}`, async (route) => {
    const response = await route.fetch();
    const vehicle = {
      seriesId: "generic-reg-emu",
      seriesName: "Invented generic vehicle of a test",
      br: null,
      variant: null,
      units: null,
      cars: null,
      lengthMetres: null,
      layer: "L4",
      confidence: 0.1,
      source: "invented",
    };
    await route.fulfill({ response, json: { ...(await response.json()), vehicle } });
  });
  await app.open({ query: { train: TRAIN } });
  const row = page.getByRole("button", { name: /^Vehicle/ });
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  const stage = page.locator("[data-slot=vehicle-stage]");
  await expect(stage).toHaveAttribute("data-phase", "ready");
  await expect(stage).toContainText("Typical vehicle of this kind of train as a GerLines model.");
});

test("a line rule carried past its end date reads as likely and names the timetable it came from", async ({
  app,
  page,
}) => {
  test.skip(!existsSync(`${FORGE}manifest.json`), "the forge has not built its models here");
  await page.route("**/trains/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (!pathname.startsWith("/trains/")) return route.fallback();
    return route.fulfill({ path: `${FORGE}${pathname.slice("/trains/".length)}` });
  });
  await inventVehicle(page, { layer: "L2", confidence: 0.7, cars: null, ruleEnded: "2026-12-12" });
  await app.open({ query: { train: TRAIN } });
  await openVehicle(page);
  const region = page.getByRole("region", { name: "Vehicle" });
  await expect(region.locator("[data-slot=confidence-chip]")).toHaveText("Likely");
  await expect(region.locator("[data-slot=rule-carried]")).toHaveText(
    "From the timetable that ended 12 December 2026, not yet confirmed",
  );
  const stage = page.locator("[data-slot=vehicle-stage]");
  await expect(stage).toHaveAttribute("data-phase", "ready");
  await expect(stage).toContainText("GerLines model of the series, not a picture of this train.");
});

test("without the models the vehicle row keeps its facts and shows no stage", async ({
  app,
  page,
}) => {
  app.tolerate(/\/trains\/(manifest\.json|palette\.png)$/);
  await page.route("**/trains/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (!pathname.startsWith("/trains/")) return route.fallback();
    return route.fulfill({ status: 404, body: "" });
  });
  await inventVehicle(page);
  await app.open({ query: { train: TRAIN } });
  const missing = page.waitForResponse((response) =>
    response.url().endsWith("/trains/manifest.json"),
  );
  await openVehicle(page);
  expect((await missing).status()).toBe(404);
  await expect(page.locator("[data-slot=vehicle-stage]")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Vehicle" })).toContainText(
    "Invented vehicle of a test",
  );
});

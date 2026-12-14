import { STATION_MARK_LAYERS } from "../../src/map/stations/station-layers.ts";
import { INVENTED_STATION as STATION } from "../server/invented.ts";
import { FIXTURE } from "../support/fixture.ts";
import { expect, test } from "../support/test.ts";

const param = (url: string, name: string) => new URL(url).searchParams.get(name);

test("a station from the search shows its board, a row opens its train, Back returns to that row", async ({
  app,
  page,
}) => {
  await app.open();
  await page.getByRole("combobox", { name: "Search" }).fill("Musterstadt");
  await page.getByRole("option", { name: /Musterstadt Hbf/ }).click();
  const station = page.getByRole("article", { name: "Station" });
  await expect(station.getByRole("heading", { name: STATION.name })).toBeVisible();
  await expect.poll(() => param(page.url(), "station")).toBe(STATION.id);

  const rows = station.locator("li[data-row]");
  const row = (title: string) => rows.filter({ hasText: title }).first();
  await expect(row("ICE 9901")).toContainText("Testhausen");
  await expect(row("ICE 9901")).toContainText("Signal");
  await expect(row("S99")).toContainText("Cancelled");
  await expect(row("16:41")).toContainText("Timetable only, no realtime data");

  await station.getByRole("radio", { name: "Arrivals" }).click({ force: true });
  await expect(row("ICE 9901")).toBeVisible();
  await expect(rows.filter({ hasText: "RB58" })).toHaveCount(0);
  await station.getByRole("radio", { name: "Departures" }).click({ force: true });

  await row("RB58").getByRole("button").click();
  await expect(page.getByRole("article").filter({ hasText: "24349" })).toBeVisible();
  await expect.poll(() => param(page.url(), "train")).toBe(FIXTURE.tripInstanceIds.regional);
  await page.locator("[data-slot=panel-back]").click();
  await expect(station.getByRole("heading", { name: STATION.name })).toBeVisible();
  await expect(row("RB58").getByRole("button")).toBeFocused();
});

test("the Station view names the warning, the weather, the causes, the lifts and the lines", async ({
  app,
  page,
}) => {
  await app.open({ query: { station: STATION.id } });
  const station = page.getByRole("article", { name: "Station" });
  await station.getByRole("radio", { name: "Station" }).click({ force: true });
  await expect(station.getByText("Erfundene Warnung vor Testböen in Musterstadt")).toBeVisible();
  const section = (name: RegExp) => station.getByRole("button", { name });
  await expect(section(/^Weather/)).toContainText(/11\.5|12/);
  await expect(section(/^Lifts/)).toContainText("1 of 2");
  await section(/^Lifts/).click();
  await expect(station.getByText("Erfundener Aufzug 2")).toBeVisible();
  await section(/^Delay reasons/).click();
  await expect(station.getByText("Signal fault")).toBeVisible();
  await expect(
    station.getByText("Invented test data").filter({ visible: true }).first(),
  ).toBeVisible();
  await expect(station.getByRole("region", { name: "Lines" })).toContainText("RE99");
});

test("a press on the station's mark opens its card", async ({ app, page }) => {
  await app.open();
  await app.view(STATION.lon, STATION.lat, 12);
  await page.waitForFunction(
    ({ id, layers }) => {
      const map = window.gerlinesMap;
      const drawn = layers.filter((layer) => map?.getLayer(layer));
      return (
        drawn.length > 0 &&
        (map?.queryRenderedFeatures({ layers: drawn }) ?? []).some(
          (feature) => feature.properties.id === id,
        )
      );
    },
    { id: STATION.id, layers: STATION_MARK_LAYERS },
  );
  const at = await app.project(STATION.lon, STATION.lat);
  await page.mouse.click(at.x, at.y);
  await expect(
    page.getByRole("article", { name: "Station" }).getByRole("heading", { name: STATION.name }),
  ).toBeVisible();
});

test("the full-screen board opens, shows the trains and Escape leaves it to the same station", async ({
  app,
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === "phone", "the phone has no full-screen board");
  await app.open({ query: { station: STATION.id } });
  const open = page.getByRole("button", { name: "Full-screen board" });
  await open.click();
  const hall = page.getByRole("dialog", { name: /Musterstadt Hbf, Departures/ });
  await expect(hall).toBeVisible();
  await expect(hall).toContainText("ICE 9901");
  await expect(hall).toContainText("Not an official display of any railway");
  expect(param(page.url(), "hall")).toBe("departures");
  await expect(page.locator("#root")).toBeHidden();

  await page.keyboard.press("Escape");
  await expect(hall).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect(page.getByRole("heading", { name: STATION.name })).toBeVisible();
  expect(param(page.url(), "hall")).toBeNull();
  expect(param(page.url(), "station")).toBe(STATION.id);

  await app.open({ query: { station: STATION.id, hall: "arrivals" } });
  await expect(page.getByRole("dialog", { name: /Musterstadt Hbf, Arrivals/ })).toBeVisible();
});

test("How far from here counts the stations within the chosen time and goes back to the board", async ({
  app,
  page,
}) => {
  await app.open({ query: { station: STATION.id } });
  await page.getByRole("button", { name: "How far from here" }).click();
  const reach = page.locator("[data-slot=reach]");
  const time = reach.getByRole("slider", { name: "Travel time" });
  await expect(time).toBeVisible();
  await expect(reach).toContainText(/^2\b/);
  await expect(reach.getByRole("button", { name: /^Beispielheim/ })).toBeVisible();
  await time.press("Home");
  await expect(reach).toContainText(/^1\b/);
  await expect(reach.getByRole("button", { name: /^Testhausen/ })).toBeVisible();
  await expect(reach.getByRole("button", { name: /^Beispielheim/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Back to the station" }).click();
  await expect(reach).toHaveCount(0);
  await expect(page.locator("li[data-row]").first()).toBeVisible();
});

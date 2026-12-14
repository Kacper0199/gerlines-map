import { INVENTED_STATION as STATION, INVENTED_WORKS as WORKS } from "../server/invented.ts";
import { dwellingTrain, FIXTURE } from "../support/fixture.ts";
import { expect, test } from "../support/test.ts";

const param = (url: string, name: string) => new URL(url).searchParams.get(name);

test("the layers card switches the weather warnings on and off and Escape closes it", async ({
  app,
  page,
}) => {
  await app.open();
  const button = page.getByRole("button", { name: "Map layers" });
  await button.click();
  const card = page.getByRole("region", { name: "Map layers" });
  await expect(card).toBeVisible();
  const warnings = card.getByRole("switch", { name: "Weather warnings" });
  await expect(warnings).toHaveAttribute("aria-checked", "false");
  const drawn = () =>
    page.evaluate(
      () =>
        window.gerlinesMap?.getStyle().layers.filter((layer) => /warning/.test(layer.id)).length ??
        0,
    );
  expect(await drawn()).toBe(0);

  await warnings.click();
  await expect(card.getByText(/^1 in force at/)).toBeVisible();
  await expect.poll(drawn).toBeGreaterThan(0);
  await expect.poll(() => param(page.url(), "layers")).toContain("warnings");
  await warnings.click();
  await expect.poll(drawn).toBe(0);

  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(button).toBeFocused();
});

test("the works layer draws the works, a press on them names them, and off takes both away", async ({
  app,
  page,
}) => {
  await app.open();
  const button = page.getByRole("button", { name: "Map layers" });
  const works = page.getByRole("switch", { name: "Works and disruptions" });
  const drawn = () => page.evaluate(() => Boolean(window.gerlinesMap?.getLayer("works-lines")));
  expect(await drawn()).toBe(false);
  await button.click();
  await works.click();
  await expect(
    page.locator("[data-slot=layers-card]").getByText(/^1 current, recorded 16:00/),
  ).toBeVisible();
  await expect.poll(drawn).toBe(true);
  await expect.poll(() => param(page.url(), "layers")).toContain("works");
  await page.keyboard.press("Escape");

  await app.view(WORKS.lon, WORKS.lat, 12);
  const centre = await app.project(WORKS.lon, WORKS.lat);
  // to the upper part of the map, which the phone's sheet leaves free
  await page.evaluate((y) => window.gerlinesMap?.panBy([0, y], { duration: 0 }), centre.y - 320);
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
  await expect(card).toContainText("Construction works");
  await expect(card).toContainText("Beispielheim to Testhausen");
  await expect(card).toContainText("Erfundene Bauarbeiten");
  await expect(card).toContainText("Invented test data");

  await button.click();
  await works.click();
  await expect.poll(drawn).toBe(false);
  await expect(card).toHaveCount(0);
});

test("History grows the time dock into the day ruler and Escape folds it again", async ({
  app,
  page,
}, testInfo) => {
  await app.open();
  const dock = page.locator("[data-slot=time-dock]");
  await expect(dock).toHaveAttribute("data-grown", "false");
  const history = dock.getByRole("button", { name: "History" });
  await history.click();
  const bar = page.getByRole("region", { name: "Playback of a past hour" });
  await expect(bar).toBeVisible();
  await expect(dock).toHaveAttribute("data-grown", "true");
  await expect(bar.getByRole("slider", { name: "Time of the day" })).toBeVisible();
  await expect(bar.getByLabel("Day of the playback")).toHaveAttribute(
    "aria-label",
    `Day of the playback, ${testInfo.project.name === "desktop" ? "Sun 25 October" : "Sun 25 Oct"}`,
  );

  await expect(bar.getByRole("button", { name: /gale-force gusts begins, level 2/ })).toBeVisible();
  await bar.getByLabel("Day of the playback").click();
  await expect(page.getByRole("button", { name: /25 October, 6 of 25 hours ready/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /25 October, 6 of 25 hours ready/ })).toHaveCount(
    0,
  );
  await expect(dock).toHaveAttribute("data-grown", "true");

  await bar.getByRole("button", { name: "Close the timeline" }).focus();
  await page.keyboard.press("Escape");
  await expect(dock).toHaveAttribute("data-grown", "false");
  await expect(history).toBeFocused();
});

test("Back, Escape and Close walk the panel stack, and the browser's Back brings the station again", async ({
  app,
  page,
}) => {
  await app.open();
  const stack = page.locator("[data-slot=panel-stack]");
  const back = page.locator("[data-slot=panel-back]");
  const statistics = page.locator("[data-slot=stats-button]");
  const openStation = async () => {
    await app.view(STATION.lon, STATION.lat, 12);
    const centre = await app.project(STATION.lon, STATION.lat);
    // to the upper part of the map, which a phone sheet at the half leaves free
    await page.evaluate((y) => window.gerlinesMap?.panBy([0, y], { duration: 0 }), centre.y - 240);
    const at = await app.project(STATION.lon, STATION.lat);
    await page.mouse.click(at.x, at.y);
    await expect(stack).toHaveAttribute("data-view", "station");
  };

  await statistics.click();
  await expect(stack).toHaveAttribute("data-view", "stats");
  await openStation();
  await expect(back).toHaveAccessibleName("Back to Statistics");

  await page.keyboard.press("Escape");
  await expect(stack).toHaveAttribute("data-view", "stats");
  await openStation();
  await back.click();
  await expect(stack).toHaveAttribute("data-view", "stats");
  await expect(back).toHaveAccessibleName("Back to Explore");
  await back.click();
  await expect(stack).toHaveAttribute("data-view", "home");

  await statistics.click();
  await openStation();
  await page.locator("[data-slot=panel-close]").click();
  await expect(stack).toHaveAttribute("data-view", "home");
  await expect.poll(() => param(page.url(), "station")).toBeNull();

  await page.goBack();
  await expect(stack).toHaveAttribute("data-view", "station");
  expect(param(page.url(), "station")).toBe(STATION.id);
});

test("a recorded question is answered with its numbers, its sources and a station that Undo takes back", async ({
  app,
  page,
}) => {
  await app.open();
  await page.getByRole("tab", { name: "AI Assistant" }).click();
  const panel = page.locator("[data-slot=chat-panel]");
  await panel.locator("[data-slot=chat-field]").fill("How punctual are trains at Köln Hbf today?");
  await panel.locator("[data-slot=chat-field]").press("Enter");
  await expect(panel).toContainText(/76\.2\s?% of observed arrivals today were punctual/);
  await expect(panel.getByText(/^Recorded/)).toBeVisible();
  await expect(panel.getByRole("table").first()).toContainText("high-speed train");
  await expect(panel.getByText(/^\d+ sources$/)).toBeVisible();

  const trace = panel.locator("[data-slot=action-trace]");
  await expect(trace).toContainText("Shown on the map");
  await expect.poll(() => param(page.url(), "station")).toBe(STATION.id);
  await trace.getByRole("button", { name: "Undo" }).click();
  await expect(trace).toContainText("Undone");
  await expect.poll(() => param(page.url(), "station")).toBeNull();

  await trace.getByRole("button", { name: "Show again" }).click();
  await trace.getByRole("button", { name: "Open details" }).click();
  await expect(page.getByRole("tab", { name: "AI Assistant", selected: true })).toHaveCount(1);
  const view = panel.locator("[data-slot=chat-object-view]");
  await expect(view.getByRole("heading", { name: STATION.name })).toBeVisible();
  await view.getByRole("button", { name: "Conversation" }).click();
  await expect(view).toHaveCount(0);
});

test("a station the answer names opens over the conversation, which keeps its place, and Explore leads back", async ({
  app,
  page,
}) => {
  await app.open();
  await page.getByRole("tab", { name: "AI Assistant" }).click();
  const panel = page.locator("[data-slot=chat-panel]");
  await panel.locator("[data-slot=chat-field]").fill("How punctual are trains at Köln Hbf today?");
  await panel.locator("[data-slot=chat-field]").press("Enter");
  await expect(panel.locator("[data-slot=chat-sources]")).toBeVisible();
  const scroller = panel.locator("[data-slot=chat-scroller]");
  await scroller.evaluate((element) => element.scrollTo({ top: 120, behavior: "instant" }));
  const before = await scroller.evaluate((element) => element.scrollTop);

  const chip = panel.locator("[data-slot=chat-object][data-kind=station]").first();
  await expect(chip).toHaveText(/Köln Hbf/);
  await chip.click();
  const view = panel.locator("[data-slot=chat-object-view]");
  await expect(view.getByRole("heading", { name: STATION.name })).toBeVisible();
  await expect(view.locator(":focus")).toHaveCount(1);
  await expect.poll(() => param(page.url(), "station")).toBe(STATION.id);
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  await expect(chip).toBeFocused();
  const after = await scroller.evaluate((element) => element.scrollTop);
  expect(Math.abs(after - before)).toBeLessThanOrEqual(1);

  await panel.getByRole("button", { name: /Statistics of Köln Hbf/ }).click();
  await expect(view).toHaveAttribute("data-kind", "stat");
  await view.getByRole("button", { name: "Conversation" }).click();

  await chip.click();
  await view.getByRole("button", { name: "Open in Explore" }).click();
  await expect(panel).toHaveCount(0);
  await page.locator("[data-slot=assistant-return]").click();
  await expect(panel.locator("[data-slot=chat-answer]")).toBeVisible();
});

test("the browser's Back and Forward close and open the side panels one step at a time", async ({
  app,
  page,
}) => {
  await app.open();
  const stack = page.locator("[data-slot=panel-stack]");
  await page.locator("[data-slot=stats-button]").click();
  await expect(stack).toHaveAttribute("data-view", "stats");
  await expect.poll(() => param(page.url(), "panel")).toBe("stats");
  await page.locator("[data-slot=panel-back]").click();
  await expect(stack).toHaveAttribute("data-view", "home");
  await page.getByRole("button", { name: "Lines", exact: true }).first().click();
  await expect(stack).toHaveAttribute("data-view", "lines");
  await expect.poll(() => param(page.url(), "panel")).toBe("lines");

  await page.goBack();
  await expect(stack).toHaveAttribute("data-view", "home");
  expect(param(page.url(), "panel")).toBeNull();
  expect(param(page.url(), "lines")).toBeNull();
  await page.goBack();
  await expect(stack).toHaveAttribute("data-view", "stats");
  await page.goBack();
  await expect(stack).toHaveAttribute("data-view", "home");
  await page.goForward();
  await expect(stack).toHaveAttribute("data-view", "stats");
});

test("a train card comes back whole after a past hour and Back to live", async ({ app, page }) => {
  const { train, lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
  await app.open();
  await app.view(lon, lat, 14);
  const at = await app.project(lon, lat);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByText(`Train ${train.trainNumber}`)).toBeVisible();
  const follow = page.getByRole("button", { name: /^Follow/ });
  await expect(follow).toBeVisible();

  const dock = page.locator("[data-slot=time-dock]");
  await dock.getByRole("button", { name: "History" }).click();
  const box = await page.locator("[data-slot=day-ruler-track]").boundingBox();
  if (box === null) throw new Error("no day ruler");
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
  await expect(follow).toHaveCount(0);

  await page
    .getByRole("button", { name: /^(Back to live|Live|Close the timeline)$/ })
    .first()
    .click();
  await expect(dock).toHaveAttribute("data-grown", "false");
  await expect(follow).toBeVisible();
  await expect(page.getByText(/not on the map/)).toHaveCount(0);
});

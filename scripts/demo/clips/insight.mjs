import { word } from "../words.mjs";
import { choice, look, openApp, settled, slot } from "./app.mjs";

const RHINE_MAIN = { lon: 8.75, lat: 49.9, zoom: 7.8 };
const MORNING = 7.5;
const STATE = "Bavaria";

/** A spot on the ruler of the day: the plot runs from midnight to midnight. */
const hourOf = (box) => (hour) => ({
  x: box.x + (box.width * hour) / 24,
  y: box.y + box.height / 2,
});

const menuItem = (stage, key) =>
  stage.page
    .locator("[data-slot=dropdown-menu-radio-item]")
    .getByText(word(stage.lang, key), { exact: true });

const DAY_PLAYBACK = {
  id: "09-day-playback",
  view: "desktop",
  theme: "dark",
  seed: 97,
  async prepare(stage) {
    await openApp(stage);
    await look(stage, RHINE_MAIN);
    await this.play({ ...stage, hold: () => stage.hold(1500) });
    await stage.hold(8000);
    await openApp(stage);
    await look(stage, RHINE_MAIN);
    await stage.place({ x: 1130, y: 560 });
  },
  async play(stage) {
    await stage.hold(1300);
    await stage.click(slot(stage, "history-button"));
    const plot = slot(stage, "ribbon-plot");
    await plot.waitFor({ timeout: 8000 });
    await stage.hold(1500);
    const at = hourOf(await plot.boundingBox());
    await stage.point(at(13.5));
    await stage.point(at(MORNING), { ms: 2600 });
    await stage.hold(500);
    await stage.click({ ...at(MORNING) });
    await slot(stage, "back-to-live").waitFor({ timeout: 8000 });
    await stage.hold(2300);
    await stage.click(slot(stage, "time-dock").getByText("60x", { exact: true }).first());
    await stage.hold(9000);
  },
};

const STATISTICS = {
  id: "10-statistics",
  view: "desktop",
  theme: "light",
  seed: 101,
  async prepare(stage) {
    await openApp(stage);
    await this.play({ ...stage, hold: () => stage.hold(1200) });
    await openApp(stage);
    await stage.hold(2500);
    await stage.place({ x: 720, y: 520 });
  },
  async play(stage) {
    const pickers = slot(stage, "stats-choosers").locator("button");
    await stage.hold(1200);
    await stage.click(slot(stage, "stats-button"));
    await pickers.first().waitFor({ timeout: 8000 });
    await stage.hold(2400);
    await stage.point({ x: 246, y: 600 });
    await stage.scroll(560, 1900);
    await stage.hold(1900);
    await stage.scroll(520, 1700);
    await stage.hold(1900);
    await stage.scroll(-1080, 1500);
    await stage.hold(300);
    await stage.click(pickers.first());
    await stage.hold(400);
    await stage.click(menuItem(stage, "stats_area_land"), { quick: true });
    await stage.hold(700);
    await stage.click(slot(stage, "stats-fields").getByRole("button").first());
    await stage.hold(500);
    await stage.click(
      stage.page.locator("[data-slot=dropdown-menu-radio-item]").filter({ hasText: STATE }),
    );
    await stage.hold(3600);
    await stage.point({ x: 258, y: 620 });
    await stage.scroll(520, 1900);
    await stage.hold(2800);
  },
};

const OUTLOOK = {
  id: "11-outlook",
  view: "desktop",
  theme: "dark",
  seed: 113,
  async prepare(stage) {
    await openApp(stage);
    await slot(stage, "stats-button").click();
    await slot(stage, "stats-choosers").waitFor({ timeout: 30_000 });
    await this.play({ ...stage, hold: () => stage.hold(1200) });
    await choice(stage, "outlook_tabs_history").click();
    await slot(stage, "stats-choosers").waitFor({ timeout: 30_000 });
    await settled(stage);
    await stage.hold(2000);
    await stage.place({ x: 560, y: 420 });
  },
  async play(stage) {
    await stage.hold(1300);
    await stage.click(choice(stage, "outlook_tabs_outlook"));
    const fan = slot(stage, "fan");
    await fan.waitFor({ timeout: 10_000 });
    await stage.hold(2000);
    const box = await fan.boundingBox();
    const along = (share) => ({ x: box.x + box.width * share, y: box.y + box.height * 0.45 });
    await stage.point(along(0.25));
    await stage.point(along(0.9), { ms: 3000 });
    await stage.hold(900);
    await stage.point({ x: 225, y: 660 });
    await stage.scroll(560, 1900);
    await stage.hold(1300);
    const minutes = slot(stage, "outlook-view").getByRole("slider").first();
    const track = await minutes.boundingBox();
    const value = (share) => ({ x: track.x + track.width * share, y: track.y + track.height / 2 });
    const now = await minutes.evaluate(
      (input) => (input.value - input.min) / (input.max - input.min),
    );
    await stage.point(value(0.02 + now * 0.96));
    await stage.pull(value(0.62), { ms: 2200 });
    await stage.hold(1700);
    await stage.click(choice(stage, "outlook_tabs_record"));
    await slot(stage, "record-view").waitFor({ timeout: 8000 });
    await stage.hold(2200);
    await stage.point({ x: 236, y: 640 });
    await stage.scroll(480, 1800);
    await stage.hold(2600);
  },
};

const ASSISTANT = {
  id: "12-assistant",
  view: "desktop",
  theme: "dark",
  seed: 127,
  async prepare(stage) {
    await openApp(stage);
    await this.play({ ...stage, hold: () => stage.hold(1500) });
    await stage.page.evaluate(() => localStorage.clear());
    await openApp(stage);
    await stage.hold(3000);
    await stage.place({ x: 700, y: 400 });
  },
  async play(stage) {
    await stage.hold(1200);
    await stage.click(
      stage.page.getByRole("tab", { name: word(stage.lang, "side_switch_assistant") }),
    );
    const panel = slot(stage, "assistant-panel");
    const field = panel.getByPlaceholder(word(stage.lang, "chat_placeholder")).first();
    await field.waitFor({ timeout: 8000 });
    await stage.hold(800);
    await stage.click(field, { fx: 0.4 });
    await stage.type("Show me the most delayed train on the map.");
    await stage.hold(500);
    await stage.click(panel.getByRole("button", { name: word(stage.lang, "chat_send") }));
    await stage.hold(6200);
    await stage.click(panel.getByRole("button", { name: /minutes/ }).first());
    await stage.hold(3800);
  },
};

export const INSIGHT_CLIPS = [DAY_PLAYBACK, STATISTICS, OUTLOOK, ASSISTANT];

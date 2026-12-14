import { button, camera, cleanStation, openApp, rewind, row, settled, slot } from "./app.mjs";

const BIG = ["München Hbf", "Hamburg Hbf", "Leipzig Hbf", "Nürnberg Hbf", "Berlin Hbf"];
const CENTRAL = ["Kassel Wilhelmshöhe", "Göttingen", "Fulda", "Erfurt Hbf"];

/** A row of the list behind Pick a station, which holds the biggest stations first. */
const listed = (stage, name) =>
  stage.page.locator("[data-slot=pick-station-row]").filter({ hasText: name }).first();

const STATION_BOARD = {
  id: "04-station-board",
  view: "desktop",
  theme: "dark",
  seed: 41,
  async prepare(stage) {
    await openApp(stage);
    const station = await cleanStation(stage, BIG);
    await button(stage, "board_hall_open").click();
    await slot(stage, "hall-display").waitFor();
    await stage.hold(4000);
    await stage.inspect();
    await button(stage, "board_hall_close").click();
    await stage.hold(800);
    await openApp(stage);
    const country = await camera(stage);
    const drawer = button(stage, "shell_drawer_pick_station");
    await drawer.click();
    await listed(stage, station.name).click();
    await row(stage).waitFor({ timeout: 30_000 });
    await settled(stage);
    await rewind(stage, country);
    await drawer.click();
    await stage.hold(2000);
    await stage.place({ x: 700, y: 560 });
    return station.name;
  },
  async play(stage, name) {
    await stage.hold(1300);
    await stage.click(button(stage, "shell_drawer_pick_station"));
    await stage.hold(1000);
    await stage.bring(listed(stage, name), 0.62, 1100);
    await stage.click(listed(stage, name), { dx: -60 });
    await row(stage).waitFor({ timeout: 8000 });
    await stage.hold(2300);
    await stage.point({ x: 232, y: 640 });
    await stage.hold(300);
    await stage.scroll(430, 1700);
    await stage.hold(1500);
    await stage.scroll(-430, 1200);
    await stage.hold(500);
    await stage.click(button(stage, "board_hall_open"));
    await stage.hold(1400);
    await stage.point({ x: 905, y: 128 });
    await stage.hold(4600);
  },
};

const REACH = {
  id: "08-reach",
  view: "desktop",
  theme: "dark",
  seed: 83,
  async prepare(stage) {
    await openApp(stage);
    const station = await cleanStation(stage, CENTRAL);
    await button(stage, "reach_open").click();
    await slot(stage, "reach").getByRole("slider").waitFor({ timeout: 60_000 });
    await settled(stage);
    await button(stage, "reach_close").click();
    await settled(stage);
    await stage.place({ x: 620, y: 420 });
    return station;
  },
  async play(stage) {
    await stage.hold(1400);
    await stage.click(button(stage, "reach_open"));
    const slider = slot(stage, "reach").getByRole("slider");
    await slider.waitFor({ timeout: 8000 });
    await stage.hold(3200);
    const box = await slider.boundingBox();
    const thumb = 16;
    const hour = (value) => ({
      x: box.x + thumb / 2 + ((box.width - thumb) * value) / 6,
      y: box.y + box.height / 2,
    });
    await stage.point(hour(3));
    await stage.pull(hour(1), { ms: 1500 });
    await stage.hold(1700);
    await stage.pull(hour(6), { ms: 5200 });
    await stage.hold(2000);
    const farthest = slot(stage, "reach").getByRole("button").last();
    await stage.point(farthest);
    await stage.hold(2500);
  },
};

export const STATION_CLIPS = [STATION_BOARD, REACH];

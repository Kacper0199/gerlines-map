import {
  button,
  camera,
  choice,
  cleanStation,
  openApp,
  option,
  rewind,
  row,
  searchField,
  settled,
  slot,
  trainOnMap,
} from "./app.mjs";
import { pickIce } from "./trains.mjs";

const START_ZOOM = 8.8;
const BIG = ["Hamburg Hbf", "Leipzig Hbf", "Nürnberg Hbf", "Stuttgart Hbf"];

const PHONE_TRAIN = {
  id: "18-phone-train",
  view: "phone",
  theme: "dark",
  seed: 181,
  async prepare(stage) {
    await openApp(stage);
    const id = await pickIce(stage, { zoom: START_ZOOM, minutes: 10 });
    const at = await trainOnMap(stage, id);
    await stage.page.touchscreen.tap(at.x, at.y);
    await button(stage, "card_follow").waitFor({ timeout: 30_000 });
    await settled(stage);
    const { lon, lat } = await trainOnMap(stage, id);
    await rewind(stage, { lon, lat, zoom: START_ZOOM });
    await stage.hold(1500);
    return id;
  },
  async play(stage, id) {
    await stage.hold(1500);
    await stage.click(await trainOnMap(stage, id));
    await stage.hold(4200);
    await stage.click(button(stage, "card_follow"));
    await stage.hold(5200);
    await stage.click(choice(stage, "camera_view_around"));
    await stage.hold(5600);
  },
};

const PHONE_BOARD = {
  id: "19-phone-board",
  view: "phone",
  theme: "light",
  seed: 193,
  async prepare(stage) {
    await openApp(stage);
    const { name } = await cleanStation(stage, BIG);
    await openApp(stage);
    const country = await camera(stage);
    await searchField(stage).tap();
    await searchField(stage).fill(name.slice(0, 6));
    await option(stage, new RegExp(name)).tap();
    await row(stage).waitFor({ timeout: 30_000 });
    await settled(stage);
    await rewind(stage, country);
    await stage.hold(2000);
    return name;
  },
  async play(stage, name) {
    await stage.hold(1400);
    await stage.click(searchField(stage));
    await stage.hold(400);
    await stage.type(name.slice(0, 6));
    await stage.hold(900);
    await stage.click(option(stage, new RegExp(name)));
    await row(stage).waitFor({ timeout: 8000 });
    await stage.hold(3400);
    await stage.click(slot(stage, "sheet-handle"));
    await stage.hold(1600);
    await stage.swipe(330, { ms: 1000 });
    await stage.hold(1300);
    await stage.swipe(330, { ms: 900 });
    await stage.hold(2600);
  },
};

export const PHONE_CLIPS = [PHONE_TRAIN, PHONE_BOARD];

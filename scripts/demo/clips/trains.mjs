import { word } from "../words.mjs";
import {
  button,
  look,
  openApp,
  runningTrains,
  settled,
  slot,
  standsClear,
  trainOnMap,
} from "./app.mjs";

/** Metres in three seconds: about 130 to 200 km/h, what any main line allows. */
const FAST = { least: 105, most: 168 };
const IN_CARD = { x: 246, y: 560 };
const FOLLOW_ZOOM = 11.6;
const START_ZOOM = 8.8;

/** The head of a drawer of the card; a press on it opens the drawer. */
const drawer = (stage, key) =>
  stage.page
    .getByRole("button", { name: new RegExp(`^${word(stage.lang, key)}`) })
    .filter({ visible: true })
    .first();

/**
 * An ICE at a speed its line allows, some minutes before its next stop, that stands clear of place names at the zoom the clip starts with;
 * without one, the fastest there is.
 */
export async function pickIce(stage, { zoom, ...options }) {
  const trains = await runningTrains(stage, { minutes: 9, ...options });
  const named = trains.filter(({ row }) => /^ICE \d+$/.test(row.train.title));
  const fast = named.filter(({ pace }) => pace > FAST.least && pace < FAST.most);
  for (const { id, at } of fast) {
    await look(stage, { ...at, zoom });
    if (await standsClear(stage, await trainOnMap(stage, id))) return id;
  }
  if (named.length === 0) throw new Error("no ICE fits the clip now");
  await look(stage, { ...named[0].at, zoom });
  return named[0].id;
}

/** Opens the card once and closes it again, so the filmed click finds everything loaded. */
async function warmTrain(stage, id) {
  const at = await trainOnMap(stage, id);
  await stage.page.mouse.click(at.x, at.y);
  await slot(stage, "card-actions").waitFor({ timeout: 30_000 });
  await drawer(stage, "card_vehicle").click();
  await settled(stage);
  await drawer(stage, "card_vehicle").click();
}

const SELECT_TRAIN = {
  id: "02-select-train",
  view: "desktop",
  theme: "dark",
  seed: 23,
  async prepare(stage) {
    await openApp(stage);
    const id = await pickIce(stage, { zoom: START_ZOOM });
    await warmTrain(stage, id);
    await stage.page.locator("[data-slot=panel-close]").first().click();
    await stage.hold(1500);
    await look(stage, { ...(await trainOnMap(stage, id)), zoom: START_ZOOM });
    await stage.place({ x: 1120, y: 690 });
    await stage.hold(1500);
    return id;
  },
  async play(stage, id) {
    await stage.hold(1400);
    await stage.click(await trainOnMap(stage, id));
    await stage.hold(3300);
    await stage.click(button(stage, "card_route"));
    await stage.hold(3400);
    const vehicle = drawer(stage, "card_vehicle");
    await stage.point(IN_CARD);
    await stage.bring(vehicle, 0.6, 1000);
    await stage.click(vehicle);
    await stage.hold(600);
    await stage.bring(vehicle, 0.2, 1400);
    await stage.hold(3600);
  },
};

/** Well inside Germany, where the satellite picture is at its full brightness. */
const INLAND = [{ west: 7.2, east: 12.6, south: 48.6, north: 53.8 }];
/** The white ICE 3 and its successors: they stand out on every landscape. */
const WHITE_SERIES = ["db-403", "db-407", "db-408"];

const FOLLOW = {
  id: "03-follow",
  view: "desktop",
  theme: "dark",
  seed: 31,
  async prepare(stage) {
    await openApp(stage);
    const id = await pickIce(stage, {
      ...{ zoom: FOLLOW_ZOOM, minutes: 6, stops: 2, within: INLAND, series: WHITE_SERIES },
    });
    await button(stage, "layers_open").click();
    await slot(stage, "layers-card")
      .getByRole("button", { name: word(stage.lang, "style_satellite"), exact: true })
      .click();
    await button(stage, "shell_layers_close").click();
    await look(stage, { ...(await trainOnMap(stage, id)), zoom: FOLLOW_ZOOM });
    const at = await trainOnMap(stage, id);
    await stage.page.mouse.click(at.x, at.y);
    await slot(stage, "card-actions").waitFor({ timeout: 30_000 });
    await settled(stage);
    await stage.place({ x: 760, y: 640 });
    await stage.hold(1500);
  },
  async play(stage) {
    await stage.hold(1300);
    await stage.click(button(stage, "card_follow"));
    await stage.hold(4400);
    await stage.point({ x: 1060, y: 590 });
    await stage.hold(300);
    await stage.drag({ x: -185, y: 16 }, { turn: true, ms: 3800 });
    await stage.hold(2600);
    await stage.wheel(-190, 2600);
    await stage.hold(5000);
  },
};

export const TRAIN_CLIPS = [SELECT_TRAIN, FOLLOW];

import { word } from "../words.mjs";
import {
  button,
  camera,
  choice,
  look,
  onScreen,
  openApp,
  option,
  rewind,
  searchField,
  settled,
  slot,
  trainOnMap,
} from "./app.mjs";
import { findPlatform, PLATFORM_ZOOM } from "./map.mjs";

const GERMAN_BIGHT = { lon: 8.05, lat: 54.15 };
const SHORT_STAY_MS = 70_000;
const LORELEY = { lon: 7.735, lat: 50.14, zoom: 12.4 };
const layerCard = (stage) => slot(stage, "layers-card");

/** The visible part of a switch; its input is hidden behind it. */
const layerSwitch = (stage, key) =>
  layerCard(stage)
    .getByRole("switch", { name: word(stage.lang, key) })
    .first();

const styleButton = (stage, key) =>
  layerCard(stage).getByRole("button", { name: word(stage.lang, key), exact: true });

const WEATHER = {
  id: "13-weather-warnings",
  view: "desktop",
  theme: "dark",
  seed: 131,
  async prepare(stage) {
    await openApp(stage);
    const country = await camera(stage);
    await this.play({ ...stage, hold: () => stage.hold(1500) });
    await button(stage, "layers_open").click();
    await layerCard(stage).getByText(word(stage.lang, "maplayer_weather_temperature")).click();
    for (const key of ["maplayer_weather", "maplayer_warnings"])
      await layerSwitch(stage, key).click();
    await button(stage, "shell_layers_close").click();
    await rewind(stage, country);
    await stage.hold(1500);
    await stage.place({ x: 1010, y: 470 });
  },
  async play(stage) {
    await stage.hold(1200);
    await stage.click(button(stage, "layers_open"));
    await stage.hold(900);
    await stage.click(layerSwitch(stage, "maplayer_warnings"));
    await stage.hold(2600);
    await stage.click(button(stage, "shell_layers_close"));
    await stage.hold(500);
    await stage.click(await onScreen(stage, GERMAN_BIGHT));
    await stage.hold(3400);
    await stage.click(button(stage, "maplayer_warning_close"), { quick: true });
    await stage.hold(400);
    await stage.click(button(stage, "layers_open"));
    await stage.hold(700);
    await stage.click(layerSwitch(stage, "maplayer_weather"));
    await stage.hold(2400);
    await stage.click(layerCard(stage).getByText(word(stage.lang, "maplayer_weather_gust")));
    await stage.hold(2000);
    await stage.click(button(stage, "shell_layers_close"));
    await stage.point({ x: 1180, y: 560 });
    await stage.hold(3200);
  },
};

/** The relief is heavy to draw: filmed at the size of the finished clip it turns smoothly. */
const RELIEF_FILM = { width: 1920, height: 1200 };
const TURN = [30, 60, 90, 120, 150];

const MAP_STYLES = {
  id: "14-map-styles",
  view: "desktop",
  theme: "dark",
  seed: 149,
  film: RELIEF_FILM,
  async prepare(stage) {
    await openApp(stage);
    await look(stage, LORELEY);
    await button(stage, "layers_open").click();
    for (const key of ["style_satellite", "style_light", "style_terrain", "style_dark"]) {
      await styleButton(stage, key).click();
      await settled(stage);
      if (key !== "style_terrain") continue;
      for (const bearing of TURN) await look(stage, { ...LORELEY, pitch: 60, bearing });
      await look(stage, LORELEY);
    }
    await button(stage, "shell_layers_close").click();
    await look(stage, LORELEY);
    await stage.hold(2000);
    await stage.place({ x: 1010, y: 420 });
  },
  async play(stage) {
    await stage.hold(1300);
    await stage.click(button(stage, "layers_open"));
    await stage.hold(800);
    await stage.click(styleButton(stage, "style_satellite"));
    await stage.hold(2400);
    await stage.click(styleButton(stage, "style_light"));
    await stage.hold(2000);
    await stage.click(styleButton(stage, "style_terrain"));
    await stage.hold(2300);
    await stage.click(button(stage, "shell_layers_close"));
    await stage.point({ x: 800, y: 560 });
    await stage.drag({ x: 210, y: -40 }, { turn: true, ms: 5200 });
    await stage.hold(3000);
  },
};

const COLOURS = {
  id: "15-colour-modes",
  view: "desktop",
  theme: "dark",
  seed: 151,
  async prepare(stage) {
    await openApp(stage);
    await stage.hold(6000);
    await stage.place({ x: 780, y: 560 });
  },
  async play(stage) {
    const legend = (key) =>
      slot(stage, "train-legend")
        .getByRole("button", { name: new RegExp(`^${key}`) })
        .first();
    await stage.hold(1300);
    await stage.click(legend("S-Bahn"));
    await stage.hold(1300);
    await stage.click(legend("RB"), { quick: true });
    await stage.hold(2400);
    await stage.click(legend("S-Bahn"), { quick: true });
    await stage.hold(500);
    await stage.click(legend("RB"), { quick: true });
    await stage.hold(1500);
    await stage.click(choice(stage, "mode_operator"));
    await stage.hold(3000);
    await stage.click(choice(stage, "mode_delay"));
    await stage.hold(4000);
  },
};

const LAND_AND_LANGUAGE = {
  id: "16-land-and-language",
  view: "desktop",
  theme: "light",
  seed: 163,
  async prepare(stage) {
    await openApp(stage);
    await this.play({ ...stage, hold: () => stage.hold(1500) });
    await stage.page.evaluate(() => localStorage.clear());
    await openApp(stage);
    await stage.hold(3000);
    await stage.place({ x: 820, y: 440 });
  },
  async play(stage) {
    await stage.hold(1200);
    await stage.click(searchField(stage), { dx: -40 });
    await stage.type("Bavaria");
    await stage.hold(900);
    await stage.click(option(stage, /Bavaria|Bayern/), { dx: -50 });
    await stage.hold(3600);
    const language = (name) =>
      slot(stage, "locale-switch").getByRole("button", { name, exact: true });
    await stage.click(slot(stage, "language-button"));
    await stage.hold(800);
    await stage.click(language("Deutsch"));
    await stage.hold(2600);
    await stage.click(language("Polski"));
    await stage.hold(2300);
    await stage.click(slot(stage, "language-button"));
    await stage.point({ x: 1130, y: 590 });
    await stage.hold(2300);
  },
};

const CLOSE_UP = {
  id: "17-cars-close-up",
  view: "desktop",
  theme: "dark",
  seed: 173,
  async prepare(stage) {
    await openApp(stage);
    await button(stage, "layers_open").click();
    await styleButton(stage, "style_satellite").click();
    await button(stage, "shell_layers_close").click();
    const { station, id } = await findPlatform(stage, SHORT_STAY_MS);
    const { lon, lat } = await trainOnMap(stage, id);
    await look(stage, { lon, lat, zoom: 18.4 });
    await look(stage, { ...station, zoom: PLATFORM_ZOOM });
    await stage.place({ x: 1060, y: 640 });
    return id;
  },
  async play(stage, id) {
    await stage.hold(1500);
    await stage.click(await trainOnMap(stage, id));
    await stage.hold(2600);
    await stage.click(choice(stage, "camera_view_around"));
    await stage.hold(3200);
    await stage.point({ x: 930, y: 590 });
    await stage.wheel(-150, 2400);
    await stage.hold(2200);
    await stage.drag({ x: 130, y: -16 }, { turn: true, ms: 3600 });
    await stage.hold(5200);
  },
};

export const VIEW_CLIPS = [WEATHER, MAP_STYLES, COLOURS, LAND_AND_LANGUAGE, CLOSE_UP];

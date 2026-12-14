import { PHONE } from "./stage.mjs";

const FRANKFURT = { center: [8.664, 50.103], zoom: 12.2, pitch: 0, bearing: 0 };

const KOELN_HBF = { center: [6.9605, 50.9415], zoom: 17, pitch: 55, bearing: -50 };

const minutesTo = (running) => (next) =>
  next?.arrival ? (Date.parse(next.arrival) - running) / 60_000 : 0;

/**
 * The first running train that fits: `wanted` titles first, then any that passes `fits`; `series` asks for one vehicle
 * series, `minutes` for how long it still runs before its next stop.
 */
export async function pickTrain(
  stage,
  { category = "hsr", wanted = [], fits = () => true, series, minutes = 4 },
) {
  const lists = await Promise.all([...wanted, undefined].map((q) => stage.running(category, q)));
  const trains = lists.flat();
  const now = Date.parse((await stage.api("/api/v1/trains/running?limit=1")).at);
  const rest = minutesTo(now);
  const usable = trains.filter(
    ({ train, delaySeconds, next }) =>
      !train.foreign && delaySeconds !== null && rest(next) > minutes,
  );
  const named = wanted.flatMap((title) => usable.filter(({ train }) => train.title === title));
  for (const { train } of [...named, ...usable.filter((running) => fits(running))]) {
    if (!series) return train.tripInstanceId;
    const detail = await stage.api(`/api/v1/trains/${train.tripInstanceId}`);
    if (detail?.vehicle?.seriesId === series) return train.tripInstanceId;
  }
  throw new Error("no running train fits this picture now");
}

const lateBetween = (low, high) => (running) =>
  running.train.title.startsWith("ICE") &&
  running.delaySeconds >= low * 60 &&
  running.delaySeconds <= high * 60;

async function openTrain(stage, choice) {
  await stage.open({ train: await pickTrain(stage, choice) });
  await stage.slot("card-actions").waitFor();
  await stage.pause(3000);
}

/** A late train with hours of its route still ahead. */
export const longWay = (running) =>
  lateBetween(3, 60)(running) &&
  Date.parse(running.scheduledArrival) - Date.parse(running.next.arrival) > 3.5 * 3_600_000;

const FREE_MAP = { x: 900, y: 430 };

/** Turns the view of a followed train with a right drag and brings it nearer with the wheel. */
export async function steer({ page: { mouse }, pause }, { turn, wheel }) {
  await mouse.move(FREE_MAP.x, FREE_MAP.y);
  await mouse.down({ button: "right" });
  await mouse.move(FREE_MAP.x + turn, FREE_MAP.y, { steps: 30 });
  await mouse.up({ button: "right" });
  await pause(1000);
  for (let turns = 0; turns < wheel; turns += 1) {
    await mouse.wheel(0, -100);
    await pause(120);
  }
}

/** A followed train from close by. */
async function closeUp(stage, choice, { style, ...view }) {
  await openTrain(stage, choice);
  if (style) await stage.mapStyle(style);
  await stage.button("Follow").click();
  await stage.pause(8000);
  await steer(stage, view);
  await stage.pause(6000);
}

async function openBoard(stage, name, query = {}) {
  await stage.open({ station: await stage.station(name), ...query });
  await stage.page.locator("li[data-row]").first().waitFor({ timeout: 60_000 });
  await stage.pause(2500);
}

async function openLayer(stage, name) {
  await stage.open();
  await stage.button("Map layers").click();
  await stage.slot("layers-card").getByRole("switch", { name }).click();
  await stage.pause(3000);
  await stage.pan(LAYERS_SHIFT, 0);
}

/** Waits for a busy moment: at least `count` trains within `km` of a place. */
const trainsCome = (stage, place, km, count) =>
  stage.page.waitForFunction(
    ([[lon, lat], radius, wanted]) => {
      const near = window.gerlinesLive.trainsNear([lon, lat], 40).filter((train) => {
        const east = (train.lon - lon) * 111.32 * Math.cos((lat * Math.PI) / 180);
        return Math.hypot(east, (train.lat - lat) * 111.32) < radius;
      });
      return near.length >= wanted;
    },
    [place, km, count],
    { timeout: 150_000, polling: 500 },
  );

/** Opens the first of these boards that a picture may show. */
async function openFirstBoard(stage, names) {
  for (const name of names) {
    await openBoard(stage, name);
    if (await stage.allowed()) return;
  }
  throw new Error("none of these boards may be shown now");
}

/** Moves the country out from under the layers card, into the gap between the two panels. */
const LAYERS_SHIFT = 190;

async function openStatistics(stage, tab, slot) {
  await stage.open({ panel: "stats" });
  await stage.tab(tab).click();
  await stage.slot(slot).waitFor({ timeout: 60_000 });
  await stage.pause(2500);
}

async function openColours(stage, mode, camera) {
  await stage.open();
  if (camera) await stage.camera(camera);
  await stage.tab(mode).click();
  await stage.pause(2500);
}

/** Every still picture of docs/images that shows the app, by file name. */
export const SHOTS = [
  { id: "overview-dark", play: (stage) => stage.open() },
  { id: "overview-light", theme: "light", lang: "de", play: (stage) => stage.open() },
  {
    id: "selected-train-route",
    async play(stage) {
      await openTrain(stage, { fits: longWay });
      await stage.button("Route").click();
      await stage.pause(3000);
    },
  },
  {
    id: "train-card-german",
    lang: "de",
    play: (stage) => openTrain(stage, { fits: lateBetween(6, 45) }),
  },
  {
    id: "train-vehicle",
    async play(stage) {
      await openTrain(stage, { fits: lateBetween(0, 45), series: "db-412" });
      const vehicle = stage.button(/^Vehicle/);
      await vehicle.click();
      await stage.pause(2500);
      await vehicle.evaluate((head) => head.scrollIntoView({ block: "start" }));
    },
  },
  {
    id: "search",
    keepFocus: true,
    async play(stage) {
      await stage.open();
      await stage.page.getByRole("combobox").first().click();
      await stage.page.keyboard.type("köln", { delay: 80 });
      await stage.page.getByRole("option").first().waitFor();
      await stage.pause(1500);
    },
  },
  {
    id: "follow-camera",
    motion: "no-preference",
    async play(stage) {
      await openTrain(stage, { fits: lateBetween(0, 30) });
      await stage.mapStyle("satellite");
      await stage.button("Follow").click();
      await stage.pause(9000);
    },
  },
  {
    id: "station-card-german",
    theme: "light",
    lang: "de",
    play: (stage) => openBoard(stage, "München Hbf"),
  },
  {
    id: "hall-display",
    keepPointer: true,
    async play(stage) {
      await openFirstBoard(stage, ["Stuttgart Hbf", "Nürnberg Hbf", "Leipzig Hbf", "Hannover Hbf"]);
      await stage.button("Full-screen board").click();
      await stage.slot("hall-display").waitFor();
      await stage.pause(6000);
    },
  },
  { id: "lines-explorer", play: (stage) => stage.open({ panel: "lines" }) },
  {
    id: "line-view",
    async play(stage) {
      await stage.open({ line: "s8.db-regio-ag-s-bahn-muenchen" });
      await stage.slot("line-view").waitFor();
      await stage.pause(5000);
    },
  },
  {
    id: "journey-planner",
    async play(stage) {
      await stage.open({
        plan: "1",
        jfrom: await stage.station("Köln Hbf"),
        jto: await stage.station("München Hbf"),
        jtime: "2026-11-13T17:50",
      });
      const row = stage.slot("journey-row");
      await row.waitFor({ timeout: 60_000 });
      await row.click();
      await stage.slot("journey-detail").waitFor();
      await stage.pause(3000);
    },
  },
  {
    id: "reach-frankfurt",
    async play(stage) {
      const station = await stage.station("Frankfurt (Main) Hbf");
      await stage.open({ station, reach: "360" });
      await stage.slot("reach").getByRole("slider").waitFor({ timeout: 60_000 });
      await stage.pause(4000);
    },
  },
  {
    id: "playback-light",
    theme: "light",
    async play(stage) {
      await stage.open({ at: "2026-11-13T06:30:00Z" });
      await stage.slot("playback-clock").waitFor({ timeout: 60_000 });
      await stage.pause(5000);
    },
  },
  { id: "statistics", play: (stage) => stage.open({ panel: "stats" }) },
  { id: "outlook", play: (stage) => openStatistics(stage, "Outlook", "fan") },
  {
    id: "track-record",
    theme: "light",
    play: (stage) => openStatistics(stage, "Track record", "record-view"),
  },
  {
    id: "assistant",
    motion: "no-preference",
    async play(stage) {
      await stage.open();
      await stage.page.getByRole("tab", { name: "AI Assistant" }).click();
      await stage.slot("chat-field").fill("Show me the most delayed train on the map.");
      await stage.page.keyboard.press("Enter");
      await stage.slot("chat-answer").waitFor({ timeout: 60_000 });
      await stage.pause(15_000);
    },
  },
  { id: "weather-warnings", play: (stage) => openLayer(stage, "Weather warnings") },
  { id: "weather-now", theme: "light", play: (stage) => openLayer(stage, "Weather now") },
  { id: "delay-mode-frankfurt", play: (stage) => openColours(stage, "Delay", FRANKFURT) },
  { id: "operator-mode", play: (stage) => openColours(stage, "Operator") },
  {
    id: "land-focus-polish",
    lang: "pl",
    async play(stage) {
      await stage.open({ land: "DE-BY" });
      await stage.pause(3000);
    },
  },
  {
    id: "satellite-koeln",
    async play(stage) {
      await stage.open();
      await stage.mapStyle("satellite");
      await stage.freeCamera();
      await stage.camera(KOELN_HBF);
      await stage.pause(6000);
      await trainsCome(stage, KOELN_HBF.center, 0.45, 5);
    },
  },
  {
    id: "terrain-moselle",
    async play(stage) {
      await stage.open();
      await stage.mapStyle("terrain", true);
      await stage.pause(4000);
      await stage.camera({ center: [7.17, 50.145], zoom: 12.6, pitch: 62, bearing: -30 });
      await stage.pause(8000);
      await trainsCome(stage, [7.19, 50.155], 3, 1);
    },
  },
  {
    id: "cars-koeln-hbf",
    async play(stage) {
      await stage.open();
      await stage.freeCamera();
      await stage.camera({ ...KOELN_HBF, center: [6.9598, 50.9421], zoom: 17.6, pitch: 62 });
      await stage.pause(6000);
    },
  },
  {
    id: "cars-closeup-1",
    motion: "no-preference",
    play: (stage) => closeUp(stage, { fits: lateBetween(0, 60) }, { turn: -250, wheel: 4 }),
  },
  {
    id: "cars-closeup-2",
    theme: "light",
    motion: "no-preference",
    play: (stage) =>
      closeUp(
        stage,
        { category: "rfast", wanted: ["MEX13", "MEX16", "MEX12"] },
        { turn: -260, wheel: 5 },
      ),
  },
  {
    id: "cars-closeup-3",
    motion: "no-preference",
    play: (stage) =>
      closeUp(
        stage,
        { category: "sbahn", wanted: ["S41", "S42", "S7", "S5"], series: "db-481", minutes: 0 },
        { turn: -250, wheel: 3, style: "satellite" },
      ),
  },
];

/** The pictures of `phones.webp`, left to right. */
export const PHONE_SHOTS = [
  { id: "phone-overview", view: PHONE, play: (stage) => stage.open() },
  {
    id: "phone-train",
    view: PHONE,
    play: (stage) => openTrain(stage, { fits: lateBetween(3, 45) }),
  },
  {
    id: "phone-board",
    view: PHONE,
    theme: "light",
    play: (stage) => openBoard(stage, "München Hbf"),
  },
  {
    id: "phone-lines",
    view: PHONE,
    theme: "light",
    lang: "de",
    async play(stage) {
      await stage.open({ line: "s8.db-regio-ag-s-bahn-muenchen" });
      await stage.slot("line-view").waitFor();
      await stage.pause(4000);
    },
  },
];

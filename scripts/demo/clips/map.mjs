import { isClean } from "../../pictures/guard.mjs";
import {
  api,
  closePanel,
  look,
  onScreen,
  openApp,
  slot,
  stationNamed,
  trainOnMap,
  warmZoom,
} from "./app.mjs";

const HALLS = [
  "Frankfurt (Main) Hbf",
  "Stuttgart Hbf",
  "Leipzig Hbf",
  "Nürnberg Hbf",
  "Hamburg Hbf",
  "München Hbf",
  "Köln Hbf",
];
export const PLATFORM_ZOOM = 17;
const HALL_METRES = 260;
const COMPANY = 4;
const APART_METRES = 12;
/** What the way back to the country, the waiting there and the zoom take together. */
const FAR_STAY_MS = 110_000;

const apart = (a, b) => Math.hypot((a.lon - b.lon) * 70_000, (a.lat - b.lat) * 111_000);

const time = (...values) => Date.parse(values.find(Boolean) ?? "");

/**
 * Whether a train stands at a station on its way and stays for a while. One that has not left its first station yet is
 * drawn as an arrow, not as cars.
 */
function standsAt(detail, station, now, stay) {
  const stop = detail.stops.find(({ stopPlaceId }) => stopPlaceId === station.id);
  if (!stop?.scheduledArrival) return false;
  const here = time(stop.predictedArrival, stop.scheduledArrival) < now;
  return here && time(stop.predictedDeparture, stop.scheduledDeparture) - now > stay;
}

/** The details of a train the map draws: its key stands for a trip of the day. */
async function detailOf(stage, { id }) {
  const trip = await api(stage, `/api/v1/live/keys/${id.replace("live:", "")}`);
  return trip && api(stage, `/api/v1/trains/${trip.tripInstanceId}`);
}

/** Opens the card of a train once: it is loaded then, and a card with a text no clip may show is found before the film. */
async function cleanCard(stage, station, id) {
  await look(stage, { ...station, zoom: PLATFORM_ZOOM });
  const at = await trainOnMap(stage, id);
  await stage.page.mouse.click(at.x, at.y);
  await slot(stage, "card-actions").waitFor({ timeout: 15_000 });
  await stage.hold(2500);
  const clean = await isClean(stage);
  await closePanel(stage);
  return clean;
}

/**
 * An ICE that stands in a station with its place for itself: trains waiting at one buffer stop share one place on the
 * map and are drawn as arrows.
 */
async function standingIce(stage, station, stay) {
  const near = await stage.page.evaluate(
    ([lon, lat]) => window.gerlinesLive.trainsNear([lon, lat], 40),
    [station.lon, station.lat],
  );
  const hall = near.filter((train) => apart(train, station) < HALL_METRES);
  if (hall.length < COMPANY) return null;
  const alone = hall.filter((train) =>
    hall.every((other) => other.id === train.id || apart(other, train) > APART_METRES),
  );
  const now = Date.parse((await api(stage, "/api/v1/trains/running?limit=1")).at);
  for (const train of alone) {
    const detail = await detailOf(stage, train);
    if (!detail?.vehicle?.seriesId || detail.category !== "hsr") continue;
    if (!standsAt(detail, station, now, stay)) continue;
    if (await cleanCard(stage, station, train.id)) return train.id;
  }
  return null;
}

/** A big station with an ICE that stands there for a while, and other trains beside it. */
export async function findPlatform(stage, stay = FAR_STAY_MS) {
  for (const name of HALLS) {
    const station = await stationNamed(stage, name);
    const id = await standingIce(stage, station, stay);
    if (id) return { station, id };
  }
  throw new Error("no ICE stands in a big station now");
}

const COUNTRY_TO_STATION = {
  id: "01-country-to-station",
  view: "desktop",
  theme: "dark",
  seed: 11,
  async prepare(stage) {
    await openApp(stage);
    const found = await findPlatform(stage);
    await openApp(stage);
    await warmZoom(stage, found.station, PLATFORM_ZOOM);
    await stage.place({ x: 1010, y: 560 });
    await stage.hold(2500);
    return found;
  },
  async play(stage, { station, id }) {
    const { lon, lat } = station;
    await stage.hold(1300);
    await stage.point(await onScreen(stage, station));
    await stage.hold(300);
    await stage.wheel(-1610, 8600, [lon, lat]);
    await stage.hold(900);
    await stage.click(await trainOnMap(stage, id));
    await stage.hold(2600);
    await stage.point({ x: 900, y: 500 });
    await stage.wheel(-440, 3400);
    await stage.hold(500);
    await stage.drag({ x: 170, y: -36 }, { turn: true, ms: 3200 });
    await stage.hold(2600);
  },
};

export const MAP_CLIPS = [COUNTRY_TO_STATION];

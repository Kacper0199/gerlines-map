import { ForbiddenText, isClean } from "../../pictures/guard.mjs";
import { word } from "../words.mjs";

/** The parts of the app a clip needs: found by their role and by the words the app shows. */
export const slot = (stage, name) =>
  stage.page.locator(`[data-slot=${name}]`).filter({ visible: true }).first();

export const button = (stage, key) =>
  stage.page
    .getByRole("button", { name: word(stage.lang, key) })
    .filter({ visible: true })
    .first();

/** A choice of a segmented control: the input is hidden, its label is what a person presses. */
export const choice = (stage, key) =>
  stage.page
    .getByRole("radio", { name: word(stage.lang, key), exact: true })
    .locator("..")
    .filter({ visible: true })
    .first();

/** Asked outside the page, so a 404 here is no console error of the page. */
export async function api(stage, path) {
  const answer = await stage.page.request.get(new URL(path, stage.page.url()).href);
  if (answer.status() === 429) throw new Error("too many questions to the API in a minute");
  return answer.ok() ? answer.json() : null;
}

export async function stationNamed(stage, name) {
  const found = await api(stage, `/api/v1/search?q=${encodeURIComponent(name)}`);
  const station = found?.results.find((r) => r.kind === "station" && r.name === name);
  if (!station) throw new Error(`no station ${name}`);
  return station;
}

export async function mapReady(stage) {
  await stage.page.waitForFunction(
    () => window.gerlinesMap?.loaded() && window.gerlinesLive,
    null,
    { timeout: 90_000 },
  );
  await slot(stage, "dock-readout").waitFor({ timeout: 90_000 });
  await stage.page.waitForFunction(
    (loading) => !document.querySelector("[data-slot=dock-readout]")?.textContent.includes(loading),
    word(stage.lang, "live_loading"),
    { timeout: 60_000 },
  );
  await stage.page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/** Waits until the map has its tiles and stands, then a little longer for labels to fade in. */
export async function settled(stage, ms = 25_000) {
  await stage.hold(400);
  await stage.page
    .waitForFunction(
      () => window.gerlinesMap.areTilesLoaded() && !window.gerlinesMap.isMoving(),
      null,
      { timeout: ms },
    )
    .catch(() => {});
  await stage.hold(1200);
}

export async function openApp(stage, query) {
  await stage.open(query);
  await mapReady(stage);
  await settled(stage);
}

export async function look(stage, { lon, lat, zoom, pitch = 0, bearing = 0 }) {
  await stage.page.evaluate((camera) => window.gerlinesMap.jumpTo(camera), {
    center: [lon, lat],
    zoom,
    pitch,
    bearing,
  });
  await settled(stage);
}

export const onScreen = (stage, { lon, lat }) =>
  stage.page.evaluate(
    (at) => {
      const { x, y } = window.gerlinesMap.project(at);
      return { x, y };
    },
    [lon, lat],
  );

export const trainOnMap = (stage, id) =>
  stage.page.evaluate((wanted) => {
    const train = window.gerlinesLive.trainsNear([10, 51], 5000).find((t) => t.id === wanted);
    if (!train) return null;
    const { x, y } = window.gerlinesMap.project([train.lon, train.lat]);
    return { lon: train.lon, lat: train.lat, x, y };
  }, id);

const metres = (a, b) =>
  Math.hypot(
    (a.lon - b.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180),
    (a.lat - b.lat) * 111_320,
  );

const PACE_MS = 3000;

const stopsAhead = (detail, now) =>
  detail.stops.filter(
    ({ predictedArrival, scheduledArrival }) =>
      Date.parse(predictedArrival ?? scheduledArrival) > now,
  ).length;

/** With realtime data, at most ten minutes late, and some way from the next stop. */
const onItsWay = ({ delaySeconds, next }, now, minutes) =>
  delaySeconds !== null &&
  delaySeconds <= 600 &&
  Date.parse(next?.arrival ?? "") - now >= minutes * 60_000;

const wellKnown = (detail, series) =>
  Boolean(detail?.vehicle?.seriesId && detail.photo && detail.frameKey) &&
  (!series || series.includes(detail.vehicle.seriesId));

async function runningRows(stage, category) {
  const rows = [];
  let cursor = null;
  let at = null;
  do {
    const query = new URLSearchParams({ category, limit: "100", ...(cursor ? { cursor } : {}) });
    const page = await api(stage, `/api/v1/trains/running?${query}`);
    at = Date.parse(page.at);
    rows.push(...page.trains);
    cursor = page.nextCursor;
  } while (cursor);
  return { at, rows };
}

const inside = (boxes, { lon, lat }) =>
  boxes.some(
    ({ west, east, south, north }) => lon > west && lon < east && lat > south && lat < north,
  );

/**
 * Running trains a clip can show: on their way, with a known series, a photo and several stops ahead, and on the map,
 * or in some parts of it. The fastest come first.
 */
export async function runningTrains(
  stage,
  { category = "hsr", minutes = 8, stops = 3, within, series },
) {
  const { at: now, rows } = await runningRows(stage, category);
  const found = [];
  for (const row of rows.filter((train) => onItsWay(train, now, minutes))) {
    const detail = await api(stage, `/api/v1/trains/${row.train.tripInstanceId}`);
    if (!wellKnown(detail, series) || stopsAhead(detail, now) < stops) continue;
    const id = `live:${detail.frameKey}`;
    const before = await trainOnMap(stage, id);
    if (before && (!within || inside(within, before))) found.push({ id, row, before });
  }
  await stage.hold(PACE_MS);
  const paced = [];
  for (const train of found) {
    const after = await trainOnMap(stage, train.id);
    if (after) paced.push({ ...train, at: after, pace: metres(train.before, after) });
  }
  return paced.sort((a, b) => b.pace - a.pace);
}

export const camera = (stage) =>
  stage.page.evaluate(() => {
    const map = window.gerlinesMap;
    const { lng, lat } = map.getCenter();
    return { lon: lng, lat, zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
  });

/** Goes down to a place in steps and back, so the way there has its tiles before it is filmed. */
export async function warmZoom(stage, place, zoom) {
  const start = await camera(stage);
  for (let at = Math.ceil(start.zoom); at <= zoom; at++) {
    await stage.page.evaluate((to) => window.gerlinesMap.jumpTo(to), {
      center: [place.lon, place.lat],
      zoom: at,
    });
    await stage.hold(300);
    await stage.page
      .waitForFunction(() => window.gerlinesMap.areTilesLoaded(), null, { timeout: 8000 })
      .catch(() => {});
  }
  await look(stage, start);
}

export const row = (stage) => stage.page.locator("li[data-row]").filter({ visible: true }).first();

export const closePanel = async (stage) => {
  await stage.page.locator("[data-slot=panel-close]").filter({ visible: true }).first().click();
  await stage.hold(1500);
};

/** The first of some named stations whose board holds no text a clip may not show. */
export async function cleanStation(stage, names) {
  for (const name of names) {
    const station = await stationNamed(stage, name);
    await openApp(stage, { station: station.id });
    await row(stage).waitFor({ timeout: 60_000 });
    await stage.hold(2500);
    if (await isClean(stage)) return station;
  }
  throw new ForbiddenText();
}

/** The search field of the panel, or on the phone the one over the map. */
export const searchField = (stage) =>
  stage.page
    .getByRole("combobox", { name: word(stage.lang, "search_label") })
    .filter({ visible: true })
    .first();

export const option = (stage, name) => stage.page.getByRole("option", { name }).first();

/** Whether a train on the map stands clear of place names, so a viewer sees what is clicked. */
export const standsClear = (stage, { x, y }) =>
  stage.page.evaluate(
    ([left, top]) =>
      window.gerlinesMap
        .queryRenderedFeatures([
          [left - 26, top - 16],
          [left + 26, top + 16],
        ])
        .every(({ layer }) => layer.type !== "symbol"),
    [x, y],
  );

/**
 * Back to the first picture without a reload, so that what was looked at once is still in the page and opens at once:
 * every panel closed, the search empty, the list at its top and the camera where it was.
 */
export async function rewind(stage, view) {
  const close = stage.page.locator("[data-slot=panel-close]").filter({ visible: true }).first();
  if (await close.isVisible()) await close.click();
  await stage.hold(1500);
  const search = searchField(stage);
  if (await search.isVisible()) await search.fill("");
  await stage.page.evaluate(() => {
    document.activeElement?.blur();
    for (const box of document.querySelectorAll("[data-slot=panel-home-scroll]")) box.scrollTop = 0;
  });
  await look(stage, view);
}

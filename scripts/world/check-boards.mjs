#!/usr/bin/env node
// Compares the world's station boards with the recorded DB Timetables (IRIS) boards as known at the same instants.
// Usage: node scripts/world/check-boards.mjs <out.json> --recordings DIR [--base URL] [--at ISO,ISO]
// Reads HTTP and the recordings only; the output holds counts and the differing or unmatched rows, no texts or message ids.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { sameTrack } from "../../packages/schema/src/platform.ts";
import { assembleBoard } from "../../services/ingest/src/signals/board/assemble.ts";
import { recordedBoardInput } from "../../services/ingest/src/signals/board/recorded.ts";

const MINUTE = 60_000;
const MARGIN = 30 * MINUTE;
const WINDOW = 60 * MINUTE;
const AT = "2026-11-13T15:30:00Z,2026-11-13T16:30:00Z,2026-11-13T17:30:00Z";

/** Chosen by Land and size before any comparison was run. */
export const STATIONS = [
  [8000207, "Köln Hbf", "NW"],
  [8000261, "München Hbf", "BY"],
  [8002549, "Hamburg Hbf", "HH"],
  [8011160, "Berlin Hbf", "BE"],
  [8000105, "Frankfurt (Main) Hbf", "HE"],
  [8000096, "Stuttgart Hbf", "BW"],
  [8000152, "Hannover Hbf", "NI"],
  [8010205, "Leipzig Hbf", "SN"],
  [8000050, "Bremen Hbf", "HB"],
  [8000240, "Mainz Hbf", "RP"],
  [8000323, "Saarbrücken Hbf", "SL"],
  [8010101, "Erfurt Hbf", "TH"],
  [8010224, "Magdeburg Hbf", "ST"],
  [8010304, "Rostock Hbf", "MV"],
  [8012666, "Potsdam Hbf", "BB"],
  [8000271, "Neumünster", "SH"],
  [8000116, "Traunstein", "BY"],
  [8000155, "Heide (Holst)", "SH"],
  [8000322, "Rottweil", "BW"],
  [8000800, "Norden", "NI"],
];

const ms = (instant) => (instant === null ? Number.NaN : Date.parse(instant));
const bare = (value) => value?.replace(/^0+/, "") || null;
const lineOf = (value) => value?.replace(/\s+/g, "").toUpperCase() || null;
/** IRIS gives FlixTrain the line 30 and the category FLX, the timetable names it FLX30. */
const officialLine = ({ category, line }) =>
  lineOf(/^\d+$/.test(line ?? "") ? `${category ?? ""}${line}` : line);
const worldLine = (train) => lineOf(train.line ?? train.title);
const gapOf = (a, b) => Math.abs(ms(a.scheduledTime) - ms(b.scheduledTime));

/**
 * Pairs official and world rows of one list by train number, each row once, the closest planned times first and at most
 * 30 minutes apart.
 */
export function matchRows(official, world) {
  const candidates = [];
  for (const [i, a] of official.entries()) {
    const number = bare(a.train.number);
    for (const [j, b] of world.entries()) {
      const gap = gapOf(a, b);
      if (number && number === bare(b.train.trainNumber) && gap <= MARGIN) {
        candidates.push({ i, j, gap });
      }
    }
  }
  candidates.sort((a, b) => a.gap - b.gap || a.i - b.i || a.j - b.j);
  const usedOfficial = new Set();
  const usedWorld = new Set();
  const pairs = [];
  for (const { i, j } of candidates) {
    if (usedOfficial.has(i) || usedWorld.has(j)) continue;
    usedOfficial.add(i);
    usedWorld.add(j);
    pairs.push([official[i], world[j]]);
  }
  return {
    pairs,
    onlyOfficial: official.filter((_, i) => !usedOfficial.has(i)),
    onlyWorld: world.filter((_, j) => !usedWorld.has(j)),
  };
}

function compared(a, b, agrees) {
  if (a === null && b === null) return "neither";
  if (a === null) return "missing_official";
  if (b === null) return "missing_world";
  return agrees ? "agree" : "differ";
}

const shown = (platform) => platform.actual ?? platform.scheduled;

/** The verdict of each compared field for one matched pair. */
export function compareRow(official, world) {
  const [a, b] = [official.platform, world.platform];
  const cancelled = [official.state === "cancelled", world.state === "cancelled"];
  const late = [official.delaySeconds, world.delaySeconds];
  return {
    plannedTime: gapOf(official, world) <= MINUTE ? "agree" : "differ",
    plannedPlatform: compared(a.scheduled, b.scheduled, sameTrack(a.scheduled, b.scheduled)),
    shownPlatform: compared(shown(a), shown(b), sameTrack(shown(a), shown(b))),
    cancelled: cancelled[0] === cancelled[1] ? "agree" : "differ",
    delay: cancelled.includes(true)
      ? "cancelled"
      : compared(late[0], late[1], Math.abs(late[0] - late[1]) <= 60),
  };
}

/** Why an official row has no world row, as far as the rows show it. */
export function reasonOnlyOfficial(row, worldUnmatched) {
  if (/^(bus|sev|ev)/i.test(row.train.category ?? "")) return "bus";
  const line = officialLine(row.train);
  const twin = worldUnmatched.find(
    (other) => line && gapOf(other, row) <= MINUTE && worldLine(other.train) === line,
  );
  if (twin) return twin.train.trainNumber ? "same_line_other_number" : "same_line_no_number";
  if (row.state === "added") return "added";
  if (row.planMissing) return "not_in_recorded_plan";
  return row.state === "cancelled" ? "cancelled_not_in_world" : "not_in_world";
}

/** Why a world row has no official row, as far as the rows show it. */
export function reasonOnlyWorld(row, officialUnmatched, mainStopPlaceId) {
  const line = worldLine(row.train);
  const twin = officialUnmatched.some(
    (other) => line && officialLine(other.train) === line && gapOf(other, row) <= MINUTE,
  );
  if (twin) return row.train.trainNumber ? "same_line_other_number" : "same_line_no_number";
  if (row.stopPlaceId !== mainStopPlaceId) return "other_stop_place_of_station";
  if (row.state === "added") return "added";
  if (row.train.foreign) return "foreign";
  return row.train.trainNumber ? "not_in_official" : "no_number";
}

function bump(counts, key, by = 1) {
  counts[key] = (counts[key] ?? 0) + by;
}

/** Adds every count of `part` into `total`, nested objects included. */
export function addCounts(total, part) {
  for (const [key, value] of Object.entries(part)) {
    if (typeof value === "number") bump(total, key, value);
    else total[key] = addCounts(total[key] ?? {}, value);
  }
  return total;
}

const VALUES = {
  plannedTime: (row) => row.scheduledTime,
  plannedPlatform: (row) => row.platform.scheduled,
  shownPlatform: (row) => shown(row.platform),
  cancelled: (row) => row.state,
  delay: (row) => row.delaySeconds,
};

/** Counts one matched pair into the tally and returns the fields that differ. */
function tallyPair(tally, [a, b]) {
  const verdict = compareRow(a, b);
  if (!a.planMissing) {
    bump(tally.inRecordedPlan, "official");
    bump(tally.inRecordedPlan, "plannedTimeAgrees", verdict.plannedTime === "agree" ? 1 : 0);
  }
  if (["agree", "differ"].includes(verdict.delay)) {
    const source = b.sourceId ?? "none";
    tally.delaySource[source] ??= {};
    bump(tally.delaySource[source], verdict.delay);
  }
  for (const [field, result] of Object.entries(verdict)) {
    tally.fields[field] ??= {};
    bump(tally.fields[field], result);
  }
  return Object.keys(verdict)
    .filter((field) => verdict[field] === "differ")
    .map((field) => ({
      field,
      train: b.train.title,
      number: b.train.trainNumber,
      sourceId: b.sourceId,
      timeKind: b.timeKind,
      official: VALUES[field](a),
      world: VALUES[field](b),
    }));
}

/**
 * Compares one list. Rows count when their planned time lies in the window; the wider lists only serve the match, so a
 * train that the two sides plan on different sides of an edge is a time difference and not a missing row.
 */
export function compareList(official, world, { from, to, mainStopPlaceId }) {
  const inside = (row) => ms(row.scheduledTime) >= from && ms(row.scheduledTime) < to;
  const { pairs, onlyOfficial, onlyWorld } = matchRows(official, world);
  const counted = pairs.filter(([row]) => inside(row));
  const missing = onlyOfficial.filter(inside);
  const extra = onlyWorld.filter(inside);
  const tally = {
    official: counted.length + missing.length,
    matched: counted.length,
    inRecordedPlan: { official: 0, plannedTimeAgrees: 0 },
    fields: {},
    delaySource: {},
    onlyOfficial: {},
    onlyWorld: {},
  };
  const differences = [];
  for (const pair of counted) differences.push(...tallyPair(tally, pair));
  const unmatched = [];
  for (const row of missing) {
    const reason = reasonOnlyOfficial(row, onlyWorld);
    const { category, line, number } = row.train;
    bump(tally.onlyOfficial, reason);
    if (!row.planMissing) bump(tally.inRecordedPlan, "official");
    unmatched.push({ side: "official", reason, category, line, number, time: row.scheduledTime });
  }
  for (const row of extra) {
    const reason = reasonOnlyWorld(row, onlyOfficial, mainStopPlaceId);
    const { category, title: line, trainNumber: number } = row.train;
    const operator = row.train.operator?.name ?? null;
    bump(tally.onlyWorld, reason);
    unmatched.push({
      side: "world",
      reason,
      category,
      line,
      number,
      operator,
      time: row.scheduledTime,
    });
  }
  return { tally, differences, unmatched };
}

/** Rounded down, so a share below a bound never reads as the bound. */
const percent = (part, whole) => (whole === 0 ? null : Math.floor((1000 * part) / whole) / 10);

/** Shares of a tally: of all official rows, of the matched ones, and of those where both sides name a value. */
export function sharesOf({ official, matched, inRecordedPlan, fields }) {
  const agreeing = (field) => fields[field]?.agree ?? 0;
  const both = (field) => percent(agreeing(field), agreeing(field) + (fields[field]?.differ ?? 0));
  return {
    matchedOfOfficial: percent(matched, official),
    plannedTimeOfOfficial: percent(agreeing("plannedTime"), official),
    plannedTimeOfRecordedPlan: percent(inRecordedPlan.plannedTimeAgrees, inRecordedPlan.official),
    plannedTimeOfMatched: percent(agreeing("plannedTime"), matched),
    plannedPlatformBothNamed: both("plannedPlatform"),
    plannedPlatformOfMatched: percent(agreeing("plannedPlatform"), matched),
    shownPlatformBothNamed: both("shownPlatform"),
    cancelledOfMatched: percent(agreeing("cancelled"), matched),
    delayBothNamed: both("delay"),
  };
}

const sleep = (duration) => new Promise((done) => setTimeout(done, duration));

async function getJson(url) {
  for (let tries = 1; ; tries += 1) {
    const response = await fetch(url);
    if (response.status === 429 && tries < 8) {
      await response.text();
      await sleep((Number(response.headers.get("retry-after")) || 15) * 1000 + 250);
      continue;
    }
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    return response.json();
  }
}

async function worldBoard(base, id, { at, from, minutes, direction }) {
  const rows = [];
  let cursor = null;
  let board;
  do {
    const query = new URLSearchParams({
      at: new Date(at).toISOString(),
      from: new Date(from).toISOString(),
      minutes: String(minutes),
      direction,
      limit: "200",
      ...(cursor ? { cursor } : {}),
    });
    board = await getJson(`${base}/api/v1/stations/${id}/board?${query}`);
    rows.push(...board.rows);
    cursor = board.nextCursor;
  } while (cursor);
  return { rows, station: board.station, version: board.timetableVersion };
}

async function stationId(base, eva, name) {
  const query = new URLSearchParams({ q: name, lang: "de" });
  const { results } = await getJson(`${base}/api/v1/search?${query}`);
  return results.find((result) => result.kind === "station" && result.eva === eva)?.id ?? null;
}

async function compareStation({ base, recordings, instants }, [eva, name, land]) {
  const id = await stationId(base, eva, name);
  const result = { eva, name, land, found: id !== null, version: null, coverage: [], lists: [] };
  if (!id) return result;
  for (const instant of instants) {
    const at = Date.parse(instant);
    const from = at - MARGIN;
    const minutes = (WINDOW + 2 * MARGIN) / MINUTE;
    const official = assembleBoard(
      await recordedBoardInput({ root: recordings, eva, at, from, minutes }),
    );
    result.coverage.push({
      at: instant,
      plan: official.coverage.state,
      reasons: official.coverage.reasons,
      realtime: official.realtime.state,
    });
    for (const direction of ["departures", "arrivals"]) {
      const world = await worldBoard(base, id, { at, from, minutes, direction });
      result.version = world.version;
      const list = compareList(official[direction], world.rows, {
        from: at,
        to: at + WINDOW,
        mainStopPlaceId: world.station.stopPlaceIds[0],
      });
      result.lists.push({ at: instant, direction, ...list });
    }
  }
  return result;
}

const sumOf = (lists) => lists.reduce((total, { tally }) => addCounts(total, tally), {});

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      recordings: { type: "string" },
      base: { type: "string", default: "http://127.0.0.1:8797" },
      at: { type: "string", default: AT },
    },
  });
  const [out] = positionals;
  const { base, recordings } = values;
  if (!out || !recordings) {
    process.stderr.write("usage: check-boards.mjs <out.json> --recordings DIR [options]\n");
    process.exit(2);
  }
  const instants = values.at.split(",");
  const stations = [];
  for (const station of STATIONS) {
    stations.push(await compareStation({ base, recordings, instants }, station));
  }
  const lists = stations.flatMap((station) => station.lists);
  const total = sumOf(lists);
  const summary = {
    total,
    shares: lists.length > 0 ? sharesOf(total) : null,
    byInstant: instants.map((at) => ({
      at,
      ...sharesOf(sumOf(lists.filter((list) => list.at === at))),
    })),
    byStation: stations.map(({ eva, name, land, found, lists: own }) => {
      const tally = sumOf(own);
      return found
        ? { eva, name, land, official: tally.official, ...sharesOf(tally) }
        : { eva, name, land, official: null };
    }),
  };
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, `${JSON.stringify({ base, instants, summary, stations }, null, 1)}\n`);
  process.stdout.write(`${JSON.stringify({ ...summary, byStation: undefined }, null, 1)}\n`);
  for (const row of summary.byStation) process.stdout.write(`${JSON.stringify(row)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();

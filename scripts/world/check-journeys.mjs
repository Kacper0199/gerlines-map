#!/usr/bin/env node
// Asks the world's API, one read at a time, 20 journeys with a stop on the way and the 50 pairs of journey-pair-list.mjs.
// Usage: node scripts/world/check-journeys.mjs <out.json> [--base URL] [--day YYYY-MM-DD] [--at ISO] [--reference pairs.json]
// --day is the service day of the 50 pairs; the via queries leave after --at. --reference is an earlier output of
// apps/web/scripts/journey-pairs.mjs: a fastest journey more than 20 % and 20 minutes off it is named.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { FEED_STOPS, PAIRS } from "../../apps/web/scripts/journey-pair-list.mjs";
import { nameHoldsQuery } from "../../apps/web/scripts/station-match.mjs";

const TRAINS = "hsr,ld,night,rfast,reg,sbahn";
const MINUTE = 60_000;
const READ_GAP_MS = 2_200;
const RATE_LIMIT_TRIES = 8;

export const VIA_QUERIES = [
  ["Köln Hbf", "Berlin Hbf", "Hannover Hbf", 0],
  ["Köln Hbf", "Berlin Hbf", "Hannover Hbf", 15],
  ["Köln Hbf", "Berlin Hbf", "Hannover Hbf", 45],
  ["Berlin Hbf", "München Hbf", "Erfurt Hbf", 0],
  ["Berlin Hbf", "München Hbf", "Nürnberg Hbf", 15],
  ["Hamburg Hbf", "Köln Hbf", "Osnabrück Hbf", 15],
  ["Hamburg Hbf", "Frankfurt (Main) Hbf", "Göttingen", 45],
  ["Frankfurt (Main) Hbf", "Dresden Hbf", "Leipzig Hbf", 45],
  ["Köln Hbf", "Nürnberg Hbf", "Würzburg Hbf", 0],
  ["Bremen Hbf", "Hamburg Hbf", "Lüneburg", 15],
  ["München Hbf", "Nürnberg Hbf", "Ingolstadt Hbf", 15],
  ["München Hbf", "Salzburg Hbf", "Rosenheim", 45],
  ["Köln Hbf", "Frankfurt (Main) Hbf", "Bonn Hbf", 15],
  ["Kiel Hbf", "Berlin Hbf", "Hamburg Hbf", 45],
  ["Leipzig Hbf", "Nürnberg Hbf", "Erfurt Hbf", 15],
  ["Hamburg Hbf", "Leipzig Hbf", "Magdeburg Hbf", 0],
  ["Nürnberg Hbf", "Passau Hbf", "Regensburg Hbf", 45],
  ["Stuttgart Hbf", "Ulm Hbf", "Plochingen", 0],
  ["Mannheim Hbf", "Basel SBB", "Karlsruhe Hbf", 15],
  ["Dortmund Hbf", "Aachen Hbf", "Düsseldorf Hbf", 0],
];

const ms = (instant) => Date.parse(instant);
const transit = (journey) => journey.legs.filter((leg) => leg.kind === "transit");

function visitTouchesLegs(journey, visit) {
  if (!visit.inTrain) {
    return journey.legs.some((leg) =>
      [leg.from.stopId, leg.to.stopId].includes(visit.visitedStopId),
    );
  }
  return transit(journey).some(
    (leg) =>
      ms(leg.scheduledDeparture) <= ms(visit.arrival) &&
      ms(leg.scheduledArrival) >= ms(visit.departure),
  );
}

/** The faults of one journey by its planned times; liveStayS says what a delay leaves of the stay. */
export function viaFaults(journey, { asked, stayMinutes }) {
  const faults = [];
  const visit = journey.via?.[0];
  const legs = transit(journey);
  if (!visit?.found) faults.push("via_not_called_at");
  else {
    if (!visitTouchesLegs(journey, visit)) faults.push("via_not_in_legs");
    if (stayMinutes > 0 && !((visit.stayS ?? -1) >= stayMinutes * 60)) faults.push("stay_not_kept");
  }
  if (legs.some((leg) => leg.category === "bus" || /BUS|COACH/.test(leg.motisMode))) {
    faults.push("bus");
  }
  if (legs.length > 0 && ms(legs[0].scheduledDeparture) < ms(asked)) {
    faults.push("leaves_before_asked");
  }
  const overlaps = legs.some(
    (leg, index) => index > 0 && ms(leg.scheduledDeparture) < ms(legs[index - 1].scheduledArrival),
  );
  if (overlaps) faults.push("times_not_in_order");
  return faults;
}

/** The stay left at the via stop by the times known now, in seconds; null in the train or without both trains. */
export function liveStayS(journey) {
  const visit = journey.via?.[0];
  if (!visit?.found || visit.inTrain) return null;
  const legs = transit(journey);
  const next = legs.findIndex((leg) => ms(leg.scheduledDeparture) === ms(visit.departure));
  return next < 1 ? null : (ms(legs[next].departure) - ms(legs[next - 1].arrival)) / 1000;
}

/** How a leg's end and the board row of the same train differ; null when they agree. */
export function boardDifference(leg, end, row) {
  if (ms(row.scheduledTime) !== ms(leg[end].scheduledTime)) return "scheduled_time";
  if (leg.cancelled !== (row.state === "cancelled")) return "cancelled";
  if (leg.cancelled) return null;
  const delay = leg.live?.[end === "from" ? "departureDelayS" : "arrivalDelayS"] ?? null;
  if (delay === null) return row.delaySeconds === null ? null : "live_missing_in_journey";
  if (row.delaySeconds === null) return "live_missing_on_board";
  return Math.abs(delay - row.delaySeconds) > 30 ? "delay" : null;
}

/** Whether a fastest time lies within a fifth, or 20 minutes, of the reference. */
export function durationVerdict(minutes, reference) {
  if (reference === null) return "no_reference";
  const off = minutes - reference;
  if (Math.abs(off) <= Math.max(20, reference * 0.2)) return "plausible";
  return off > 0 ? "slower" : "faster";
}

const sleep = (duration) => new Promise((done) => setTimeout(done, duration));

/** Waits as long as the API asks when the budget of this address, which others share, is spent. */
async function fetchInBudget(url) {
  for (let tries = 1; ; tries += 1) {
    const started = performance.now();
    const response = await fetch(url);
    const text = await response.text();
    if (response.status !== 429 || tries === RATE_LIMIT_TRIES) {
      return { response, text, took: Math.round(performance.now() - started) };
    }
    await sleep((Number(response.headers.get("retry-after")) || 15) * 1000 + 250);
  }
}

function client(base) {
  let readyAt = 0;
  return async (path, params, cost = 0) => {
    const wait = cost > 0 ? readyAt - Date.now() : 0;
    if (wait > 0) await sleep(wait);
    const url = `${base}${path}?${new URLSearchParams(params)}`;
    const { response, text, took } = await fetchInBudget(url);
    if (cost > 0) readyAt = Date.now() + cost * READ_GAP_MS;
    return response.ok
      ? { status: response.status, took, body: JSON.parse(text) }
      : { status: response.status, took, error: text.slice(0, 200) };
  };
}

function stationsOf(get) {
  const known = new Map();
  return async (name) => {
    if (!known.has(name)) {
      const { body } = await get("/api/v1/search", { q: name, lang: "en" });
      const hit = body?.results?.find(
        (result) =>
          result.kind === "station" &&
          (result.stopId ?? result.dhid) &&
          nameHoldsQuery(result.name, name),
      );
      const feed = FEED_STOPS[name] ? { stopId: FEED_STOPS[name], id: null } : null;
      known.set(name, hit ? { stopId: hit.stopId ?? hit.dhid, id: hit.id } : feed);
    }
    return known.get(name);
  };
}

/** Why a leg has no train of the database: the board's train of that number, or none. */
function withoutRun(rows, leg, end) {
  const number = leg.tripNumber?.replace(/^0+/, "");
  const namesake = number && rows.find((row) => row.train.trainNumber === number);
  if (!namesake) return number ? "no_run_number_not_on_board" : "no_run_no_number";
  const offMin = (ms(namesake.scheduledTime) - ms(leg[end].scheduledTime)) / MINUTE;
  return offMin === 0 ? "no_run_same_time_here" : "no_run_planned_time_differs";
}

async function compareWithBoard(get, at, stationId, leg, end) {
  if (!stationId) return "not_compared";
  const { body, status } = await get(`/api/v1/stations/${stationId}/board`, {
    at,
    direction: end === "from" ? "departures" : "arrivals",
    from: new Date(ms(leg[end].scheduledTime) - 30 * MINUTE).toISOString(),
    minutes: "60",
    limit: "100",
  });
  if (!body) return `board_${status}`;
  const instance = leg.live?.tripInstanceId ?? leg.run?.tripInstanceId;
  if (!instance) return withoutRun(body.rows, leg, end);
  const row = body.rows.find((candidate) => candidate.train.tripInstanceId === instance);
  return row ? (boardDifference(leg, end, row) ?? "same") : "not_on_board";
}

async function boardChecks(get, at, journey, { from, to, via }) {
  const legs = transit(journey);
  const visit = journey.via?.[0];
  const next = visit?.inTrain
    ? -1
    : legs.findIndex((leg) => ms(leg.scheduledDeparture) === ms(visit?.departure));
  const ends = [
    [from.id, legs[0], "from"],
    [to.id, legs.at(-1), "to"],
    ...(next > 0
      ? [
          [via.id, legs[next - 1], "to"],
          [via.id, legs[next], "from"],
        ]
      : []),
  ];
  const checks = [];
  for (const [stationId, leg, end] of ends) {
    const result = await compareWithBoard(get, at, stationId, leg, end);
    checks.push({ end, train: leg.tripNumber, live: Boolean(leg.live), result });
  }
  return checks;
}

async function viaRow(get, station, at, [fromName, toName, viaName, stayMinutes], index) {
  const [from, to, via] = [await station(fromName), await station(toName), await station(viaName)];
  const id = `via-${String(index + 1).padStart(2, "0")}`;
  const row = { id, from: fromName, to: toName, via: viaName, stayMinutes };
  if (!(from && to && via)) return { ...row, outcome: "station_not_found" };
  const stops = { from: from.stopId, to: to.stopId, via: via.stopId };
  const answer = await get(
    "/api/v1/journeys",
    { ...stops, viaStay: String(stayMinutes), time: at, at, categories: TRAINS },
    2,
  );
  if (!answer.body) {
    return { ...row, stops, outcome: "error", status: answer.status, error: answer.error };
  }
  const { journeys, removedBy, realtime } = answer.body;
  const faults = journeys.flatMap((journey) =>
    viaFaults(journey, { asked: at, stayMinutes }).map((fault) => ({ journey: journey.id, fault })),
  );
  const shortenedByDelay = journeys
    .map((journey) => ({ journey: journey.id, liveStayS: liveStayS(journey) }))
    .filter(({ liveStayS: left }) => left !== null && left < stayMinutes * 60);
  const answered = faults.length === 0 ? "kept" : "faults";
  return {
    ...row,
    stops,
    outcome: journeys.length === 0 ? "empty" : answered,
    ms: answer.took,
    journeys: journeys.length,
    removedBy,
    realtimeState: realtime?.state ?? null,
    legsWithRealtime: realtime?.legsWithRealtime ?? null,
    faults,
    shortenedByDelay,
    board: journeys[0] ? await boardChecks(get, at, journeys[0], { from, to, via }) : [],
  };
}

async function pairRow(get, station, day, reference, [kind, fromName, toName, time], index) {
  const [from, to] = [await station(fromName), await station(toName)];
  const id = `pair-${String(index + 1).padStart(2, "0")}`;
  const row = { id, kind, from: fromName, to: toName, time };
  if (!(from && to)) return { ...row, outcome: "station_not_found" };
  const stops = { from: from.stopId, to: to.stopId };
  const answer = await get(
    "/api/v1/journeys",
    { ...stops, time: `${day}T${time}:00+01:00`, categories: TRAINS },
    1,
  );
  if (!answer.body) {
    return { ...row, stops, outcome: "error", status: answer.status, error: answer.error };
  }
  const { journeys, removedBy } = answer.body;
  if (journeys.length === 0) return { ...row, stops, outcome: "empty", ms: answer.took, removedBy };
  const spans = journeys.map((journey) => {
    const legs = transit(journey);
    return ms(legs.at(-1)?.scheduledArrival) - ms(legs[0]?.scheduledDeparture);
  });
  const fastestMin = Math.round(Math.min(...spans) / MINUTE);
  const referenceMin = reference?.[index]?.minDurationMin ?? null;
  const duration = durationVerdict(fastestMin, referenceMin);
  const found = { journeys: journeys.length, fastestMin, referenceMin, duration };
  return { ...row, stops, outcome: "answered", ms: answer.took, ...found };
}

function countBy(list, key) {
  const counts = {};
  for (const item of list) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
}

function summaryOf(via, pairs) {
  return {
    via: countBy(via, (row) => row.outcome),
    viaJourneys: via.reduce((sum, row) => sum + (row.journeys ?? 0), 0),
    viaFaults: countBy(
      via.flatMap((row) => row.faults ?? []),
      ({ fault }) => fault,
    ),
    viaJourneysShortenedByDelay: via.flatMap((row) => row.shortenedByDelay ?? []).length,
    board: countBy(
      via.flatMap((row) => row.board ?? []),
      ({ live, result }) => `${live ? "live" : "planned"} ${result}`,
    ),
    pairs: countBy(pairs, (row) => row.outcome),
    durations: countBy(
      pairs.filter((row) => row.duration),
      (row) => row.duration,
    ),
  };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      base: { type: "string", default: "http://127.0.0.1:8797" },
      day: { type: "string", default: "2026-11-13" },
      at: { type: "string", default: "2026-11-13T15:30:00Z" },
      reference: { type: "string" },
    },
  });
  const [out] = positionals;
  if (!out) {
    process.stderr.write("usage: node scripts/world/check-journeys.mjs <out.json> [options]\n");
    process.exit(2);
  }
  const { base, day, at } = values;
  const reference = values.reference
    ? JSON.parse(readFileSync(values.reference, "utf8")).rows
    : null;
  const get = client(base);
  const station = stationsOf(get);
  const via = [];
  const pairs = [];
  mkdirSync(dirname(resolve(out)), { recursive: true });
  const save = () => {
    const summary = summaryOf(via, pairs);
    writeFileSync(out, `${JSON.stringify({ base, at, day, summary, via, pairs }, null, 1)}\n`);
    return summary;
  };
  for (const [index, query] of VIA_QUERIES.entries()) {
    via.push(await viaRow(get, station, at, query, index));
    save();
  }
  for (const [index, pair] of PAIRS.entries()) {
    pairs.push(await pairRow(get, station, day, reference, pair, index));
    save();
  }
  process.stdout.write(`${JSON.stringify(save(), null, 1)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();

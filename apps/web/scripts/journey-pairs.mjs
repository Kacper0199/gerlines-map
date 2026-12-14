#!/usr/bin/env node
// Scripted journey pairs for WP-8.2: resolves each station name through /api/v1/search to its DELFI stop id,
// asks /api/v1/journeys (with route lines, as the planner does) and reports share answered, latency and failures.
// The planner path takes the first station hit with a stop id (stopId, or dhid from an older API) whose
// name holds the asked name (station-match.mjs), as a person typing it would accept; any other hit, such as
// Metzingen Bahnhof for Metz, leaves the station not enterable. Such a station falls back to its stop id in the
// enriched DELFI feed of 2026-10-19, so the API is measured on every pair while the planner path is counted apart.
// Each answered row keeps its journeys with their train legs (stops, planned times, train numbers) for the plausibility
// check against DB's plan (journey-plausibility.ts).
// Usage: node scripts/journey-pairs.mjs <base url> <out.json> [service day, default 2026-11-10]. Paced under the 30
// journey requests per minute limit.
import { writeFileSync } from "node:fs";
import { FEED_STOPS, PAIRS } from "./journey-pair-list.mjs";
import { nameHoldsQuery } from "./station-match.mjs";

const [base, out, day] = process.argv.slice(2);
if (!(base && out)) {
  process.stderr.write(
    "usage: node scripts/journey-pairs.mjs <base url> <out.json> [YYYY-MM-DD]\n",
  );
  process.exit(2);
}

const DAY = day ?? "2026-11-10";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stationCache = new Map();

async function station(name) {
  if (stationCache.has(name)) return stationCache.get(name);
  const response = await fetch(
    `${base}/api/v1/search?${new URLSearchParams({ q: name, lang: "en" })}`,
  );
  const body = await response.json();
  const found = (body.results ?? []).find(
    (result) =>
      result.kind === "station" &&
      (result.stopId ?? result.dhid) &&
      nameHoldsQuery(result.name, name),
  );
  const feed = FEED_STOPS[name];
  const value = found
    ? { name: found.name, stopId: found.stopId ?? found.dhid, via: "search" }
    : feed
      ? { name, stopId: feed, via: "feed" }
      : null;
  stationCache.set(name, value);
  return value;
}

function stopOf(stop) {
  return {
    stopId: stop.stopId,
    name: stop.name,
    lat: stop.lat,
    lon: stop.lon,
    scheduledTime: stop.scheduledTime,
  };
}

function journeyOf(journey) {
  return {
    departure: journey.departure,
    arrival: journey.arrival,
    durationS: journey.durationS,
    transfers: journey.transfers,
    legs: journey.legs
      .filter((leg) => leg.kind === "transit")
      .map((leg) => ({
        category: leg.category,
        line: leg.line,
        tripNumber: leg.tripNumber,
        operator: leg.operator,
        scheduledDeparture: leg.scheduledDeparture,
        scheduledArrival: leg.scheduledArrival,
        from: stopOf(leg.from),
        to: stopOf(leg.to),
      })),
  };
}

function instant(local) {
  return `${DAY}T${local}:00+01:00`;
}

const rows = [];
for (const [kind, fromName, toName, time] of PAIRS) {
  const [from, to] = [await station(fromName), await station(toName)];
  const row = { kind, from: fromName, to: toName, time };
  if (!(from && to)) {
    rows.push({ ...row, outcome: "station_not_found", missing: !from ? fromName : toName });
    continue;
  }
  row.via = from.via === "search" && to.via === "search" ? "search" : "feed";
  row.fromStop = `${from.name} ${from.stopId}`;
  row.toStop = `${to.name} ${to.stopId}`;
  row.askedTime = instant(time);
  const params = new URLSearchParams({
    from: from.stopId,
    to: to.stopId,
    time: instant(time),
    results: "5",
    geometry: "true",
  });
  let started = performance.now();
  let response = await fetch(`${base}/api/v1/journeys?${params}`);
  for (let tries = 1; response.status === 429 && tries < 8; tries += 1) {
    await sleep((Number(response.headers.get("retry-after")) || 15) * 1000 + 250);
    started = performance.now();
    response = await fetch(`${base}/api/v1/journeys?${params}`);
  }
  const text = await response.text();
  row.ms = Math.round(performance.now() - started);
  row.status = response.status;
  row.bytes = text.length;
  if (response.status === 200) {
    const body = JSON.parse(text);
    const legs = body.journeys.flatMap((journey) =>
      journey.legs.filter((leg) => leg.kind === "transit"),
    );
    row.journeys = body.journeys.length;
    row.outcome = body.journeys.length > 0 ? "answered" : "empty";
    row.legsWithLine = legs.filter((leg) => leg.geometry).length;
    row.legs = legs.length;
    row.firstDeparture = body.journeys[0]?.departure ?? null;
    row.journeyLegs = body.journeys.map(journeyOf);
    row.minDurationMin = body.journeys.length
      ? Math.round(Math.min(...body.journeys.map((journey) => journey.durationS)) / 60)
      : null;
  } else {
    row.outcome = "error";
    row.error = text.slice(0, 200);
  }
  rows.push(row);
  process.stdout.write(
    `${row.outcome.padEnd(17)} ${String(row.ms ?? "").padStart(6)} ms  ${kind} ${fromName} -> ${toName}\n`,
  );
  await sleep(2_200);
}

const timed = rows
  .filter((row) => typeof row.ms === "number")
  .map((row) => row.ms)
  .sort((a, b) => a - b);
const pick = (q) => timed[Math.min(timed.length - 1, Math.floor(q * timed.length))];
const answered = rows.filter((row) => row.outcome === "answered").length;
const summary = {
  day: DAY,
  pairs: rows.length,
  answered,
  shareAnswered: answered / rows.length,
  medianMs: pick(0.5),
  p95Ms: pick(0.95),
  maxMs: timed.at(-1),
  byKind: Object.fromEntries(
    ["hub", "regional", "cross-border", "night"].map((kind) => {
      const of = rows.filter((row) => row.kind === kind);
      return [
        kind,
        { pairs: of.length, answered: of.filter((row) => row.outcome === "answered").length },
      ];
    }),
  ),
  plannerPath: {
    pairs: rows.filter((row) => row.via === "search").length,
    answered: rows.filter((row) => row.via === "search" && row.outcome === "answered").length,
  },
  legs: rows.reduce((sum, row) => sum + (row.legs ?? 0), 0),
  legsWithLine: rows.reduce((sum, row) => sum + (row.legsWithLine ?? 0), 0),
};
writeFileSync(out, `${JSON.stringify({ summary, rows }, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);

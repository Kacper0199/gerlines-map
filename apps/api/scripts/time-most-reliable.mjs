import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  RELIABILITY_SORT_DEADLINE_MS,
  readGate,
  reliabilityCache,
  trainReliability,
  trainReliabilityWithin,
} from "../src/journeys/reliability.ts";
import { categoryOfLeg } from "../src/router/categories.ts";
import { loadPlanFixture } from "../src/router/fixtures.ts";
import { statsFromEnv } from "../src/stats/config.ts";

const usage =
  "usage: STATS_DATABASE_URL=<read-only postgres url> node scripts/time-most-reliable.mjs <now, ISO> [rounds]";
const [nowText, roundsText = "5"] = process.argv.slice(2);
const nowMs = Date.parse(nowText ?? "");
const rounds = Number(roundsText);
const stats = statsFromEnv(process.env, { error: (line) => process.stderr.write(`${line}\n`) });
if (!stats || Number.isNaN(nowMs) || !(rounds > 0)) {
  process.stderr.write(`${usage}\n`);
  process.exit(2);
}

const TRAIN_NUMBER = /^[0-9A-Za-z]{1,12}$/;
const fixtures = fileURLToPath(new URL("../test/fixtures/", import.meta.url));
const keys = new Map();
for (const name of readdirSync(fixtures).filter((file) => file.startsWith("motis-plan-"))) {
  for (const itinerary of loadPlanFixture(name).itineraries) {
    for (const leg of itinerary.legs) {
      if (leg.mode === "WALK" || !TRAIN_NUMBER.test(leg.tripShortName ?? "")) continue;
      const key = {
        category: categoryOfLeg(leg),
        number: leg.tripShortName,
        operator: leg.agencyName ?? null,
      };
      keys.set(`${key.category}~${key.number}`, key);
    }
  }
}
const pool = [...keys.values()].sort((a, b) =>
  `${a.category}${a.number}`.localeCompare(`${b.category}${b.number}`),
);

function quantiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
  return { median: Math.round(median), worst: Math.round(sorted.at(-1)) };
}

/**
 * Times sort=mostReliable's statistics reads on the recorded journeys' trains: for 10, 20 and 30
 * trains, `rounds` different sets each with a fresh API cache, all reads (as the reliability
 * route) and the reads within the 2 s deadline (as the sort).
 */
const rows = [];
for (const size of [10, 20, 30]) {
  const full = [];
  const within = [];
  const readWithin = [];
  const known = [];
  for (let round = 0; round < rounds; round += 1) {
    const offset = (round * 11) % pool.length;
    const asked = [...pool.slice(offset), ...pool.slice(0, offset)].slice(0, size);
    const context = { source: stats, now: () => nowMs, reads: readGate() };
    let began = performance.now();
    const body = await trainReliability(asked, { ...context, cache: reliabilityCache() });
    full.push(performance.now() - began);
    known.push(body.trains.filter((train) => train.status === "known").length);
    began = performance.now();
    const read = await trainReliabilityWithin(asked, {
      ...context,
      cache: reliabilityCache(),
      deadlineMs: RELIABILITY_SORT_DEADLINE_MS,
    });
    within.push(performance.now() - began);
    readWithin.push(read.length);
  }
  rows.push({
    trains: size,
    rounds,
    allReadsMs: quantiles(full),
    perTrainMs: quantiles(full.map((ms) => ms / size)),
    withinDeadlineMs: quantiles(within),
    trainsReadWithinDeadline: { min: Math.min(...readWithin), max: Math.max(...readWithin) },
    knownTrains: { min: Math.min(...known), max: Math.max(...known) },
  });
}
process.stdout.write(
  `${JSON.stringify({ keysInPool: pool.length, now: nowText, rows }, null, 1)}\n`,
);
process.exit(0);

import { readFileSync, writeFileSync } from "node:fs";

const usage = "usage: node scripts/trim-plan-fixture.mjs <recorded plan fixture.json>...";
const files = process.argv.slice(2);
if (files.length === 0) {
  process.stderr.write(`${usage}\n`);
  process.exit(2);
}

/**
 * Leaves out each leg's intermediate stops from a recorded MOTIS plan answer. Only a fixture that
 * tests a via stop the journey passes in the train needs them; the rest only grow the repository.
 */
for (const file of files) {
  const fixture = JSON.parse(readFileSync(file, "utf8"));
  let removed = 0;
  for (const itinerary of fixture.response?.itineraries ?? []) {
    for (const leg of itinerary.legs) {
      if ("intermediateStops" in leg) {
        removed += Array.isArray(leg.intermediateStops) ? leg.intermediateStops.length : 0;
        delete leg.intermediateStops;
      }
    }
  }
  writeFileSync(file, `${JSON.stringify(fixture, null, 2)}\n`);
  process.stdout.write(`${file}: ${removed} intermediate stops left out\n`);
}

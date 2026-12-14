import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addCounts,
  compareList,
  compareRow,
  matchRows,
  reasonOnlyOfficial,
  reasonOnlyWorld,
  STATIONS,
  sharesOf,
} from "./check-boards.mjs";

const at = (time) => `2026-11-13T${time}:00.000Z`;

const official = (number, time, more = {}) => ({
  train: { category: "RE", number, line: "RE1" },
  scheduledTime: at(time),
  delaySeconds: 0,
  platform: { scheduled: "4", actual: null },
  state: "scheduled",
  planMissing: false,
  ...more,
});

const world = (trainNumber, time, more = {}) => ({
  train: { trainNumber, title: "RE1", line: "RE1", category: "reg", foreign: false },
  stopPlaceId: "main",
  scheduledTime: at(time),
  delaySeconds: 0,
  platform: { scheduled: "4", actual: null },
  state: "scheduled",
  sourceId: "delfi-gtfs-rt",
  timeKind: "predicted",
  ...more,
});

const view = {
  from: Date.parse(at("15:30")),
  to: Date.parse(at("16:30")),
  mainStopPlaceId: "main",
};

test("the sample is 20 stations in all 16 Laender", () => {
  assert.equal(new Set(STATIONS.map(([eva]) => eva)).size, 20);
  assert.equal(new Set(STATIONS.map(([, , land]) => land)).size, 16);
});

test("rows match by number, the closest planned time first, each row once", () => {
  const near = world("123", "15:41");
  const far = world("123", "15:55");
  const { pairs, onlyWorld } = matchRows([official("00123", "15:40")], [far, near]);
  assert.equal(pairs[0][1], near);
  assert.deepEqual(onlyWorld, [far]);
  assert.equal(matchRows([official("123", "15:00")], [world("123", "15:31")]).pairs.length, 0);
  assert.equal(matchRows([official(null, "15:40")], [world(null, "15:40")]).pairs.length, 0);
});

test("a minute of planned time and of delay is agreement, more is not", () => {
  assert.equal(compareRow(official("1", "15:40"), world("1", "15:41")).plannedTime, "agree");
  assert.equal(compareRow(official("1", "15:40"), world("1", "15:42")).plannedTime, "differ");
  const delay = (delaySeconds) =>
    compareRow(official("1", "15:40"), world("1", "15:40", { delaySeconds })).delay;
  assert.equal(delay(60), "agree");
  assert.equal(delay(61), "differ");
  assert.equal(delay(null), "missing_world");
});

test("platforms agree by track, a missing one is neither agreement nor difference", () => {
  const verdict = (scheduled, actual = null) =>
    compareRow(official("1", "15:40"), world("1", "15:40", { platform: { scheduled, actual } }));
  assert.equal(verdict("4 A-C").plannedPlatform, "agree");
  assert.equal(verdict("5").plannedPlatform, "differ");
  assert.equal(verdict(null).plannedPlatform, "missing_world");
  assert.equal(verdict("4", "5").shownPlatform, "differ");
});

test("a cancelled train has no delay to compare", () => {
  const verdict = compareRow(official("1", "15:40", { state: "cancelled" }), world("1", "15:40"));
  assert.equal(verdict.cancelled, "differ");
  assert.equal(verdict.delay, "cancelled");
});

test("a train planned across the edge of the window is a time difference, not a missing row", () => {
  const { tally } = compareList([official("1", "16:29")], [world("1", "16:33")], view);
  assert.equal(tally.official, 1);
  assert.deepEqual(tally.fields.plannedTime, { differ: 1 });
  const outside = compareList([official("1", "16:31")], [world("1", "16:29")], view).tally;
  assert.equal(outside.official, 0);
  assert.deepEqual(outside.onlyWorld, {});
});

test("unmatched rows carry the reason the rows show", () => {
  const row = official("1", "15:40");
  const bus = { ...row, train: { category: "Bus", number: "1", line: "RE1" } };
  assert.equal(reasonOnlyOfficial(bus, []), "bus");
  assert.equal(reasonOnlyOfficial(row, [world("2", "15:40")]), "same_line_other_number");
  assert.equal(reasonOnlyOfficial(row, []), "not_in_world");
  const unplanned = official("1", "15:40", { planMissing: true });
  assert.equal(reasonOnlyOfficial(unplanned, []), "not_in_recorded_plan");
  const flix = { ...row, train: { category: "FLX", number: "1324", line: "30" } };
  const unnumbered = world(null, "15:40", { train: { trainNumber: null, title: "FLX30" } });
  assert.equal(reasonOnlyOfficial(flix, [unnumbered]), "same_line_no_number");
  assert.equal(reasonOnlyWorld(unnumbered, [flix], "main"), "same_line_no_number");
  assert.equal(reasonOnlyWorld(world("2", "15:40"), [row], "main"), "same_line_other_number");
  const low = world("2", "15:40", { stopPlaceId: "low" });
  assert.equal(reasonOnlyWorld(low, [], "main"), "other_stop_place_of_station");
  assert.equal(reasonOnlyWorld(world(null, "15:40"), [], "main"), "no_number");
});

test("shares keep unmatched official rows in the denominator", () => {
  const rows = [official("1", "15:40"), official("2", "15:50")];
  const { tally } = compareList(rows, [world("1", "15:40")], view);
  const shares = sharesOf(addCounts(addCounts({}, tally), tally));
  assert.equal(shares.plannedTimeOfOfficial, 50);
  assert.equal(shares.plannedTimeOfMatched, 100);
  const planned = compareList(
    [rows[0], { ...rows[1], planMissing: true }],
    [world("1", "15:40")],
    view,
  );
  assert.equal(sharesOf(planned.tally).plannedTimeOfOfficial, 50);
  assert.equal(sharesOf(planned.tally).plannedTimeOfRecordedPlan, 100);
  const short = {
    official: 2458,
    matched: 2346,
    inRecordedPlan: {},
    fields: { plannedTime: { agree: 2335 } },
  };
  assert.equal(sharesOf(short).plannedTimeOfOfficial, 94.9);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { PAIRS } from "../../apps/web/scripts/journey-pair-list.mjs";
import {
  boardDifference,
  durationVerdict,
  liveStayS,
  VIA_QUERIES,
  viaFaults,
} from "./check-journeys.mjs";

const at = (time) => `2026-11-13T${time}:00Z`;

function train(from, to, departure, arrival, more = {}) {
  return {
    kind: "transit",
    category: "hsr",
    motisMode: "HIGHSPEED_RAIL",
    cancelled: false,
    live: null,
    departure: at(departure),
    arrival: at(arrival),
    scheduledDeparture: at(departure),
    scheduledArrival: at(arrival),
    from: { stopId: from, scheduledTime: at(departure) },
    to: { stopId: to, scheduledTime: at(arrival) },
    ...more,
  };
}

function journey(second = {}, visit = {}) {
  return {
    legs: [train("a", "v", "16:00", "17:00"), train("v", "b", "17:20", "18:00", second)],
    via: [
      {
        found: true,
        visitedStopId: "v",
        arrival: at("17:00"),
        departure: at("17:20"),
        stayS: 1200,
        inTrain: false,
        ...visit,
      },
    ],
  };
}

const ask = { asked: at("15:30"), stayMinutes: 15 };

test("there are 20 via queries with stays of 0, 15 and 45 minutes, and 50 pairs", () => {
  assert.equal(VIA_QUERIES.length, 20);
  assert.deepEqual([...new Set(VIA_QUERIES.map((query) => query[3]))].sort(), [0, 15, 45]);
  assert.equal(PAIRS.length, 50);
});

test("a journey that calls at the via stop and keeps the stay has no fault", () => {
  assert.deepEqual(viaFaults(journey(), ask), []);
});

test("each broken promise is named", () => {
  assert.deepEqual(viaFaults(journey({}, { found: false }), ask), ["via_not_called_at"]);
  assert.deepEqual(viaFaults(journey({}, { visitedStopId: "x" }), ask), ["via_not_in_legs"]);
  assert.deepEqual(viaFaults(journey({}, { stayS: 600 }), ask), ["stay_not_kept"]);
  assert.deepEqual(viaFaults(journey({ motisMode: "COACH" }), ask), ["bus"]);
  assert.deepEqual(viaFaults(journey(), { ...ask, asked: at("16:01") }), ["leaves_before_asked"]);
  assert.deepEqual(viaFaults(journey({ scheduledDeparture: at("16:59") }), ask), [
    "times_not_in_order",
  ]);
});

test("the live stay is what the delay of the first train leaves", () => {
  const late = journey();
  late.legs[0].arrival = at("17:12");
  assert.equal(liveStayS(late), 480);
  assert.equal(liveStayS(journey({}, { inTrain: true })), null);
});

test("a leg and its board row are compared by plan, delay and cancellation", () => {
  const leg = train("a", "v", "16:00", "17:00", { live: { departureDelayS: 300 } });
  const row = { scheduledTime: at("16:00"), delaySeconds: 300, state: "scheduled" };
  assert.equal(boardDifference(leg, "from", row), null);
  assert.equal(boardDifference(leg, "from", { ...row, delaySeconds: 420 }), "delay");
  assert.equal(
    boardDifference(leg, "from", { ...row, delaySeconds: null }),
    "live_missing_on_board",
  );
  assert.equal(boardDifference(leg, "from", { ...row, state: "cancelled" }), "cancelled");
  assert.equal(boardDifference({ ...leg, live: null }, "from", row), "live_missing_in_journey");
});

test("a fastest time is judged against the reference with a fifth or 20 minutes of room", () => {
  assert.equal(durationVerdict(60, 45), "plausible");
  assert.equal(durationVerdict(361, 300), "slower");
  assert.equal(durationVerdict(100, 300), "faster");
  assert.equal(durationVerdict(100, null), "no_reference");
});

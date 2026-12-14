import {
  LineProfile,
  type LineTripCall,
  LineTrips,
  type ProfileSection,
} from "@gerlines/schema/line-runs";
import { LineDetail, type LineDirection } from "@gerlines/schema/lines";
import lineExample from "../../../../packages/schema/examples/line.json" with { type: "json" };

/**
 * Test data of one line that belongs together: the recorded line of the schema examples with its measured track, and
 * a profile and a day of runs made up on its own stops (the recorded profile and trips are of other lines and change
 * with every recording). Every answer passes its contract.
 */
const detail = LineDetail.parse(lineExample);

const HOUR_S = 3600;
const RUN_SPEED_MS = 25;
/** Runs leave every half hour from five o'clock, in turns of the two directions. */
const FIRST_RUN_S = 5 * HOUR_S;
const RUN_EVERY_S = 1800;
const RUNS = 36;
/** The instant the fixture day is looked at: noon, with runs behind it, under way and ahead. */
const NOW_S = 12 * HOUR_S;

function sectionOf(direction: LineDirection, index: number): ProfileSection {
  const from = direction.stops[index];
  const to = direction.stops[index + 1];
  if (!from || !to) throw new Error("a section needs two stops");
  const known = index % 3 !== 2;
  const median = ((index % 4) - 1) * 60;
  return {
    index,
    from: { stopPlaceId: from.stopPlaceId, name: from.name },
    to: { stopPlaceId: to.stopPlaceId, name: to.name },
    fromM: from.distanceM,
    toM: to.distanceM,
    status: known ? "known" : "too_few_runs",
    runs: known ? 40 + index : 7,
    medianChangeS: known ? median : null,
    p90ChangeS: known ? median + 90 : null,
    losingShare: known ? (index % 5) * 0.15 : null,
    gainingShare: known ? (index % 3) * 0.1 : null,
    meanChangeS: known ? median + 15 : null,
    medianDelayS: known ? 60 : null,
    speed: known
      ? { scheduledKmh: 90, observedKmh: 90 - (index % 4) * 8 }
      : { scheduledKmh: null, observedKmh: null },
  };
}

const profile = LineProfile.parse({
  lineId: detail.line.id,
  name: detail.line.name,
  at: detail.at,
  days: { from: "2026-10-17", to: detail.serviceDate, requested: 28, observed: 12 },
  minRuns: 20,
  hourMinRuns: 8,
  lossSeconds: 60,
  directions: detail.directions.map((direction) => ({
    direction: direction.direction,
    from: direction.from,
    to: direction.to,
    lengthM: direction.lengthM,
    sections: direction.stops.slice(0, -1).map((_, index) => sectionOf(direction, index)),
  })),
});

const forward = detail.directions.find((direction) => direction.direction === 0);
if (!forward) throw new Error("the example line has a direction 0");
const axis = forward.stops.map((stop) => ({
  stopPlaceId: stop.stopPlaceId,
  name: stop.name,
  distanceM: stop.distanceM ?? 0,
}));
const lengthM = axis.at(-1)?.distanceM ?? 0;

function kindOf(leavesS: number, startS: number): LineTripCall["kind"] {
  if (leavesS <= NOW_S) return "happened";
  return startS <= NOW_S ? "predicted" : "none";
}

function callsOf(run: number): LineTripCall[] {
  const back = run % 2 === 1;
  const start = FIRST_RUN_S + run * RUN_EVERY_S;
  const delay = (run % 4) * 120;
  const order = axis.map((_, index) => (back ? axis.length - 1 - index : index));
  return order.map((stop, position) => {
    const distance = axis[stop]?.distanceM ?? 0;
    const travelled = back ? lengthM - distance : distance;
    const arrives = Math.round(start + travelled / RUN_SPEED_MS + position * 60);
    const leaves = arrives + 60;
    const kind = kindOf(leaves + delay, start);
    const known = kind !== "none";
    return {
      stop,
      scheduledArrivalS: position === 0 ? null : arrives,
      scheduledDepartureS: position === order.length - 1 ? null : leaves,
      arrivalS: known && position > 0 ? arrives + delay : null,
      departureS: known && position < order.length - 1 ? leaves + delay : null,
      kind,
      cancelled: false,
    };
  });
}

const dayStart = new Date(Date.parse(`${detail.serviceDate}T00:00:00+01:00`)).toISOString();

const trips = LineTrips.parse({
  lineId: detail.line.id,
  name: detail.line.name,
  at: new Date(Date.parse(dayStart) + NOW_S * 1000).toISOString(),
  serviceDate: detail.serviceDate,
  dayStart,
  axis,
  axisKind: "measured",
  total: RUNS,
  trips: Array.from({ length: RUNS }, (_, run) => ({
    tripInstanceId: `00000000-0000-4000-8000-${String(run).padStart(12, "0")}`,
    title: "RE1",
    trainNumber: String(73_700 + run),
    direction: run % 2,
    cancelled: run === 3,
    calls: callsOf(run).map((call) => (run === 3 ? { ...call, cancelled: true } : call)),
    offAxis: 0,
  })),
});

export const LINE_FIXTURE = {
  detail,
  profile,
  trips,
  /** Noon of the fixture day in epoch milliseconds. */
  nowMs: Date.parse(dayStart) + NOW_S * 1000,
} as const;

import type { StopTimeObservation } from "@gerlines/schema";
import { serviceInstant } from "@gerlines/schema/service-day";
import { describe, expect, it } from "vitest";
import { NO_TIME, type TripRun } from "./timetable.ts";
import { alignTrainNumber, indexByAlignment } from "./train-number-alignment.ts";

const DATE = "2026-11-13";
const H = 3600;
const M = 60;
const START = 8 * H;
const TIMES = [START, START + 10 * M, START + 20 * M, START + 30 * M];
/** Stops further apart than the latest plausible delay, so only one shift can fit. */
const WIDE = [START, START + 150 * M, START + 300 * M, START + 450 * M];

function run(
  times: readonly number[] = TIMES,
  departures: readonly number[] = times,
  arrivals: readonly number[] = times,
): TripRun {
  const places = times.map((_, index) => `place-${index}`);
  return {
    instanceId: "run-1",
    serviceDate: DATE,
    originDeparture: times[0] ?? 0,
    trip: {
      tripKey: "trip-1",
      routeKey: "route-1",
      serviceKey: "service-1",
      operatorId: null,
      trainNumber: "4711",
      categoryCode: "RE",
      isForeign: false,
      stopPoints: places,
      stopPlaces: places,
      stopSequences: Int32Array.from(places, (_, index) => index),
      arrivals: Int32Array.from(arrivals),
      departures: Int32Array.from(departures),
    },
  };
}

const epoch = (seconds: number) => serviceInstant(DATE, seconds) / 1000;

/** A stop as a source with delays sends it: the predicted time and the delay. */
function delayed(scheduled: number, delay: number, sequence: number | null = null) {
  const time = { delaySeconds: delay, time: epoch(scheduled) + delay, uncertaintySeconds: null };
  return stop(sequence, time, time);
}

/** A stop as a source without delays sends it: only the predicted time. */
function predicted(
  at: number | null,
  sequence: number | null,
  kind: "both" | "arrival" | "departure" = "both",
) {
  const time =
    at === null ? null : { delaySeconds: null, time: epoch(at), uncertaintySeconds: null };
  return stop(sequence, kind === "departure" ? null : time, kind === "arrival" ? null : time);
}

function stop(
  sequence: number | null,
  arrival: StopTimeObservation["arrival"],
  departure: StopTimeObservation["departure"],
): StopTimeObservation {
  return {
    stopSequence: sequence,
    stop: { kind: "source", id: `source-${sequence ?? "none"}` },
    arrival,
    departure,
    relationship: "scheduled",
    assignedStop: null,
  };
}

describe("alignTrainNumber", () => {
  it("has no alignment to make when the source sends no times", () => {
    const untimed = [
      stop(1, null, null),
      stop(2, { delaySeconds: 60, time: null, uncertaintySeconds: null }, null),
    ];
    expect(alignTrainNumber(run(), untimed)).toEqual({ kind: "none" });
    expect(alignTrainNumber(run(), [])).toEqual({ kind: "none" });
  });

  describe("by scheduled times, when the source sends delays", () => {
    it("agrees when the scheduled times fit to 90 seconds", () => {
      const stops = TIMES.map((time, index) => delayed(time + (index % 2 === 0 ? 90 : -90), 300));
      expect(alignTrainNumber(run(), stops)).toEqual({ kind: "scheduled" });
    });

    it("refuses scheduled times 91 seconds off", () => {
      const stops = TIMES.map((time) => delayed(time + 91, 300));
      expect(alignTrainNumber(run(), stops)).toBeNull();
    });

    it("leaves out stops of a longer trip that fall outside the run's span", () => {
      const stops = [
        delayed(START - 2 * H, 120),
        delayed(START - H, 120),
        ...TIMES.map((time) => delayed(time, 120)),
        delayed(START + 3 * H, 120),
      ];
      expect(alignTrainNumber(run(), stops)).toEqual({ kind: "scheduled" });
    });

    it("needs two fitting stops when the source sends two or more, even if only one lies inside", () => {
      const stops = [delayed(START - 2 * H, 0), delayed(START + 10 * M, 0)];
      expect(alignTrainNumber(run(), stops)).toBeNull();
    });

    it("takes one fitting stop when the source sends only one", () => {
      expect(alignTrainNumber(run(), [delayed(START + 20 * M, 60)])).toEqual({ kind: "scheduled" });
    });

    it("needs four in five of the inside stops to fit", () => {
      const four = [...TIMES.map((time) => delayed(time, 0)), delayed(START + 5 * M, 0)];
      expect(alignTrainNumber(run(), four)).toEqual({ kind: "scheduled" });
      const three = [
        ...TIMES.slice(0, 3).map((time) => delayed(time, 0)),
        delayed(START + 5 * M, 0),
        delayed(START + 15 * M, 0),
      ];
      expect(alignTrainNumber(run(), three)).toBeNull();
    });

    it("compares a reported arrival only with an arrival of the run", () => {
      const departures = TIMES;
      const arrivals = TIMES.map((time) => time - 5 * M);
      const arrivalOnly = (scheduled: number) => {
        const time = { delaySeconds: 0, time: epoch(scheduled), uncertaintySeconds: null };
        return stop(null, time, null);
      };
      expect(alignTrainNumber(run(TIMES, departures, arrivals), TIMES.map(arrivalOnly))).toBeNull();
      expect(alignTrainNumber(run(TIMES, departures, arrivals), arrivals.map(arrivalOnly))).toEqual(
        { kind: "scheduled" },
      );
    });

    it("does not fit a reported arrival to a run stop that has only a departure", () => {
      const departuresOnly = run(
        TIMES,
        TIMES,
        TIMES.map(() => NO_TIME),
      );
      const arrivalOnly = (scheduled: number) => {
        const time = { delaySeconds: 0, time: epoch(scheduled), uncertaintySeconds: null };
        return stop(null, time, null);
      };
      expect(alignTrainNumber(departuresOnly, TIMES.map(arrivalOnly))).toBeNull();
    });

    it("is refused for a run without any time", () => {
      const blank = run(
        TIMES,
        TIMES.map(() => NO_TIME),
        TIMES.map(() => NO_TIME),
      );
      expect(
        alignTrainNumber(
          blank,
          TIMES.map((time) => delayed(time, 0)),
        ),
      ).toBeNull();
    });
  });

  describe("by stop sequence, when the source sends predicted times only", () => {
    it("finds the shift of the source's numbering under a steady delay", () => {
      const stops = TIMES.map((time, index) => predicted(time + 5 * M, index + 3));
      expect(alignTrainNumber(run(), stops)).toEqual({ kind: "sequence", shift: 3 });
    });

    it("finds a negative shift when the source numbers from a later stop", () => {
      const stops = WIDE.slice(1).map((time, index) => predicted(time + 2 * M, index));
      expect(alignTrainNumber(run(WIDE), stops)).toEqual({ kind: "sequence", shift: -1 });
    });

    it("takes the shift nearest zero when an even timetable lets several fit", () => {
      const stops = TIMES.slice(1).map((time, index) => predicted(time + 2 * M, index));
      expect(alignTrainNumber(run(), stops)).toEqual({ kind: "sequence", shift: 0 });
    });

    it("takes up to two minutes early and up to two hours late, nothing beyond", () => {
      const at = (delay: number) => WIDE.map((time, index) => predicted(time + delay, index + 1));
      expect(alignTrainNumber(run(WIDE), at(-2 * M))).toEqual({ kind: "sequence", shift: 1 });
      expect(alignTrainNumber(run(WIDE), at(2 * H))).toEqual({ kind: "sequence", shift: 1 });
      expect(alignTrainNumber(run(WIDE), at(-2 * M - 1))).toBeNull();
      expect(alignTrainNumber(run(WIDE), at(2 * H + 1))).toBeNull();
    });

    it("refuses delays that jump by more than twenty minutes between stops", () => {
      const jumpy = [0, 30 * M, 60 * M, 90 * M].map((delay, index) =>
        predicted((TIMES[index] as number) + delay, index),
      );
      expect(alignTrainNumber(run(), jumpy)).toBeNull();
    });

    it("prefers the departure of a stop over its arrival", () => {
      const stops = TIMES.map((time, index) => {
        const arrival = { delaySeconds: null, time: epoch(time + 3 * H), uncertaintySeconds: null };
        const departure = { delaySeconds: null, time: epoch(time + M), uncertaintySeconds: null };
        return stop(index, arrival, departure);
      });
      expect(alignTrainNumber(run(), stops)).toEqual({ kind: "sequence", shift: 0 });
    });

    it("leaves out stops without a sequence number", () => {
      const stops = [
        ...TIMES.map((time, index) => predicted(time + M, index)),
        predicted(START + 9 * H, null),
      ];
      expect(alignTrainNumber(run(), stops)).toEqual({ kind: "sequence", shift: 0 });
    });

    it("is refused when no stop carries a sequence number", () => {
      expect(
        alignTrainNumber(
          run(),
          TIMES.map((time) => predicted(time, null)),
        ),
      ).toBeNull();
    });
  });
});

describe("indexByAlignment", () => {
  it("places a stop by its scheduled time on the first fitting run stop after the last one", () => {
    const loop = run([START, START + 10 * M, START + 20 * M, START + 10 * M]);
    const repeated = delayed(START + 10 * M, 60);
    expect(indexByAlignment(loop, { kind: "scheduled" }, repeated, -1)).toBe(1);
    expect(indexByAlignment(loop, { kind: "scheduled" }, repeated, 1)).toBe(3);
    expect(indexByAlignment(loop, { kind: "scheduled" }, repeated, 3)).toBeUndefined();
  });

  it("places no stop of a source without times", () => {
    expect(indexByAlignment(run(), { kind: "none" }, predicted(START, 0), -1)).toBeUndefined();
  });

  it("places a stop by its sequence under the shift when its delay is in range", () => {
    const alignment = { kind: "sequence", shift: 2 } as const;
    expect(indexByAlignment(run(), alignment, predicted(START + 20 * M + M, 4), -1)).toBe(2);
    expect(indexByAlignment(run(), alignment, predicted(START + 20 * M + M, 4), 2)).toBeUndefined();
    expect(
      indexByAlignment(run(), alignment, predicted(START + 20 * M + 3 * H, 4), -1),
    ).toBeUndefined();
    expect(indexByAlignment(run(), alignment, predicted(START, 1), -1)).toBeUndefined();
    expect(indexByAlignment(run(), alignment, predicted(START, 6), -1)).toBeUndefined();
  });

  it("places no stop without a sequence number under a sequence alignment", () => {
    for (const shift of [-3, -2, -1, 0, 1]) {
      const alignment = { kind: "sequence", shift } as const;
      for (const time of TIMES) {
        expect(indexByAlignment(run(), alignment, predicted(time + M, null), -1)).toBeUndefined();
      }
    }
  });
});

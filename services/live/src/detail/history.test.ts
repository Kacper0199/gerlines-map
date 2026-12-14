import { TrainDetail } from "@gerlines/schema";
import { describe, expect, it } from "vitest";
import { recordedDetail } from "./history.ts";
import type { DetailRef } from "./model.ts";
import type { LoadedDetails, ReadMode } from "./repository.ts";

const ID = "0b7e6c1a-3f2d-5a4b-8c9d-1e2f3a4b5c01";
const PLACES = [0, 1, 2].map((n) => `6f1c2a1e-1a52-4c8e-9a3b-0d6a2f4c1b0${n}`);
const DEPART = Date.parse("2026-11-13T10:00:00Z");
const SOURCE = "delfi-gtfs-rt";

const ref: DetailRef = {
  tripInstanceId: ID,
  serviceDate: "2026-11-13",
  feedVersionId: 53,
  tripKey: "k",
  frameKey: null,
};

const arrival = (index: number, late = 0) => (index === 0 ? null : DEPART + index * 600_000 + late);
const departure = (index: number, late = 0) =>
  index === 2 ? null : DEPART + index * 600_000 + 60_000 + late;

function recordedEvent(stopPlaceId: string, index: number) {
  return {
    sourceId: SOURCE,
    index,
    stopPlaceId,
    scheduledArrival: arrival(index),
    scheduledDeparture: departure(index),
    predictedArrival: arrival(index, 180_000),
    predictedDeparture: departure(index, 180_000),
    arrivalDelaySeconds: index === 0 ? null : 180,
    departureDelaySeconds: index === 2 ? null : 180,
    predictionKind: "explicit" as const,
    platformScheduled: "1",
    platformActual: null,
    cancelled: false,
    observedAt: DEPART,
  };
}

function loaded(withEvents: boolean): LoadedDetails {
  return {
    instances: [
      {
        ref,
        trip: {
          feedVersionId: 53,
          tripKey: "k",
          categoryCode: "rfast",
          isForeign: false,
          line: "RE10",
          tripShortName: "18396",
          headsign: null,
          operatorId: null,
          product: null,
          shapeQaStatus: "pass",
        },
        staticStops: PLACES.map((stopPlaceId, index) => ({
          index,
          stopPlaceId,
          scheduledArrival: arrival(index),
          scheduledDeparture: departure(index),
          platform: "1",
          passenger: true,
        })),
        instance: null,
        events: withEvents ? PLACES.map(recordedEvent) : [],
        activity: withEvents ? [{ sourceId: SOURCE, firstSeen: DEPART, lastSeen: DEPART }] : [],
      },
    ],
    places: new Map(PLACES.map((id) => [id, { name: id, displayName: null, location: null }])),
    operators: new Map(),
    sources: new Map([
      [
        SOURCE,
        {
          sourceId: SOURCE,
          name: "DELFI GTFS-RT",
          attribution: "DELFI e.V.",
          licence: "CC-BY-4.0",
          licenceUrl: null,
          holders: [],
        },
      ],
    ]),
    feedObservedAt: new Map([[SOURCE, DEPART]]),
  };
}

function repository(result: LoadedDetails) {
  const calls: { refs: readonly DetailRef[]; asOf: number; mode: ReadMode }[] = [];
  return {
    calls,
    load: async (refs: readonly DetailRef[], asOf: number, mode: ReadMode) => {
      calls.push({ refs, asOf, mode });
      return result;
    },
  };
}

describe("recordedDetail", () => {
  it("rebuilds the detail as the recorded history knew it at the instant, and says so", async () => {
    const at = DEPART + 15 * 60_000;
    const source = repository(loaded(true));
    const detail = await recordedDetail(source, ref, at);
    expect(source.calls).toEqual([{ refs: [ref], asOf: at, mode: "history" }]);
    expect(TrainDetail.safeParse(detail).success).toBe(true);
    expect(detail).toMatchObject({
      tripInstanceId: ID,
      frameKey: null,
      asOf: new Date(at).toISOString(),
      timetableVersion: "53",
      version: Math.floor(at / 1000),
      delaySeconds: 180,
      provenance: { kind: "realtime", sourceId: SOURCE, recorded: true },
      progress: { lastPassedIndex: 1, nextIndex: 2 },
    });
  });

  it("keeps the timetable when nothing was recorded for the train, and says it is recorded", async () => {
    const detail = await recordedDetail(repository(loaded(false)), ref, DEPART - 60_000);
    expect(detail?.provenance).toMatchObject({ kind: "timetable", recorded: true });
    expect(detail?.delaySeconds).toBeNull();
  });

  it("answers null for an instance the database cannot build", async () => {
    const empty: LoadedDetails = { ...loaded(false), instances: [] };
    expect(await recordedDetail(repository(empty), ref, DEPART)).toBeNull();
    const noStops = loaded(false);
    const [instance] = noStops.instances;
    const bare = { ...noStops, instances: instance ? [{ ...instance, staticStops: [] }] : [] };
    expect(await recordedDetail(repository(bare), ref, DEPART)).toBeNull();
  });
});

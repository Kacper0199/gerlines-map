import type { TrainDetail } from "@gerlines/schema";
import { describe, expect, it } from "vitest";
import { RecordedTrains, type TripRef } from "./recorded.ts";

const ID = "0b7e6c1a-3f2d-5a4b-8c9d-1e2f3a4b5c01";
const AT = Date.parse("2026-11-13T11:00:00Z");

const ref = (from: string): TripRef => ({
  tripInstanceId: ID,
  serviceDate: "2026-11-13",
  feedVersionId: 53,
  tripKey: from,
  frameKey: null,
});

function service(
  realtime: TripRef | null,
  timetable: TripRef | null,
  built: (ref: TripRef, at: number) => TrainDetail | null = () =>
    ({ tripInstanceId: ID }) as TrainDetail,
) {
  const asked: string[] = [];
  const recorded = new RecordedTrains({
    realtimeRef: async (id, at) => {
      asked.push(`realtime ${id} ${at}`);
      return realtime;
    },
    timetableRef: async (id, at) => {
      asked.push(`timetable ${id} ${at}`);
      return timetable;
    },
    build: async (found, at) => {
      asked.push(`build ${found.tripKey} ${at}`);
      return built(found, at);
    },
  });
  return { recorded, asked };
}

describe("RecordedTrains", () => {
  it("builds an instance realtime recorded without reading the timetable", async () => {
    const { recorded, asked } = service(ref("rt"), ref("tt"));
    expect(await recorded.detail(ID, AT)).toEqual({ tripInstanceId: ID });
    expect(asked).toEqual([`realtime ${ID} ${AT}`, `build rt ${AT}`]);
  });

  it("finds a train realtime never named in the timetable of its day", async () => {
    const { recorded, asked } = service(null, ref("tt"));
    expect(await recorded.detail(ID, AT)).not.toBeNull();
    expect(asked).toEqual([`realtime ${ID} ${AT}`, `timetable ${ID} ${AT}`, `build tt ${AT}`]);
  });

  it("answers null for a train neither knows, and for one whose detail cannot be built", async () => {
    expect(await service(null, null).recorded.detail(ID, AT)).toBeNull();
    expect(await service(ref("rt"), null, () => null).recorded.detail(ID, AT)).toBeNull();
  });
});

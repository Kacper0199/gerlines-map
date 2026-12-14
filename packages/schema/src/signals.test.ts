import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AreaWarnings,
  NeutralNotice,
  NoticeReach,
  SignalNotice,
  StationFacilities,
  StationNotices,
  StationWarnings,
  StationWeather,
  TrainNotices,
} from "./signals.ts";

const NEUTRAL = {
  neutral: true,
  causeCode: "external.emergency",
  eva: 9900001,
  train: { category: "ICE", number: "991234", line: null },
  scheduledAt: "2030-01-01T11:02:00.000Z",
  sourceId: "db-iris",
};

describe("signal contracts", () => {
  it("hold a neutral notice to the class, the station, the train and the planned time", () => {
    expect(NeutralNotice.parse(NEUTRAL)).toEqual(NEUTRAL);
    for (const extra of [
      { sourceCode: 7 },
      { noticeId: "r1" },
      { category: "POLIZEIEINSATZ" },
      { firstSeenAt: "2026-11-11T06:43:09.000Z" },
      { validFrom: "2026-11-11T06:40:00.000Z" },
      { linkMethod: "train_number" },
      { tripInstanceId: "00000000-0000-5000-8000-000000000001" },
    ]) {
      expect(SignalNotice.safeParse({ ...NEUTRAL, ...extra }).success).toBe(false);
    }
    expect(SignalNotice.safeParse({ ...NEUTRAL, causeCode: "operational.crew" }).success).toBe(
      false,
    );
  });

  it("hold the day's linked share to counts by class that add up to no place", () => {
    const reach = {
      serviceDate: "2026-11-13",
      computedAt: "2026-11-15T02:00:00.000Z",
      classes: [
        {
          trainClass: "N",
          notices: 10,
          byTrainNumber: 8,
          byStopsAndTimes: 0,
          contested: 1,
          unplaced: 0,
          unmatched: 1,
          notRead: 0,
        },
      ],
    };
    expect(NoticeReach.parse(reach)).toEqual(reach);
    expect(NoticeReach.safeParse({ ...reach, station: 8000105 }).success).toBe(false);
    expect(
      NoticeReach.safeParse({ ...reach, classes: [{ ...reach.classes[0], trainClass: "X" }] })
        .success,
    ).toBe(false);
  });

  it("keep their JSON Schemas", async () => {
    const schemas = Object.fromEntries(
      Object.entries({
        StationWarnings,
        AreaWarnings,
        StationNotices,
        TrainNotices,
        StationFacilities,
        StationWeather,
      }).map(([name, schema]) => [name, z.toJSONSchema(schema, { io: "output" })]),
    );
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot(
      "./__snapshots__/signals.schema.json.snap",
    );
  });
});

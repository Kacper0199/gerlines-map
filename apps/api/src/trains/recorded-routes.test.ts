import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TrainDetail, trainDetailPath } from "@gerlines/schema";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { BOARD_NEW_DAY_RATE_LIMIT } from "../limits.ts";
import { NoTimetableError } from "../search/timetable-source.ts";
import { readGate } from "../stats/reads.ts";
import type { RecordedTrainReader } from "./recorded.ts";

const fixtureFile = join(
  import.meta.dirname,
  "../../../../services/live/src/detail/fixtures/ice-619-realtime.json",
);
const ICE = (JSON.parse(readFileSync(fixtureFile, "utf8")) as { detail: TrainDetail }).detail;
const NOW = Date.parse("2026-11-13T16:00:00Z");
const AT = Date.parse("2026-11-13T11:00:00Z");

function recordedOf(detail: TrainDetail | null, asked: [string, number][] = []) {
  return {
    asked,
    reader: {
      detail: async (id: string, at: number) => {
        asked.push([id, at]);
        return detail === null
          ? null
          : {
              ...detail,
              asOf: new Date(at).toISOString(),
              provenance: { ...detail.provenance, recorded: true },
            };
      },
    } satisfies RecordedTrainReader,
  };
}

function harness(
  recorded: RecordedTrainReader | undefined,
  reads = readGate(4),
  holdsDay: (at: number) => boolean = () => true,
) {
  const lines: string[] = [];
  const app = createApp({
    now: () => NOW,
    elapsed: () => NOW,
    recordedTrains: recorded,
    recordedReads: reads,
    recordedHoldsDay: holdsDay,
    logger: { error: (line) => void lines.push(line) },
  });
  return { app, lines };
}

describe("GET /api/v1/trains/{id}?at=", () => {
  it("serves the detail as recorded at a past instant, schema-valid and marked recorded", async () => {
    const { reader, asked } = recordedOf(ICE);
    const { app } = harness(reader);
    const response = await app.request(trainDetailPath(ICE.tripInstanceId, AT));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
    expect(response.headers.get("etag")).toMatch(/^"/);
    const detail = TrainDetail.parse(await response.json());
    expect(detail.asOf).toBe(new Date(AT).toISOString());
    expect(detail.provenance.recorded).toBe(true);
    expect(asked).toEqual([[ICE.tripInstanceId, AT]]);
  });

  it("answers 404 for a trip the history does not hold", async () => {
    const { app } = harness(recordedOf(null).reader);
    const response = await app.request(trainDetailPath(ICE.tripInstanceId, AT));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });

  it("refuses an instant that is not ISO 8601, lies ahead of now or before 2000", async () => {
    const { reader, asked } = recordedOf(ICE);
    const { app } = harness(reader);
    const base = trainDetailPath(ICE.tripInstanceId);
    for (const at of [
      "yesterday",
      "1731495600000",
      "2026-11-13T17:00:00Z",
      "1999-12-31T23:00:00Z",
    ]) {
      const response = await app.request(`${base}?at=${encodeURIComponent(at)}`);
      expect(response.status, at).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(asked).toEqual([]);
  });

  it("refuses an instant older than the playback reaches back, before any read", async () => {
    const { reader, asked } = recordedOf(ICE);
    const { app } = harness(reader);
    const base = trainDetailPath(ICE.tripInstanceId);
    for (const at of ["2026-01-01T12:00:00Z", "2026-11-04T15:59:00Z"]) {
      const response = await app.request(`${base}?at=${encodeURIComponent(at)}`);
      expect(response.status, at).toBe(400);
    }
    const edge = await app.request(
      trainDetailPath(ICE.tripInstanceId, NOW - 8 * 86_400_000 + 60_000),
    );
    expect(edge.status).toBe(200);
    expect(asked).toHaveLength(1);
  });

  it("charges a client for every day the server does not hold, and refuses a burst of new days", async () => {
    const { reader, asked } = recordedOf(ICE);
    const held = new Set([new Date(AT).toISOString().slice(0, 10)]);
    const { app } = harness(reader, readGate(4), (at) =>
      held.has(new Date(at).toISOString().slice(0, 10)),
    );
    const statuses: number[] = [];
    for (let step = 0; step < BOARD_NEW_DAY_RATE_LIMIT + 2; step += 1) {
      const at = NOW - 2 * 86_400_000 - step * 60_000;
      statuses.push((await app.request(trainDetailPath(ICE.tripInstanceId, at))).status);
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(BOARD_NEW_DAY_RATE_LIMIT);
    expect(statuses.at(-1)).toBe(429);
    const before = asked.length;
    expect(
      (await app.request(trainDetailPath(ICE.tripInstanceId, NOW - 3 * 86_400_000))).status,
    ).toBe(429);
    expect(asked).toHaveLength(before);
  });

  it("answers 404 for an instant no timetable covers, without logging it", async () => {
    const failing: RecordedTrainReader = {
      detail: async () => {
        throw new NoTimetableError("2026-11-06");
      },
    };
    const { app, lines } = harness(failing);
    const response = await app.request(trainDetailPath(ICE.tripInstanceId, AT));
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
    expect(lines).toEqual([]);
  });

  it("answers 503 not_configured without a history database", async () => {
    const { app } = harness(undefined);
    const response = await app.request(trainDetailPath(ICE.tripInstanceId, AT));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "not_configured" });
  });

  it("answers 503 busy with Retry-After while every history read is taken", async () => {
    const reads = readGate(1);
    reads.tryEnter();
    const { app } = harness(recordedOf(ICE).reader, reads);
    const response = await app.request(trainDetailPath(ICE.tripInstanceId, AT));
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(await response.json()).toEqual({ error: "busy" });
  });

  it("answers 500 without details when the history read fails", async () => {
    const failing: RecordedTrainReader = {
      detail: async () => {
        throw new Error("connection reset at 10.0.0.1");
      },
    };
    const { app, lines } = harness(failing);
    const response = await app.request(trainDetailPath(ICE.tripInstanceId, AT));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("10.0.0.1");
    expect(lines.join("\n")).not.toContain("10.0.0.1");
  });
});

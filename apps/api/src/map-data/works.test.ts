import { MapWorks, type TrackWindow } from "@gerlines/schema/map-data";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { windowOpen } from "./track-window.ts";
import { type TrackNoticeRow, WorksService } from "./works.ts";

const RECORDED = new Date("2026-12-03T00:40:00Z");

const row: TrackNoticeRow = {
  id: "0b0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a11",
  source_id: "strecken-info-disruptions",
  kind: "disruption",
  category: "switch",
  term: "Weichenstörung",
  effects: ["slower"],
  severe: false,
  starts_at: new Date("2026-12-02T10:00:00Z"),
  ends_at: null,
  windows: [],
  lines: [9901],
  from_name: "Musterstadt",
  to_name: "Beispielheim",
  geometry: '{"type":"MultiPoint","coordinates":[[9.1,50.2]]}',
};

function appWith(rows = [row]) {
  const asked: string[] = [];
  const store = {
    readings: async (at: Date) =>
      at < RECORDED ? [] : [{ source_id: "strecken-info-disruptions", observed_at: RECORDED }],
    notices: async (_reading: unknown, at: Date) => {
      asked.push(at.toISOString());
      return rows;
    },
  };
  const app = createApp({
    mapWorks: new WorksService(store),
    logger: { error: () => undefined },
    now: () => RECORDED.getTime(),
  });
  const get = async (at: string) => {
    const response = await app.request(`/api/v1/map/works?at=${at}`);
    expect(response.status).toBe(200);
    return MapWorks.parse(await response.json());
  };
  return { asked, get };
}

describe("map works", () => {
  it("gives the notices of a recent answer with the agreed source line", async () => {
    const body = await appWith().get("2026-12-03T00:50:00Z");
    expect(body.notices).toHaveLength(1);
    expect(body).toMatchObject({
      covered: true,
      disruptionsRecordedAt: RECORDED.toISOString(),
      worksRecordedAt: null,
    });
    expect(body.sources.map(({ attribution }) => attribution)).toEqual([
      "strecken.info (DB InfraGO)",
    ]);
  });

  it.each([
    ["a recorded day before", "2026-11-13T12:00:00Z"],
    ["just before the answer", "2026-12-03T00:39:00Z"],
    ["long after the answer", "2026-12-03T01:06:00Z"],
  ])("shows nothing and says so for %s", async (_name, at) => {
    const { asked, get } = appWith();
    expect(await get(at)).toMatchObject({ covered: false, notices: [], sources: [] });
    expect(asked).toEqual([]);
  });

  it("counts a notice without a place and draws none for it", async () => {
    const body = await appWith([{ ...row, geometry: null }]).get("2026-12-03T00:50:00Z");
    expect(body).toMatchObject({ notices: [], notPlaced: 1, covered: true });
  });
});

describe("windowOpen", () => {
  const night: TrackWindow = {
    fromDate: "2026-12-02",
    toDate: "2026-12-02",
    weekdays: [3],
    fromTime: "22:00",
    toTime: "05:00",
  };

  it.each([
    ["2026-12-02T20:59:00Z", false],
    ["2026-12-02T21:00:00Z", true],
    ["2026-12-03T03:59:00Z", true],
    ["2026-12-03T04:00:00Z", false],
    ["2026-12-03T21:30:00Z", false],
  ])("reads a night window in German time at %s", (at, open) => {
    expect(windowOpen([night], new Date(at))).toBe(open);
  });

  it("reads a whole day and a notice without windows", () => {
    const day = { ...night, fromTime: "00:00", toTime: "00:00" };
    expect(windowOpen([day], new Date("2026-12-02T12:00:00Z"))).toBe(true);
    expect(windowOpen([], new Date("2026-12-02T12:00:00Z"))).toBe(true);
  });
});

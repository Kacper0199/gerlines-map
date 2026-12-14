import { MapStations, MapWarnings, MapWeather } from "@gerlines/schema/map-data";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.ts";
import type { WarningTextRow, WarningVersionRow } from "../signals/store.ts";
import { STATIONS_CACHE } from "./routes.ts";
import { MapDataService } from "./service.ts";

const NOW = Date.parse("2026-11-13T12:00:00Z");
const WARNING = "0b0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a11";
const STATION = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
const SQUARE = '{"type":"MultiPolygon","coordinates":[[[[6,50],[7,50],[7,51],[6,50]]]]}';

const version: WarningVersionRow = {
  warning_version_id: WARNING,
  feed: "dwd_cap",
  source_id: "dwd-cap-warnings",
  display: "show",
  msg_type: "Alert",
  sender: "opendata@dwd.de",
  event_code: "51",
  event_groups: ["WIND"],
  severity: "Moderate",
  urgency: "Immediate",
  certainty: "Likely",
  sent_at: "2026-11-13T10:00:00Z",
  valid_from: "2026-11-13T11:00:00Z",
  expires_at: "2026-11-13T18:00:00Z",
  known_at: "2026-11-13T10:01:00Z",
  attribution: "Quelle: Deutscher Wetterdienst",
  police: false,
};

const german: WarningTextRow = {
  warning_version_id: WARNING,
  language: "de-DE",
  event: "STURMBÖEN",
  headline: "Amtliche WARNUNG vor STURMBÖEN",
  description: "Es treten Sturmböen auf.",
  instruction: null,
  sender_name: "DWD",
  web: null,
  source_line: "Quelle: Deutscher Wetterdienst",
  source_updated_at: null,
  known_at: "2026-11-13T10:01:00Z",
  text_source_id: "dwd-cap-warnings-de",
};

function stores({ warned = true, recorded = "2026-11-13T11:55:00Z" as string | null } = {}) {
  const store = {
    tierVersion: vi.fn(async () => ({ feed_version_id: 53, service_date: "2026-11-12" })),
    stations: vi.fn(async () => [
      {
        station_id: STATION,
        name: "Köln Hbf",
        lon: 6.95866,
        lat: 50.94303,
        trains: 1280,
        german: true,
      },
    ]),
    stationSources: vi.fn(async () => [
      {
        source_id: "delfi-gtfs",
        name: "DELFI",
        licence: "CC-BY-4.0",
        licence_url: "https://creativecommons.org/licenses/by/4.0/",
        attribution: "DELFI e.V.",
      },
    ]),
    warningAreas: vi.fn(async () =>
      warned
        ? [
            {
              warning_version_id: WARNING,
              level: 2 as const,
              low_m: 800,
              high_m: null,
              area: SQUARE,
            },
          ]
        : [],
    ),
    levelAreas: vi.fn(async () => [{ level: 2 as const, area: SQUARE, cells_not_drawn: 3 }]),
    weatherHour: vi.fn(async (): Promise<Date | null> => new Date("2026-11-13T11:00:00Z")),
    weatherSites: vi.fn(async () => [
      {
        site_id: 2667,
        name: "Köln/Bonn",
        lon: 7.1575,
        lat: 50.8645,
        height_m: 92,
        temperature_c: 9.7,
        gust_m_s: null,
        precipitation_mm: 0,
      },
    ]),
  };
  const signals = {
    warningVersions: vi.fn(async (ids: readonly string[]) => (ids.length ? [version] : [])),
    warningTexts: vi.fn(async (ids: readonly string[]) => (ids.length ? [german] : [])),
    payloadSpan: vi.fn(async () => ({
      first_at: recorded,
      last_at: recorded,
      last_processed_at: recorded,
    })),
  };
  return { store, signals };
}

function appWith(held = stores()) {
  const mapData = new MapDataService(held.store, held.signals, () => NOW);
  const app = createApp({ mapData, logger: { error: () => undefined }, now: () => NOW });
  return { ...held, get: (path: string) => app.request(`/api/v1/map/${path}`) };
}

describe("map stations", () => {
  it("gives the stations of a tier with the zoom they appear from, cached for an hour", async () => {
    const { get, store } = appWith();
    const response = await get("stations/1");
    expect(response.headers.get("Cache-Control")).toBe(STATIONS_CACHE);
    const body = MapStations.parse(await response.json());
    expect(body.stations).toEqual([[STATION, "Köln Hbf", 6.95866, 50.94303, 4, 1280]]);
    expect(body.feedVersionId).toBe(53);
    await get("stations/1?at=2026-11-13T11:00:00Z");
    expect(store.stations).toHaveBeenCalledTimes(1);
  });

  it("refuses a tier that does not exist and says when no version has tiers", async () => {
    const held = stores();
    expect((await appWith(held).get("stations/5")).status).toBe(400);
    held.store.tierVersion.mockResolvedValue(null as never);
    expect((await appWith(held).get("stations/2")).status).toBe(404);
  });
});

describe("map warnings", () => {
  it("gives each warning with its unchanged text, height band and area, and the level outlines", async () => {
    const response = await appWith().get("warnings");
    const body = MapWarnings.parse(await response.json());
    expect(body.warnings[0]).toMatchObject({
      id: WARNING,
      level: 2,
      fromHeightM: 800,
      toHeightM: null,
      sourceLine: "Quelle: Deutscher Wetterdienst",
    });
    expect(body.warnings[0]?.texts[0]?.headline).toBe("Amtliche WARNUNG vor STURMBÖEN");
    expect(body.levels).toHaveLength(1);
    expect(body).toMatchObject({ cellsNotDrawn: 3, covered: true, reason: null });
  });

  it("tells no warning apart from no recording", async () => {
    const none = await appWith(stores({ warned: false })).get("warnings");
    expect(MapWarnings.parse(await none.json())).toMatchObject({ warnings: [], covered: true });
    const unknown = await appWith(stores({ warned: false, recorded: "2026-11-13T08:00:00Z" })).get(
      "warnings",
    );
    expect(MapWarnings.parse(await unknown.json())).toMatchObject({
      covered: false,
      reason: "not_recorded",
    });
  });

  it("reads once for everybody who looks at the same minute", async () => {
    const { get, store } = appWith();
    await Promise.all([
      get("warnings?at=2026-11-13T11:30:10Z"),
      get("warnings?at=2026-11-13T11:30:50Z"),
    ]);
    expect(store.warningAreas).toHaveBeenCalledTimes(1);
  });

  it("answers 503 after a failed read and reads again", async () => {
    const { get, store } = appWith();
    store.warningAreas.mockRejectedValueOnce(new Error("down"));
    expect((await get("warnings")).status).toBe(503);
    expect((await get("warnings")).status).toBe(200);
  });
});

describe("map weather", () => {
  it("gives the sites of the newest hour with missing values as null", async () => {
    const body = MapWeather.parse(await (await appWith().get("weather")).json());
    expect(body.hour).toBe("2026-11-13T11:00:00.000Z");
    expect(body.sites).toEqual([[2667, "Köln/Bonn", 7.1575, 50.8645, 92, 9.7, null, 0]]);
  });

  it("gives no hour when none is near the instant", async () => {
    const held = stores();
    held.store.weatherHour.mockResolvedValue(null);
    const body = MapWeather.parse(await (await appWith(held).get("weather")).json());
    expect(body).toMatchObject({ hour: null, sites: [] });
    expect(held.store.weatherSites).not.toHaveBeenCalled();
  });
});

describe("without a database", () => {
  it("answers not_configured on every route", async () => {
    const app = createApp({ logger: { error: () => undefined } });
    for (const path of ["stations/1", "warnings", "weather"]) {
      expect((await app.request(`/api/v1/map/${path}`)).status).toBe(503);
    }
  });

  it("refuses an instant that is none", async () => {
    expect((await appWith().get("weather?at=yesterday")).status).toBe(400);
  });
});

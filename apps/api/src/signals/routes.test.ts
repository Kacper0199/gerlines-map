import {
  AreaWarnings,
  StationFacilities,
  StationNotices,
  StationWarnings,
  StationWeather,
  TrainNotices,
} from "@gerlines/schema/signals";
import { DataStatus } from "@gerlines/schema/status";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { fixedWindowLimiter } from "../search/rate-limit.ts";
import { registerWeatherRoutes } from "../weather/routes.ts";
import { withSignalFreshness } from "./freshness.ts";
import { registerSignalRoutes } from "./routes.ts";
import { filledFrom, SignalsService } from "./service.ts";
import type {
  AreaRow,
  FacilityRow,
  NoticeRow,
  PayloadSpan,
  ReachRow,
  SignalStore,
  StationWarningRow,
  WarningTextRow,
  WarningVersionRow,
  WeatherRow,
} from "./store.ts";

const KOELN = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
const TRIP = "7d8c0f5e-1c2b-5a3d-9e4f-0a1b2c3d4e5f";
const NOW = Date.parse("2026-11-12T21:00:00Z");
const SHOWN = "0b0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a11";
const HIDDEN = "9f0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a99";
const REPLAYED: PayloadSpan = {
  first_at: "2026-11-12T00:00:04Z",
  last_at: "2026-11-12T20:57:04Z",
  last_processed_at: "2026-11-13T04:40:00Z",
};

function version(id: string, overrides: Partial<WarningVersionRow> = {}): WarningVersionRow {
  return {
    warning_version_id: id,
    feed: "dwd_cap",
    source_id: "dwd-cap-warnings",
    display: "show",
    msg_type: "Alert",
    sender: "opendata@dwd.de",
    event_code: "51",
    event_groups: ["WIND"],
    severity: "Minor",
    urgency: "Immediate",
    certainty: "Likely",
    sent_at: "2026-11-12T16:02:00Z",
    valid_from: "2026-11-12T17:00:00Z",
    expires_at: "2026-11-12T23:00:00Z",
    known_at: "2026-11-12T16:05:12Z",
    attribution: "Quelle: Deutscher Wetterdienst",
    police: false,
    ...overrides,
  };
}

const TEXT: WarningTextRow = {
  warning_version_id: SHOWN,
  language: "de-DE",
  event: "WINDBÖEN",
  headline: "Amtliche WARNUNG vor WINDBÖEN",
  description: "Es treten Windböen mit Geschwindigkeiten um 55 km/h auf.",
  instruction: null,
  sender_name: "DWD / Nationales Warnzentrum Offenbach",
  web: null,
  source_line: "Quelle: Deutscher Wetterdienst",
  source_updated_at: null,
  known_at: "2026-11-12T16:05:12Z",
  text_source_id: "dwd-cap-warnings-de",
};

function notice(overrides: Partial<NoticeRow>): NoticeRow {
  return {
    neutral: false,
    cause_code: "operational.crew",
    kind: "delay_cause",
    code: 4,
    category: null,
    priority: null,
    valid_from: null,
    valid_to: null,
    issued_at: null,
    detail: {},
    notice_key: "r1",
    message_count: null,
    first_observed_at: "2026-11-12T20:41:00Z",
    last_observed_at: "2026-11-12T20:57:00Z",
    ended_at: null,
    station_eva: 8000207,
    train_category: "RE",
    train_number: "991250",
    train_line: "RE1",
    scheduled_at: "2026-11-12T21:12:00Z",
    trip_instance_id: TRIP,
    stop_index: 4,
    link_method: "train_number",
    source_id: "db-iris",
    ...overrides,
  };
}

const NOTICES: NoticeRow[] = [
  notice({}),
  notice({ source_id: "test-model-only", notice_key: "hidden-notice" }),
  notice({
    neutral: true,
    cause_code: "external.emergency",
    kind: null,
    code: null,
    notice_key: null,
    first_observed_at: null,
    last_observed_at: null,
  }),
];

const LIFT: FacilityRow = {
  equipment_number: "10009567",
  type: "ELEVATOR",
  state: "INACTIVE",
  missing: false,
  state_explanation: "under maintenance",
  resume_on: "2026-11-20",
  description: "zu Gleis 4/5",
  operator_name: "DB InfraGO AG",
  observed_at: "2026-11-12T09:07:30.219Z",
  previous_state: "ACTIVE",
  source_id: "db-fasta-facilities",
};

function weatherRow(parameter: string, overrides: Partial<WeatherRow> = {}): WeatherRow {
  return {
    parameter,
    value: 9.7,
    quality: 3,
    status: "value",
    observed_at: "2026-11-10T12:00:00Z",
    site_id: 2667,
    site_name: "Köln/Bonn",
    site_role: "nearest",
    distance_m: 16_487.3,
    height_diff_m: 45.25,
    source_id: "dwd-cdc-observations",
    available_at: "2026-11-13T01:30:00Z",
    ...overrides,
  };
}

const REACH: ReachRow = {
  service_date: "2026-11-12",
  train_class: "N",
  notices: 120,
  by_train_number: 111,
  by_stops_and_times: 1,
  contested: 2,
  unplaced: 3,
  unmatched: 3,
  not_read: 0,
  computed_at: "2026-11-15T01:00:00Z",
};

class FakeStore implements SignalStore {
  failing = false;
  linked = false;
  warningRows: StationWarningRow[] = [
    {
      warning_version_id: SHOWN,
      relation: "inside",
      area_kind: "municipality",
      area_id: 805315000,
      altitude_m: null,
      ceiling_m: null,
      height_rule: "no_limit",
    },
    {
      warning_version_id: HIDDEN,
      relation: "inside",
      area_kind: "municipality",
      area_id: 805315000,
      altitude_m: null,
      ceiling_m: null,
      height_rule: "no_limit",
    },
  ];
  readonly weatherKnownBy: (Date | null)[] = [];
  weatherRows: WeatherRow[] = [
    weatherRow("temperature_c"),
    weatherRow("precipitation_mm", { value: 0, status: "value" }),
    weatherRow("gust_m_s", { value: 84, status: "suspect" }),
    weatherRow("snow_depth_cm", { value: null, status: "not_measured", quality: null }),
  ];

  private guard() {
    if (this.failing) throw new Error("connection terminated");
  }
  async station(id: string) {
    this.guard();
    return id === KOELN ? { stop_place_id: KOELN, name: "Köln Hbf", eva: 8000207 } : null;
  }
  async stationPlace(id: string) {
    this.guard();
    return id === KOELN ? { lat: 50.943, lon: 6.9589, height_m: 53 } : null;
  }
  async referenceFeed() {
    return 1;
  }
  async stationWarnings() {
    return this.warningRows;
  }
  async warningVersions(ids: readonly string[]) {
    return [
      version(SHOWN),
      version(HIDDEN, { display: "model_only", source_id: "strecken-info" }),
    ].filter((row) => ids.includes(row.warning_version_id));
  }
  async warningTexts() {
    return [TEXT, { ...TEXT, warning_version_id: HIDDEN, headline: "hidden headline" }];
  }
  async areaWarnings(): Promise<AreaRow[]> {
    return [
      {
        area_kind: "municipality",
        area_id: 805315000,
        name: "Stadt Köln",
        land_code: "DE-NW",
        warning_ids: [SHOWN, HIDDEN],
        geometry: null,
        geometry_credit: null,
        source_id: null,
        total: 2,
      },
      {
        area_kind: "municipality",
        area_id: 805334000,
        name: "Hidden only",
        land_code: "DE-NW",
        warning_ids: [HIDDEN],
        geometry: null,
        geometry_credit: null,
        source_id: null,
        total: 2,
      },
    ];
  }
  async warningSpan() {
    return [
      {
        source_id: "dwd-cap-warnings",
        first_at: "2026-11-12T17:00:01Z",
        last_at: "2026-11-12T20:55:00Z",
      },
      {
        source_id: "strecken-info",
        first_at: "2026-11-12T00:00:00Z",
        last_at: "2026-11-12T20:59:00Z",
      },
    ];
  }
  async stationNotices() {
    return NOTICES;
  }
  async trainExists(id: string) {
    return id === TRIP;
  }
  async trainNotices() {
    return NOTICES;
  }
  async stationHasNotices() {
    return true;
  }
  async trainDayLinked() {
    return this.linked;
  }
  async trainReach() {
    return this.linked ? [REACH, { ...REACH, train_class: "unknown" }] : [];
  }
  async stadaNumber() {
    return 3320;
  }
  async facilities() {
    return [LIFT, { ...LIFT, equipment_number: "1", source_id: "test-model-only" }];
  }
  async payloadSpan() {
    return REPLAYED;
  }
  async weather(_feed: number, _id: string, _hour: Date, knownBy: Date | null) {
    this.weatherKnownBy.push(knownBy);
    return this.weatherRows;
  }
  async weatherSpan() {
    return {
      first_at: "2025-05-11T00:00:00Z",
      last_at: "2026-11-11T23:00:00Z",
      known_at: "2026-11-13T01:47:32Z",
    };
  }
}

function app(store: FakeStore | undefined, limit = 1000) {
  const hono = new Hono();
  const deps = {
    service: store && new SignalsService(store, () => NOW),
    logger: { error: () => undefined },
    now: () => NOW,
    limiter: fixedWindowLimiter({ limit, windowMs: 60_000, now: () => NOW }),
  };
  registerSignalRoutes(hono, deps);
  registerWeatherRoutes(hono, deps);
  return hono;
}

const ROUTES = [
  { path: `/api/v1/stations/${KOELN}/warnings`, contract: StationWarnings },
  { path: "/api/v1/warnings?land=DE-NW", contract: AreaWarnings },
  { path: `/api/v1/stations/${KOELN}/notices`, contract: StationNotices },
  { path: `/api/v1/trains/${TRIP}/notices`, contract: TrainNotices },
  { path: `/api/v1/stations/${KOELN}/facilities`, contract: StationFacilities },
  { path: `/api/v1/stations/${KOELN}/weather?hour=2026-11-10T12:00:00Z`, contract: StationWeather },
] as const;

describe("signal and weather routes", () => {
  it.each(ROUTES)(
    "$path answers its contract and never serialises a restricted row",
    async ({ path, contract }) => {
      const response = await app(new FakeStore()).request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=30");
      const text = await response.text();
      const body = contract.parse(JSON.parse(text));
      for (const restricted of [
        HIDDEN,
        "hidden-notice",
        "hidden headline",
        "strecken-info",
        "test-model-only",
      ]) {
        expect(text).not.toContain(restricted);
      }
      expect(body).toMatchObject({ coverage: { live: false } });
      expect(JSON.stringify((body as { sources: unknown }).sources)).not.toContain("model_only");
    },
  );

  it("serves a neutral notice with the class alone and says notices are replayed, not live", async () => {
    const response = await app(new FakeStore()).request(`/api/v1/stations/${KOELN}/notices`);
    const body = StationNotices.parse(await response.json());
    expect(body.notices.map((row) => row.neutral)).toEqual([false, true]);
    expect(body.notices[1]).toEqual({
      neutral: true,
      causeCode: "external.emergency",
      eva: 8000207,
      train: { category: "RE", number: "991250", line: "RE1" },
      scheduledAt: "2026-11-12T21:12:00.000Z",
      sourceId: "db-iris",
    });
    expect(body.coverage).toEqual({
      filledBy: "replay",
      live: false,
      from: "2026-11-12T00:00:04.000Z",
      to: "2026-11-12T20:57:04.000Z",
      covered: true,
      reason: null,
    });
    expect(body.sources).toEqual([
      {
        id: "db-iris",
        name: "DB Timetables (IRIS)",
        licence: { id: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
        attribution: "Deutsche Bahn AG",
        link: "https://developers.deutschebahn.com/db-api-marketplace/apis/",
        display: "show",
        newestKnownAt: "2026-11-12T20:57:04.000Z",
      },
    ]);
  });

  it("says a train's notices wait for the link pass", async () => {
    const response = await app(new FakeStore()).request(`/api/v1/trains/${TRIP}/notices`);
    const body = TrainNotices.parse(await response.json());
    expect(body.coverage).toMatchObject({ covered: false, reason: "no_links_yet" });
    expect(body.reach).toBeNull();
  });

  it("serves a train's linked notices with the method of each link and the day's linked share", async () => {
    const store = new FakeStore();
    store.linked = true;
    const body = TrainNotices.parse(
      await (await app(store).request(`/api/v1/trains/${TRIP}/notices`)).json(),
    );
    expect(body.coverage).toMatchObject({ covered: true, reason: null, filledBy: "replay" });
    expect(body.notices[0]).toMatchObject({
      neutral: false,
      tripInstanceId: TRIP,
      stopIndex: 4,
      linkMethod: "train_number",
    });
    expect(body.notices[1]).toEqual({
      neutral: true,
      causeCode: "external.emergency",
      eva: 8000207,
      train: { category: "RE", number: "991250", line: "RE1" },
      scheduledAt: "2026-11-12T21:12:00.000Z",
      sourceId: "db-iris",
    });
    expect(body.reach).toEqual({
      serviceDate: "2026-11-12",
      computedAt: "2026-11-15T01:00:00.000Z",
      classes: [
        {
          trainClass: "N",
          notices: 120,
          byTrainNumber: 111,
          byStopsAndTimes: 1,
          contested: 2,
          unplaced: 3,
          unmatched: 3,
          notRead: 0,
        },
      ],
    });
  });

  it("gives a DWD warning with its text unchanged beside the DWD line and drops an area left without a shown warning", async () => {
    const station = StationWarnings.parse(
      await (await app(new FakeStore()).request(`/api/v1/stations/${KOELN}/warnings`)).json(),
    );
    expect(station.warnings).toHaveLength(1);
    expect(station.warnings[0]).toMatchObject({
      sourceLine: "Quelle: Deutscher Wetterdienst",
      relation: "inside",
      texts: [{ description: TEXT.description, sourceLine: "Quelle: Deutscher Wetterdienst" }],
    });
    const area = AreaWarnings.parse(
      await (await app(new FakeStore()).request("/api/v1/warnings?land=de-nw")).json(),
    );
    expect(area.areas.map((row) => row.id)).toEqual([805315000]);
    expect(area.size).toEqual({ areas: 1, warnings: 1, total: 2, truncated: false });
  });

  it("reads every weather file held unless the request names an instant", async () => {
    const store = new FakeStore();
    const path = `/api/v1/stations/${KOELN}/weather?hour=2026-11-10T12:00:00Z`;
    await app(store).request(path);
    await app(store).request(`${path}&at=2026-11-11T12:00:00Z`);
    expect(store.weatherKnownBy).toEqual([null, new Date("2026-11-11T12:00:00Z")]);
  });

  it("never gives a suspect, missing or not measured weather value as a number", async () => {
    const store = new FakeStore();
    store.weatherRows = [
      ...store.weatherRows.slice(0, 3),
      weatherRow("snow_depth_cm", { source_id: "test-model-only", value: 12 }),
    ];
    const body = StationWeather.parse(
      await (
        await app(store).request(`/api/v1/stations/${KOELN}/weather?hour=2026-11-10T12:00:00Z`)
      ).json(),
    );
    expect(body.values.map((value) => [value.parameter, value.status, value.value])).toEqual([
      ["temperature_c", "value", 9.7],
      ["precipitation_mm", "value", 0],
      ["gust_m_s", "suspect", null],
      ["snow_depth_cm", "not_shown", null],
    ]);
    expect(body.values[0]?.site).toEqual({
      id: 2667,
      name: "Köln/Bonn",
      role: "nearest",
      distanceM: 16487,
      heightDifferenceM: 45.3,
    });
    expect(body.values[3]).toMatchObject({
      site: null,
      quality: null,
      availableAt: null,
      markedBy: null,
    });
    expect(body.values[2]?.markedBy).toBe("own_rule");
    expect(body.coverage).toMatchObject({ filledBy: "files", live: false });
    expect(body.sources[0]?.attribution).toBe("Quelle: Deutscher Wetterdienst");
  });

  it("refuses what it cannot answer", async () => {
    const hono = app(new FakeStore());
    const cases: [string, number, string][] = [
      ["/api/v1/stations/not-a-uuid/warnings", 400, "invalid_request"],
      [`/api/v1/stations/${KOELN}/warnings?at=yesterday`, 400, "invalid_request"],
      [`/api/v1/stations/${KOELN}/warnings?at=2030-01-01T00:00:00Z`, 400, "invalid_request"],
      ["/api/v1/warnings", 400, "invalid_request"],
      ["/api/v1/warnings?bbox=7,51,6,52", 400, "invalid_request"],
      ["/api/v1/warnings?land=DE-XX", 400, "invalid_request"],
      ["/api/v1/warnings?bbox=0x10,50,7,51", 400, "invalid_request"],
      ["/api/v1/warnings?bbox=1e1,50,11,51", 400, "invalid_request"],
      [`/api/v1/stations/${KOELN}/notices?minutes=999`, 400, "invalid_request"],
      [`/api/v1/stations/${KOELN}/weather?hour=2026-11-10T12:30:00Z`, 400, "invalid_request"],
      [`/api/v1/stations/${KOELN}/weather?hour=2026-11-12T22:00:00Z`, 400, "invalid_request"],
      ["/api/v1/stations/00000000-0000-5000-8000-000000000000/facilities", 404, "not_found"],
      ["/api/v1/trains/00000000-0000-5000-8000-000000000000/notices", 404, "not_found"],
    ];
    for (const [path, status, error] of cases) {
      const response = await hono.request(path);
      expect({ path, status: response.status }).toEqual({ path, status });
      expect(((await response.json()) as { error: string }).error).toBe(error);
    }
  });

  it("answers 503 not_configured without a database, signals_unavailable while it fails, and 429 past the limit", async () => {
    expect((await app(undefined).request(`/api/v1/stations/${KOELN}/warnings`)).status).toBe(503);
    const failing = new FakeStore();
    failing.failing = true;
    const down = await app(failing).request(`/api/v1/stations/${KOELN}/notices`);
    expect(down.status).toBe(503);
    expect(down.headers.get("retry-after")).toBe("5");
    expect(await down.json()).toEqual({ error: "signals_unavailable" });
    const limited = app(new FakeStore(), 1);
    expect((await limited.request(`/api/v1/stations/${KOELN}/facilities`)).status).toBe(200);
    expect((await limited.request(`/api/v1/stations/${KOELN}/facilities`)).status).toBe(429);
  });
});

describe("signal freshness in the data status", () => {
  it("calls a table live only when its newest payload was folded within minutes and is recent", () => {
    expect(filledFrom(REPLAYED, NOW)).toEqual({ filledBy: "replay", live: false });
    expect(
      filledFrom(
        {
          first_at: null,
          last_at: "2026-11-12T20:57:04Z",
          last_processed_at: "2026-11-12T20:57:40Z",
        },
        NOW,
      ),
    ).toEqual({ filledBy: "live", live: true });
    expect(filledFrom({ first_at: null, last_at: null, last_processed_at: null }, NOW)).toEqual({
      filledBy: "replay",
      live: false,
    });
  });

  it("adds the signal tables to the status and keeps the status when they cannot be read", async () => {
    const base = {
      status: async () => ({
        status: {
          at: "2026-11-12T21:00:00Z",
          live: {
            confirmedAt: null,
            frameAgeSeconds: null,
            staleAfterSeconds: 30,
            state: "not_recorded" as const,
          },
          sources: [],
        },
        maxAgeS: 30,
      }),
    };
    const reader = withSignalFreshness(
      base,
      new FakeStore(),
      { error: () => undefined },
      () => NOW,
    );
    const { status } = (await reader?.status()) ?? { status: null };
    expect(DataStatus.parse(status).signals).toEqual([
      {
        table: "warning_version",
        newestKnownAt: "2026-11-12T20:55:00.000Z",
        filledBy: "replay",
        live: false,
      },
      {
        table: "train_notice",
        newestKnownAt: "2026-11-12T20:57:04.000Z",
        filledBy: "replay",
        live: false,
      },
      {
        table: "facility_state",
        newestKnownAt: "2026-11-12T20:57:04.000Z",
        filledBy: "replay",
        live: false,
      },
      {
        table: "weather_obs_hour",
        newestKnownAt: "2026-11-13T01:47:32.000Z",
        filledBy: "files",
        live: false,
      },
    ]);
    const failing = new FakeStore();
    failing.payloadSpan = async () => {
      throw new Error("down");
    };
    const kept = await withSignalFreshness(
      base,
      failing,
      { error: () => undefined },
      () => NOW,
    )?.status();
    expect(kept?.status.signals).toBeNull();
    expect(withSignalFreshness(base, undefined, { error: () => undefined })).toBe(base);
  });
});

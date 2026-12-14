import { describe, expect, it } from "vitest";
import { bucketCeiling } from "../db-apis/limits.ts";
import { PROVIDER_LIMITS, type SourceDefinition } from "../sources.ts";
import { staleThresholdMs } from "../status.ts";
import { OBSERVATION_REQUESTS_PER_DAY } from "./observations.ts";
import {
  DWD_SWEEPS,
  HAZARD_LANE,
  HAZARD_SOURCE_IDS,
  hazardSources,
  NINA_DETAILS,
} from "./sources.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const sources = hazardSources();
const byId = (id: string) => {
  const source = sources.find((candidate) => candidate.id === id);
  if (!source) throw new Error(`no source ${id}`);
  return source;
};
const CDC =
  "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/10_minutes";
const OBSERVATION_IDS = [
  "dwd-obs-precipitation-now",
  "dwd-obs-gust-now",
  "dwd-obs-wind-now",
  "dwd-obs-temperature-now",
];

/** The most requests a source may make in a day: its polls, or a sweep source's daily cap. */
function requestsPerDay(source: SourceDefinition): number {
  if (!source.sweep) return DAY / source.periodMs;
  if (OBSERVATION_IDS.includes(source.id)) return OBSERVATION_REQUESTS_PER_DAY / 4;
  return source.sweep.maxPerDay;
}

describe("hazardSources", () => {
  it("records the keyless official feeds of WP-12.1a and the follow-ups of WP-12.1c", () => {
    expect(
      sources.map((source) => [source.id, source.url, source.periodMs, source.contentType]),
    ).toEqual([
      [
        "dwd-cap-warnings-de",
        "https://opendata.dwd.de/weather/alerts/cap/COMMUNEUNION_DWD_STAT/Z_CAP_C_EDZW_LATEST_PVW_STATUS_PREMIUMDWD_COMMUNEUNION_DE.zip",
        5 * MINUTE,
        "application/zip",
      ],
      [
        "dwd-cap-warnings-en",
        "https://opendata.dwd.de/weather/alerts/cap/COMMUNEUNION_DWD_STAT/Z_CAP_C_EDZW_LATEST_PVW_STATUS_PREMIUMDWD_COMMUNEUNION_EN.zip",
        5 * MINUTE,
        "application/zip",
      ],
      [
        "nina-mowas-map",
        "https://warnung.bund.de/api31/mowas/mapData.json",
        5 * MINUTE,
        "application/json",
      ],
      [
        "nina-police-map",
        "https://warnung.bund.de/api31/police/mapData.json",
        5 * MINUTE,
        "application/json",
      ],
      [
        "lhp-flood-gauges",
        "https://api.hochwasserzentralen.de/public/v1/data/stations?format=geojson",
        10 * MINUTE,
        "application/geo+json",
      ],
      [
        "lhp-flood-alerts",
        "https://api.hochwasserzentralen.de/public/v1/data/alerts?format=geojson",
        10 * MINUTE,
        "application/geo+json",
      ],
      [
        "pegelonline-water-levels",
        "https://pegelonline.wsv.de/webservices/rest-api/v2/stations.json?timeseries=W&includeTimeseries=true&includeCurrentMeasurement=true",
        HOUR,
        "application/json",
      ],
      [
        "dwd-heat-index",
        "https://opendata.dwd.de/climate_environment/health/alerts/gt.json",
        6 * HOUR,
        "application/json",
      ],
      [
        "nina-mowas-details",
        "https://warnung.bund.de/api31/warnings/",
        5 * MINUTE,
        "application/json",
      ],
      [
        "nina-police-details",
        "https://warnung.bund.de/api31/warnings/",
        5 * MINUTE,
        "application/json",
      ],
      [
        "dwd-cap-diff-listing",
        "https://opendata.dwd.de/weather/alerts/cap/COMMUNEUNION_DWD_DIFF/",
        30 * MINUTE,
        "text/html",
      ],
      [
        "dwd-cap-diff",
        "https://opendata.dwd.de/weather/alerts/cap/COMMUNEUNION_DWD_DIFF/",
        10 * MINUTE,
        "application/zip",
      ],
      ["dwd-obs-precipitation-now", `${CDC}/precipitation/now/`, 6 * HOUR, "application/zip"],
      ["dwd-obs-gust-now", `${CDC}/extreme_wind/now/`, 6 * HOUR, "application/zip"],
      ["dwd-obs-wind-now", `${CDC}/wind/now/`, 6 * HOUR, "application/zip"],
      ["dwd-obs-temperature-now", `${CDC}/air_temperature/now/`, 6 * HOUR, "application/zip"],
    ]);
    expect(sources.map((source) => source.id)).toEqual([...HAZARD_SOURCE_IDS]);
  });

  it("fetches each feed as a recorded document: https, keyless, no redirects, a body check or a sweep", () => {
    for (const source of sources) {
      expect(new URL(source.url ?? "").protocol, source.id).toBe("https:");
      expect(source.kind, source.id).toBe("http-document");
      expect(source.headers, source.id).toEqual({});
      expect(source.secrets, source.id).toEqual([]);
      expect(source.redirectHosts, source.id).toEqual([]);
      expect(source.skipReason, source.id).toBeNull();
      expect(source.segmentPeriod, source.id).toBe("day");
      expect(source.id, source.id).toMatch(/^[a-z][a-z0-9-]{1,62}$/);
      if (source.sweep) expect(source.payloadCheck, source.id).toBeUndefined();
      else expect(source.payloadCheck, source.id).toBeTypeOf("function");
    }
    expect(sources.filter((source) => source.sweep).map((source) => source.id)).toEqual([
      "nina-mowas-details",
      "nina-police-details",
      "dwd-cap-diff",
      ...OBSERVATION_IDS,
    ]);
  });

  it("keeps every slot, jitter and deadline inside the cadence", () => {
    for (const source of sources) {
      expect(source.offsetMs, source.id).toBeLessThan(source.periodMs);
      expect(source.offsetMs + source.jitterMs, source.id).toBeLessThan(source.periodMs);
      expect(source.headersTimeoutMs, source.id).toBeLessThanOrEqual(source.totalTimeoutMs);
      expect(source.totalTimeoutMs, source.id).toBeLessThan(source.periodMs);
    }
    const slots = sources
      .filter((source) => source.periodMs <= 10 * MINUTE)
      .map((source) => source.offsetMs % (5 * MINUTE));
    expect(new Set(slots).size).toBe(slots.length);
  });

  it("follows each map and listing within its own 5 or 10 minutes, after the parent's slot", () => {
    expect(byId("nina-mowas-details").offsetMs).toBeGreaterThan(byId("nina-mowas-map").offsetMs);
    expect(byId("nina-police-details").offsetMs).toBeGreaterThan(byId("nina-police-map").offsetMs);
    expect(byId("dwd-cap-diff").offsetMs % (5 * MINUTE)).toBeLessThan(MINUTE);
    expect(byId("dwd-cap-diff-listing").offsetMs).toBeLessThan(byId("dwd-cap-diff").offsetMs);
  });

  it("puts the observation slots after each folder's first write past midnight UTC, one group after another", () => {
    expect(OBSERVATION_IDS.map((id) => byId(id).offsetMs / MINUTE)).toEqual([11, 31, 36, 41]);
  });

  it("allows bodies far above the sizes measured on 2026-11-12 and 13", () => {
    const measured: Record<string, number> = {
      "dwd-cap-warnings-de": 213_519,
      "dwd-cap-warnings-en": 213_931,
      "nina-mowas-map": 3_955,
      "nina-police-map": 2,
      "lhp-flood-gauges": 520_943,
      "lhp-flood-alerts": 1_151,
      "pegelonline-water-levels": 623_388,
      "dwd-heat-index": 12_853,
      "nina-mowas-details": 17_871,
      "nina-police-details": 17_871,
      "dwd-cap-diff-listing": 312_396,
      "dwd-cap-diff": 69_066,
      "dwd-obs-precipitation-now": 896,
      "dwd-obs-gust-now": 1_664,
      "dwd-obs-wind-now": 1_069,
      "dwd-obs-temperature-now": 1_989,
    };
    for (const source of sources) {
      expect(source.maxBytes, source.id).toBeGreaterThanOrEqual(
        20 * (measured[source.id] ?? Number.POSITIVE_INFINITY),
      );
    }
  });

  it("calls a feed stale when a payload that DWD, LHP or WSV renew stops changing", () => {
    expect(staleThresholdMs(byId("dwd-cap-warnings-de"))).toBe(HOUR);
    expect(staleThresholdMs(byId("dwd-cap-warnings-en"))).toBe(HOUR);
    expect(staleThresholdMs(byId("lhp-flood-gauges"))).toBe(HOUR);
    expect(staleThresholdMs(byId("pegelonline-water-levels"))).toBe(3 * HOUR);
    expect(staleThresholdMs(byId("dwd-heat-index"))).toBe(30 * HOUR);
    expect(staleThresholdMs(byId("dwd-cap-diff-listing"))).toBe(90 * MINUTE);
    for (const id of OBSERVATION_IDS) expect(staleThresholdMs(byId(id)), id).toBe(18 * HOUR);
    for (const id of [
      "nina-mowas-map",
      "nina-police-map",
      "lhp-flood-alerts",
      "nina-mowas-details",
      "nina-police-details",
      "dwd-cap-diff",
    ]) {
      expect(byId(id).staleAfterMs, id).toBeUndefined();
    }
  });

  it("names each provider's licence and the attribution its terms ask for", () => {
    for (const id of [
      "dwd-cap-warnings-de",
      "dwd-cap-warnings-en",
      "dwd-heat-index",
      "dwd-cap-diff-listing",
      "dwd-cap-diff",
      ...OBSERVATION_IDS,
    ]) {
      expect(byId(id).metadata, id).toMatchObject({
        licence: "CC-BY-4.0",
        attribution: "Source: Deutscher Wetterdienst",
      });
    }
    for (const id of ["lhp-flood-gauges", "lhp-flood-alerts"]) {
      expect(byId(id).metadata, id).toMatchObject({
        licence: "CC-BY-4.0",
        attribution: "Datenquelle: www.hochwasserzentralen.de",
      });
    }
    expect(byId("pegelonline-water-levels").metadata).toMatchObject({
      licence: "DL-DE-ZERO-2.0",
      licenceUrl: "https://www.govdata.de/dl-de/zero-2-0",
    });
    for (const id of [
      "nina-mowas-map",
      "nina-police-map",
      "nina-mowas-details",
      "nina-police-details",
    ]) {
      expect(byId(id).metadata.licence, id).toBe("LicenseRef-amtliche-Warnmeldung-UrhG-5-2");
      expect(byId(id).metadata.attribution, id).toMatch(/BBK/);
    }
    for (const source of sources) {
      expect(source.metadata.homepageUrl, source.id).toMatch(/^https:\/\//);
      expect(source.metadata.licenceUrl, source.id).toMatch(/^https:\/\//);
    }
  });

  it("stays polite: every provider has a bucket and uses under a third of it, sweeps at their daily caps", () => {
    const perMinute = new Map<string, number>();
    for (const source of sources) {
      perMinute.set(
        source.provider,
        (perMinute.get(source.provider) ?? 0) + requestsPerDay(source) / (DAY / MINUTE),
      );
    }
    expect([...perMinute.keys()].sort()).toEqual([
      "api.hochwasserzentralen.de",
      "opendata.dwd.de",
      DWD_SWEEPS,
      "pegelonline.wsv.de",
      "warnung.bund.de",
      NINA_DETAILS,
    ]);
    for (const [provider, rate] of perMinute) {
      const limit = PROVIDER_LIMITS[provider];
      expect(limit, provider).toBeDefined();
      expect(rate, provider).toBeLessThanOrEqual((limit ? bucketCeiling(limit) : Number.NaN) / 3);
    }
  });

  it("keeps the DWD open data server under 12,000 requests a day even when every cap is reached", () => {
    const dwd = sources.filter((source) => source.provider.startsWith("opendata.dwd.de"));
    const total = dwd.reduce((sum, source) => sum + requestsPerDay(source), 0);
    expect(total).toBeLessThan(12_000);
    expect(Math.round(total)).toBe(576 + 4 + 48 + 1_000 + OBSERVATION_REQUESTS_PER_DAY);
  });

  it("puts every hazard source in one gate lane, so together they hold at most one in-flight slot", () => {
    for (const source of sources) expect(source.lane, source.id).toBe(HAZARD_LANE);
  });

  it("ends every sweep within its wall time and shares one daily count among the observation groups", () => {
    const budgets = new Set(OBSERVATION_IDS.map((id) => byId(id).sweep?.budget));
    expect(budgets.size).toBe(1);
    const [budget] = [...budgets];
    expect(budget?.maxPerDay).toBe(OBSERVATION_REQUESTS_PER_DAY);
    expect(budget?.sources).toEqual(OBSERVATION_IDS);
    expect(
      sources.flatMap((source) =>
        source.sweep ? [[source.id, source.sweep.maxSweepMs / MINUTE]] : [],
      ),
    ).toEqual([
      ["nina-mowas-details", 4],
      ["nina-police-details", 4],
      ["dwd-cap-diff", 8],
      ...OBSERVATION_IDS.map((id) => [id, 50]),
    ]);
    for (const id of OBSERVATION_IDS) {
      expect(byId(id).sweep?.retryOwedAfterMs, id).toEqual([30 * MINUTE, 30 * MINUTE]);
      expect(byId(id).sweep?.owedStaleMs, id).toBe(2 * HOUR);
    }
    expect(byId("dwd-cap-diff").sweep?.owedStaleMs).toBe(70 * MINUTE);
  });

  it("caps every sweep per sweep, per day and in bytes, with bounded retries for what it follows", () => {
    for (const source of sources.filter((candidate) => candidate.sweep)) {
      const sweep = source.sweep;
      if (!sweep) continue;
      expect(sweep.maxPerSweep, source.id).toBeGreaterThan(0);
      expect(sweep.maxBytesPerDay, source.id).toBeLessThanOrEqual(256 * 1024 * 1024);
      expect(sweep.failStreak, source.id).toBeGreaterThan(0);
      if (sweep.mode === "follow") {
        expect(sweep.maxAttempts, source.id).toBe(3);
        expect(sweep.maxPerDay, source.id).toBeLessThanOrEqual(1_000);
        expect(sweep.owedStaleMs, source.id).toBeGreaterThan(source.periodMs);
      }
    }
  });
});

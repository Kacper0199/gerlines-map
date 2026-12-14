import type {
  MapStations,
  MapWarning,
  MapWarnings,
  MapWeather,
  StationTier,
} from "@gerlines/schema/map-data";
import { monotonicNow } from "../monotonic.ts";
import { iso, serialiseWarnings } from "../signals/serialise.ts";
import { sourceBlock } from "../signals/sources.ts";
import type { SignalStore } from "../signals/store.ts";
import { recent } from "./recent.ts";
import { stationZooms } from "./station-zoom.ts";
import type { MapDataStore, WarningAreaRow } from "./store.ts";

export const WARNINGS_STEP_MS = 60_000;
/** Without a warning file in this time before the instant, no warnings means unknown, not none. */
export const WARNINGS_RECORDED_WITHIN_MS = 3_600_000;
const DWD_PAYLOADS = ["dwd-cap-warnings-de", "dwd-cap-warnings-en"] as const;
const DWD_WARNINGS = "dwd-cap-warnings";
const DWD_OBSERVATIONS = "dwd-cdc-observations";
const OUTLINE_CREDIT = "© GeoBasis-DE / BKG 2021 (Daten modifiziert)";
const HELD_ANSWERS = 24;
const HELD_MS = 60_000;

type Store = Pick<
  MapDataStore,
  | "tierVersion"
  | "stations"
  | "stationSources"
  | "warningAreas"
  | "levelAreas"
  | "weatherHour"
  | "weatherSites"
>;
type Signals = Pick<SignalStore, "warningVersions" | "warningTexts" | "payloadSpan">;

const EMPTY_AREA = { type: "MultiPolygon" as const, coordinates: [] };

function areaOf(json: string | null): MapWarnings["levels"][number]["area"] | null {
  if (json === null) return null;
  const area = JSON.parse(json) as MapWarnings["levels"][number]["area"];
  return area.coordinates.length === 0 ? null : area;
}

function block(id: string, newestKnownAt: string | null) {
  const found = sourceBlock(id, newestKnownAt);
  return found ? [found] : [];
}

export class MapDataService {
  private readonly store: Store;
  private readonly signals: Signals;
  private readonly heldStations;
  private readonly heldWarnings;
  private readonly heldWeather;

  constructor(store: Store, signals: Signals, now: () => number = monotonicNow) {
    this.store = store;
    this.signals = signals;
    const options = { size: HELD_ANSWERS, ttlMs: HELD_MS, now };
    this.heldStations = recent<MapStations>({ ...options, ttlMs: 3_600_000 });
    this.heldWarnings = recent<MapWarnings>(options);
    this.heldWeather = recent<MapWeather>(options);
  }

  async stations(tier: StationTier, at: Date): Promise<MapStations | null> {
    const version = await this.store.tierVersion(at);
    if (version === null) return null;
    const id = version.feed_version_id;
    return this.heldStations(`${id} ${tier}`, async () => {
      const [rows, sources] = await Promise.all([
        this.store.stations(id, tier),
        this.store.stationSources(id),
      ]);
      const zooms = stationZooms(tier, rows);
      return {
        tier,
        feedVersionId: id,
        serviceDate: version.service_date,
        stations: rows.map((row, i) => [
          row.station_id,
          row.name,
          row.lon,
          row.lat,
          zooms[i] as number,
          row.trains,
        ]),
        sources: sources.map((source) => ({
          id: source.source_id,
          name: source.name,
          licence: { id: source.licence, url: source.licence_url },
          attribution: source.attribution ?? source.name,
        })),
      };
    });
  }

  warnings(instant: Date): Promise<MapWarnings> {
    const at = new Date(Math.floor(instant.getTime() / WARNINGS_STEP_MS) * WARNINGS_STEP_MS);
    return this.heldWarnings(at.toISOString(), () => this.readWarnings(at));
  }

  weather(at: Date): Promise<MapWeather> {
    const minute = new Date(Math.floor(at.getTime() / 60_000) * 60_000);
    return this.heldWeather(minute.toISOString(), () => this.readWeather(minute));
  }

  private async readWarnings(at: Date): Promise<MapWarnings> {
    const areas = await this.store.warningAreas(at);
    const ids = areas.map((row) => row.warning_version_id);
    const levels = ids.length === 0 ? [] : await this.store.levelAreas(at);
    const [versions, texts, payloads] = await Promise.all([
      this.signals.warningVersions(ids),
      this.signals.warningTexts(ids, at),
      this.signals.payloadSpan(DWD_PAYLOADS, at),
    ]);
    const byId = new Map<string, WarningAreaRow>(areas.map((row) => [row.warning_version_id, row]));
    const warnings: MapWarning[] = serialiseWarnings(versions, texts, at).flatMap((warning) => {
      const row = byId.get(warning.id);
      if (!row) return [];
      const area = areaOf(row.area);
      return [
        { ...warning, level: row.level, fromHeightM: row.low_m, toHeightM: row.high_m, area },
      ];
    });
    warnings.sort((a, b) => b.level - a.level || (a.id < b.id ? -1 : 1));
    const recordedAt = iso(payloads.last_at);
    const covered =
      warnings.length > 0 ||
      (recordedAt !== null && at.getTime() - Date.parse(recordedAt) <= WARNINGS_RECORDED_WITHIN_MS);
    return {
      at: at.toISOString(),
      warnings,
      levels: levels.map((row) => ({ level: row.level, area: areaOf(row.area) ?? EMPTY_AREA })),
      cellsNotDrawn: levels.reduce((sum, row) => sum + row.cells_not_drawn, 0),
      geometryCredit: OUTLINE_CREDIT,
      sources: block(DWD_WARNINGS, recordedAt),
      recordedAt,
      covered,
      reason: covered ? null : "not_recorded",
    };
  }

  private async readWeather(at: Date): Promise<MapWeather> {
    const hour = await this.store.weatherHour(at);
    const rows = hour === null ? [] : await this.store.weatherSites(hour);
    return {
      at: at.toISOString(),
      hour: hour === null ? null : hour.toISOString(),
      sites: rows.map((row) => [
        row.site_id,
        row.name,
        row.lon,
        row.lat,
        row.height_m,
        row.temperature_c,
        row.gust_m_s,
        row.precipitation_mm,
      ]),
      sources: block(DWD_OBSERVATIONS, null),
    };
  }
}

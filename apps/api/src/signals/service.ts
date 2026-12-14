import type {
  AreaWarnings,
  SignalCoverage,
  SignalCoverageReason,
  SignalSource,
  StationFacilities,
  StationNotices,
  StationWarnings,
  TrainNotices,
  WarningArea,
} from "@gerlines/schema/signals";
import {
  iso,
  serialiseFacilities,
  serialiseNotices,
  serialiseReach,
  serialiseWarnings,
  stationRelations,
} from "./serialise.ts";
import { displayOf, sourceBlock } from "./sources.ts";
import {
  LIVE_AGE_S,
  LIVE_FOLD_S,
  NOTICE_LIMIT,
  type PayloadSpan,
  type SignalStore,
  type SourceSpan,
  type StationRow,
} from "./store.ts";

export const IRIS_SOURCE = "db-iris";
/** The recorder logs each station's IRIS change answers under a source of its own. */
export const IRIS_PAYLOADS = "db-iris-fchg-%";
export const FASTA_SOURCE = "db-fasta-facilities";
export const WARNING_SOURCES = ["dwd-cap-warnings", "nina-mowas-map", "lhp-flood-alerts"] as const;
/** The recorded payload sources the warnings are parsed from, whose payload log says how the table is filled. */
export const WARNING_PAYLOAD_SOURCES = [
  "dwd-cap-warnings-de",
  "dwd-cap-warnings-en",
  "nina-mowas-map",
  "lhp-flood-alerts",
] as const;

/** Areas an answer with geometry may hold: above it the route refuses before any outline is built. */
export const AREA_GEOMETRY_MAX = 2_000;
/** Areas an answer without geometry holds (about 0.2 KB each, 1 MB at the cap); past it the first ones by kind and id. */
export const AREA_PLAIN_MAX = 5_000;

/** Planned times of the stops a station's notices are read for: from an hour before `at`. */
export const NOTICE_BACK_MINUTES = 60;
export const NOTICE_AHEAD_DEFAULT_MINUTES = 120;
export const NOTICE_AHEAD_MAX_MINUTES = 360;

function ms(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const at = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isNaN(at) ? null : at;
}

/** Replayed or live, from the newest payload the parsers read: live only when it was folded within minutes of its fetch and is recent. */
export function filledFrom(
  span: PayloadSpan,
  now: number,
): Pick<SignalCoverage, "filledBy" | "live"> {
  const last = ms(span.last_at);
  const processed = ms(span.last_processed_at);
  const live =
    last !== null &&
    processed !== null &&
    processed - last <= LIVE_FOLD_S * 1000 &&
    now - last <= LIVE_AGE_S * 1000;
  return { filledBy: live ? "live" : "replay", live };
}

function coverage(
  filled: Pick<SignalCoverage, "filledBy" | "live">,
  from: Date | string | null | undefined,
  to: Date | string | null | undefined,
  reason: SignalCoverageReason | null,
): SignalCoverage {
  return { ...filled, from: iso(from), to: iso(to), covered: reason === null, reason };
}

function blocks(entries: readonly [string, Date | string | null | undefined][]): SignalSource[] {
  return entries.flatMap(([id, at]) => {
    const block = sourceBlock(id, iso(at));
    return block ? [block] : [];
  });
}

function station(row: StationRow) {
  return { id: row.stop_place_id, name: row.name, eva: row.eva };
}

function warningBlocks(spans: readonly SourceSpan[]): SignalSource[] {
  return blocks(
    WARNING_SOURCES.map((id) => [id, spans.find((span) => span.source_id === id)?.last_at ?? null]),
  );
}

function spanOf(spans: readonly SourceSpan[]) {
  const shown = spans.filter((span) => displayOf(span.source_id) !== "model_only");
  const firsts = shown.map((span) => ms(span.first_at)).filter((at): at is number => at !== null);
  const lasts = shown.map((span) => ms(span.last_at)).filter((at): at is number => at !== null);
  return {
    from: firsts.length ? new Date(Math.min(...firsts)) : null,
    to: lasts.length ? new Date(Math.max(...lasts)) : null,
  };
}

export class SignalsService {
  readonly store: SignalStore;
  private readonly now: () => number;

  constructor(store: SignalStore, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
  }

  /**
   * The instant notices are read as known at: the earlier of `at` and now, so a future `at` never shows a notice
   * about persons sooner than the quarter-hour clock allows.
   */
  known(at: Date): Date {
    return new Date(Math.min(at.getTime(), this.now()));
  }

  async stationWarnings(id: string, at: Date): Promise<StationWarnings | null> {
    const row = await this.store.station(id);
    if (!row) return null;
    const [feed, spans, payloads] = await Promise.all([
      this.store.referenceFeed(id, "areas"),
      this.store.warningSpan(at),
      this.store.payloadSpan(WARNING_PAYLOAD_SOURCES, at),
    ]);
    const relations = stationRelations(
      feed === null ? [] : await this.store.stationWarnings(feed, id, at),
    );
    const ids = [...relations.byWarning.keys()];
    const [versions, texts] = await Promise.all([
      this.store.warningVersions(ids),
      this.store.warningTexts(ids, at),
    ]);
    const warnings = serialiseWarnings(versions, texts, at).flatMap((warning) => {
      const relation = relations.byWarning.get(warning.id);
      return relation ? [{ ...warning, ...relation }] : [];
    });
    const span = spanOf(spans);
    return {
      station: station(row),
      at: at.toISOString(),
      feedVersionId: feed,
      warnings,
      outsideHeight: relations.outsideHeight,
      sources: warningBlocks(spans),
      coverage: coverage(
        filledFrom(payloads, this.now()),
        span.from,
        span.to,
        feed === null ? "no_reference_areas" : null,
      ),
    };
  }

  async areaWarnings(
    at: Date,
    land: string | null,
    bbox: readonly [number, number, number, number] | null,
    geometry: boolean,
  ): Promise<AreaWarnings> {
    const limit = geometry ? AREA_GEOMETRY_MAX : AREA_PLAIN_MAX;
    const [found, spans, payloads] = await Promise.all([
      this.store.areaWarnings(at, land, bbox, geometry, limit),
      this.store.warningSpan(at),
      this.store.payloadSpan(WARNING_PAYLOAD_SOURCES, at),
    ]);
    const total = Number(found[0]?.total ?? 0);
    const rows = found.slice(0, limit);
    const ids = [...new Set(rows.flatMap((row) => row.warning_ids))];
    const [versions, texts] = await Promise.all([
      this.store.warningVersions(ids),
      this.store.warningTexts(ids, at),
    ]);
    const warnings = serialiseWarnings(versions, texts, at);
    const shown = new Set(warnings.map((warning) => warning.id));
    const areas: WarningArea[] = rows.flatMap((row) => {
      const warningIds = row.warning_ids.filter((id) => shown.has(id));
      if (warningIds.length === 0) return [];
      const geometryValue =
        typeof row.geometry === "string"
          ? (JSON.parse(row.geometry) as Record<string, unknown>)
          : row.geometry;
      const regionSource = row.source_id ? sourceBlock(row.source_id, null) : null;
      return [
        {
          kind: row.area_kind as WarningArea["kind"],
          id: row.area_id,
          name: row.name,
          landCode: row.land_code,
          warningIds,
          geometry: geometryValue ?? null,
          geometryCredit:
            geometryValue === null || geometryValue === undefined
              ? null
              : (row.geometry_credit ?? regionSource?.attribution ?? null),
        },
      ];
    });
    const span = spanOf(spans);
    return {
      at: at.toISOString(),
      filter: { land, bbox: bbox ? [...bbox] : null, geometry },
      areas,
      warnings,
      size: { areas: areas.length, warnings: warnings.length, total, truncated: total > limit },
      sources: warningBlocks(spans),
      coverage: coverage(filledFrom(payloads, this.now()), span.from, span.to, null),
    };
  }

  async stationNotices(id: string, at: Date, aheadMinutes: number): Promise<StationNotices | null> {
    const row = await this.store.station(id);
    if (!row) return null;
    const from = new Date(at.getTime() - NOTICE_BACK_MINUTES * 60_000);
    const to = new Date(at.getTime() + aheadMinutes * 60_000);
    const payloads = await this.store.payloadSpan(
      [row.eva === null ? IRIS_PAYLOADS : `db-iris-fchg-${row.eva}`],
      at,
    );
    const filled = filledFrom(payloads, this.now());
    const window = { from: from.toISOString(), to: to.toISOString() };
    const answer = (
      notices: StationNotices["notices"],
      truncated: boolean,
      reason: SignalCoverageReason | null,
    ): StationNotices => ({
      station: station(row),
      at: at.toISOString(),
      window,
      notices,
      truncated,
      sources: blocks([[IRIS_SOURCE, payloads.last_at]]),
      coverage: coverage(filled, payloads.first_at, payloads.last_at, reason),
    });
    if (row.eva === null) return answer([], false, "no_eva");
    const [rows, covered] = await Promise.all([
      this.store.stationNotices(row.eva, from, to, this.known(at), NOTICE_LIMIT),
      this.store.stationHasNotices(row.eva, at),
    ]);
    const notices = serialiseNotices(rows.slice(0, NOTICE_LIMIT));
    return answer(
      notices,
      rows.length > NOTICE_LIMIT,
      covered || payloads.last_at !== null || notices.length > 0 ? null : "station_not_recorded",
    );
  }

  async trainNotices(id: string, at: Date): Promise<TrainNotices | null> {
    if (!(await this.store.trainExists(id, this.known(at)))) return null;
    const [rows, linked, payloads, reach] = await Promise.all([
      this.store.trainNotices(id, this.known(at), NOTICE_LIMIT),
      this.store.trainDayLinked(id),
      this.store.payloadSpan([IRIS_PAYLOADS], at),
      this.store.trainReach(id),
    ]);
    const notices = serialiseNotices(rows.slice(0, NOTICE_LIMIT));
    return {
      train: { id },
      at: at.toISOString(),
      notices,
      truncated: rows.length > NOTICE_LIMIT,
      reach: serialiseReach(reach),
      sources: blocks([[IRIS_SOURCE, payloads.last_at]]),
      coverage: coverage(
        filledFrom(payloads, this.now()),
        payloads.first_at,
        payloads.last_at,
        linked ? null : "no_links_yet",
      ),
    };
  }

  async stationFacilities(id: string, at: Date): Promise<StationFacilities | null> {
    const row = await this.store.station(id);
    if (!row) return null;
    const [stada, payloads] = await Promise.all([
      this.store.stadaNumber(id),
      this.store.payloadSpan([FASTA_SOURCE], at),
    ]);
    const facilities =
      stada === null ? [] : serialiseFacilities(await this.store.facilities(stada, at));
    const reason: SignalCoverageReason | null =
      stada === null ? "no_stada_number" : facilities.length === 0 ? "no_equipment" : null;
    return {
      station: { ...station(row), stadaNumber: stada },
      at: at.toISOString(),
      facilities,
      sources: blocks([[FASTA_SOURCE, payloads.last_at]]),
      coverage: coverage(
        filledFrom(payloads, this.now()),
        payloads.first_at,
        payloads.last_at,
        reason,
      ),
    };
  }
}

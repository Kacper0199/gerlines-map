import {
  FACILITY_STATES,
  FACILITY_TYPES,
  type FacilityState,
  NEUTRAL_CAUSE_CODE,
  type NeutralNotice,
  NOTICE_KINDS,
  NOTICE_LINK_METHODS,
  NOTICE_TRAIN_CLASSES,
  type NoticeReach,
  type ReportedNotice,
  type SignalNotice,
  type SignalWarning,
  WARNING_FEEDS,
  WARNING_HEIGHT_RULES,
  WARNING_RELATIONS,
  type WarningCell,
  type WarningText,
} from "@gerlines/schema/signals";
import { involvesPersons } from "./persons.ts";
import { SIGNAL_SOURCES, servable } from "./sources.ts";
import type {
  FacilityRow,
  NoticeRow,
  ReachRow,
  StationWarningRow,
  WarningTextRow,
  WarningVersionRow,
} from "./store.ts";

type When = Date | string | null | undefined;

export function iso(value: When): string | null {
  if (value === null || value === undefined) return null;
  const at = value instanceof Date ? value : new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

function isoRequired(value: When): string {
  return iso(value) ?? new Date(0).toISOString();
}

function day(value: When): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return iso(value)?.slice(0, 10) ?? null;
}

function text(value: string | null | undefined): string | null {
  return value === null || value === undefined || value.trim() === "" ? null : value;
}

function oneOf<T extends string>(values: readonly T[], value: string | null | undefined): T | null {
  return values.includes(value as T) ? (value as T) : null;
}

/**
 * The texts of a version: each gated by the display class of the source it came from, with the line of that source
 * (DWD's English feed carries "Source: Deutscher Wetterdienst" beside its English text), and the LHP "Stand" only
 * when it is not later than `at`.
 */
function texts(rows: readonly WarningTextRow[], at: Date): WarningText[] {
  return servable(rows, (row) => row.text_source_id).flatMap(({ row, display }) => {
    if (display !== "show") return [];
    const updated = iso(row.source_updated_at);
    return [
      {
        language: row.language,
        event: text(row.event),
        headline: text(row.headline),
        description: text(row.description),
        instruction: text(row.instruction),
        senderName: text(row.sender_name),
        web: text(row.web),
        sourceLine: SIGNAL_SOURCES[row.text_source_id]?.attribution ?? row.source_line,
        sourceUpdatedAt: updated !== null && Date.parse(updated) <= at.getTime() ? updated : null,
        knownAt: isoRequired(row.known_at),
      },
    ];
  });
}

/**
 * The warnings that may be shown, each with its texts: rows of a `model_only` source never pass, a `facts_link`
 * row passes without texts, a police version never passes. The texts come from `warning_text_shown` unchanged, each
 * with its source line.
 */
export function serialiseWarnings(
  versions: readonly WarningVersionRow[],
  textRows: readonly WarningTextRow[],
  at: Date,
): SignalWarning[] {
  const byVersion = new Map<string, WarningTextRow[]>();
  for (const row of textRows) {
    const list = byVersion.get(row.warning_version_id) ?? [];
    list.push(row);
    byVersion.set(row.warning_version_id, list);
  }
  const out: SignalWarning[] = [];
  for (const { row, display } of servable(
    versions.filter((version) => !version.police),
    (version) => version.source_id,
    (version) => version.display,
  )) {
    const feed = oneOf(WARNING_FEEDS, row.feed);
    if (feed === null) continue;
    out.push({
      id: row.warning_version_id,
      feed,
      sourceId: row.source_id,
      display,
      messageType: text(row.msg_type),
      issuer: text(row.sender),
      eventCode: text(row.event_code),
      eventGroups: (row.event_groups ?? []).filter((group) => group.trim() !== ""),
      severity: text(row.severity),
      urgency: text(row.urgency),
      certainty: text(row.certainty),
      sentAt: iso(row.sent_at),
      validFrom: iso(row.valid_from),
      validTo: iso(row.expires_at),
      knownAt: isoRequired(row.known_at),
      sourceLine: row.attribution,
      texts: display === "show" ? texts(byVersion.get(row.warning_version_id) ?? [], at) : [],
    });
  }
  return out;
}

const RELATION_ORDER: Readonly<Record<string, number>> = {
  inside: 0,
  nearest: 1,
  region: 2,
  near: 3,
};

export interface StationRelation {
  relation: (typeof WARNING_RELATIONS)[number];
  heightRule: (typeof WARNING_HEIGHT_RULES)[number];
  cells: WarningCell[];
}

const CELL_KINDS = ["municipality", "county", "land", "coast", "lake"] as const;

function cellOf(row: StationWarningRow): WarningCell | null {
  if (row.area_kind === null || row.area_id === null) return null;
  const kind = oneOf(CELL_KINDS, row.area_kind);
  if (kind === null) return null;
  return {
    kind,
    id: row.area_id,
    altitudeM: row.altitude_m === null ? null : Number(row.altitude_m),
    ceilingM: row.ceiling_m === null ? null : Number(row.ceiling_m),
  };
}

function merge(held: StationRelation, next: StationRelation): void {
  if ((RELATION_ORDER[next.relation] ?? 9) < (RELATION_ORDER[held.relation] ?? 9)) {
    held.relation = next.relation;
  }
  if (next.heightRule === "inside") held.heightRule = "inside";
  for (const cell of next.cells) {
    if (!held.cells.some((known) => known.kind === cell.kind && known.id === cell.id)) {
      held.cells.push(cell);
    }
  }
}

/** One entry per warning at the station: its closest relation, the height rule and the cells that carried it. */
export function stationRelations(rows: readonly StationWarningRow[]): {
  readonly byWarning: Map<string, StationRelation>;
  readonly outsideHeight: number;
} {
  const byWarning = new Map<string, StationRelation>();
  const outside = new Set<string>();
  for (const row of rows) {
    const relation = oneOf(WARNING_RELATIONS, row.relation);
    if (relation === null) continue;
    if (row.height_rule === "outside") {
      outside.add(row.warning_version_id);
      continue;
    }
    const cell = cellOf(row);
    const next: StationRelation = {
      relation,
      heightRule: oneOf(WARNING_HEIGHT_RULES, row.height_rule) ?? "no_height",
      cells: cell ? [cell] : [],
    };
    const held = byWarning.get(row.warning_version_id);
    if (held) merge(held, next);
    else byWarning.set(row.warning_version_id, next);
  }
  const shown = new Set(byWarning.keys());
  return { byWarning, outsideHeight: [...outside].filter((id) => !shown.has(id)).length };
}

/**
 * Rule 1 (D-086): a notice whose cause involves persons is built from an allow-list of four fields (station EVA,
 * train, planned time, source) whatever the row carries; nothing else of the row reaches the answer.
 */
export function neutralNotice(row: NoticeRow): NeutralNotice {
  return {
    neutral: true,
    causeCode: NEUTRAL_CAUSE_CODE,
    eva: row.station_eva,
    train: {
      category: text(row.train_category),
      number: text(row.train_number),
      line: text(row.train_line),
    },
    scheduledAt: iso(row.scheduled_at),
    sourceId: row.source_id,
  };
}

function reportedNotice(row: NoticeRow): ReportedNotice | null {
  const kind = oneOf(NOTICE_KINDS, row.kind);
  if (kind === null || row.notice_key === null) return null;
  const detail = row.detail ?? {};
  const side = text(detail.side ?? null);
  return {
    neutral: false,
    kind,
    causeCode: row.cause_code,
    sourceCode: row.code,
    category: text(row.category),
    priority: row.priority,
    validFrom: iso(row.valid_from),
    validTo: iso(row.valid_to),
    issuedAt: iso(row.issued_at),
    platform:
      kind === "platform_change"
        ? { side, planned: text(detail.planned ?? null), changed: text(detail.platform ?? null) }
        : null,
    route:
      kind === "path_change"
        ? {
            side,
            planned:
              detail.planned === undefined || detail.planned === null
                ? null
                : splitPath(detail.planned),
            changed: splitPath(detail.path ?? ""),
          }
        : null,
    messageCount: row.message_count,
    eva: row.station_eva,
    train: {
      category: text(row.train_category),
      number: text(row.train_number),
      line: text(row.train_line),
    },
    scheduledAt: iso(row.scheduled_at),
    firstSeenAt: isoRequired(row.first_observed_at),
    lastSeenAt: isoRequired(row.last_observed_at ?? row.first_observed_at),
    endedAt: iso(row.ended_at),
    ...linkOf(row),
    sourceId: row.source_id,
  };
}

/** The train a notice is linked to, only with the method of its link; no link without one. */
function linkOf(
  row: NoticeRow,
): Pick<ReportedNotice, "tripInstanceId" | "stopIndex" | "linkMethod"> {
  const linkMethod = oneOf(NOTICE_LINK_METHODS, row.link_method);
  if (linkMethod === null || row.trip_instance_id === null || row.stop_index === null) {
    return { tripInstanceId: null, stopIndex: null, linkMethod: null };
  }
  return { tripInstanceId: row.trip_instance_id, stopIndex: row.stop_index, linkMethod };
}

/** The stored linked share of a day by IRIS class, or null when none is stored. */
export function serialiseReach(rows: readonly ReachRow[]): NoticeReach | null {
  const first = rows[0];
  const serviceDate = first ? day(first.service_date) : null;
  if (!first || serviceDate === null) return null;
  const classes = rows.flatMap((row) => {
    const trainClass = oneOf(NOTICE_TRAIN_CLASSES, row.train_class);
    if (trainClass === null) return [];
    return [
      {
        trainClass,
        notices: Number(row.notices),
        byTrainNumber: Number(row.by_train_number),
        byStopsAndTimes: Number(row.by_stops_and_times),
        contested: Number(row.contested),
        unplaced: Number(row.unplaced),
        unmatched: Number(row.unmatched),
        notRead: Number(row.not_read),
      },
    ];
  });
  const computed = rows
    .map((row) => iso(row.computed_at))
    .filter((at): at is string => at !== null);
  return { serviceDate, computedAt: computed.sort().at(-1) ?? isoRequired(null), classes };
}

function splitPath(path: string): string[] {
  return path
    .split("|")
    .map((name) => name.trim())
    .filter((name) => name !== "");
}

/** The notices that may be served: the display gate first, then rule 1 for every row that is neutral by any sign. */
export function serialiseNotices(rows: readonly NoticeRow[]): SignalNotice[] {
  const out: SignalNotice[] = [];
  const neutralHeld = new Set<string>();
  for (const { row } of servable(rows, (notice) => notice.source_id)) {
    if (involvesPersons(row)) {
      const neutral = neutralNotice(row);
      const key = JSON.stringify([
        neutral.eva,
        neutral.train,
        neutral.scheduledAt,
        neutral.sourceId,
      ]);
      if (!neutralHeld.has(key)) out.push(neutral);
      neutralHeld.add(key);
      continue;
    }
    const notice = reportedNotice(row);
    if (notice) out.push(notice);
  }
  return out;
}

export function serialiseFacilities(rows: readonly FacilityRow[]): FacilityState[] {
  const out: FacilityState[] = [];
  for (const { row } of servable(rows, (facility) => facility.source_id)) {
    const type = oneOf(FACILITY_TYPES, row.type);
    const state = oneOf(FACILITY_STATES, row.state);
    if (type === null || state === null) continue;
    out.push({
      equipment: Number(row.equipment_number),
      type,
      state,
      missing: row.missing,
      explanation: text(row.state_explanation),
      resumeOn: day(row.resume_on),
      description: text(row.description),
      operator: text(row.operator_name),
      since: isoRequired(row.observed_at),
      previousState: oneOf(FACILITY_STATES, row.previous_state),
      sourceId: row.source_id,
    });
  }
  return out;
}

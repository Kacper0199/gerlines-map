import {
  type Facility,
  type FacilityState,
  type FacilityType,
  parseFacility,
} from "../db-apis/fasta.ts";
import { isObject } from "../db-apis/stada.ts";

export const FACILITY_PRODUCER = "signals.fasta-states@1";

/**
 * An equipment absent from every answer for this long while answers keep coming (four polls at the 15-minute
 * cadence) gets its own change row with state UNKNOWN, marked `missing`.
 */
export const MISSING_AFTER_MS = 60 * 60_000;

/** One state of one lift or escalator from the answer that first showed it, as `facility_state` stores it. */
export interface FacilityStateRow {
  readonly equipmentNumber: number;
  readonly observedAt: number;
  readonly stationNumber: number;
  readonly type: FacilityType;
  readonly state: FacilityState;
  readonly stateExplanation: string | null;
  readonly resumeOn: string | null;
  readonly previousState: FacilityState | null;
  /** Written by us: the equipment was in no answer for `MISSING_AFTER_MS`. */
  readonly missing: boolean;
  readonly description: string | null;
  readonly operatorName: string | null;
  readonly lon: number | null;
  readonly lat: number | null;
  readonly rawObjectId: string;
}

/** When each equipment was first and last in an answer of this run, for `facility_equipment`. */
export interface EquipmentSeen {
  readonly equipmentNumber: number;
  readonly stationNumber: number;
  readonly type: FacilityType;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
}

/** What a run starts from for one equipment: its last sighting and its stored state before the run. */
export interface EquipmentSeed {
  readonly lastSeenAt: number;
  readonly row: Omit<FacilityStateRow, "observedAt" | "previousState" | "rawObjectId">;
}

const DATE = /^(\d{4}-\d{2}-\d{2})/;

/** The planned return as a calendar date; FaSta sends a date, sometimes with a time after it. */
export function resumeDate(value: string | null): string | null {
  const match = value === null ? null : DATE.exec(value);
  return match?.[1] ?? null;
}

/** A FaSta answer, entry by entry: an entry that does not read is left out and counted, not the whole answer. */
export function parseFacilityList(payload: string | Buffer): {
  facilities: Facility[];
  rejected: number;
} {
  const body: unknown = JSON.parse(
    typeof payload === "string" ? payload : payload.toString("utf8"),
  );
  if (!Array.isArray(body)) throw new Error("FaSta answer is not a list");
  const facilities: Facility[] = [];
  let rejected = 0;
  for (const entry of body) {
    try {
      if (!isObject(entry)) throw new Error("facility is not an object");
      facilities.push(parseFacility(entry));
    } catch {
      rejected += 1;
    }
  }
  return { facilities, rejected };
}

type Known = Omit<FacilityStateRow, "observedAt" | "previousState" | "rawObjectId">;

/** What a card shows as the state: the state itself, its explanation, the planned return, and our missing mark. */
const stateKey = (
  row: Pick<Known, "state" | "stateExplanation" | "resumeOn" | "missing">,
): string =>
  `${row.state}\u0000${row.stateExplanation ?? ""}\u0000${row.resumeOn ?? ""}\u0000${row.missing}`;

/**
 * Lift and escalator states from FaSta answers folded in observation order: a row whenever an equipment's
 * state, explanation or planned return differs from the answer before (the first answer gives every
 * equipment its first known state), and a `missing` row with state UNKNOWN once an equipment known from this
 * run or an earlier one has been in no answer for `MISSING_AFTER_MS`. Location, description and operator ride
 * along and are no change.
 */
export class FacilityBook {
  private readonly last = new Map<number, { key: string; row: Known }>();
  private readonly seen = new Map<number, number>();
  private readonly firstSeen = new Map<number, number>();
  private readonly changes: FacilityStateRow[] = [];

  /** Starts from the stored state and last sighting of each equipment before this run. */
  seed(seeds: ReadonlyMap<number, EquipmentSeed>): void {
    for (const [equipment, seed] of seeds) {
      this.last.set(equipment, { key: stateKey(seed.row), row: seed.row });
      this.seen.set(equipment, seed.lastSeenAt);
    }
  }

  add(facilities: readonly Facility[], observedAt: number, rawObjectId: string): number {
    let changed = 0;
    const present = new Set<number>();
    for (const facility of facilities) {
      present.add(facility.equipmentNumber);
      this.seen.set(facility.equipmentNumber, observedAt);
      if (!this.firstSeen.has(facility.equipmentNumber)) {
        this.firstSeen.set(facility.equipmentNumber, observedAt);
      }
      const row: Known = {
        equipmentNumber: facility.equipmentNumber,
        stationNumber: facility.stationNumber,
        type: facility.type,
        state: facility.state,
        stateExplanation: facility.stateExplanation,
        resumeOn: resumeDate(facility.operationalResumeDate),
        missing: false,
        description: facility.description,
        operatorName: facility.operatorName,
        lon: facility.lon,
        lat: facility.lat,
      };
      if (this.record(row, observedAt, rawObjectId)) changed += 1;
    }
    for (const [equipment, known] of this.last) {
      if (present.has(equipment) || known.row.missing) continue;
      if (observedAt - (this.seen.get(equipment) ?? observedAt) < MISSING_AFTER_MS) continue;
      const missing: Known = {
        ...known.row,
        state: "UNKNOWN",
        stateExplanation: null,
        resumeOn: null,
        missing: true,
      };
      if (this.record(missing, observedAt, rawObjectId)) changed += 1;
    }
    return changed;
  }

  /** Adds a row when the state differs from the last one; true when it was a change of a known equipment. */
  private record(row: Known, observedAt: number, rawObjectId: string): boolean {
    const key = stateKey(row);
    const before = this.last.get(row.equipmentNumber);
    if (before?.key === key) return false;
    this.last.set(row.equipmentNumber, { key, row });
    this.changes.push({
      ...row,
      observedAt,
      previousState: before?.row.state ?? null,
      rawObjectId,
    });
    return before !== undefined;
  }

  rows(): readonly FacilityStateRow[] {
    return this.changes;
  }

  /** Equipment in an answer of this run, with its first and last sighting. */
  seenInRun(): EquipmentSeen[] {
    return [...this.firstSeen].map(([equipmentNumber, firstSeenAt]) => {
      const row = this.last.get(equipmentNumber)?.row as Known;
      return {
        equipmentNumber,
        stationNumber: row.stationNumber,
        type: row.type,
        firstSeenAt,
        lastSeenAt: this.seen.get(equipmentNumber) ?? firstSeenAt,
      };
    });
  }

  /** Equipment in an answer of this run. */
  get equipment(): number {
    return this.firstSeen.size;
  }
}

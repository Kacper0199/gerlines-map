import { join } from "node:path";
import { utcDate, utcHour } from "../../clock.ts";
import { irisTimeToIso } from "../../db-apis/berlin-time.ts";
import { parseIrisTimetable } from "../../db-apis/iris.ts";
import { IRIS_EVA_ALIASES, parseIrisStopId } from "../../realtime/iris.ts";
import { listDirIfExists } from "../../storage/files.ts";
import {
  listSidecars,
  readFetchRecords,
  readSegmentPayloads,
  type SidecarFile,
} from "../../storage/reader.ts";
import type { FetchRecord } from "../../storage/sidecar.ts";
import {
  type BoardAnswer,
  type BoardInput,
  MAX_AGE_S,
  PLAN_LOOKBACK_MS,
  type SlotStatus,
} from "./assemble.ts";
import { type PlanSlot, planSlots } from "./time.ts";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const PLAN_URL = /\/plan\/(\d{7})\/(\d{6})\/(\d{2})$/;

export interface BoardRequest {
  readonly root: string;
  readonly eva: number;
  readonly at: number;
  readonly from: number;
  readonly minutes: number;
}

/** The station's own EVA and its recorded platform areas (meta EVAs that fold into it). */
export function stationEvas(eva: number, recorded: ReadonlySet<number>): number[] {
  const metas = [...IRIS_EVA_ALIASES]
    .filter(([meta, main]) => main === eva && recorded.has(meta))
    .map(([meta]) => meta)
    .sort((a, b) => a - b);
  return [eva, ...metas];
}

const observed = (record: FetchRecord): number => Date.parse(record.observedAt);

/** A fetch that gave the source's content: stored, or unchanged and pointing at the stored copy. */
function usable(record: FetchRecord, at: number): boolean {
  return (
    record.status === 200 &&
    (record.outcome === "stored" || record.outcome === "unchanged") &&
    (record.object !== undefined || record.sameAs !== undefined) &&
    observed(record) <= at
  );
}

/** The sidecar that lists a stored object (`<source>/<date>/<HH|day>[.n]/<seq>`, writer suffix kept). */
function sidecarOfKey(key: string): SidecarFile | null {
  const [source, date, stem] = key.split("/");
  if (!source || !date || !stem) return null;
  const suffix = /\.(backfill|archive)/.exec(stem)?.[0] ?? "";
  return { source, date, path: `${source}/${date}/${stem.split(".")[0]}${suffix}.jsonl` };
}

/** The fetch records read so far, by object key; an unchanged fetch may name an object of an older day. */
class Records {
  readonly all: FetchRecord[];
  private readonly byKey = new Map<string, FetchRecord>();
  private readonly read = new Set<string>();

  private readonly root: string;

  constructor(root: string, sidecars: readonly SidecarFile[], records: readonly FetchRecord[]) {
    this.root = root;
    this.all = [...records];
    for (const sidecar of sidecars) this.read.add(sidecar.path);
    for (const record of records) this.index(record);
  }

  private index(record: FetchRecord): void {
    if (record.object) this.byKey.set(record.object.key, record);
  }

  /** The record that holds a fetch's content: itself, or the stored record an unchanged fetch names. */
  async holderOf(record: FetchRecord): Promise<FetchRecord> {
    if (record.object) return record;
    const key = record.sameAs ?? "";
    const sidecar = sidecarOfKey(key);
    if (!this.byKey.has(key) && sidecar && !this.read.has(sidecar.path)) {
      this.read.add(sidecar.path);
      for (const found of await readFetchRecords(this.root, [sidecar])) {
        this.all.push(found);
        this.index(found);
      }
    }
    const held = this.byKey.get(key);
    if (!held) {
      throw new Error(`${record.source} ${record.observedAt}: unchanged fetch of a missing object`);
    }
    return held;
  }
}

/** Decodes the payloads of `wanted` (stored records), each segment from its start to the last wanted frame. */
async function payloadsOf(
  root: string,
  all: readonly FetchRecord[],
  wanted: readonly FetchRecord[],
): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  const byFile = new Map<string, number>();
  for (const record of wanted) {
    const file = record.object?.file ?? "";
    byFile.set(file, Math.max(byFile.get(file) ?? -1, record.object?.seq ?? 0));
  }
  const keys = new Set(wanted.map((record) => record.object?.key));
  for (const [file, last] of byFile) {
    const chain = all.filter(
      (record) => record.object?.file === file && (record.object.seq ?? 0) <= last,
    );
    for await (const { record, payload } of readSegmentPayloads(root, file, chain)) {
      if (keys.has(record.object?.key)) out.set(record.object?.key ?? "", payload);
      if ((record.object?.seq ?? 0) >= last) break;
    }
  }
  return out;
}

function parsed(record: FetchRecord, eva: number, payload: Buffer, endpoint: "plan" | "fchg") {
  const timetable = parseIrisTimetable(payload, eva, observed(record));
  return {
    eva,
    endpoint,
    observedAt: observed(record),
    station: timetable.station,
    stops: timetable.stops,
  } satisfies BoardAnswer;
}

/** Plan answers per needed slot: the newest usable fetch of that slot at or before `at`. */
async function planAnswers(
  request: BoardRequest,
  eva: number,
  slots: readonly WantedSlot[],
): Promise<{ answers: BoardAnswer[]; status: SlotStatus[] }> {
  if (slots.length === 0) return { answers: [], status: [] };
  const source = `db-iris-plan-${eva}`;
  const earliest = Math.min(...slots.map(({ slot }) => slotStart(slot)));
  const first = Math.min(earliest, request.at) - DAY_MS;
  const sidecars = (await listSidecars(request.root, source, utcDate(first))).filter(
    (sidecar) => sidecar.date <= utcDate(request.at),
  );
  const records = new Records(
    request.root,
    sidecars,
    await readFetchRecords(request.root, sidecars),
  );
  const newest = new Map<string, FetchRecord>();
  for (const record of records.all) {
    const match = PLAN_URL.exec(record.url);
    if (!match || Number(match[1]) !== eva || !usable(record, request.at)) continue;
    const key = `${match[2]}/${match[3]}`;
    const known = newest.get(key);
    if (!known || observed(record) >= observed(known)) newest.set(key, record);
  }
  const keyOf = (slot: PlanSlot) => `${slot.yymmdd}/${slot.hh}`;
  const chosen: { key: string; record: FetchRecord; holder: FetchRecord }[] = [];
  for (const { slot } of slots) {
    const record = newest.get(keyOf(slot));
    if (record) chosen.push({ key: keyOf(slot), record, holder: await records.holderOf(record) });
  }
  const payloads = await payloadsOf(
    request.root,
    records.all,
    chosen.map((item) => item.holder),
  );
  const byKey = new Map(
    chosen.map(({ key, record, holder }) => [
      key,
      parsed(record, eva, payloads.get(holder.object?.key ?? "") as Buffer, "plan"),
    ]),
  );
  const status = slots.map(({ slot, inWindow }) => {
    const answer = byKey.get(keyOf(slot));
    return {
      slot,
      eva,
      inWindow,
      knownAt: answer ? answer.observedAt : null,
      stops: answer ? answer.stops.length : null,
    };
  });
  return { answers: [...byKey.values()], status };
}

/** A plan hour to read, and whether it is an hour of the window or one before it. */
interface WantedSlot {
  readonly slot: PlanSlot;
  readonly inWindow: boolean;
}

/** The instant a plan hour begins (its German local hour). */
function slotStart(slot: PlanSlot): number {
  return Date.parse(irisTimeToIso(`${slot.yymmdd}${slot.hh}00`) ?? `${slot.date}T00:00:00Z`);
}

/**
 * How far before the window the plan of a stop the changes alone name is looked for. A stop's plan lies between the
 * start of its trip (in the IRIS stop id) and the window; the longest runs of the recorded stations are night trains
 * of about 14 hours, so 24 hours with room for delay reach every plan the recorder holds, at a bounded cost.
 */
export const PLAN_SEARCH_MS = 24 * 3_600_000;

const ADDED_INDEX_FROM = 100;

/**
 * The plan hours, earlier than the ones read, that may hold the plan of a stop the change answer names in the window
 * without a plan answer holding it: from the trip's start (at most `PLAN_SEARCH_MS` before the window) to the first
 * hour already read. Stops IRIS added (index 100 or more) have no plan and are left out.
 */
function earlierSlots(
  request: BoardRequest,
  changed: BoardAnswer,
  planned: readonly BoardAnswer[],
  read: readonly WantedSlot[],
): WantedSlot[] {
  const held = new Set(planned.flatMap((answer) => answer.stops.map((stop) => stop.id)));
  const to = request.from + request.minutes * 60_000;
  const firstRead = Math.min(...read.map(({ slot }) => slotStart(slot)));
  const inside = (iso: string | null) => {
    const at = iso === null ? Number.NaN : Date.parse(iso);
    return at >= request.from && at < to;
  };
  let start = Number.POSITIVE_INFINITY;
  for (const stop of changed.stops) {
    const key = parseIrisStopId(stop.id);
    if (!key || key.index >= ADDED_INDEX_FROM || held.has(stop.id)) continue;
    const events = [stop.arrival, stop.departure];
    if (
      !events.some(
        (event) => inside(event?.changedTime ?? null) || inside(event?.plannedTime ?? null),
      )
    ) {
      continue;
    }
    const tripStart = Date.parse(irisTimeToIso(key.tripId.slice(-10)) ?? "");
    if (Number.isFinite(tripStart)) start = Math.min(start, tripStart);
  }
  const from = Math.max(start, request.from - PLAN_SEARCH_MS);
  if (!Number.isFinite(from) || from >= firstRead) return [];
  return planSlots(from, firstRead).map((slot) => ({ slot, inWindow: false }));
}

/** The first answer ever recorded for an EVA (epoch ms), from the earliest day folder of its two sources. */
async function recordedSince(root: string, eva: number): Promise<number | null> {
  let first: number | null = null;
  for (const endpoint of ["plan", "fchg"] as const) {
    const source = `db-iris-${endpoint}-${eva}`;
    const days = (await listDirIfExists(join(root, source)))
      .filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name))
      .sort();
    const day = days[0];
    if (day === undefined) continue;
    const sidecars = (await listSidecars(root, source, day)).filter((item) => item.date === day);
    for (const record of await readFetchRecords(root, sidecars)) {
      if (record.status !== 200) continue;
      first = Math.min(first ?? observed(record), observed(record));
    }
  }
  return first;
}

/** The newest usable change answer at or before `at` and at most `MAX_AGE_S` old, or null. */
async function changeAnswer(request: BoardRequest, eva: number): Promise<BoardAnswer | null> {
  const source = `db-iris-fchg-${eva}`;
  const oldest = request.at - MAX_AGE_S * 1000;
  const hours = new Set<string>();
  for (let hour = Math.floor(oldest / HOUR_MS) * HOUR_MS; hour <= request.at; hour += HOUR_MS) {
    hours.add(`${utcDate(hour)}/${utcHour(hour)}`);
  }
  const sidecars = (await listSidecars(request.root, source, utcDate(oldest))).filter((sidecar) =>
    hours.has(`${sidecar.date}/${sidecar.path.split("/").pop()?.slice(0, 2)}`),
  );
  const all = await readFetchRecords(request.root, sidecars);
  const candidates = all.filter(
    (record) => usable(record, request.at) && observed(record) >= oldest,
  );
  const latest = candidates.reduce<FetchRecord | null>(
    (found, record) => (found === null || observed(record) >= observed(found) ? record : found),
    null,
  );
  if (!latest) return null;
  const records = new Records(request.root, sidecars, all);
  const holder = await records.holderOf(latest);
  const payloads = await payloadsOf(request.root, records.all, [holder]);
  return parsed(latest, eva, payloads.get(holder.object?.key ?? "") as Buffer, "fchg");
}

/**
 * What the board of `request.eva` as known at `request.at` reads from the recordings folder (never written): for the
 * station and each recorded platform area, the plan answers of the window's hours and of the two hours before it, and
 * the newest change answer, all fetched at or before the instant.
 */
export async function recordedBoardInput(request: BoardRequest): Promise<BoardInput> {
  const names = await listDirIfExists(request.root);
  const recorded = new Set(
    names.flatMap((name) => {
      const match = /^db-iris-(?:plan|fchg)-(\d{7})$/.exec(name);
      return match ? [Number(match[1])] : [];
    }),
  );
  const evas = stationEvas(request.eva, recorded).filter((eva) => recorded.has(eva));
  if (evas.length === 0) throw new Error(`no DB Timetables recordings for EVA ${request.eva}`);
  const to = request.from + request.minutes * 60_000;
  const inside = new Set(planSlots(request.from, to).map((slot) => `${slot.yymmdd}/${slot.hh}`));
  const slots = planSlots(request.from - PLAN_LOOKBACK_MS, to).map((slot) => ({
    slot,
    inWindow: inside.has(`${slot.yymmdd}/${slot.hh}`),
  }));
  const plans: BoardAnswer[] = [];
  const status: SlotStatus[] = [];
  const changes: BoardAnswer[] = [];
  const since: { eva: number; at: number | null }[] = [];
  for (const eva of evas) {
    const planned = await planAnswers(request, eva, slots);
    const changed = await changeAnswer(request, eva);
    const earlier = changed ? earlierSlots(request, changed, planned.answers, slots) : [];
    const before = await planAnswers(request, eva, earlier);
    plans.push(...before.answers, ...planned.answers);
    status.push(...before.status, ...planned.status);
    if (changed) changes.push(changed);
    since.push({ eva, at: await recordedSince(request.root, eva) });
  }
  return {
    eva: request.eva,
    evas,
    at: request.at,
    from: request.from,
    minutes: request.minutes,
    plans,
    changes,
    slots: status,
    recordedSince: since,
  };
}

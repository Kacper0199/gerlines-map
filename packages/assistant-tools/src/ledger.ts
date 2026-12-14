import { TrainCategory } from "@gerlines/schema";
import { STOP_ID_PATTERN } from "@gerlines/schema/search";
import { z } from "zod";

/**
 * Short handles stand for the long ids the API issues, one letter per kind and a number in the
 * order the conversation first saw them: T1 a train run, S2 a station, L3 a line, P4 a place, O5
 * an operator, J6 a journey. A model reads and writes handles only, never the ids behind them.
 */
export const HANDLE_PREFIX = {
  train: "T",
  station: "S",
  line: "L",
  place: "P",
  operator: "O",
  journey: "J",
} as const;

export type HandleKind = keyof typeof HANDLE_PREFIX;

export const HANDLE_KINDS = Object.keys(HANDLE_PREFIX) as HandleKind[];

/** Most handles one conversation holds; a tool that would add more answers `ledger_full`. */
export const LEDGER_MAX_ENTRIES = 500;

const NUMBER_MAX_DIGITS = 4;

/** Any handle; the kind a field wants is checked when it resolves (`wrong_handle_kind`). */
export const HANDLE_PATTERN = new RegExp(
  `^[${Object.values(HANDLE_PREFIX).join("")}][1-9][0-9]{0,${NUMBER_MAX_DIGITS - 1}}$`,
);

export function handleSchema(kind: HandleKind) {
  const prefix = HANDLE_PREFIX[kind];
  return z
    .string()
    .max(NUMBER_MAX_DIGITS + 1)
    .regex(HANDLE_PATTERN)
    .describe(
      `A ${kind} handle (${prefix} and a number, such as ${prefix}1) that an earlier tool result gave; a handle of another kind is refused as wrong_handle_kind`,
    );
}

const label = z.string().min(1).max(200);
const uuid = z.uuid();

/** An operator name as the reliability route accepts it. */
export const RELIABILITY_OPERATOR = /^[\p{L}\p{N}][\p{L}\p{N} .,&()'+-]{0,79}$/u;

/** Why a train of a journey cannot be looked up by the reliability route. */
export const UNCHECKED_REASONS = ["no_number", "unusable_number"] as const;

/**
 * A train of a journey, as the reliability route takes it. Every train of the journey is kept:
 * one without a number the route accepts has `number` null and says why in `unchecked`.
 */
export const LedgerTrain = z.strictObject({
  category: TrainCategory,
  number: z
    .string()
    .regex(/^[0-9A-Za-z]{1,12}$/)
    .nullable(),
  line: z.string().max(80).nullable(),
  operator: z.string().regex(RELIABILITY_OPERATOR).nullable(),
  unchecked: z.enum(UNCHECKED_REASONS).nullable(),
});

export type LedgerTrain = z.infer<typeof LedgerTrain>;

const OPERATOR_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;

const entryFields = {
  train: {
    id: uuid,
    number: z
      .string()
      .regex(/^[0-9A-Za-z]{1,12}$/)
      .nullable()
      .optional(),
    category: TrainCategory.optional(),
    operatorId: z.string().regex(OPERATOR_ID).nullable().optional(),
    operatorName: z.string().max(120).nullable().optional(),
  },
  station: {
    id: uuid,
    stopId: z.string().regex(STOP_ID_PATTERN).nullable().optional(),
  },
  line: {
    id: z.string().min(1).max(160),
    line: z.string().min(1).max(80),
    category: TrainCategory,
    operatorId: z.string().regex(OPERATOR_ID).nullable(),
  },
  place: {
    id: z.string().min(1).max(120),
    landCode: z
      .string()
      .regex(/^DE-[A-Z]{2}$/)
      .nullable(),
  },
  operator: { id: z.string().regex(OPERATOR_ID) },
  journey: { id: z.string().regex(/^[0-9a-f]{16}$/), trains: z.array(LedgerTrain).max(20) },
} as const;

const LedgerEntry = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("train"), handle: z.string(), label, ...entryFields.train }),
  z.strictObject({ kind: z.literal("station"), handle: z.string(), label, ...entryFields.station }),
  z.strictObject({ kind: z.literal("line"), handle: z.string(), label, ...entryFields.line }),
  z.strictObject({ kind: z.literal("place"), handle: z.string(), label, ...entryFields.place }),
  z.strictObject({
    kind: z.literal("operator"),
    handle: z.string(),
    label,
    ...entryFields.operator,
  }),
  z.strictObject({ kind: z.literal("journey"), handle: z.string(), label, ...entryFields.journey }),
]);

export type LedgerEntry = z.infer<typeof LedgerEntry>;
export type EntryOf<K extends HandleKind> = Extract<LedgerEntry, { kind: K }>;
export type NewEntry<K extends HandleKind> = Omit<EntryOf<K>, "handle">;

const HANDLE_NUMBER_MAX = 10 ** NUMBER_MAX_DIGITS - 1;
const counter = z.int().min(0).max(HANDLE_NUMBER_MAX);

/**
 * What a conversation keeps of its ledger between turns, checked again when it comes back: the
 * shown handles, and per kind the last number given, the numbers of dropped calls included, so a
 * restored ledger never gives a number a second time. It is taken only when no tool call of the
 * conversation runs: a running call may yet show handles a snapshot cannot know.
 */
export const LedgerSnapshot = z.strictObject({
  version: z.literal(2),
  counters: z.strictObject({
    train: counter,
    station: counter,
    line: counter,
    place: counter,
    operator: counter,
    journey: counter,
  }),
  entries: z.array(LedgerEntry).max(LEDGER_MAX_ENTRIES),
});

export type LedgerSnapshot = z.infer<typeof LedgerSnapshot>;

/** A snapshot, or why none can be taken now: tool calls of the conversation still run. */
export type SnapshotResult =
  | { readonly ok: true; readonly snapshot: LedgerSnapshot }
  | { readonly ok: false; readonly code: "calls_running"; readonly running: number };

export class LedgerFullError extends Error {
  override readonly name = "LedgerFullError";
}

export type Resolution<K extends HandleKind> =
  | { readonly ok: true; readonly entry: EntryOf<K> }
  | { readonly ok: false; readonly code: "unknown_handle" | "wrong_handle_kind" };

/** Gives handles: what a projection needs of the ledger. */
export interface HandleRegistry {
  register<K extends HandleKind>(entry: NewEntry<K> & { kind: K }): string;
}

/**
 * The id ledger of one conversation. A handle resolves only to an id that a tool result of this
 * conversation returned, or that the caller registered from validated client context (the train
 * or station the viewer has open). Registering the same id again returns its handle.
 *
 * A tool call registers through its own `LedgerCall`: its new handles stay pending until the call
 * succeeds and are dropped if it fails, unless another call showed the same id meanwhile. Pending
 * handles do not resolve, and a number is never given twice, so calls running at the same time can
 * neither take back nor reuse a handle the model has seen.
 */
export class IdLedger implements HandleRegistry {
  private readonly byHandle = new Map<string, LedgerEntry>();
  private readonly byId = new Map<string, string>();
  private readonly counters = new Map<HandleKind, number>();
  /** Handles no finished call has shown yet, with the calls that would show them. */
  private readonly pending = new Map<string, Set<number>>();
  /** Calls begun and not yet ended. */
  private readonly open = new Set<number>();
  private calls = 0;

  static restore(
    snapshot: unknown,
  ): { ok: true; ledger: IdLedger } | { ok: false; issues: string[] } {
    const parsed = LedgerSnapshot.safeParse(snapshot);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => issue.path.join(".")) };
    }
    const ledger = new IdLedger();
    for (const entry of parsed.data.entries) {
      const problem = ledger.adopt(entry);
      if (problem) return { ok: false, issues: [problem] };
    }
    for (const kind of HANDLE_KINDS) {
      const given = parsed.data.counters[kind];
      if (given < (ledger.counters.get(kind) ?? 0)) {
        return { ok: false, issues: [`counters.${kind} is below a handle of the snapshot`] };
      }
      ledger.counters.set(kind, given);
    }
    return { ok: true, ledger };
  }

  /** Handles held, pending ones included. */
  get size(): number {
    return this.byHandle.size;
  }

  /** Registers an id the caller vouches for (validated client context), shown at once. */
  register<K extends HandleKind>(entry: NewEntry<K> & { kind: K }): string {
    return this.add(entry, null);
  }

  /** A tool call's own view of the ledger, ended by `commit` or `rollback`. */
  begin(): LedgerCall {
    this.calls += 1;
    this.open.add(this.calls);
    return new LedgerCall(this, this.calls);
  }

  resolve<K extends HandleKind>(handle: string, kind: K): Resolution<K> {
    const entry = this.byHandle.get(handle);
    if (entry === undefined || this.pending.has(handle)) {
      return { ok: false, code: "unknown_handle" };
    }
    if (entry.kind !== kind) return { ok: false, code: "wrong_handle_kind" };
    return { ok: true, entry: entry as EntryOf<K> };
  }

  /** The shown handles and every counter, refused while a tool call runs (see `LedgerSnapshot`). */
  snapshot(): SnapshotResult {
    if (this.open.size > 0) return { ok: false, code: "calls_running", running: this.open.size };
    const count = (kind: HandleKind) => this.counters.get(kind) ?? 0;
    return {
      ok: true,
      snapshot: {
        version: 2,
        counters: {
          train: count("train"),
          station: count("station"),
          line: count("line"),
          place: count("place"),
          operator: count("operator"),
          journey: count("journey"),
        },
        entries: [...this.byHandle.values()],
      },
    };
  }

  /** Adds or merges an entry for a call (null: shown at once) and returns its handle. */
  add<K extends HandleKind>(entry: NewEntry<K> & { kind: K }, call: number | null): string {
    const key = `${entry.kind}:${entry.id}`;
    const known = this.byId.get(key);
    if (known !== undefined) {
      const update = entry as Record<string, unknown> & { kind: HandleKind };
      this.byHandle.set(known, mergeEntry(this.byHandle.get(known), update, known));
      const owners = this.pending.get(known);
      if (owners && call === null) this.pending.delete(known);
      else if (owners && call !== null) owners.add(call);
      return known;
    }
    if (this.byHandle.size >= LEDGER_MAX_ENTRIES) {
      throw new LedgerFullError(`the ledger holds ${LEDGER_MAX_ENTRIES} handles`);
    }
    const next = (this.counters.get(entry.kind) ?? 0) + 1;
    if (next > HANDLE_NUMBER_MAX) {
      throw new LedgerFullError(`the ledger has given every ${entry.kind} number`);
    }
    this.counters.set(entry.kind, next);
    const handle = `${HANDLE_PREFIX[entry.kind]}${next}`;
    this.byHandle.set(handle, LedgerEntry.parse({ ...entry, handle }));
    this.byId.set(key, handle);
    if (call !== null) this.pending.set(handle, new Set([call]));
    return handle;
  }

  /** Ends a call: its handles are kept as shown, or dropped where no other call still holds them. */
  settle(call: number, handles: ReadonlySet<string>, keep: boolean): void {
    this.open.delete(call);
    for (const handle of handles) {
      const owners = this.pending.get(handle);
      if (owners === undefined) continue;
      owners.delete(call);
      if (keep) this.pending.delete(handle);
      else if (owners.size === 0) this.drop(handle);
    }
  }

  private drop(handle: string): void {
    const entry = this.byHandle.get(handle);
    this.pending.delete(handle);
    this.byHandle.delete(handle);
    if (entry) this.byId.delete(`${entry.kind}:${entry.id}`);
  }

  private adopt(entry: LedgerEntry): string | null {
    const match = new RegExp(`^${HANDLE_PREFIX[entry.kind]}([1-9][0-9]{0,3})$`).exec(entry.handle);
    if (!match?.[1]) return `handle ${entry.handle} does not fit kind ${entry.kind}`;
    const key = `${entry.kind}:${entry.id}`;
    if (this.byHandle.has(entry.handle) || this.byId.has(key)) {
      return `handle ${entry.handle} or its id appears twice`;
    }
    this.byHandle.set(entry.handle, entry);
    this.byId.set(key, entry.handle);
    const number = Number(match[1]);
    this.counters.set(entry.kind, Math.max(this.counters.get(entry.kind) ?? 0, number));
    return null;
  }
}

/** One tool call's registrations: pending until `commit`, dropped by `rollback`. */
export class LedgerCall implements HandleRegistry {
  private readonly touched = new Set<string>();
  private open = true;
  private readonly ledger: IdLedger;
  private readonly id: number;

  constructor(ledger: IdLedger, id: number) {
    this.ledger = ledger;
    this.id = id;
  }

  register<K extends HandleKind>(entry: NewEntry<K> & { kind: K }): string {
    if (!this.open) throw new Error("this ledger call has ended");
    const handle = this.ledger.add(entry, this.id);
    this.touched.add(handle);
    return handle;
  }

  resolve<K extends HandleKind>(handle: string, kind: K): Resolution<K> {
    return this.ledger.resolve(handle, kind);
  }

  commit(): void {
    this.end(true);
  }

  rollback(): void {
    this.end(false);
  }

  private end(keep: boolean): void {
    if (!this.open) return;
    this.open = false;
    this.ledger.settle(this.id, this.touched, keep);
  }
}

/**
 * A later answer fills in what an entry did not know yet (a station's journey stop, a train's
 * number, category and operator); a known value is never replaced.
 */
function mergeEntry(
  previous: LedgerEntry | undefined,
  entry: Record<string, unknown> & { kind: HandleKind },
  handle: string,
): LedgerEntry {
  if (previous === undefined) return LedgerEntry.parse({ ...entry, handle });
  if (previous.kind !== entry.kind || (previous.kind !== "station" && previous.kind !== "train")) {
    return previous;
  }
  const filled: Record<string, unknown> = { ...previous };
  for (const [field, value] of Object.entries(entry)) {
    if (value !== undefined && value !== null && (filled[field] ?? null) === null) {
      filled[field] = value;
    }
  }
  if (previous.kind === "station" && entry.stopId === null && previous.stopId === undefined) {
    filled.stopId = null;
  }
  return LedgerEntry.parse(filled);
}

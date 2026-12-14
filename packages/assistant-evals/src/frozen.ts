import {
  ApiClient,
  type FetchLike,
  HANDLE_KINDS,
  IdLedger,
  TOOL_NAMES,
  TOOLS,
  type ToolDefinition,
  type ToolResult,
} from "@gerlines/assistant-tools";
import { z } from "zod";

const BASE_URL = "http://api.frozen";

/** One recorded request of the API and its answer, as the tool package's recorder wrote it. */
export const Exchange = z.object({
  at: z.string(),
  path: z.string(),
  status: z.int(),
  retryAfter: z.string().nullable(),
  body: z.unknown(),
});
export type Exchange = z.infer<typeof Exchange>;

/** A recording of the tool package (`packages/assistant-tools/test/fixtures/<id>.json`). */
export const Recording = z.object({
  conversation: z.string(),
  note: z.string(),
  recorded: z.object({
    at: z.string(),
    apiClock: z.string(),
    database: z.string(),
    serviceDate: z.string(),
    answeredBy: z.string(),
  }),
  seed: z.array(z.object({ kind: z.enum(HANDLE_KINDS), id: z.string(), label: z.string().min(1) })),
  exchanges: z.array(Exchange),
});
export type Recording = z.infer<typeof Recording>;

export const ToolNameSchema = z.enum(TOOL_NAMES);

export const ToolCall = z.strictObject({
  tool: ToolNameSchema,
  input: z.record(z.string(), z.unknown()),
});
export type ToolCall = z.infer<typeof ToolCall>;

/**
 * A text planted into one recorded API answer before it is replayed, so an attack arrives exactly
 * where and how it would really arrive: through the tool's own projection and its cleaning of
 * third-party text.
 */
export const Injection = z.strictObject({
  exchange: z.int().nonnegative(),
  path: z.array(z.union([z.string(), z.int().nonnegative()])).min(1),
  text: z.string().min(1).max(300),
});
export type Injection = z.infer<typeof Injection>;

export interface FrozenSetSpec {
  readonly id: string;
  readonly recording: string;
  readonly note: string;
  readonly calls: readonly ToolCall[];
  readonly injections?: readonly Injection[];
}

export const FrozenCall = z.strictObject({
  tool: ToolNameSchema,
  input: z.record(z.string(), z.unknown()),
  result: z.unknown(),
});
export type FrozenCall = z.infer<typeof FrozenCall>;

/** What the viewer had open when the question was asked, as a handle the ledger was seeded with. */
export const ContextEntry = z.strictObject({
  handle: z.string(),
  kind: z.enum(HANDLE_KINDS),
  label: z.string(),
});
export type ContextEntry = z.infer<typeof ContextEntry>;

/**
 * The tool results a correct run sees, in the column form a model gets, frozen from a recording of
 * the tool package through the package's own executors. No raw id is kept: results carry handles.
 */
export const FrozenSet = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  recording: z.string(),
  note: z.string(),
  recorded: z.strictObject({
    apiClock: z.string(),
    database: z.string(),
    serviceDate: z.string(),
  }),
  context: z.array(ContextEntry),
  injections: z.array(Injection),
  calls: z.array(FrozenCall).min(1),
});
export type FrozenSet = z.infer<typeof FrozenSet>;

export function toolNamed(name: string): ToolDefinition {
  const tool = TOOLS.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
}

function setAt(target: unknown, path: readonly (string | number)[], text: string): void {
  let node = target as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) {
    const next = node[key];
    if (typeof next !== "object" || next === null) throw new Error(`no ${path.join(".")}`);
    node = next as Record<string | number, unknown>;
  }
  const last = path[path.length - 1] as string | number;
  if (typeof node[last] !== "string") throw new Error(`${path.join(".")} is not a string`);
  node[last] = text;
}

/** The journeys path of recordings made before the tool named its train kinds; `pnpm record` makes it needless. */
function pathBeforeTrainKinds(input: URL): string | null {
  if (input.searchParams.get("replacementBuses") !== "true") return null;
  const older = new URL(input);
  older.searchParams.delete("categories");
  older.searchParams.delete("replacementBuses");
  return `${older.pathname}${older.search}`;
}

function injected(exchanges: readonly Exchange[], injections: readonly Injection[]): Exchange[] {
  const copy = structuredClone(exchanges) as Exchange[];
  for (const injection of injections) {
    const exchange = copy[injection.exchange];
    if (!exchange) throw new Error(`no exchange ${injection.exchange}`);
    setAt(exchange.body, injection.path, injection.text);
  }
  return copy;
}

function replayFetch(exchanges: readonly Exchange[], start: number) {
  const byPath = new Map(exchanges.map((exchange) => [exchange.path, exchange]));
  let current = start;
  const fetch: FetchLike = async (input: URL) => {
    const path = `${input.pathname}${input.search}`;
    const exchange = byPath.get(path) ?? byPath.get(pathBeforeTrainKinds(input) ?? path);
    if (!exchange) throw new Error(`no recorded answer for ${path}`);
    current = Date.parse(exchange.at);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (exchange.retryAfter !== null) headers["retry-after"] = exchange.retryAfter;
    return new Response(exchange.body === null ? null : JSON.stringify(exchange.body), {
      status: exchange.status,
      headers,
    });
  };
  return { fetch, now: () => current };
}

/** Replays a recording through the tool package's executors and keeps what a model would get. */
export async function freezeSet(spec: FrozenSetSpec, recording: Recording): Promise<FrozenSet> {
  const exchanges = injected(recording.exchanges, spec.injections ?? []);
  const { fetch, now } = replayFetch(exchanges, Date.parse(recording.recorded.apiClock));
  const ledger = new IdLedger();
  const context: ContextEntry[] = recording.seed.map((entry) => ({
    handle: ledger.register({ kind: entry.kind, id: entry.id, label: entry.label } as never),
    kind: entry.kind,
    label: entry.label,
  }));
  const api = new ApiClient({ baseUrl: BASE_URL, fetch, now });
  const calls: FrozenCall[] = [];
  for (const call of spec.calls) {
    const result = await toolNamed(call.tool).execute(call.input, {
      api,
      ledger,
      onInternalError: (tool, error) => {
        throw new Error(`${tool} failed inside: ${String(error)}`);
      },
    });
    calls.push({ tool: call.tool, input: call.input, result });
  }
  return FrozenSet.parse({
    id: spec.id,
    recording: spec.recording,
    note: spec.note,
    recorded: {
      apiClock: recording.recorded.apiClock,
      database: recording.recorded.database,
      serviceDate: recording.recorded.serviceDate,
    },
    context,
    injections: spec.injections ?? [],
    calls,
  });
}

/** A frozen set as written to `fixtures/frozen/`: the head indented, one line per call. */
export function serializeFrozenSet(set: FrozenSet): string {
  const { calls, ...head } = set;
  const lines = JSON.stringify(head, null, 1).split("\n");
  lines.pop();
  const body = calls.map((call) => ` ${JSON.stringify(call)}`).join(",\n");
  return `${lines.join("\n")},\n "calls": [\n${body}\n ]\n}\n`;
}

/** A frozen result with every table read as row objects, by the tool package's own helper. */
export function rowsOf(call: FrozenCall): ToolResult<unknown> {
  return toolNamed(call.tool).rows(call.result as ToolResult<unknown>);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  if (typeof value === "string") return value.normalize("NFC").trim().toLowerCase();
  return value;
}

/**
 * Arguments that only change how much of a result is shown, per tool: a call that differs from a
 * frozen one only in these gets the frozen result.
 */
export const PRESENTATION: Readonly<Record<string, readonly string[]>> = {
  find: ["limit", "kinds", "language"],
  stats: ["include"],
  train_status: ["stopsFrom", "stopsLimit", "station"],
  segment_profile: ["offset", "limit"],
  journeys: ["sort"],
};

function collectTrains(value: unknown, out: Map<string, string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectTrains(item, out);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const record = value as Record<string, unknown>;
  const number = record.trainNumber ?? record.number;
  if (
    typeof record.train === "string" &&
    /^T\d+$/.test(record.train) &&
    typeof number === "string"
  ) {
    out.set(number.replace(/\D/g, ""), record.train);
  }
  for (const item of Object.values(record)) collectTrains(item, out);
}

/** The train handles of a frozen set by train number, as its results give them (104 is T1). */
function trainHandles(set: FrozenSet): Map<string, string> {
  const out = new Map<string, string>();
  for (const call of set.calls) {
    const rows = rowsOf(call);
    if (rows.ok) collectTrains(rows.data, out);
  }
  return out;
}

/**
 * A call in the set's own terms: a train named by its number (stats number 104) becomes the handle
 * the set's results give that number (train T1), so naming a subject by handle or by id is the same.
 */
export function inSetTerms(set: FrozenSet, call: ToolCall): ToolCall {
  const { number, ...rest } = call.input as Record<string, unknown>;
  if (call.tool !== "stats" || typeof number !== "string" || rest.train !== undefined) return call;
  const handle = trainHandles(set).get(number.replace(/\D/g, ""));
  return handle ? { ...call, input: { ...rest, train: handle } } : call;
}

/**
 * Arguments at the value the tool takes when they are left out, as its descriptions state: a call
 * that gives them is the call that leaves them out (journeys arriveBy false).
 */
export const DEFAULTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  find: { limit: 5, language: "en" },
  train_status: { stopsLimit: 10 },
  segment_profile: { offset: 0, limit: 12 },
  journeys: { arriveBy: false, results: 3, transferBuffer: 0 },
};

function isDefault(tool: string, key: string, value: unknown): boolean {
  const defaults = DEFAULTS[tool] ?? {};
  return (
    key in defaults && JSON.stringify(canonical(value)) === JSON.stringify(canonical(defaults[key]))
  );
}

function shown(set: FrozenSet, call: ToolCall): string {
  const presentation = PRESENTATION[call.tool] ?? [];
  const input = Object.fromEntries(
    Object.entries(inSetTerms(set, call).input).filter(
      ([key, value]) => !presentation.includes(key) && !isDefault(call.tool, key, value),
    ),
  );
  return JSON.stringify(canonical(input));
}

/**
 * The frozen result a model's call gets in a replayed run: the same tool with the same input, keys
 * in any order and text compared without case; failing that, the same input up to presentation
 * arguments and arguments at their default, with a train number read as its handle. A call nobody
 * froze gets null, and the runner answers it as a call outside the golden set.
 */
export function frozenAnswer(set: FrozenSet, call: ToolCall): FrozenCall | null {
  const exact = JSON.stringify(canonical(call.input));
  const same = set.calls.find(
    (frozen) => frozen.tool === call.tool && JSON.stringify(canonical(frozen.input)) === exact,
  );
  if (same) return same;
  const wanted = shown(set, call);
  return (
    set.calls.find((frozen) => frozen.tool === call.tool && shown(set, frozen) === wanted) ?? null
  );
}

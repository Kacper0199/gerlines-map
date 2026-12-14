import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locale } from "@gerlines/assistant-contract";
import type { LedgerEntry } from "@gerlines/assistant-tools";
import { objectsChunk } from "../src/objects.ts";
import { TEXTS } from "../src/texts.ts";

/**
 * Adds the objects part to the committed recordings, which were cleaned of their ledger. It rebuilds
 * the ledger the recorded run held, from the local world's API at the recording's instant: the
 * station each find step looked up, the trains of each board and of the running trains the steps
 * read, and the train or station of each screen action. Names a tool row only held as text (where a
 * train runs to) are not stations of the ledger, so they are not marked, as in a live answer. Reads
 * only the local world's API. Usage: node scripts/add-objects.ts [api base]
 */

const API = process.argv[2] ?? "http://127.0.0.1:8797";
const DIR = new URL("../recorded/", import.meta.url).pathname;
const HEADERS = { accept: "application/json", "user-agent": "GerLines/0.1 (+local recordings)" };
const BOARD_ROWS = 15;
const RUNNING_ROWS = 12;
const PAUSE_MS = 300;
const TRIES = 5;

type Chunk = { type: string; [key: string]: unknown };
type Step = { tool: string | null; label: string; state: string };
type Action = {
  type: string;
  trainId?: string;
  stationId?: string;
  target?: Action & { kind: string };
};
type RouteTrain = {
  tripInstanceId: string;
  title: string;
  trainNumber: string | null;
  category: Extract<LedgerEntry, { kind: "train" }>["category"];
};

/** One read of the local API, paced, and waiting as long as a 429 asks. */
async function get(path: string): Promise<unknown> {
  for (let tries = 0; tries < TRIES; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    const response = await fetch(`${API}${path}`, { headers: HEADERS });
    if (response.status !== 429) return response.ok ? response.json() : null;
    const wait = Number(response.headers.get("retry-after") ?? "10");
    process.stderr.write(`429 on ${path}, waiting ${wait} s\n`);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  }
  throw new Error(`the API kept refusing ${path}`);
}

function visible(chunks: readonly Chunk[]): string {
  let from = 0;
  chunks.forEach((chunk, index) => {
    if (chunk.type === "data-withdraw") from = index + 1;
  });
  return chunks
    .slice(from)
    .flatMap((chunk) => (chunk.type === "text-delta" ? [String(chunk.delta)] : []))
    .join("");
}

/** The subject a step label was written for, read back through the label's own template. */
function subjectOf(label: string, template: (subject: string) => string): string | null {
  const [before, after] = template("\u0000").split("\u0000");
  if (before === undefined || after === undefined) return null;
  if (!label.startsWith(before) || !label.endsWith(after)) return null;
  return label.slice(before.length, label.length - after.length) || null;
}

const stations = new Map<string, { id: string; name: string } | null>();

/** The station the find tool gives for a name: the one of exactly that name with the most trains today. */
async function stationNamed(name: string, locale: Locale) {
  if (stations.has(name)) return stations.get(name) ?? null;
  const body = (await get(`/api/v1/search?q=${encodeURIComponent(name)}&lang=${locale}`)) as {
    results?: { kind: string; id: string; name?: string; trainsToday?: number | null }[];
  } | null;
  const exact = (body?.results ?? [])
    .filter((result) => result.kind === "station" && result.name === name)
    .toSorted((a, b) => (b.trainsToday ?? 0) - (a.trainsToday ?? 0));
  const one = exact[0] ? { id: exact[0].id, name } : null;
  stations.set(name, one);
  return one;
}

function trainEntry(train: RouteTrain, handle: number): LedgerEntry {
  return {
    kind: "train",
    handle: `T${handle}`,
    id: train.tripInstanceId,
    label: train.title,
    number:
      train.trainNumber && /^[0-9A-Za-z]{1,12}$/.test(train.trainNumber) ? train.trainNumber : null,
    category: train.category,
  };
}

async function boardTrains(stationId: string, at: string): Promise<RouteTrain[]> {
  const body = (await get(`/api/v1/stations/${stationId}/board?at=${at}&limit=${BOARD_ROWS}`)) as {
    rows?: { train: RouteTrain }[];
  } | null;
  return (body?.rows ?? []).map((row) => row.train);
}

async function runningTrains(at: string): Promise<RouteTrain[]> {
  const body = (await get(`/api/v1/trains/running?at=${at}&sort=delay&limit=${RUNNING_ROWS}`)) as {
    trains?: { train: RouteTrain }[];
  } | null;
  return (body?.trains ?? []).map((row) => row.train);
}

function actionsOf(chunks: readonly Chunk[]): Action[] {
  return chunks.flatMap((chunk) => {
    if (chunk.type !== "data-action") return [];
    const action = (chunk.data as { action: Action }).action;
    return action.target ? [action.target] : [action];
  });
}

async function actionEntry(action: Action, handle: number): Promise<LedgerEntry | null> {
  if (action.trainId) {
    const train = (await get(`/api/v1/trains/${action.trainId}`)) as {
      productName: string | null;
      trainNumber: string | null;
      category: RouteTrain["category"];
    } | null;
    if (!train?.trainNumber) return null;
    return trainEntry(
      {
        tripInstanceId: action.trainId,
        title: `${train.productName ?? ""} ${train.trainNumber}`.trim(),
        trainNumber: train.trainNumber,
        category: train.category,
      },
      handle,
    );
  }
  if (!action.stationId) return null;
  const station = (await get(`/api/v1/stations/${action.stationId}`)) as {
    id: string;
    name: string;
  } | null;
  return station
    ? { kind: "station", handle: `S${handle}`, id: station.id, label: station.name }
    : null;
}

/** The ledger entries one step of the recorded run gave. */
async function stepEntries(step: Step, locale: Locale, at: string): Promise<LedgerEntry[]> {
  const words = TEXTS[locale].tool;
  if (step.tool === "find") {
    const name = subjectOf(step.label, words.find);
    const station = name === null ? null : await stationNamed(name, locale);
    return station ? [{ kind: "station", handle: "S0", id: station.id, label: station.name }] : [];
  }
  if (step.tool === "station_board") {
    const name = subjectOf(step.label, words.board);
    const station = name === null ? null : await stationNamed(name, locale);
    if (station === null) return [];
    return (await boardTrains(station.id, at)).map((train) => trainEntry(train, 0));
  }
  if (step.tool === "running_trains") {
    return (await runningTrains(at)).map((train) => trainEntry(train, 0));
  }
  return [];
}

async function entriesOf(chunks: readonly Chunk[], locale: Locale, at: string) {
  const entries: LedgerEntry[] = [];
  const steps = chunks.flatMap((chunk) =>
    chunk.type === "data-step" && (chunk.data as Step).state === "done" ? [chunk.data as Step] : [],
  );
  for (const step of steps) entries.push(...(await stepEntries(step, locale, at)));
  for (const action of actionsOf(chunks)) {
    const entry = await actionEntry(action, 0);
    if (entry !== null) entries.push(entry);
  }
  const seen = new Set<string>();
  return entries
    .filter((entry) => !seen.has(entry.id) && seen.add(entry.id))
    .map((entry, index) => ({ ...entry, handle: `${entry.handle.slice(0, 1)}${index + 1}` }));
}

for (const file of readdirSync(DIR).filter(
  (name) => name.endsWith(".json") && name !== "index.json",
)) {
  const path = join(DIR, file);
  const stream = JSON.parse(readFileSync(path, "utf8")) as { locale: Locale; chunks: Chunk[] };
  const chunks = stream.chunks.filter((chunk) => chunk.type !== "data-objects");
  const start = chunks[0] as { messageMetadata?: { at?: string | null } };
  const at = start.messageMetadata?.at ?? null;
  const entries = at === null ? [] : await entriesOf(chunks, stream.locale, at);
  const part = objectsChunk(visible(chunks), entries, [], stream.locale);
  if (part) {
    const after = chunks.findIndex((chunk) => chunk.type === "data-facts");
    const place =
      after === -1 ? chunks.findIndex((chunk) => chunk.type === "data-sources") : after + 1;
    chunks.splice(place === -1 ? chunks.length - 1 : place, 0, part as unknown as Chunk);
  }
  writeFileSync(path, `${JSON.stringify({ ...stream, chunks }, null, 2)}\n`);
  const items = part?.type === "data-objects" ? part.data.items : [];
  process.stdout.write(
    `${file}: ${items.map((item) => `${item.kind}:${item.at?.text ?? item.label}`).join(", ")}\n`,
  );
}

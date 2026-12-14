import { mkdir, rename, writeFile } from "node:fs/promises";
import { readTextIfExists, resolveInside, syncDir } from "./files.ts";
import { TMP_DIR } from "./paths.ts";

export const INDEX_STATE_PATH = ".recorder-index.json";

/**
 * What the recorder holding the lock does with the database index: `open` (rows are written), `closed`
 * (check mode refuses them: the schema is behind or could not be checked), `off` (`RECORDER_DATABASE=off`)
 * or `refused` (a database setting it cannot use, so no index for this process).
 */
export interface IndexState {
  readonly pid: number;
  readonly host: string;
  readonly mode: "apply" | "check" | "off";
  readonly state: "open" | "closed" | "off" | "refused";
  readonly since: string;
  readonly reason: string | null;
  readonly pending: readonly number[];
  readonly database: string | null;
  /**
   * Since when the index lacks rows the files hold: the next reconcile rewrites from that day, after a
   * restart too; null once a clean reconcile covered it.
   */
  readonly unindexedSince: string | null;
  /** Since when index writes fail, and how many failed; null and 0 while they work. */
  readonly failingSince: string | null;
  readonly failedWrites: number;
  /** When failing writes last worked again. */
  readonly recoveredAt: string | null;
}

interface Holder {
  readonly pid: number;
  readonly host: string;
}

/** Writes the state atomically (temporary file, then rename), so `status` and `health` never read half a file. */
export async function writeIndexState(root: string, state: IndexState): Promise<void> {
  const temp = resolveInside(root, `${TMP_DIR}/index-state-${process.pid}.json`);
  await mkdir(resolveInside(root, TMP_DIR), { recursive: true });
  await writeFile(temp, `${JSON.stringify({ v: 1, ...state })}\n`, { flush: true });
  await rename(temp, resolveInside(root, INDEX_STATE_PATH));
  await syncDir(root);
}

export async function readIndexState(root: string): Promise<IndexState | null> {
  const text = await readTextIfExists(resolveInside(root, INDEX_STATE_PATH)).catch(() => null);
  if (text === null) return null;
  try {
    const { v: _version, ...state } = JSON.parse(text) as IndexState & { v: number };
    return {
      ...state,
      unindexedSince: state.unindexedSince ?? null,
      failingSince: state.failingSince ?? null,
      failedWrites: state.failedWrites ?? 0,
      recoveredAt: state.recoveredAt ?? null,
    };
  } catch {
    return null;
  }
}

function current(state: IndexState | null, holder: Holder | null): state is IndexState {
  return (
    state !== null && holder !== null && state.pid === holder.pid && state.host === holder.host
  );
}

function pendingText(state: IndexState): string {
  return state.pending.length > 0 ? ` (pending ${state.pending.join(", ")})` : "";
}

/**
 * Why `health --index` exits 1 although the recorder records: the index of the recorder that holds the lock
 * is closed or refused, or its writes are failing. A state another process wrote is ignored.
 */
export function indexProblem(state: IndexState | null, holder: Holder | null): string | null {
  if (!current(state, holder)) return null;
  if (state.state === "closed") {
    return `index closed since ${state.since}: ${state.reason ?? "no reason given"}${pendingText(state)}`;
  }
  if (state.state === "refused") {
    return `index off since ${state.since}: ${state.reason ?? "no reason given"}`;
  }
  if (state.failingSince) {
    return `index writes failing since ${state.failingSince} (${state.failedWrites} failed)`;
  }
  return null;
}

/** The `status` line of the index. */
export function describeIndexState(state: IndexState | null, holder: Holder | null): string {
  if (!current(state, holder)) return "index: no state from the running recorder";
  const where = `${state.mode} mode${state.database ? `, ${state.database}` : ""}`;
  const reason = state.reason ? `: ${state.reason}` : "";
  if (state.state === "off") return "index: off (RECORDER_DATABASE=off)";
  if (state.state === "refused") return `index: OFF since ${state.since}${reason}`;
  if (state.state === "closed") {
    return `index: CLOSED since ${state.since} (${where})${reason}${pendingText(state)}`;
  }
  return `index: open since ${state.since} (${where})${reason}${writesText(state)}`;
}

/** What the open index's writes do: failing (since when, how many), recovered, rows missing. */
function writesText(state: IndexState): string {
  const parts = [
    state.failingSince
      ? `writes failing since ${state.failingSince} (${state.failedWrites} failed)`
      : state.recoveredAt
        ? `writes recovered at ${state.recoveredAt}`
        : null,
    state.unindexedSince
      ? `rows missing since ${state.unindexedSince}, the reconcile writes them`
      : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? `; ${parts.join("; ")}` : "";
}

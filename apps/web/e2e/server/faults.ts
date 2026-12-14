import { readdirSync, readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import type { Keyframe } from "@gerlines/live-frame";
import {
  decodeHead,
  decodeKeyframe,
  encodeHead,
  encodeKeyframe,
  frameToObject,
} from "@gerlines/live-frame";

/**
 * Faults a resilience test switches on for its own requests, named by the `x-e2e-fault` header its context sends (the
 * live worker's requests carry it too), so the other tests running at the same time are never touched:
 * - `head=503`: the head answers 503 Service Unavailable;
 * - `head=stall`: the head is never answered while the fault lasts, then its connection is cut;
 * - `keyframe=empty`: the head counts no train and the keyframe holds none;
 * - `delay=<ms>` with `paths=<prefix>,<prefix>`: API reads under those prefixes are answered that much later.
 * `for=<ms>` ends the head fault after that many milliseconds of the server's clock; without it the head fault lasts
 * until the test switches it off (`GET /__e2e/fault` with no switch clears every fault of the key).
 */
export const FAULT_HEADER = "x-e2e-fault";

export interface Fault {
  readonly head?: "503" | "stall";
  readonly headUntil?: number;
  readonly keyframe?: "empty";
  readonly delayMs?: number;
  readonly delayed?: readonly string[];
}

const MAX_DELAY_MS = 60_000;
const faults = new Map<string, Fault>();
const stalled = new Map<string, Set<ServerResponse>>();

function parsed(params: URLSearchParams): Fault {
  const head = params.get("head");
  const lasting = Number(params.get("for"));
  const delay = Number(params.get("delay"));
  return {
    ...(head === "503" || head === "stall" ? { head } : {}),
    ...(head && Number.isFinite(lasting) && lasting > 0 ? { headUntil: Date.now() + lasting } : {}),
    ...(params.get("keyframe") === "empty" ? { keyframe: "empty" as const } : {}),
    ...(Number.isFinite(delay) && delay > 0
      ? {
          delayMs: Math.min(delay, MAX_DELAY_MS),
          delayed: (params.get("paths") ?? "").split(",").filter((path) => path.startsWith("/")),
        }
      : {}),
  };
}

function releaseStalled(key: string): void {
  for (const response of stalled.get(key) ?? []) response.destroy();
  stalled.delete(key);
}

/** Sets the faults of a key from the switches of the address (replacing what it had), or clears them. */
export function switchFault(key: string, params: URLSearchParams): Fault {
  releaseStalled(key);
  const fault = parsed(params);
  if (Object.keys(fault).length === 0) faults.delete(key);
  else faults.set(key, fault);
  return fault;
}

function headFault(key: string | undefined): Fault["head"] {
  const fault = key === undefined ? undefined : faults.get(key);
  if (!fault?.head) return undefined;
  if (fault.headUntil !== undefined && Date.now() >= fault.headUntil) return undefined;
  return fault.head;
}

function hold(key: string, response: ServerResponse): void {
  const held = stalled.get(key) ?? new Set<ServerResponse>();
  stalled.set(key, held);
  held.add(response);
  response.once("close", () => held.delete(response));
  const until = faults.get(key)?.headUntil;
  if (until !== undefined) {
    setTimeout(() => response.destroy(), Math.max(0, until - Date.now())).unref();
  }
}

let empty: { head: Uint8Array; keyframe: Uint8Array } | undefined;

function emptyFrames(live: string): { head: Uint8Array; keyframe: Uint8Array } {
  if (empty) return empty;
  const head = decodeHead(new Uint8Array(readFileSync(join(live, "head"))));
  const name = readdirSync(join(live, "k")).find((file) => file.endsWith(".bin")) as string;
  const keyframe = frameToObject(
    decodeKeyframe(new Uint8Array(readFileSync(join(live, "k", name)))),
  ) as Keyframe;
  empty = {
    head: encodeHead({
      ...head,
      counts: (head.counts ?? []).map((count) => ({ ...count, count: 0 })),
    }),
    keyframe: encodeKeyframe({ ...keyframe, trips: [] }),
  };
  return empty;
}

/** Answers a live read the key's fault changes; false when the fixture's own object goes out. */
export function faultedLive(
  key: string | undefined,
  path: string,
  live: string,
  response: ServerResponse,
): boolean {
  if (key === undefined) return false;
  const isHead = path === "/live/v1/head";
  const head = isHead ? headFault(key) : undefined;
  if (head === "503") {
    response.writeHead(503, { "Cache-Control": "no-store", "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "unavailable" }));
    return true;
  }
  if (head === "stall") {
    hold(key, response);
    return true;
  }
  if (faults.get(key)?.keyframe !== "empty") return false;
  const frames = emptyFrames(live);
  const bytes = isHead
    ? frames.head
    : /^\/live\/v1\/k\/\d+\.bin$/.test(path)
      ? frames.keyframe
      : null;
  if (bytes === null) return false;
  response.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Type": "application/octet-stream",
  });
  response.end(Buffer.from(bytes));
  return true;
}

/** How long an API read of the key waits before its answer, 0 when no delay names its path. */
export function apiDelay(key: string | undefined, path: string): number {
  const fault = key === undefined ? undefined : faults.get(key);
  if (!fault?.delayMs) return 0;
  return (fault.delayed ?? []).some((prefix) => path.startsWith(prefix)) ? fault.delayMs : 0;
}

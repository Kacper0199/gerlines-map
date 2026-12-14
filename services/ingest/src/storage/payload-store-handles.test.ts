import { createHash, randomBytes } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { appendFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PayloadStore, type RecordDraft } from "./payload-store.ts";

type Fault = "read" | "write" | "truncate" | "close";

const segments = vi.hoisted(() => ({
  opened: [] as FileHandle[],
  closes: new Map<FileHandle, number>(),
  faults: new Set<"read" | "write" | "truncate" | "close">(),
}));

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const open: typeof actual.open = async (...args) => {
    const handle = await actual.open(...args);
    if (!String(args[0]).endsWith(".seg.zst")) return handle;
    segments.opened.push(handle);
    const close = handle.close.bind(handle);
    Object.defineProperty(handle, "close", {
      value: async () => {
        segments.closes.set(handle, (segments.closes.get(handle) ?? 0) + 1);
        await close();
        if (segments.faults.has("close")) throw new Error("injected close failure");
      },
    });
    for (const fault of segments.faults) {
      if (fault === "close") continue;
      Object.defineProperty(handle, fault, {
        value: () => Promise.reject(new Error(`injected ${fault} failure`)),
      });
    }
    return handle;
  };
  return { ...actual, open };
});

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const t0 = Date.parse("2026-10-25T09:58:20Z");

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-store-handles-"));
  segments.opened.length = 0;
  segments.closes.clear();
  segments.faults.clear();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function draft(atMs: number): RecordDraft {
  const iso = new Date(atMs).toISOString();
  return {
    v: 1,
    type: "fetch",
    source: "delfi-gtfs-rt",
    run: "0199f000-0000-7000-8000-000000000000",
    writer: "live",
    url: "https://example.org/latest.pbf",
    method: "GET",
    startedAt: iso,
    observedAt: iso,
    durationMs: 120,
    status: 200,
    headers: {},
  };
}

function store(): PayloadStore {
  return new PayloadStore({
    root,
    source: "delfi-gtfs-rt",
    writer: "live",
    period: "hour",
    contentType: "application/x-protobuf",
  });
}

async function storeOne(target: PayloadStore): Promise<void> {
  const payload = randomBytes(4_000);
  await target.storePayload(draft(t0), payload, sha(payload), t0);
}

async function segmentPath(): Promise<string> {
  const files = await readdir(root, { recursive: true });
  const segment = files.find((file) => file.endsWith(".seg.zst"));
  if (segment === undefined) throw new Error("no segment written");
  return join(root, segment);
}

async function failingOpen(fault: Fault): Promise<void> {
  segments.faults.add(fault);
  await expect(storeOne(store())).rejects.toThrow(`injected ${fault} failure`);
}

describe("PayloadStore closes a segment it could not open for appending", () => {
  it("when the header of a new segment cannot be written", async () => {
    await failingOpen("write");
    expect(segments.opened).toHaveLength(1);
    expect(segments.opened.every((handle) => handle.fd === -1)).toBe(true);
  });

  it("when the header of an existing segment cannot be read", async () => {
    const first = store();
    await storeOne(first);
    await first.close();
    await failingOpen("read");
    expect(segments.opened).toHaveLength(2);
    expect(segments.opened.every((handle) => handle.fd === -1)).toBe(true);
  });

  it("when bytes past the committed frames cannot be cut off", async () => {
    const first = store();
    await storeOne(first);
    await first.close();
    await appendFile(await segmentPath(), randomBytes(64));
    await failingOpen("truncate");
    expect(segments.opened).toHaveLength(2);
    expect(segments.opened.every((handle) => handle.fd === -1)).toBe(true);
  });

  it("closes a refused segment once, also when that close fails", async () => {
    const first = store();
    await storeOne(first);
    await first.close();
    await writeFile(await segmentPath(), randomBytes(256));
    await failingOpen("close");
    const refused = segments.opened[1];
    if (refused === undefined) throw new Error("the refused segment was not opened");
    expect(refused.fd).toBe(-1);
    expect(segments.closes.get(refused)).toBe(1);
  });

  it("keeps the segment open after a successful open until the store closes", async () => {
    const subject = store();
    await storeOne(subject);
    expect(segments.opened.map((handle) => handle.fd === -1)).toEqual([false]);
    await subject.close();
    expect(segments.opened.map((handle) => handle.fd === -1)).toEqual([true]);
  });
});

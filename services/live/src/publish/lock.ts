import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, utimes } from "node:fs/promises";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import type { FrameSink } from "../engine/engine.ts";

/** The lock one engine holds on its output folder (`live run`, `render`). */
export const LOCK_FILE = "engine.lock";
/**
 * A lock without a heartbeat (the file's modification time, touched every 10 s by its holder) for
 * this long is stale, whoever holds it: a pid that runs may be another process after a reboot.
 */
export const LOCK_STALE_MS = 60_000;
const BEAT_EVERY_MS = 10_000;

export interface LockOwner {
  readonly pid: number;
  readonly host: string;
  readonly startedAt: string;
  readonly heartbeatAt: string;
}

/** Another engine (or this process, earlier) holds the output folder. */
export class OutputLocked extends Error {
  override readonly name = "OutputLocked";
  readonly path: string;
  readonly pid: number;
  readonly host: string;
  readonly startedAt: string;

  constructor(path: string, owner: LockOwner) {
    super(
      `${path} is held by pid ${owner.pid} on ${owner.host} since ${owner.startedAt || "an unknown time"}: one engine per output folder`,
    );
    this.path = path;
    this.pid = owner.pid;
    this.host = owner.host;
    this.startedAt = owner.startedAt;
  }
}

/** This engine's lock was taken over or removed while it ran: it must stop publishing. */
export class LockLost extends Error {
  override readonly name = "LockLost";
  readonly path: string;

  constructor(path: string, holder: LockOwner | null) {
    super(
      holder
        ? `${path} was taken over by pid ${holder.pid} on ${holder.host}: this engine stops`
        : `${path} was removed while this engine held it: this engine stops`,
    );
    this.path = path;
  }
}

export interface EngineLock {
  readonly path: string;
  /** Set once the lock was found taken over or removed (`onLost` was called). */
  readonly lost: LockLost | null;
  /** Touches the heartbeat (also done on a timer while held), after checking the lock is still ours. */
  beat(): Promise<void>;
  /** Removes the lock when it is still this holder's. */
  release(): Promise<void>;
}

export interface LockOptions {
  readonly host?: string;
  readonly alive?: (pid: number) => boolean;
  /** Milliseconds clock. */
  readonly now?: () => number;
  /** Called with the stale owner whose lock is taken over. */
  readonly onTakeover?: (stale: LockOwner | null) => void;
  /** Called once when a heartbeat finds the lock taken over or removed. */
  readonly onLost?: (error: LockLost) => void;
}

const heldHere = new Set<string>();

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function parseOwner(text: string): LockOwner | null {
  try {
    const parsed = JSON.parse(text) as Partial<LockOwner>;
    if (!Number.isInteger(parsed.pid) || typeof parsed.host !== "string") return null;
    return {
      pid: parsed.pid as number,
      host: parsed.host,
      startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
      heartbeatAt: typeof parsed.heartbeatAt === "string" ? parsed.heartbeatAt : "",
    };
  } catch {
    return null;
  }
}

async function readOwner(
  path: string,
): Promise<{ owner: LockOwner | null; mtimeMs: number } | null> {
  try {
    const [text, info] = await Promise.all([readFile(path, "utf8"), stat(path)]);
    return { owner: parseOwner(text), mtimeMs: info.mtimeMs };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

async function createExclusive(path: string, owner: LockOwner): Promise<boolean> {
  try {
    const handle = await open(path, "wx");
    try {
      await handle.writeFile(JSON.stringify(owner));
      await handle.sync();
    } finally {
      await handle.close();
    }
    return true;
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
    throw error;
  }
}

function sameOwner(a: LockOwner | null, b: LockOwner): boolean {
  return a !== null && a.pid === b.pid && a.host === b.host && a.startedAt === b.startedAt;
}

interface Found {
  readonly owner: LockOwner | null;
  readonly mtimeMs: number;
}

const UNKNOWN_OWNER: LockOwner = { pid: -1, host: "unknown", startedAt: "", heartbeatAt: "" };

class Taking {
  readonly path: string;
  readonly us: LockOwner;
  private readonly alive: (pid: number) => boolean;
  private readonly now: () => number;
  private readonly onTakeover: ((stale: LockOwner | null) => void) | undefined;

  constructor(path: string, options: LockOptions) {
    this.path = path;
    this.alive = options.alive ?? processAlive;
    this.now = options.now ?? Date.now;
    this.onTakeover = options.onTakeover;
    const started = new Date(this.now()).toISOString();
    this.us = {
      pid: process.pid,
      host: options.host ?? hostname(),
      startedAt: started,
      heartbeatAt: started,
    };
  }

  /** The owner that still holds the lock, or null when it is stale. */
  blocking(found: Found): LockOwner | null {
    if (!this.fresh(found.mtimeMs)) return null;
    const { owner } = found;
    if (owner === null) return UNKNOWN_OWNER;
    if (owner.host !== this.us.host) return owner;
    if (owner.pid === process.pid) return heldHere.has(this.path) ? owner : null;
    return this.alive(owner.pid) ? owner : null;
  }

  private fresh(at: number): boolean {
    return Number.isFinite(at) && this.now() - at < LOCK_STALE_MS;
  }

  async refuse(): Promise<never> {
    throw new OutputLocked(this.path, (await readOwner(this.path))?.owner ?? this.us);
  }

  /** Takes the lock, or throws `OutputLocked`. */
  async take(): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (heldHere.has(this.path)) await this.refuse();
      if (await createExclusive(this.path, this.us)) return;
      const found = await readOwner(this.path);
      const owner = found && this.blocking(found);
      if (owner) throw new OutputLocked(this.path, owner);
      if (await this.takeOver()) return;
    }
    await this.refuse();
  }

  private async takeOver(): Promise<boolean> {
    const mutex = `${this.path}.takeover`;
    if (!(await createExclusive(mutex, this.us))) {
      const info = await stat(mutex).catch(() => null);
      if (info && !this.fresh(info.mtimeMs)) await this.clearStale(mutex);
      return false;
    }
    try {
      const found = await readOwner(this.path);
      if (found) {
        const owner = this.blocking(found);
        if (owner) throw new OutputLocked(this.path, owner);
        this.onTakeover?.(found.owner);
        await rm(this.path, { force: true });
      }
      return await createExclusive(this.path, this.us);
    } finally {
      await rm(mutex, { force: true });
    }
  }

  /** Moves a stale mutex to a name of its own before deleting it, so a fresh one is never deleted. */
  private async clearStale(mutex: string): Promise<void> {
    const aside = `${mutex}.stale-${randomUUID()}`;
    try {
      await rename(mutex, aside);
    } catch {
      return;
    }
    await rm(aside, { force: true });
  }

  async touch(): Promise<void> {
    const at = this.now() / 1000;
    await utimes(this.path, at, at).catch(() => undefined);
  }

  async holder(): Promise<LockOwner | null> {
    return (await readOwner(this.path).catch(() => null))?.owner ?? null;
  }

  async ours(): Promise<boolean> {
    return sameOwner(await this.holder(), this.us);
  }

  /** Touches the heartbeat; null while the lock is ours, else the error to stop with. */
  async beat(): Promise<LockLost | null> {
    if (!(await this.ours())) return new LockLost(this.path, await this.holder());
    await this.touch();
    return (await this.ours()) ? null : new LockLost(this.path, await this.holder());
  }
}

/**
 * Takes `<root>/engine.lock` (pid, host, start time; the heartbeat is the file's modification time),
 * created exclusively: one engine per output folder, since two would both write heads and take keys
 * from their own stores. A lock is taken over when it is stale: no heartbeat for `LOCK_STALE_MS`
 * (any host, also when its pid runs: after a reboot that pid is another process), or on this host
 * its pid no longer runs, or it is this pid's from an earlier life (a restarted container reuses
 * pids) and not held in this process. The takeover runs under `<lock>.takeover`, created exclusively,
 * so of two engines that find it stale only one removes it. Anything else is refused with
 * `OutputLocked`. Each heartbeat first checks the lock is still this holder's; when it is not,
 * `onLost` is called once with `LockLost` and the holder must stop publishing.
 */
export async function lockOutput(root: string, options: LockOptions = {}): Promise<EngineLock> {
  await mkdir(root, { recursive: true });
  const taking = new Taking(resolve(join(root, LOCK_FILE)), options);
  await taking.take();
  await taking.touch();
  heldHere.add(taking.path);
  let released = false;
  let lost: LockLost | null = null;
  const beat = async () => {
    if (released || lost) return;
    const error = await taking.beat();
    if (!error || released || lost) return;
    lost = error;
    clearInterval(timer);
    options.onLost?.(error);
  };
  const timer = setInterval(() => void beat().catch(() => undefined), BEAT_EVERY_MS);
  timer.unref();
  return {
    path: taking.path,
    get lost() {
      return lost;
    },
    beat,
    release: async () => {
      if (released) return;
      released = true;
      clearInterval(timer);
      heldHere.delete(taking.path);
      if (await taking.ours()) await rm(taking.path, { force: true });
    },
  };
}

/** A sink that refuses every write once `lock` is lost, so an engine that lost its folder publishes nothing more. */
export function heldSink(lock: EngineLock, sink: FrameSink): FrameSink {
  return {
    object: async (kind, sequence, bytes) => {
      if (lock.lost) throw lock.lost;
      await sink.object(kind, sequence, bytes);
    },
    head: async (bytes, head) => {
      if (lock.lost) throw lock.lost;
      await sink.head(bytes, head);
    },
  };
}

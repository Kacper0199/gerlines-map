import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { LOCK_FILE, LockLost, lockOutput, OutputLocked } from "./lock.ts";

const run = promisify(execFile);
let root = "";

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

async function folder(): Promise<string> {
  root = await mkdtemp(join(tmpdir(), "live-lock-"));
  return root;
}

const NOW = Date.parse("2026-12-11T12:00:00Z");

/** A lock file of `owner` whose heartbeat (the file's modification time) is `beatAt`. */
async function holder(
  dir: string,
  owner: Record<string, unknown>,
  beatAt: number = NOW,
): Promise<void> {
  const path = join(dir, LOCK_FILE);
  await writeFile(path, JSON.stringify(owner));
  await utimes(path, beatAt / 1000, beatAt / 1000);
}

const other = (pid: number, host = "h1") => ({ pid, host, startedAt: "", heartbeatAt: "" });

describe("lockOutput", () => {
  it("writes the pid, host and start time and removes the file on release", async () => {
    const dir = await folder();
    const lock = await lockOutput(dir, { host: "h1", now: () => NOW });
    const owner = JSON.parse(await readFile(join(dir, LOCK_FILE), "utf8"));
    expect(owner).toMatchObject({
      pid: process.pid,
      host: "h1",
      startedAt: new Date(NOW).toISOString(),
    });
    await lock.release();
    await expect(stat(join(dir, LOCK_FILE))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a second lock on a folder this process holds with a named error", async () => {
    const dir = await folder();
    const lock = await lockOutput(dir, { host: "h1" });
    try {
      await expect(lockOutput(dir, { host: "h1" })).rejects.toBeInstanceOf(OutputLocked);
      await expect(lockOutput(dir, { host: "h1" })).rejects.toMatchObject({
        name: "OutputLocked",
        pid: process.pid,
      });
    } finally {
      await lock.release();
    }
    const again = await lockOutput(dir, { host: "h1" });
    await again.release();
  });

  it("refuses a lock of a live process on the same host with a fresh heartbeat", async () => {
    const dir = await folder();
    await holder(dir, other(4242));
    const taking = lockOutput(dir, { host: "h1", alive: (pid) => pid === 4242, now: () => NOW });
    await expect(taking).rejects.toMatchObject({ name: "OutputLocked", pid: 4242, host: "h1" });
  });

  it("takes over the lock of a dead pid on the same host after asking about that pid", async () => {
    const dir = await folder();
    await holder(dir, other(4242));
    const asked: number[] = [];
    const taken: unknown[] = [];
    const lock = await lockOutput(dir, {
      host: "h1",
      alive: (pid) => {
        asked.push(pid);
        return pid !== 4242;
      },
      now: () => NOW,
      onTakeover: (stale) => taken.push(stale),
    });
    expect(asked).toContain(4242);
    expect(taken).toEqual([expect.objectContaining({ pid: 4242, host: "h1" })]);
    expect(JSON.parse(await readFile(join(dir, LOCK_FILE), "utf8"))).toMatchObject({
      pid: process.pid,
    });
    await lock.release();
  });

  it("takes over a lock this pid left in an earlier life (a restarted container reuses pids)", async () => {
    const dir = await folder();
    await holder(dir, other(process.pid));
    const lock = await lockOutput(dir, { host: "h1", alive: () => true, now: () => NOW });
    await lock.release();
  });

  it("takes over a same-host lock whose heartbeat is stale although its pid runs (reused after a reboot)", async () => {
    const dir = await folder();
    await holder(dir, other(4242), NOW - 120_000);
    const lock = await lockOutput(dir, { host: "h1", alive: () => true, now: () => NOW });
    await lock.release();
  });

  it("refuses another host's lock while its heartbeat is fresh, takes it once it is stale", async () => {
    const dir = await folder();
    await holder(dir, other(7, "other"), NOW - 20_000);
    await expect(
      lockOutput(dir, { host: "h1", alive: () => false, now: () => NOW }),
    ).rejects.toBeInstanceOf(OutputLocked);
    const later = await lockOutput(dir, {
      host: "h1",
      alive: () => false,
      now: () => NOW + 120_000,
    });
    await later.release();
  });

  it("refuses an unreadable lock file that is fresh, takes it once it is old", async () => {
    const dir = await folder();
    await writeFile(join(dir, LOCK_FILE), "{half");
    const written = (await stat(join(dir, LOCK_FILE))).mtimeMs;
    await expect(
      lockOutput(dir, { host: "h1", now: () => written + 1_000 }),
    ).rejects.toBeInstanceOf(OutputLocked);
    const lock = await lockOutput(dir, { host: "h1", now: () => written + 120_000 });
    await lock.release();
  });

  it("clears a takeover mutex a crash left and leaves no mutex behind", async () => {
    const dir = await folder();
    await holder(dir, other(4242));
    const mutex = join(dir, `${LOCK_FILE}.takeover`);
    await writeFile(mutex, "");
    await utimes(mutex, (NOW - 120_000) / 1000, (NOW - 120_000) / 1000);
    const lock = await lockOutput(dir, { host: "h1", alive: () => false, now: () => NOW });
    expect((await readdir(dir)).filter((name) => name.includes("takeover"))).toEqual([]);
    await lock.release();
  });

  it("leaves a lock another process took after this one's release alone", async () => {
    const dir = await folder();
    const lock = await lockOutput(dir, { host: "h1" });
    await holder(dir, other(4242));
    await lock.release();
    expect(JSON.parse(await readFile(join(dir, LOCK_FILE), "utf8"))).toMatchObject({ pid: 4242 });
  });

  it("refreshes the heartbeat while held", async () => {
    const dir = await folder();
    let now = NOW;
    const lock = await lockOutput(dir, { host: "h1", now: () => now });
    now += 30_000;
    await lock.beat();
    expect(Math.round((await stat(join(dir, LOCK_FILE))).mtimeMs / 1000)).toBe(now / 1000);
    const owner = JSON.parse(await readFile(join(dir, LOCK_FILE), "utf8"));
    expect(owner.startedAt).toBe(new Date(NOW).toISOString());
    await lock.release();
  });

  it("reports a lost lock once, with a named error, and stops beating", async () => {
    const dir = await folder();
    const lost: unknown[] = [];
    const lock = await lockOutput(dir, {
      host: "h1",
      now: () => NOW,
      onLost: (error) => lost.push(error),
    });
    await holder(dir, other(4242), NOW - 5_000);
    await lock.beat();
    await lock.beat();
    expect(lost).toHaveLength(1);
    expect(lost[0]).toBeInstanceOf(LockLost);
    expect(lock.lost).toBeInstanceOf(LockLost);
    expect(Math.round((await stat(join(dir, LOCK_FILE))).mtimeMs)).toBe(NOW - 5_000);
    await lock.release();
    expect(JSON.parse(await readFile(join(dir, LOCK_FILE), "utf8"))).toMatchObject({ pid: 4242 });
  });

  it("lets exactly one of two processes take a stale lock at the same time", async () => {
    const dir = await folder();
    const module = pathToFileURL(join(import.meta.dirname, "lock.ts")).href;
    const child = `
      const { lockOutput } = await import(${JSON.stringify(module)});
      try {
        const lock = await lockOutput(${JSON.stringify(dir)});
        console.log("taken");
        await new Promise((resolve) => setTimeout(resolve, 700));
        await lock.release();
      } catch (error) {
        console.log(error.name);
      }`;
    for (let round = 0; round < 4; round++) {
      await holder(dir, other(2_147_483_000, hostname()), Date.now());
      const outcomes = await Promise.all(
        [0, 1].map(async () => {
          const { stdout } = await run(process.execPath, ["--input-type=module", "-e", child]);
          return stdout.trim();
        }),
      );
      expect(outcomes.sort()).toEqual(["OutputLocked", "taken"]);
    }
  }, 30_000);
});

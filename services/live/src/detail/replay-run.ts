import { createDatabase } from "@gerlines/db";
import Valkey from "iovalkey";
import type { ReplayClock } from "../server/replay.ts";
import { type FrameKey, ReplayDetails, writeFrameKeys } from "./replay-details.ts";
import { DetailRepository } from "./repository.ts";
import { runningAt } from "./running.ts";
import { ValkeyDetailStore } from "./store.ts";

const HEARTBEAT_MS = 5_000;
const KEYS_TTL_S = 14 * 86_400;

/** Writes the details of the replayed instant to Valkey until stopped; a failed round is logged and tried again. */
export async function startReplayDetails(
  clock: Pick<ReplayClock, "now">,
  keys: readonly FrameKey[],
  everySeconds: number,
): Promise<{ stop: () => Promise<void> }> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const valkeyUrl = process.env.VALKEY_URL?.trim();
  if (!databaseUrl || !valkeyUrl) throw new Error("--details needs DATABASE_URL and VALKEY_URL");
  const db = createDatabase({
    databaseUrl,
    applicationName: "gerlines-replay-details",
    maxConnections: 2,
  });
  const valkey = new Valkey(valkeyUrl);
  await writeFrameKeys(valkey, keys, KEYS_TTL_S);
  const details = new ReplayDetails({
    running: (at) => runningAt(db, at),
    repository: new DetailRepository(db),
    store: new ValkeyDetailStore(valkey),
    keys,
  });
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const round = async (): Promise<void> => {
    const started = Date.now();
    const at = Math.floor(clock.now()) * 1000;
    try {
      const report = await details.update(at);
      const line = { msg: "replay details", at: new Date(at).toISOString(), ...report };
      process.stdout.write(`${JSON.stringify({ ...line, ms: Date.now() - started })}\n`);
    } catch (error) {
      const text = String(error).slice(0, 300);
      process.stderr.write(`${JSON.stringify({ msg: "replay details failed", error: text })}\n`);
    }
    if (!stopped)
      timer = setTimeout(schedule, Math.max(1_000, everySeconds * 1000 - (Date.now() - started)));
  };
  let running: Promise<void> = Promise.resolve();
  function schedule(): void {
    running = round();
  }
  schedule();
  const beat = setInterval(() => {
    details.heartbeat(Math.floor(clock.now()) * 1000).catch((error: unknown) => {
      const text = String(error).slice(0, 300);
      process.stderr.write(`${JSON.stringify({ msg: "replay heartbeat failed", error: text })}\n`);
    });
  }, HEARTBEAT_MS);
  return {
    stop: async () => {
      stopped = true;
      clearInterval(beat);
      clearTimeout(timer);
      await running;
      await db.destroy();
      await valkey.quit();
    },
  };
}

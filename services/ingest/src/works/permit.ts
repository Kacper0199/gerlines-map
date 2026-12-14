import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Clock } from "../clock.ts";

/** How often a provider may be asked: one request per `gapMs` under `key`, over restarts and failures. */
export interface RequestPermit {
  readonly key: string;
  readonly gapMs: number;
}

const PERMIT_DIR = "_permits";

async function lastTaken(path: string): Promise<number | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const at = Date.parse(text.trim());
  if (Number.isNaN(at)) throw new Error(`permit file ${path} does not hold a time`);
  return at;
}

/**
 * Takes the permit when the gap has passed and returns 0; otherwise returns how long to wait and takes nothing.
 * The time is on disk before the request leaves, so a crash, a refused request or a restart never shortens the
 * gap. A clock that stepped back waits the whole gap again; an unreadable file throws, so nothing is sent.
 */
export async function takePermit(
  root: string,
  permit: RequestPermit,
  clock: Pick<Clock, "now">,
): Promise<number> {
  const directory = join(root, PERMIT_DIR);
  const path = join(directory, `${permit.key}.txt`);
  const now = clock.now();
  const last = await lastTaken(path);
  if (last !== null) {
    const wait = last > now ? permit.gapMs : last + permit.gapMs - now;
    if (wait > 0) return wait;
  }
  await mkdir(directory, { recursive: true });
  const temporary = `${path}.part`;
  await writeFile(temporary, `${new Date(now).toISOString()}\n`, { flush: true });
  await rename(temporary, path);
  return 0;
}

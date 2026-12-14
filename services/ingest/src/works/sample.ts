import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { systemClock } from "../clock.ts";
import { loadRecorderConfig } from "../env.ts";
import { fetchPayload } from "../fetch/http-fetch.ts";
import type { SourceDefinition } from "../sources.ts";
import { takePermit } from "./permit.ts";
import { WORKS_PERMITS, type WorksSourceId, worksSources } from "./sources.ts";

/** The caps of the one-off sample: never more answers than this in one folder, over every run. */
const SAMPLE_CAPS: Readonly<Record<WorksSourceId, number>> = {
  "strecken-info-disruptions": 4,
  "strecken-info-works": 1,
  "vrr-efa-notices": 5,
};

/** One request: the answer, or why it is not what the source declares. */
async function ask(source: SourceDefinition, userAgent: string): Promise<Buffer | string> {
  const result = await (source.exchange ?? fetchPayload)(
    {
      url: source.url ?? "",
      method: "GET",
      headers: { accept: "application/json", "user-agent": userAgent },
      redirect: "manual",
      maxBytes: source.maxBytes,
      headersTimeoutMs: source.headersTimeoutMs,
      totalTimeoutMs: source.totalTimeoutMs,
      sink: { kind: "memory" },
    },
    systemClock,
  );
  if (result.kind === "failure") return `${result.reason}: ${result.message}`;
  if (!result.body || result.status !== 200) return `HTTP ${result.status}`;
  return source.payloadCheck?.(result.body) ?? result.body;
}

/**
 * Saves a capped sample of one source into `directory`, within its permit. It stops at the first answer that is
 * not what the source declares, and does not ask again.
 */
async function sample(id: WorksSourceId, directory: string): Promise<void> {
  const source = worksSources().find((candidate) => candidate.id === id);
  if (!source) throw new Error(`no works source ${id}`);
  const { userAgent } = loadRecorderConfig({ ...process.env, RECORDINGS_DIR: directory });
  await mkdir(directory, { recursive: true });
  const taken = async () =>
    (await readdir(directory)).filter((name) => name.startsWith(`${id}.`)).length;
  while ((await taken()) < SAMPLE_CAPS[id]) {
    const wait = await takePermit(directory, WORKS_PERMITS[id], systemClock);
    if (wait > 0) {
      await systemClock.sleep(wait);
      continue;
    }
    const at = new Date().toISOString();
    const answer = await ask(source, userAgent);
    const refused = typeof answer === "string";
    const name = `${id}.${at.replaceAll(":", "-")}.${refused ? "refused.txt" : "json"}`;
    await writeFile(join(directory, name), answer);
    process.stdout.write(`${at} ${id} ${refused ? answer : `${answer.byteLength} bytes`}\n`);
    if (refused) throw new Error("stopped at a refused answer");
  }
}

const [id, directory] = process.argv.slice(2);
if (!id || !(id in WORKS_PERMITS) || !directory) {
  process.stderr.write(
    `usage: node src/works/sample.ts ${Object.keys(WORKS_PERMITS).join("|")} <directory>\n`,
  );
  process.exitCode = 2;
} else {
  await sample(id as WorksSourceId, directory);
}

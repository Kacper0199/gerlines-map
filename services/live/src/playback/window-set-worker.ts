import { parentPort } from "node:worker_threads";
import { ShapeCache } from "../shapes/set-build.ts";
import { PlaybackCache } from "./cache.ts";
import { buildWindowSet, type WindowSetJob } from "./window-sets.ts";

const port = parentPort;
if (!port) throw new Error("window-set-worker runs as a worker thread");
const shapes = new ShapeCache();

port.on("message", (job: WindowSetJob) => {
  buildWindowSet(new PlaybackCache(job.cache), job.start, { packs: job.packs, shapes }).then(
    (report) => port.postMessage({ ok: true, report }),
    (error: unknown) => port.postMessage({ ok: false, error: String(error).slice(0, 300) }),
  );
});

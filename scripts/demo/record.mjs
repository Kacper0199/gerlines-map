// Films the demo clips of clips/ against the local world. See README.md in this folder.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { causeWords, inEveryLanguage } from "../pictures/guard.mjs";
import { choose, localAddress, needTools } from "../pictures/options.mjs";
import { checkClip } from "./check.mjs";
import { CLIPS } from "./clips/index.mjs";
import { encode, FINAL, facts } from "./encode.mjs";
import { launch, openStage, VIEWS } from "./stage.mjs";
import { filmTake } from "./take.mjs";

const MIN_SECONDS = 10;
const MAX_SECONDS = 36;
const LEAD = 0.25;
const TAKES = 3;

const WAITING = ["maplayer_loading", "lines_loading", "chat_unreachable_title", "maplayer_error"];

const { values } = parseArgs({
  options: {
    clips: { type: "string", default: "all" },
    lang: { type: "string", default: "en" },
    base: { type: "string", default: "http://127.0.0.1:5950" },
    out: { type: "string", default: "raw/demo/clips" },
    takes: { type: "string", default: String(TAKES) },
    only: { type: "string" },
  },
});
if (!["en", "de", "pl"].includes(values.lang)) throw new Error("--lang must be en, de or pl");
const baseUrl = localAddress(values.base);
const takes = Number(values.takes);
if (!Number.isInteger(takes) || takes < 1) throw new Error("--takes must be a whole number");

if (![undefined, "film", "finish"].includes(values.only))
  throw new Error("--only must be film or finish");

const ids = choose(
  CLIPS.map(({ id }) => id),
  values.clips === "all" ? undefined : values.clips,
);
const chosen = CLIPS.filter(({ id }) => ids.includes(id));
if (values.only !== "film") await needTools(["ffmpeg", "ffprobe"]);

const out = resolve(values.out);
const masters = join(out, "masters");
const sheets = join(out, "checks");
await mkdir(masters, { recursive: true });
await mkdir(sheets, { recursive: true });

async function filmOnce(clip, base) {
  const view = { ...VIEWS[clip.view], ...(clip.film ? { film: clip.film } : {}) };
  const browser = await launch(view);
  try {
    const stage = await openStage(browser, {
      ...{ view, baseUrl, lang: values.lang, theme: clip.theme, seed: clip.seed },
      forbidden: causeWords(),
      waiting: WAITING.flatMap(inEveryLanguage),
    });
    try {
      return await filmTake(clip, { base, sheets, stage });
    } finally {
      await stage.close();
    }
  } finally {
    await browser.close();
  }
}

async function finish(clip, master, take) {
  const size = FINAL[clip.view];
  const name = nameOf(clip);
  const file = join(out, `${name}.mp4`);
  const { format } = await facts(master);
  const seconds = Number(format.duration) - LEAD;
  const { rate } = await encode({ from: master, to: file, start: LEAD, seconds, size });
  const events = take.events.map((event) => ({ ...event, at: event.at - LEAD }));
  const checked = await checkClip({
    ...{ file, events, size, seconds, view: VIEWS[clip.view], trace: take.trace },
    prefix: join(sheets, name),
  });
  const faults = [
    ...checked.faults,
    ...take.errors.map((error) => `console: ${error}`),
    ...take.waitingSeen.map((words) => `waiting text: ${words}`),
    ...(seconds < MIN_SECONDS || seconds > MAX_SECONDS ? [`${seconds.toFixed(1)} s long`] : []),
  ];
  return { clip: name, theme: clip.theme, clock: take.clock, rate, ...checked, faults, events };
}

const nameOf = (clip) => (values.lang === "en" ? clip.id : `${clip.id}-${values.lang}`);

/** A take is the master and what happened in it, kept beside it, so a clip can be finished again without filming. */
async function film(clip) {
  const base = join(masters, nameOf(clip));
  const take = await filmOnce(clip, base);
  await writeFile(`${base}.json`, JSON.stringify(take));
}

async function finishTake(clip) {
  const base = join(masters, nameOf(clip));
  return finish(clip, `${base}.webm`, JSON.parse(await readFile(`${base}.json`, "utf8")));
}

async function record(clip) {
  const failures = [];
  for (let take = 1; take <= takes; take++) {
    try {
      if (values.only !== "finish") await film(clip);
      if (values.only === "film") return { clip: clip.id, filmed: true, faults: [], failures };
      const report = await finishTake(clip);
      if (report.faults.length === 0 || take === takes) return { ...report, failures };
      failures.push(report.faults.join("; "));
    } catch (error) {
      failures.push(String(error));
    }
    if (values.only === "finish") break;
  }
  return { clip: nameOf(clip), faults: ["not filmed"], failures };
}

let clean = true;
for (const clip of chosen) {
  const report = await record(clip);
  clean &&= report.faults.length === 0;
  const { events: _, ...short } = report;
  process.stdout.write(`${JSON.stringify(short)}\n`);
  if (!report.filmed)
    await writeFile(join(sheets, `${report.clip}.json`), `${JSON.stringify(report, null, 2)}\n`);
}
process.exitCode = clean ? 0 : 1;

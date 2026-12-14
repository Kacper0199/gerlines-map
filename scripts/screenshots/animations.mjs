// Films the pictures of docs/images that start by themselves, one stepped frame at a time. See docs/screenshots.md.
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { newFolder } from "../pictures/folders.mjs";
import { choose, localAddress, needTools } from "../pictures/options.mjs";
import { longWay, pickTrain, steer } from "./shots.mjs";
import { launch, openStage } from "./stage.mjs";

const run = promisify(execFile);
const PROBE = { probe: "1" };
const KOELN_HBF = [6.9583, 50.9428];

const smooth = (t) => t * t * (3 - 2 * t);
const between = (from, to, t) => from + (to - from) * t;

/**
 * Runs in the page before its own code. The camera flights of MapLibre read `performance.now`, so a stepped picture
 * needs that clock to stand still between two frames too.
 */
function installClock() {
  const wall = performance.now.bind(performance);
  let held = null;
  performance.now = () => held ?? wall();
  window.gerlinesPageClock = {
    advance(ms) {
      held = (held ?? wall()) + ms;
    },
  };
}

/** Moves every clock of the map on by one frame and waits until the browser has drawn it. */
const step = (stage, ms) =>
  stage.page.evaluate(async (time) => {
    window.gerlinesPageClock.advance(time);
    await window.gerlinesStep.frames(1, time);
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  }, ms);

/** The playback's phase and its moment in the recorded day. */
const playback = (stage) =>
  stage.page.evaluate(async () => {
    const { usePlaybackStore } = await import("/src/playback/store.ts");
    const { phase, position } = usePlaybackStore.getState().state ?? {};
    return { phase, position };
  });

async function movedOn(stage, from) {
  for (let tries = 0; tries < 12; tries += 1) {
    const { phase, position } = await playback(stage);
    if (phase === "playing" && position > from) return true;
    await stage.pause(50);
  }
  return false;
}

async function startPlayback(stage, at) {
  await stage.open({ ...PROBE, at });
  await stage.slot("playback-clock").waitFor({ timeout: 60_000 });
  await stage.page.evaluate(async () => {
    const { usePlaybackStore } = await import("/src/playback/store.ts");
    usePlaybackStore.getState().setSpeed(60);
    usePlaybackStore.getState().play();
  });
  await stage.pause(2000);
}

/** WebP quality of an animation that names none. */
const QUALITY = 70;
const END_ZOOM = 17.2;

/** One even zoom onto Köln Hbf, which tilts and turns on its last stretch. */
function zoomCamera(index, start) {
  const t = smooth(Math.min(1, Math.max(0, (index - 25) / 190)));
  const zoom = between(start.zoom, END_ZOOM, t);
  const near = (1 - 2 ** (start.zoom - zoom)) / (1 - 2 ** (start.zoom - END_ZOOM));
  const tilt = smooth(Math.max(0, (t - 0.6) / 0.4));
  return {
    center: start.center.map((value, axis) => between(value, KOELN_HBF[axis], near)),
    zoom,
    pitch: 60 * tilt,
    bearing: -40 * tilt,
  };
}

/** The tiles are in the cache by now: a short wait for them, as the map's own loading state also counts other sources. */
const tilesShown = (stage) =>
  stage.page
    .waitForFunction(() => window.gerlinesMap.areTilesLoaded(), null, { timeout: 500 })
    .catch(() => {});

export const ANIMATIONS = [
  {
    id: "timelapse-germany",
    width: 1200,
    frames: 240,
    frameMs: 50,
    prepare: (stage) => startPlayback(stage, "2026-11-13T02:30:00Z"),
    async frame(stage) {
      const { position } = await playback(stage);
      for (let tries = 0; tries < 40; tries += 1) {
        await step(stage, 1000);
        if (await movedOn(stage, position)) return;
      }
      throw new Error("the playback stands still");
    },
  },
  {
    id: "zoom-levels",
    quality: 50,
    wholeFrames: true,
    width: 960,
    frames: 250,
    frameMs: 40,
    async prepare(stage) {
      await stage.open(PROBE);
      await stage.freeCamera();
      const start = await stage.page.evaluate(() => {
        const { lng, lat } = window.gerlinesMap.getCenter();
        return { center: [lng, lat], zoom: window.gerlinesMap.getZoom() };
      });
      for (let index = 0; index <= 220; index += 10) {
        await stage.camera(zoomCamera(index, start));
        await stage.still();
      }
      await stage.camera(zoomCamera(0, start));
      await stage.still();
      return start;
    },
    async frame(stage, index, start) {
      await stage.camera(zoomCamera(index, start));
      await step(stage, 40);
      await tilesShown(stage);
    },
  },
  {
    id: "select-flight",
    quality: 60,
    wholeFrames: true,
    width: 960,
    frames: 200,
    frameMs: 40,
    motion: "no-preference",
    async prepare(stage) {
      await stage.open(PROBE);
      const trip = await pickTrain(stage, {
        fits: longWay,
      });
      const { frameKey } = await stage.api(`/api/v1/trains/${trip}`);
      return `live:${frameKey}`;
    },
    async frame(stage, index, train) {
      if (index === 15) await stage.page.evaluate((id) => window.gerlines.select(id), train);
      if (index === 80) await stage.button("Follow").click();
      await step(stage, 40);
    },
  },
  {
    id: "cars-3d",
    quality: 60,
    wholeFrames: true,
    theme: "light",
    width: 960,
    frames: 250,
    frameMs: 40,
    motion: "no-preference",
    async prepare(stage) {
      const trip = await pickTrain(stage, { fits: ({ train }) => train.title.startsWith("ICE") });
      await stage.open({ ...PROBE, train: trip });
      await stage.slot("card-actions").waitFor();
      await stage.button("Follow").click();
      await stage.pause(6000);
      await stage.tab("Around").click();
      await stage.pause(2000);
      await steer(stage, { turn: -230, wheel: 1 });
      await stage.pause(3000);
    },
    frame: (stage) => step(stage, 40),
  },
];

/**
 * Frames as PNG in, one looping WebP without metadata out. ffmpeg stores what changed since the frame before, which is
 * small while the map stands still; under a moving camera it leaves blocks of the last frame behind, so those pictures
 * go through img2webp with every frame stored whole.
 */
export async function encode({ frames, width, frameMs, quality, wholeFrames, file }) {
  const source = ["-y", "-v", "error", "-framerate", `1000/${frameMs}`];
  const input = ["-i", join(frames, "%05d.png"), "-vf", `scale=${width}:-2:flags=lanczos`];
  if (!wholeFrames) {
    const webp = ["-c:v", "libwebp_anim", "-quality", `${quality}`, "-compression_level", "4"];
    await run("ffmpeg", [...source, ...input, "-map_metadata", "-1", "-loop", "0", ...webp, file]);
    return;
  }
  const scaled = await mkdtemp(`${frames}-scaled-`);
  try {
    await run("ffmpeg", [...source, ...input, join(scaled, "%05d.png")]);
    const names = (await readdir(scaled)).sort().map((name) => join(scaled, name));
    const options = ["-loop", "0", "-kmin", "0", "-kmax", "1"];
    const frame = ["-d", `${frameMs}`, "-lossy", "-q", `${quality}`, "-m", "4"];
    await run("img2webp", [...options, ...frame, ...names, "-o", file]);
  } finally {
    await rm(scaled, { recursive: true });
  }
}

/** Takes the frames into a new folder `<out>/<id>`, which goes again when a frame cannot be taken. */
export async function film(browser, { baseUrl, out }, animation) {
  const frames = await newFolder(join(out, animation.id));
  try {
    const stage = await openStage(browser, { baseUrl, scale: 1, ...animation });
    await stage.page.addInitScript(installClock);
    try {
      const context = await animation.prepare(stage);
      for (let index = 0; index < animation.frames; index += 1) {
        await animation.frame(stage, index, context);
        const name = `${String(index).padStart(5, "0")}.png`;
        await writeFile(join(frames, name), await stage.frame());
      }
    } finally {
      await stage.close();
    }
    return { id: animation.id, errors: stage.errors };
  } catch (error) {
    await rm(frames, { recursive: true });
    throw error;
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      only: { type: "string" },
      base: { type: "string", default: "http://127.0.0.1:5950" },
      out: { type: "string", default: "raw/screenshots/docs" },
      quality: { type: "string" },
      step: { type: "string", default: "both" },
    },
  });
  if (!["both", "film", "encode"].includes(values.step))
    throw new Error("--step must be film, encode or both");
  const ids = choose(
    ANIMATIONS.map(({ id }) => id),
    values.only,
    { whole: true },
  );
  const chosen = ANIMATIONS.filter(({ id }) => ids.includes(id));
  const out = resolve(values.out);
  const baseUrl = localAddress(values.base);
  if (values.step !== "film") await needTools(["ffmpeg", "img2webp"]);
  if (values.step !== "encode") {
    const browser = await launch();
    try {
      for (const animation of chosen) {
        const report = await film(browser, { baseUrl, out }, animation);
        if (report.errors.length > 0) process.exitCode = 1;
        process.stdout.write(`${JSON.stringify(report)}\n`);
      }
    } finally {
      await browser.close();
    }
  }
  if (values.step !== "film") {
    for (const animation of chosen) {
      const [frames, file] = [join(out, animation.id), join(out, `${animation.id}.webp`)];
      const quality = Number(values.quality ?? animation.quality ?? QUALITY);
      await encode({ ...animation, frames, quality, file });
      if (values.step === "both") await rm(frames, { recursive: true });
    }
  }
}

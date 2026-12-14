// Turns the taken pictures into the WebP files of docs/images. See docs/screenshots.md.
import { execFile } from "node:child_process";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { choose, needTools } from "../pictures/options.mjs";
import { ANIMATIONS } from "./animations.mjs";
import { MODELS } from "./models.mjs";
import { PHONE_SHOTS, SHOTS } from "./shots.mjs";
import { launch } from "./stage.mjs";

const run = promisify(execFile);
const ids = (entries) => entries.map(({ id }) => id);

/** Width of each still picture in docs/images, in pixels. */
export const STILLS = new Map([
  ...ids(SHOTS).map((id) => [id, 2160]),
  ...ids(MODELS).map((id) => [id, 1200]),
  ["model-lineup", 2400],
  ["phones", 2400],
]);

/** Every file of docs/images. */
export const FILES = [...STILLS.keys(), ...ids(ANIMATIONS)].map((id) => `${id}.webp`);

/** The phone pictures next to each other on a transparent ground. */
async function phones(from) {
  const images = await Promise.all(
    ids(PHONE_SHOTS).map(async (id) => {
      const png = await readFile(join(from, `${id}.png`), "base64");
      return `<img src="data:image/png;base64,${png}">`;
    }),
  );
  const browser = await launch();
  try {
    const page = await browser.newPage({
      viewport: { width: images.length * 420 + 10, height: 884 },
      deviceScaleFactor: 2,
    });
    await page.setContent(
      `<style>body{margin:20px;display:flex;gap:30px}
      img{width:390px;height:844px;border-radius:40px;box-shadow:0 0 0 2px #7d7f86}</style>${images.join("")}`,
    );
    await page.screenshot({ path: join(from, "phones.png"), omitBackground: true });
  } finally {
    await browser.close();
  }
}

const toWebp = (from, to, width) =>
  run("ffmpeg", [
    ...["-y", "-v", "error", "-i", from, "-vf", `scale='min(${width},iw)':-2:flags=lanczos`],
    ...["-map_metadata", "-1", "-c:v", "libwebp", "-quality", "86", "-compression_level", "6", to],
  ]);

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      only: { type: "string" },
      from: { type: "string", default: "raw/screenshots/docs" },
      to: { type: "string", default: "docs/images" },
    },
  });
  const wanted = choose([...STILLS.keys(), ...ids(ANIMATIONS)], values.only);
  const fits = (id) => wanted.includes(id);
  await needTools(["ffmpeg"]);
  const from = resolve(values.from);
  const to = resolve(values.to);
  await mkdir(to, { recursive: true });
  if (fits("phones")) await phones(from);
  for (const [id, width] of STILLS) {
    if (fits(id)) await toWebp(join(from, `${id}.png`), join(to, `${id}.webp`), width);
  }
  for (const id of ids(ANIMATIONS).filter(fits))
    await copyFile(join(from, `${id}.webp`), join(to, `${id}.webp`));
}

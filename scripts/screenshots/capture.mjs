// Takes the pictures of docs/images from the local world. See docs/screenshots.md.
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { choose, localAddress } from "../pictures/options.mjs";
import { PHONE_SHOTS, SHOTS } from "./shots.mjs";
import { launch, openStage } from "./stage.mjs";

const { values } = parseArgs({
  options: {
    only: { type: "string" },
    base: { type: "string", default: "http://127.0.0.1:5950" },
    out: { type: "string", default: "raw/screenshots/docs" },
    scale: { type: "string", default: "2" },
  },
});
const baseUrl = localAddress(values.base);

const shots = [...SHOTS, ...PHONE_SHOTS];
const ids = choose(
  shots.map(({ id }) => id),
  values.only,
);
const chosen = shots.filter(({ id }) => ids.includes(id));
const out = resolve(values.out);
await mkdir(out, { recursive: true });

async function take(browser, shot) {
  const stage = await openStage(browser, {
    baseUrl,
    scale: Number(values.scale),
    ...shot,
  });
  const report = { id: shot.id };
  try {
    await shot.play(stage);
    await stage.settle(shot);
    await writeFile(join(out, `${shot.id}.png`), await stage.picture());
    report.time = await stage.time();
  } catch (error) {
    report.failure = String(error);
  }
  report.errors = stage.errors;
  await stage.close();
  return report;
}

const browser = await launch();
let failed = false;
try {
  for (const shot of chosen) {
    const report = await take(browser, shot);
    failed ||= report.failure !== undefined || report.errors.length > 0;
    process.stdout.write(`${JSON.stringify(report)}\n`);
  }
} finally {
  await browser.close();
}
process.exitCode = failed ? 1 : 0;

import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ForbiddenText } from "../pictures/guard.mjs";

/** A picture of the page as it failed, only when an inspection before it and one after it find nothing. */
async function pictureOfFailure(stage, file) {
  try {
    await stage.inspect();
    const picture = await stage.page.screenshot();
    await stage.inspect();
    await writeFile(file, picture);
  } catch {}
}

/**
 * Films one take into `<base>.webm` and returns what happened in it. Nothing of a take that fails is kept but a picture
 * of the page, and not even that when the cause of rule 1 stopped it.
 */
export async function filmTake(clip, { base, sheets, stage }) {
  const master = `${base}.webm`;
  const failure = join(sheets, `${clip.id}-failed.png`);
  for (const old of [`${base}.json`, failure]) await rm(old, { force: true });
  try {
    const found = await clip.prepare(stage);
    stage.errors.length = 0;
    const trace = await stage.film(master, () => clip.play(stage, found));
    const clock = await stage.clock();
    const { errors, events, waitingSeen } = stage;
    return { trace, events, errors, waitingSeen: [...waitingSeen], clock };
  } catch (error) {
    await rm(master, { force: true });
    if (!(error instanceof ForbiddenText)) await pictureOfFailure(stage, failure);
    throw error;
  }
}

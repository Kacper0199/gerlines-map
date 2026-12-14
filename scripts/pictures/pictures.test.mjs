import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { film } from "../screenshots/animations.mjs";
import { newFolder } from "./folders.mjs";
import { causeWords, ForbiddenText, isClean, refused } from "./guard.mjs";
import { choose, localAddress, needTools } from "./options.mjs";

const MESSAGES = new URL("../../packages/i18n/messages/", import.meta.url);
const scratch = () => mkdtemp(join(tmpdir(), "gerlines-pictures-"));

test("the guard knows the cause in every language of the interface", async () => {
  const files = (await readdir(MESSAGES)).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 9);
  assert.equal(causeWords().length, files.length);
  for (const file of files) {
    const messages = JSON.parse(await readFile(new URL(file, MESSAGES), "utf8"));
    assert.ok(refused(`ICE 1 ${messages.cause_external_emergency} +5`), file);
    assert.ok(!refused(`ICE 1 ${messages.cause_external_tree} +5`), file);
  }
});

test("only the cause makes a page unclean, a page that cannot be read is an error", async () => {
  assert.equal(await isClean({ inspect: async () => {} }), true);
  const found = async () => {
    throw new ForbiddenText();
  };
  assert.equal(await isClean({ inspect: found }), false);
  const unread = async () => {
    throw new Error("the page is gone");
  };
  await assert.rejects(isClean({ inspect: unread }), /gone/);
});

test("a list names what it says and nothing more", () => {
  const ids = ["01-zoom", "02-train", "03-follow"];
  assert.deepEqual(choose(ids, undefined), ids);
  assert.deepEqual(choose(ids, "02,"), ["02-train"]);
  assert.deepEqual(choose(ids, " 03, 01 "), ["01-zoom", "03-follow"]);
  assert.throws(() => choose(ids, "02,9"), /9/);
  assert.throws(() => choose(ids, ","), /nothing/);
  assert.throws(() => choose(ids, ""), /nothing/);
  assert.throws(() => choose(ids, "02", { whole: true }), /02/);
});

test("only a server of this machine is opened", () => {
  for (const base of ["http://127.0.0.1:5950", "http://localhost:80"])
    assert.equal(localAddress(base), base);
  for (const base of [
    "https://127.0.0.1:5950",
    "http://127.0.0.1",
    "http://127.0.0.1:5950.example.org",
    "http://127.0.0.1:5950@example.org",
    "http://example.org:5950",
    "http://localhost:5950/path",
  ])
    assert.throws(() => localAddress(base), /this machine/, base);
});

test("a missing tool is named", async () => {
  const folder = await scratch();
  await writeFile(join(folder, "ffmpeg"), "");
  await chmod(join(folder, "ffmpeg"), 0o755);
  await needTools(["ffmpeg"], `/nowhere:${folder}`);
  await assert.rejects(needTools(["ffmpeg", "ffprobe"], folder), /ffprobe/);
});

test("a folder that is there already is refused and left as it is", async () => {
  const path = join(await scratch(), "zoom");
  await mkdir(path);
  await writeFile(join(path, "letter.txt"), "mine");
  await assert.rejects(newFolder(path), /already/);
  assert.equal(await readFile(join(path, "letter.txt"), "utf8"), "mine");
});

/** A browser whose page shows one text after another, one for each time it is read. */
function browserShowing(texts) {
  let reads = 0;
  const page = {
    on() {},
    addInitScript: async () => {},
    waitForTimeout: async () => {},
    locator: () => ({ textContent: async () => texts[Math.min(reads++, texts.length - 1)] }),
  };
  const context = {
    newPage: async () => page,
    newCDPSession: async () => ({
      send: async () => ({ data: Buffer.from("png").toString("base64") }),
    }),
    close: async () => {},
  };
  return { newContext: async () => context };
}

const animation = { id: "zoom", frames: 3, prepare: async () => {}, frame: async () => {} };
const baseUrl = "http://127.0.0.1:1";

test("an animation leaves its frames in a folder of its own", async () => {
  const out = await scratch();
  await film(browserShowing(["Köln Hbf"]), { baseUrl, out }, animation);
  assert.deepEqual(await readdir(join(out, "zoom")), ["00000.png", "00001.png", "00002.png"]);
  await assert.rejects(film(browserShowing(["Köln Hbf"]), { baseUrl, out }, animation), /already/);
  assert.equal((await readdir(join(out, "zoom"))).length, 3);
});

test("a cause that comes up while a frame is taken leaves no frame behind", async () => {
  const out = await scratch();
  const [cause] = causeWords();
  const late = browserShowing(["Köln Hbf", "Köln Hbf", "Köln Hbf", `Köln Hbf ${cause}`]);
  await assert.rejects(film(late, { baseUrl, out }, animation), ForbiddenText);
  assert.deepEqual(await readdir(out), []);
});

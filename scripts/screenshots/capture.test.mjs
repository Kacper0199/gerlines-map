import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { FILES } from "./publish.mjs";
import { pickTrain } from "./shots.mjs";

const ROOT = new URL("../../", import.meta.url);
const IMAGES = new URL("docs/images/", ROOT);
const MEGABYTE = 1024 * 1024;

const read = (name) => readFileSync(new URL(name, IMAGES));

/** The chunk names of a WebP file, in order. */
function chunksOf(file) {
  assert.equal(file.toString("latin1", 0, 4), "RIFF");
  assert.equal(file.toString("latin1", 8, 12), "WEBP");
  const names = [];
  for (let at = 12; at + 8 <= file.length; ) {
    names.push(file.toString("latin1", at, at + 4));
    const size = file.readUInt32LE(at + 4);
    at += 8 + size + (size % 2);
  }
  return names;
}

describe("docs/images", () => {
  it("holds exactly the pictures the scripts make", () => {
    assert.equal(new Set(FILES).size, FILES.length);
    assert.deepEqual(readdirSync(IMAGES).sort(), [...FILES].sort());
  });

  it("keeps no metadata in any picture", () => {
    for (const name of FILES) {
      const extra = chunksOf(read(name)).filter((chunk) =>
        ["EXIF", "XMP ", "ICCP"].includes(chunk),
      );
      assert.deepEqual(extra, [], name);
    }
  });

  it("stays small enough for a README", () => {
    const sizes = FILES.map((name) => read(name).length);
    assert.ok(Math.max(...sizes) <= 8 * MEGABYTE);
    assert.ok(sizes.reduce((sum, size) => sum + size, 0) <= 45 * MEGABYTE);
  });

  it("is described and licensed file by file", () => {
    const guide = readFileSync(new URL("docs/screenshots.md", ROOT), "utf8");
    const licences = readFileSync(new URL("REUSE.toml", ROOT), "utf8");
    for (const name of FILES) {
      assert.ok(guide.includes(`\`${name}\``), `${name} is missing in docs/screenshots.md`);
      assert.ok(licences.includes(`"docs/images/${name}"`), `${name} is missing in REUSE.toml`);
    }
  });
});

describe("pickTrain", () => {
  const at = "2026-11-13T16:00:00Z";
  const train = (title, minutes, more = {}) => ({
    train: { title, tripInstanceId: `trip-${title}`, foreign: false },
    delaySeconds: 0,
    next: { arrival: new Date(Date.parse(at) + minutes * 60_000).toISOString() },
    ...more,
  });
  const stageWith = (...trains) => ({ running: async () => trains, api: async () => ({ at }) });

  it("takes the wanted train before any other", async () => {
    const stage = stageWith(train("ICE 1", 20), train("ICE 2", 20));
    assert.equal(await pickTrain(stage, { wanted: ["ICE 9", "ICE 2"] }), "trip-ICE 2");
  });

  it("leaves out trains about to stop and trains without realtime", async () => {
    const stage = stageWith(
      train("ICE 1", 2),
      train("ICE 2", 20, { delaySeconds: null }),
      train("ICE 3", 20),
    );
    assert.equal(await pickTrain(stage, {}), "trip-ICE 3");
  });

  it("says so when no train fits", async () => {
    await assert.rejects(pickTrain(stageWith(train("ICE 1", 2)), {}), /no running train fits/);
  });
});

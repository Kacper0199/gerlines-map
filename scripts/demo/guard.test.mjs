import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { causeWords, ForbiddenText } from "../pictures/guard.mjs";
import { cleanStation } from "./clips/app.mjs";
import { openStage, VIEWS } from "./stage.mjs";
import { filmTake } from "./take.mjs";

const run = promisify(execFile);
const RECORD = fileURLToPath(new URL("./record.mjs", import.meta.url));
const CAUSES = causeWords();
const STATION = "Invented Hbf";
const soon = () => new Promise((resolve) => setTimeout(resolve, 1));

/** A page of the phone layout without a browser. `read` gives the text it shows, or throws when it cannot be read. */
async function stageShowing(read) {
  const locator = new Proxy(
    { waitFor: soon, isVisible: async () => false, boundingBox: async () => null },
    { get: (target, name) => target[name] ?? (() => locator) },
  );
  const page = {
    on() {},
    mouse: { move: soon },
    goto: soon,
    url: () => "http://127.0.0.1:1/",
    waitForTimeout: soon,
    waitForFunction: soon,
    locator: () => locator,
    request: {
      get: async () => ({
        ok: () => true,
        status: () => 200,
        json: async () => ({ results: [{ kind: "station", name: STATION, id: "1" }] }),
      }),
    },
    screenshot: async () => Buffer.from("png"),
    screencast: { start: async ({ path }) => writeFile(path, "film"), stop: async () => {} },
    evaluate: async (work) => {
      if (work.name !== "readPage") return [];
      return { text: await read(), waits: [] };
    },
  };
  const context = {
    addInitScript: async () => {},
    newPage: async () => page,
    close: async () => {},
  };
  return openStage(
    { newContext: async () => context },
    { view: VIEWS.phone, baseUrl: "http://127.0.0.1:1", forbidden: CAUSES },
  );
}

async function takeOf(stage, clip) {
  const folder = await mkdtemp(join(tmpdir(), "gerlines-demo-"));
  await writeFile(join(folder, "take.json"), "an earlier take");
  const taken = await filmTake(
    { id: "04-board", prepare: async () => {}, play: async () => {}, ...clip },
    { base: join(folder, "take"), sheets: folder, stage },
  ).then(
    () => null,
    (error) => error,
  );
  return { error: taken, files: (await readdir(folder)).sort() };
}

test("a good take keeps its film", async () => {
  const { error, files } = await takeOf(await stageShowing(() => STATION), {});
  assert.equal(error, null);
  assert.deepEqual(files, ["take.webm"]);
});

test("the cause in any language stops a take and leaves nothing of it", async () => {
  assert.equal(CAUSES.length, 9);
  for (const cause of CAUSES) {
    const stage = await stageShowing(() => `${STATION} 15:10 ${cause}`);
    const { error, files } = await takeOf(stage, {});
    assert.ok(error instanceof ForbiddenText, cause);
    assert.deepEqual(files, [], cause);
  }
});

test("a cause that comes up at the very end is still found", async () => {
  let text = STATION;
  const stage = await stageShowing(() => text);
  const play = async () => {
    await soon();
    text = `${STATION} ${CAUSES[0]}`;
  };
  const { error, files } = await takeOf(stage, { play });
  assert.ok(error instanceof ForbiddenText);
  assert.deepEqual(files, []);
});

test("a page that cannot be read fails the take", async () => {
  const stage = await stageShowing(() => {
    throw new Error("the page is gone");
  });
  const { error, files } = await takeOf(stage, {});
  assert.match(String(error), /gone/);
  assert.deepEqual(files, []);
});

test("a failure leaves a picture, unless the page shows the cause or cannot be read", async () => {
  const prepare = async () => {
    throw new Error("no button");
  };
  const pictured = async (read) => (await takeOf(await stageShowing(read), { prepare })).files;
  assert.deepEqual(await pictured(() => STATION), ["04-board-failed.png"]);
  assert.deepEqual(await pictured(() => `${STATION} ${CAUSES[3]}`), []);
  assert.deepEqual(
    await pictured(() => {
      throw new Error("the page is gone");
    }),
    [],
  );
});

test("when every board holds the cause, no station is named and no picture is kept", async () => {
  const stage = await stageShowing(() => `${STATION} ${CAUSES[1]}`);
  const { error, files } = await takeOf(stage, {
    prepare: (on) => cleanStation(on, [STATION]),
  });
  assert.ok(error instanceof ForbiddenText);
  assert.ok(!String(error).includes(STATION));
  assert.deepEqual(files, []);
});

test("a board that cannot be read is not taken for a clean one", async () => {
  const stage = await stageShowing(() => {
    throw new Error("the page is gone");
  });
  await assert.rejects(cleanStation(stage, [STATION]), /gone/);
});

test("a wrong option or a missing tool is said before anything is filmed", async () => {
  const out = join(await mkdtemp(join(tmpdir(), "gerlines-demo-")), "clips");
  const said = (args, env = process.env) =>
    run(process.execPath, [RECORD, "--out", out, ...args], { env }).then(
      () => "",
      ({ stderr }) => stderr,
    );
  assert.match(await said(["--clips", "02,99"]), /99/);
  assert.match(await said(["--clips", ","]), /nothing/);
  assert.match(await said(["--lang", "fr"]), /--lang/);
  assert.match(await said(["--base", "http://example.org:80"]), /this machine/);
  assert.match(await said(["--clips", "02"], { PATH: tmpdir() }), /ffmpeg/);
  assert.deepEqual(await readdir(join(out, "..")), []);
});

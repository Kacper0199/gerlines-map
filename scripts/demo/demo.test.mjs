import assert from "node:assert/strict";
import { test } from "node:test";
import { fastestStep, stalls, strayCuts, stutters } from "./check.mjs";
import { CLIPS } from "./clips/index.mjs";
import { encodeArguments, FINAL, fullRate, MAX_BYTES } from "./encode.mjs";
import { handScript } from "./hand.mjs";
import { glideTime, planGlide, pointOnGlide, randomFrom } from "./path.mjs";

const FROM = { x: 100, y: 120 };
const TO = { x: 900, y: 480 };

test("a glide starts and ends where it should and leaves the straight line between", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const plan = planGlide(FROM, TO, randomFrom(seed));
    assert.deepEqual(pointOnGlide(plan, 0), FROM);
    assert.deepEqual(pointOnGlide(plan, 1), TO);
    const { x, y } = pointOnGlide(plan, 0.5);
    const length = Math.hypot(TO.x - FROM.x, TO.y - FROM.y);
    const off = Math.abs((TO.x - FROM.x) * (FROM.y - y) - (FROM.x - x) * (TO.y - FROM.y)) / length;
    assert.ok(off > 8 && off < 40, `seed ${seed} bends ${off}`);
  }
});

test("no step of a glide is faster than a hand", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const plan = planGlide(FROM, TO, randomFrom(seed));
    const trace = [];
    for (let at = 0; at <= plan.ms; at += 1000 / 60) {
      const { x, y } = pointOnGlide(plan, at / plan.ms);
      trace.push([at, x, y]);
    }
    assert.ok(fastestStep(trace) < 48, `seed ${seed}`);
  }
});

test("the same seed moves the same way, and moves differ from each other", () => {
  const times = (seed) => {
    const random = randomFrom(seed);
    return [1, 2, 3, 4].map(() => glideTime(400, random));
  };
  assert.deepEqual(times(7), times(7));
  assert.equal(new Set(times(7)).size, 4);
});

test("a jump in the trace is seen, a rest between two moves is not", () => {
  assert.ok(
    fastestStep([
      [0, 0, 0],
      [16, 200, 0],
    ]) > 100,
  );
  assert.equal(
    fastestStep([
      [0, 0, 0],
      [900, 600, 0],
    ]),
    0,
  );
});

test("pictures that stand still count only in the middle of a movement", () => {
  const peaks = Array.from({ length: 180 }, () => 40);
  peaks.fill(0, 60, 66);
  assert.deepEqual(stalls(peaks, [{ kind: "move", at: 0.5, ms: 1200 }]), [
    { at: 0.98, kind: "move" },
  ]);
  const late = Array.from({ length: 180 }, (_, frame) => (frame < 50 ? 0 : 40));
  assert.deepEqual(stalls(late, [{ kind: "move", at: 0.5, ms: 1200 }]), []);
  assert.deepEqual(stalls(peaks, [{ kind: "click", at: 1 }]), []);
});

test("a map that repeats its pictures in a turn is seen, a smooth one is not", () => {
  const events = [{ kind: "drag", at: 0, ms: 4000 }];
  const smooth = Array.from({ length: 240 }, (_, frame) => 8 + (frame % 5));
  assert.deepEqual(stutters(smooth, events), []);
  const frozen = smooth.with(100, 0).fill(0, 100, 110);
  assert.equal(stutters(frozen, events)[0].longest, 10);
  const jerky = smooth.map((change, frame) => (frame % 2 ? change : 0));
  assert.equal(stutters(jerky, events).length, 1);
});

test("a cut needs a click or typing just before it", () => {
  const events = [
    { kind: "click", at: 2 },
    { kind: "type", at: 8, ms: 700 },
  ];
  assert.deepEqual(strayCuts([2.1, 3, 6, 9.5], events), [6]);
});

test("two passes are told a rate that stays under the limit", () => {
  for (const seconds of [10, 24, 36]) {
    const bytes = (fullRate(seconds) * seconds) / 8;
    assert.ok(bytes < MAX_BYTES && bytes > MAX_BYTES * 0.95);
  }
});

test("a finished clip has no sound and no metadata, and plays before it is loaded", () => {
  const args = encodeArguments({
    ...{ from: "a.webm", to: "a.mp4", start: 0.2, seconds: 12 },
    size: FINAL.desktop,
  }).join(" ");
  for (const part of ["-an", "-map_metadata -1", "+faststart", "fps=60", "format=yuv420p"])
    assert.ok(args.includes(part), part);
});

test("the sizes are even, and every clip has its own number, view and theme", () => {
  for (const { width, height } of Object.values(FINAL)) assert.equal((width * height) % 4, 0);
  assert.equal(new Set(CLIPS.map(({ id }) => id.slice(0, 2))).size, CLIPS.length);
  assert.equal(new Set(CLIPS.map(({ seed }) => seed)).size, CLIPS.length);
  for (const clip of CLIPS) {
    assert.ok(clip.view in FINAL, clip.id);
    assert.ok(["dark", "light"].includes(clip.theme), clip.id);
  }
});

test("the script for the page stands alone", () => {
  assert.doesNotThrow(() => new Function(handScript({ touch: false, start: FROM })));
});

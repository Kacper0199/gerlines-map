import { facts, ffmpeg, MAX_BYTES } from "./encode.mjs";

const FRAME_MS = 1000 / 60;
const JUMP_PX = 48;
const STILL = 6;
const STALL_FRAMES = 4;
/** A move shorter than this goes less than a pixel a picture at its ends, so a picture may well repeat. */
const SHORT_PX = 80;
const CUT = 0.16;
const AROUND_CLICK = [-0.03, 0.03, 0.12, 0.3];

/** The fastest step of the drawn pointer in CSS pixels a frame: a jump shows as a step no hand makes. */
export function fastestStep(trace) {
  let fastest = 0;
  for (const [index, [at, x, y]] of trace.entries()) {
    const before = trace[index - 1];
    if (!before || at - before[0] > 250 || at <= before[0]) continue;
    const frames = Math.max(1, (at - before[0]) / FRAME_MS);
    fastest = Math.max(fastest, Math.hypot(x - before[1], y - before[2]) / frames);
  }
  return fastest;
}

const MOVING = new Set(["move", "wheel", "drag", "scroll", "swipe"]);

/**
 * Pictures that stand still in the middle of a movement, where every one should differ from the last. `peaks` holds the
 * largest change of any pixel from one picture to the next. A busy page may start a movement a little late, so a still
 * run counts only between two pictures that moved.
 */
export function stalls(peaks, events, fps = 60) {
  const found = [];
  for (const { kind, at, ms, far = SHORT_PX } of events) {
    if (!MOVING.has(kind) || !ms || far < SHORT_PX) continue;
    const from = Math.max(0, Math.round(at * fps));
    const moved = peaks.slice(from, Math.round((at + (ms / 1000) * 0.85) * fps));
    let last = -1;
    for (const [frame, peak] of moved.entries()) {
      if (peak < STILL) continue;
      if (last >= 0 && frame - last > STALL_FRAMES)
        found.push({ at: Number(((from + last) / fps).toFixed(2)), kind });
      last = frame;
    }
  }
  return found;
}

const MAP_MOVES = new Set(["drag", "wheel"]);
const REPEATED_SHARE = 0.2;
const REPEATED_RUN = 6;

/**
 * Turns and zooms in which the map itself stutters. The pointer still moves then, so `changes` holds the average change
 * of the map alone from one picture to the next: a picture that changes far less than most of them repeats the last.
 */
export function stutters(changes, events, fps = 60) {
  const found = [];
  for (const { kind, at, ms } of events.filter((event) => MAP_MOVES.has(event.kind))) {
    const middle = changes.slice(
      Math.round((at + (ms / 1000) * 0.25) * fps),
      Math.round((at + (ms / 1000) * 0.75) * fps),
    );
    const usual = middle.toSorted((a, b) => a - b)[Math.floor(middle.length * 0.75)] ?? 0;
    let run = 0;
    let longest = 0;
    let repeated = 0;
    for (const change of middle) {
      run = change < usual * 0.12 ? run + 1 : 0;
      repeated += run > 0 ? 1 : 0;
      longest = Math.max(longest, run);
    }
    if (repeated > middle.length * REPEATED_SHARE || longest > REPEATED_RUN)
      found.push({ at, kind, repeated, of: middle.length, longest });
  }
  return found;
}

const CAUSES = new Set(["click", "type", "scroll", "swipe", "wheel", "drag", "pull"]);

/** Sudden changes of the whole picture that nothing the hand does explains. */
export function strayCuts(cuts, events, after = 1.2) {
  const causes = events.filter(({ kind }) => CAUSES.has(kind));
  return cuts.filter(
    (cut) => !causes.some(({ at, ms = 0 }) => cut >= at - 0.05 && cut <= at + ms / 1000 + after),
  );
}

const numbers = (text, pattern) => [...text.matchAll(pattern)].map((match) => Number(match[1]));

async function pictureChanges(file) {
  const text = await ffmpeg([
    ...["-i", file, "-vf"],
    "scale=960:-2,tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YMAX",
    ...["-f", "null", "-"],
  ]);
  return numbers(text, /signalstats\.YMAX=([\d.]+)/g);
}

/** The middle of the picture right of the panel, or on the phone between the search and the sheet: map and no more. */
export async function mapChanges(file, { width, height }) {
  const box =
    width > height
      ? { w: width * 0.6, h: height * 0.7, x: width * 0.32, y: height * 0.12 }
      : { w: width * 0.7, h: height * 0.2, x: width * 0.04, y: height * 0.14 };
  const [w, h, x, y] = Object.values(box).map((value) => Math.round(value / 2) * 2);
  const text = await ffmpeg([
    ...["-i", file, "-vf"],
    `crop=${w}:${h}:${x}:${y},scale=480:-2,tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG`,
    ...["-f", "null", "-"],
  ]);
  return numbers(text, /signalstats\.YAVG=([\d.]+)/g);
}

async function sceneCuts(file) {
  const text = await ffmpeg([
    ...["-i", file, "-vf", `scale=640:-2,select='gt(scene,${CUT})',showinfo`],
    ...["-f", "null", "-"],
  ]);
  return numbers(text, /pts_time:([\d.]+)/g);
}

/** One row a click: just before, just after, at the full halo and when it is gone. */
async function clickSheet({ file, events, size, scale, to }) {
  const clicks = events.filter(({ kind }) => kind === "click");
  if (clicks.length === 0) return;
  const side = Math.round(260 * scale);
  const inputs = [];
  const crops = [];
  for (const { at, x, y } of clicks) {
    const left = Math.round(Math.min(Math.max(0, x * scale - side / 2), size.width - side));
    const top = Math.round(Math.min(Math.max(0, y * scale - side / 2), size.height - side));
    for (const shift of AROUND_CLICK) {
      crops.push(
        `[${inputs.length}]crop=${side}:${side}:${left}:${top},scale=300:300[c${inputs.length}]`,
      );
      inputs.push(Math.max(0, at + shift));
    }
  }
  const layout = inputs.map((_, i) => `${(i % 4) * 304}_${Math.floor(i / 4) * 304}`).join("|");
  await ffmpeg([
    ...["-v", "error"],
    ...inputs.flatMap((at) => ["-ss", at.toFixed(3), "-i", file]),
    "-filter_complex",
    `${crops.join(";")};${inputs.map((_, i) => `[c${i}]`).join("")}xstack=inputs=${inputs.length}:layout=${layout}:fill=white[out]`,
    ...["-map", "[out]", "-frames:v", "1", "-update", "1", "-q:v", "3", to],
  ]);
}

async function contactSheet({ file, seconds, size, to }) {
  const tall = size.height > size.width;
  const columns = tall ? 8 : 4;
  const count = 16;
  await ffmpeg([
    ...["-v", "error", "-i", file, "-vf"],
    `fps=${((count - 0.5) / seconds).toFixed(5)}:round=near,scale=${tall ? 240 : 480}:-2,tile=${columns}x${count / columns}:padding=4:color=white`,
    ...["-frames:v", "1", "-update", "1", "-q:v", "3", to],
  ]);
}

/** Reads the finished file and says what is wrong with it; the sheets are for a person to look at. */
export async function checkClip({ file, events, trace, view, size, seconds, prefix }) {
  const { streams, format } = await facts(file);
  const [video] = streams;
  const peaks = await pictureChanges(file);
  const cuts = await sceneCuts(file);
  const scale = size.width / view.width;
  await clickSheet({ file, events, size, scale, to: `${prefix}-clicks.jpg` });
  await contactSheet({ file, seconds, size, to: `${prefix}-sheet.jpg` });
  const fastest = fastestStep(trace);
  const stood = stalls(peaks, events);
  const stray = strayCuts(cuts, events);
  const jerky = stutters(await mapChanges(file, size), events);
  const tags = Object.keys(format.tags ?? {}).filter(
    (tag) => !["major_brand", "minor_version", "compatible_brands"].includes(tag),
  );
  const faults = [
    streams.length !== 1 && "more than one stream",
    (video.width !== size.width || video.height !== size.height) && "wrong size",
    video.avg_frame_rate !== "60/1" && `${video.avg_frame_rate} pictures a second`,
    video.pix_fmt !== "yuv420p" && video.pix_fmt,
    Number(format.size) > MAX_BYTES && "too large",
    tags.length > 0 && `metadata ${tags.join(", ")}`,
    fastest > JUMP_PX && `the pointer jumps ${fastest.toFixed(0)} px in one picture`,
    stood.length > 0 && `the picture stands still ${stood.map((s) => `at ${s.at} (${s.kind})`)}`,
    jerky.length > 0 &&
      `the map stutters ${jerky.map((j) => `at ${j.at.toFixed(1)} (${j.kind}, ${j.repeated} of ${j.of}, ${j.longest} in a row)`)}`,
    stray.length > 0 && `cuts without a click at ${stray.join(", ")}`,
  ].filter(Boolean);
  return {
    seconds: Number(Number(format.duration).toFixed(1)),
    megabytes: Number((Number(format.size) / 1024 / 1024).toFixed(1)),
    fastest: Number(fastest.toFixed(1)),
    cuts,
    faults,
  };
}

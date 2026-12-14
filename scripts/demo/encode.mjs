import { execFile } from "node:child_process";
import { rm, stat } from "node:fs/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);
const FPS = 60;
export const MAX_BYTES = 9.5 * 1024 * 1024;
const BEST_QUALITY = 17;
/** The units of a stream that hold notes; x264 writes its name and every setting into one. */
const H264_SEI = 6;

/** The size of the finished clips. H.264 with 4:2:0 colour needs even numbers. */
export const FINAL = {
  desktop: { width: 1920, height: 1200 },
  phone: { width: 780, height: 1688 },
};

export async function ffmpeg(args) {
  const { stderr } = await execute("ffmpeg", ["-hide_banner", "-nostdin", "-y", ...args], {
    maxBuffer: 1 << 28,
  });
  return stderr;
}

export async function facts(file) {
  const { stdout } = await execute("ffprobe", [
    ...["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,pix_fmt"],
    ...["-show_entries", "stream=avg_frame_rate:format=duration,size:format_tags"],
    ...["-of", "json", file],
  ]);
  return JSON.parse(stdout);
}

/** The arguments of one encoding: silent, starts playing before it is loaded, and without any metadata. */
export function encodeArguments({ from, to, start, seconds, size, rate, pass, log }) {
  const spend = rate
    ? ["-b:v", String(rate), "-pass", String(pass), "-passlogfile", log]
    : ["-crf", String(BEST_QUALITY)];
  return [
    ...["-v", "error", "-ss", start.toFixed(3), "-i", from, "-t", seconds.toFixed(3)],
    "-vf",
    `scale=${size.width}:${size.height}:flags=lanczos,fps=${FPS},format=yuv420p`,
    ...["-an", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1"],
    ...["-c:v", "libx264", "-preset", rate ? "slow" : "medium", "-profile:v", "high", ...spend],
    ...["-bsf:v", `filter_units=remove_types=${H264_SEI}`],
    ...["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"],
    ...["-fflags", "+bitexact", "-flags:v", "+bitexact", "-movflags", "+faststart", to],
  ];
}

/** The bits a second that fill the limit, with a little room for the container. */
export const fullRate = (seconds) => Math.floor((MAX_BYTES * 8 * 0.97) / seconds);

const TRIES = 3;

async function twoPasses(job, rate) {
  const log = `${job.to}.pass`;
  for (const pass of [1, 2]) await ffmpeg(encodeArguments({ ...job, rate, pass, log }));
  for (const end of ["-0.log", "-0.log.mbtree"]) await rm(`${log}${end}`, { force: true });
  return (await stat(job.to)).size;
}

/** At the best quality when that fits; else two passes that spend the whole limit where the picture needs it. */
export async function encode(job) {
  await ffmpeg(encodeArguments(job));
  const { size } = await stat(job.to);
  if (size <= MAX_BYTES) return { bytes: size, rate: "best" };
  let rate = fullRate(job.seconds);
  for (let left = TRIES; left > 0; left--) {
    const bytes = await twoPasses(job, rate);
    if (bytes <= MAX_BYTES) return { bytes, rate };
    rate = Math.floor((rate * MAX_BYTES * 0.97) / bytes);
  }
  throw new Error(`${job.to} stays over ${MAX_BYTES} bytes`);
}

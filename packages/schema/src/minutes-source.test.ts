import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const HOME = "packages/schema/src/minutes.ts";

/**
 * The code of a source file without comments and without the text of string literals (a class such as `bg-x/60` is
 * text), with the expressions inside template literals kept and all white space folded to one space, so a division
 * split over lines reads as one.
 */
const LITERALS =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|\$\{[^`]*?\}|[^`\\])*`/g;
const TEMPLATE_PART = /\$\{([^}]*)\}/g;

export function codeOf(text: string): string {
  return text
    .replace(LITERALS, (literal) => {
      if (literal.startsWith("//") || literal.startsWith("/*")) return " ";
      if (!literal.startsWith("`")) return '""';
      return ` ${[...literal.matchAll(TEMPLATE_PART)].map(([, part]) => part).join(" ")} `;
    })
    .replace(/\s+/g, " ");
}

/** Divisions that turn seconds or milliseconds into minutes, or a delay into anything. */
export const CONVERSIONS: readonly RegExp[] = [
  /\/ ?60(?:_?000)?(?:\.0+)?(?![\w.])/g,
  /\/ ?6 ?,? ?\) ?\/ ?10(?![\w.])/g,
  /\/ ?(?:MS_PER_|SECONDS_PER_|S_PER_)?MINUTE(?:_MS|_S|_SECONDS)?\b/g,
  /\b[\w$]*[dD]elay[\w$]*?(?:S|Seconds|Ms|_s|_ms)\b ?\/(?![/*])/g,
];

type Kind =
  | "duration"
  | "clock"
  | "statistic"
  | "bin edge"
  | "delay, exact"
  | "delay, same rule"
  | "unit";

/** A known conversion that is not a train's delay in whole minutes: the file, the end of its folded code up to the divisor, how often. */
type Allowed = readonly [file: string, code: string, count: number, kind: Kind, why: string];

const SPAN =
  "a span of time, not a delay: rounded to the nearest minute as a traveller reads a duration";
const CLOCK = "an instant bucketed to its clock minute, not a delay";
const AGGREGATE =
  "a mean, quantile or gain in fractional minutes, never a train's whole-minute delay";
const EDGES =
  "a bin edge of STATS_DELAY_BINS or STATS_GAIN_BINS, a multiple of 60 s, so every rule gives the same minute";
const CHECKER = "a checker that reads an answer back in any unit it uses";

const ALLOWED: readonly Allowed[] = [
  [
    "apps/api/src/boards/openboards.ts",
    "(2 * LIVE_WITHIN_MS) / 60_000",
    1,
    "unit",
    "a fetch window constant",
  ],
  ["apps/api/src/boards/openboards.ts", "/ MINUTE_MS", 2, "clock", CLOCK],
  ["apps/api/src/boards/pickers.ts", "/ MINUTE_MS", 4, "clock", CLOCK],
  [
    "apps/api/src/boards/service.ts",
    "(to - query.at) / MINUTE_MS",
    1,
    "duration",
    "the minutes a board window spans",
  ],
  ["apps/api/src/boards/service.ts", "Math.floor(at / MINUTE_MS", 1, "clock", CLOCK],
  [
    "apps/api/src/journeys/service.ts",
    "DepartureS / MINUTE_S",
    2,
    "clock",
    "a planned departure's clock minute",
  ],
  [
    "apps/api/src/limits.ts",
    "RELIABILITY_CACHE_MS / 60_000",
    1,
    "unit",
    "a cache lifetime constant",
  ],
  [
    "apps/api/src/limits.ts",
    "RELIABILITY_HTTP_CACHE_S / 60",
    1,
    "unit",
    "a cache lifetime constant",
  ],
  ["apps/api/src/lines/runs-service.ts", "Math.floor(atMs / MINUTE_MS", 1, "clock", CLOCK],
  [
    "apps/api/src/lines/service.ts",
    "as number) / 60",
    1,
    "duration",
    "the median headway of a line",
  ],
  ["apps/api/src/map-data/service.ts", "at.getTime() / 60_000", 1, "clock", CLOCK],
  ["apps/api/src/map-data/works.ts", "instant.getTime() / MINUTE", 1, "clock", CLOCK],
  [
    "apps/api/src/search/golden-corpus.ts",
    "- departure) / MINUTE_MS",
    1,
    "duration",
    "a trip's planned duration",
  ],
  [
    "apps/api/src/search/golden-corpus.ts",
    "(departure - dayStart) / MINUTE_MS",
    1,
    "clock",
    "minutes of the day",
  ],
  [
    "apps/api/src/weather/mosmix-points.ts",
    "Number(minutes) / 60",
    1,
    "unit",
    "arc minutes of a coordinate",
  ],
  [
    "apps/web/src/board/HourRibbon.tsx",
    "((ms - fromMs) / MINUTE_MS",
    1,
    "clock",
    "a minute's place on the hour ribbon",
  ],
  [
    "apps/web/src/board/model.ts",
    "- fromMs) / MINUTE_MS",
    1,
    "clock",
    "a row's minute on the hour ribbon",
  ],
  ["apps/web/src/cars/livery.ts", "Math.floor(unixSeconds / 60", 1, "clock", CLOCK],
  [
    "apps/web/src/live/train-products.ts",
    "Math.floor(atMs / MINUTE_MS",
    1,
    "clock",
    "the minute of the products read, a clock instant",
  ],
  [
    "apps/web/src/journeys/JourneyDetail.tsx",
    "Math.round(-bufferS / 60",
    1,
    "duration",
    `the transfer buffer a change misses by, ${SPAN}`,
  ],
  [
    "apps/web/src/journeys/JourneyDetail.tsx",
    "Math.round(bufferS / 60",
    1,
    "duration",
    `the transfer buffer, ${SPAN}`,
  ],
  [
    "apps/web/src/journeys/LegBar.tsx",
    "Math.round(leg.durationS / 60",
    1,
    "duration",
    "a leg's width weight in the bar",
  ],
  [
    "apps/web/src/journeys/journey-view.ts",
    "Math.round(seconds / 60",
    1,
    "duration",
    `a journey or leg duration, ${SPAN}`,
  ],
  [
    "apps/web/src/journeys/journey-view.ts",
    "Math.floor(total / 60",
    1,
    "duration",
    "whole hours of a duration in minutes",
  ],
  ["apps/web/src/journeys/parts.tsx", "Math.round(seconds / 60", 1, "duration", `a walk, ${SPAN}`],
  [
    "apps/web/src/journeys/transfer-chance.ts",
    "arrive.scheduledArrival)) / 60_000",
    1,
    "duration",
    "the planned transfer time",
  ],
  ["apps/web/src/journeys/use-journey-renewal.ts", "status.dataTimeMs / 60_000", 1, "clock", CLOCK],
  ["apps/web/src/lines/Skyline.tsx", "set.ceiling / 60", 1, "statistic", AGGREGATE],
  ["apps/web/src/lines/bands.ts", "gainClass(mean / 60", 1, "statistic", AGGREGATE],
  ["apps/web/src/lines/format.ts", "set.ceiling / 60", 1, "statistic", AGGREGATE],
  ["apps/web/src/lines/lines-client.ts", "Math.floor(atMs / 60_000", 1, "clock", CLOCK],
  [
    "apps/web/src/minutes.ts",
    "(targetMs - nowMs) / MINUTE_MS",
    1,
    "duration",
    "minutes left until a time",
  ],
  ["apps/web/src/motion/frame-schedule.ts", "1000 / 60", 1, "unit", "a frame period at 60 Hz"],
  [
    "apps/web/src/playback/ribbon/DayRibbon.tsx",
    "state.status.dataTimeMs / 60_000",
    1,
    "clock",
    CLOCK,
  ],
  ["apps/web/src/playback/ribbon/DayRibbon.tsx", "Math.floor(shown.at / 60", 1, "clock", CLOCK],
  ["apps/web/src/profile/format.ts", "format(seconds / 60", 1, "statistic", AGGREGATE],
  ["apps/web/src/profile/model.ts", "all.meanGainS) / 60", 1, "statistic", AGGREGATE],
  ["apps/web/src/profile/scale.ts", "gainSeconds / 60", 1, "statistic", AGGREGATE],
  ["apps/web/src/profile/strip.ts", "value.trainS / 60", 2, "statistic", AGGREGATE],
  [
    "apps/web/src/reach/reach-model.ts",
    "Math.ceil(minutes / 60",
    1,
    "duration",
    "a travel time to its hour band",
  ],
  ["apps/web/src/search/search-client.ts", "Math.floor(ms / MINUTE_MS", 1, "clock", CLOCK],
  [
    "apps/web/src/stats/model.ts",
    "Math.round(seconds / 6) / 10",
    1,
    "statistic",
    `${AGGREGATE}; tenths of a minute`,
  ],
  [
    "apps/web/src/stats/model.ts",
    "Math.floor(size / 60",
    1,
    "statistic",
    `${AGGREGATE}; whole minutes over an hour`,
  ],
  [
    "apps/web/src/stats/model.ts",
    "Math.floor(whole / 60",
    1,
    "statistic",
    `${AGGREGATE}; its hours`,
  ],
  [
    "apps/web/src/status/model.ts",
    "Math.round(seconds / 60",
    1,
    "duration",
    "a source's stale threshold",
  ],
  ["packages/assistant-evals/src/check.ts", "compare(exact / 60", 2, "unit", CHECKER],
  ["packages/assistant-evals/src/check.ts", "Math.abs(fact.value) / 60", 1, "unit", CHECKER],
  [
    "packages/assistant-evals/src/derive.ts",
    "reference.value as string)) / 60000",
    1,
    "duration",
    "the span between two times",
  ],
  [
    "packages/assistant-evals/src/mentions.ts",
    "Math.floor(minutes / 60",
    1,
    "clock",
    "minutes of the day to hh:mm",
  ],
  [
    "packages/assistant-grounding/src/derivations.ts",
    "Math.trunc(seconds / 60",
    1,
    "delay, same rule",
    "wholeMinutesTruncated truncates toward zero as D-092 says; the package has no dependency on the schema",
  ],
  [
    "packages/assistant-grounding/src/render.ts",
    "Math.trunc(whole / 60",
    1,
    "duration",
    "whole hours of a duration in minutes",
  ],
  [
    "packages/assistant-grounding/src/resolve.ts",
    "as string) / 60000",
    2,
    "duration",
    "the span between two times",
  ],
  ["packages/assistant-tools/src/format.ts", "roundTenth(seconds / 60", 1, "statistic", AGGREGATE],
  [
    "packages/assistant-tools/src/tools/journeys.ts",
    "Math.round(seconds / 60",
    1,
    "duration",
    `a leg, a journey or a walk, ${SPAN}`,
  ],
  [
    "packages/assistant-tools/src/tools/journeys.ts",
    "visit.minimumStayS / 60",
    1,
    "duration",
    "the stay a traveller asked for",
  ],
  [
    "packages/assistant-tools/src/tools/journeys.ts",
    "visit.stayS / 60",
    1,
    "duration",
    "the stay a journey gives",
  ],
  ["packages/assistant-tools/src/tools/stats-shared.ts", "bin.fromS / 60", 1, "bin edge", EDGES],
  ["packages/assistant-tools/src/tools/stats-shared.ts", "bin.toS / 60", 1, "bin edge", EDGES],
  [
    "services/ingest/src/db-apis/berlin-time.ts",
    "* 1000) / 60_000",
    1,
    "clock",
    "a time zone offset in minutes",
  ],
  [
    "services/ingest/src/db-apis/iris.ts",
    "Date.parse(fromIso)) / 60_000",
    1,
    "delay, exact",
    "IRIS writes both times in whole minutes, so the difference is a whole number and every rule gives it",
  ],
  [
    "services/ingest/src/db-apis/report.ts",
    "firstStart) / MINUTE",
    1,
    "unit",
    "a span in minutes for a rate",
  ],
  [
    "services/ingest/src/db-apis/report.ts",
    "1 / 60",
    1,
    "unit",
    "a floor of one second in minutes for a rate",
  ],
  ["services/ingest/src/gaps.ts", "(t - offsetMs) / 60_000", 1, "clock", CLOCK],
  ["services/ingest/src/realtime/matcher.ts", "Math.round(instant / 60_000", 1, "clock", CLOCK],
  [
    "services/ingest/src/realtime/matcher.ts",
    "serviceInstant(day, seconds) / 60_000",
    1,
    "clock",
    CLOCK,
  ],
  [
    "services/ingest/src/realtime/matcher.ts",
    "Math.round(stop.instant / 60_000",
    1,
    "clock",
    CLOCK,
  ],
  ["services/ingest/src/signals/board/command.ts", "Date.now() / MINUTE", 1, "clock", CLOCK],
  [
    "services/live/src/playback/window.ts",
    "limits.settleSeconds / 60",
    1,
    "duration",
    "a settle time in an error message",
  ],
];

interface Found {
  readonly file: string;
  readonly code: string;
}

function sources(): string[] {
  return ["apps", "packages", "services"].flatMap((area) =>
    readdirSync(`${ROOT}${area}`, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(`${ROOT}${area}/${entry.name}/src`))
      .flatMap((entry) => {
        const src = `${area}/${entry.name}/src`;
        return readdirSync(`${ROOT}${src}`, { recursive: true, encoding: "utf8" }).map(
          (file) => `${src}/${file}`,
        );
      })
      .filter((file) => /\.tsx?$/.test(file))
      .filter((file) => !/\.(test|spec)\.tsx?$/.test(file))
      .filter((file) => !/\/(paraglide|fixtures|node_modules)\//.test(file)),
  );
}

export function conversionsIn(file: string, text: string): Found[] {
  const code = codeOf(text);
  const bySlash = new Map<number, Found>();
  for (const pattern of CONVERSIONS) {
    for (const match of code.matchAll(pattern)) {
      const slash = match.index + match[0].indexOf("/");
      if (!bySlash.has(slash)) {
        const end = match.index + match[0].length;
        bySlash.set(slash, { file, code: code.slice(Math.max(0, slash - 60), end) });
      }
    }
  }
  return [...bySlash.values()];
}

function entryOf(hit: Found): Allowed | undefined {
  return ALLOWED.find(([file, code]) => file === hit.file && hit.code.endsWith(code));
}

describe("every conversion of seconds to minutes outside the shared module is a known non-delay", () => {
  const found = sources().flatMap((file) =>
    conversionsIn(file, readFileSync(`${ROOT}${file}`, "utf8")),
  );

  it("finds the conversions it guards, the shared module's own among them", () => {
    expect(found.filter((hit) => hit.file === HOME)).toHaveLength(2);
    expect(found.length).toBeGreaterThan(ALLOWED.length);
  });

  it("refuses a new delay conversion: use wholeDelayMinutes from @gerlines/schema/minutes", () => {
    const unknown = found
      .filter((hit) => hit.file !== HOME && entryOf(hit) === undefined)
      .map((hit) => `${hit.file}: ${hit.code}`);
    expect(unknown).toEqual([]);
  });

  it("holds every listed conversion to its exact count, so a second one beside it is refused too", () => {
    const counts = ALLOWED.map(([file, code, count]) => [
      `${file}: ${code}`,
      count,
      found.filter((hit) => entryOf(hit) === ALLOWED.find(([f, c]) => f === file && c === code))
        .length,
    ]);
    expect(counts.filter(([, count, seen]) => count !== seen)).toEqual([]);
  });
});

describe("the scan", () => {
  const hits = (text: string) => conversionsIn("x.ts", text).length;

  it("catches every way of writing a division by a minute", () => {
    expect(hits("const m = Math.round(delaySeconds / 60);")).toBe(1);
    expect(hits("const m = Math.round(s/60);")).toBe(1);
    expect(hits("const m = s / 60.0;")).toBe(1);
    expect(hits("const m = Math.floor(ms / 60_000);")).toBe(1);
    expect(hits("const m = ms / 60000;")).toBe(1);
    expect(hits("const m = Math.round(s / 6) / 10;")).toBe(1);
    expect(hits("const m =\n  Math.round(\n    s / 6,\n  ) / 10;")).toBe(1);
    expect(hits("const m = ms / MINUTE_MS;")).toBe(1);
    expect(hits("const m = s / MINUTE_S;")).toBe(1);
    expect(hits("const m = ms / MINUTE;")).toBe(1);
    expect(hits("const m = Math.round(\n  stop.delaySeconds\n  /\n  60,\n);")).toBe(1);
    expect(hits(`const m = \`\${Math.round(s / 60)} min\`;`)).toBe(1);
  });

  it("catches a delay in seconds or milliseconds divided by anything", () => {
    expect(hits("const m = stop.delayS / perMinute;")).toBe(1);
    expect(hits("const m = arrivalDelayMs / unit;")).toBe(1);
  });

  it("leaves classes, text, comments and other divisions alone", () => {
    expect(hits('const c = "bg-x/60 border-hairline-strong/60";')).toBe(0);
    expect(hits(`const c = \`bg-x/60 \${tone}\`;`)).toBe(0);
    expect(hits("// seconds / 60 is a minute\nconst a = 1;")).toBe(0);
    expect(hits("/* seconds / 60 */ const a = 1;")).toBe(0);
    expect(hits("const share = delayedCount / total;")).toBe(0);
    expect(hits('fetch("/api/delay/x");')).toBe(0);
    expect(hits("const half = total / 600;")).toBe(0);
    expect(hits("const r = used / IRIS_PLAN_LIMIT_PER_MINUTE;")).toBe(0);
  });
});

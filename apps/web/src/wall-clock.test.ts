import {
  type AstNode,
  type ClockRead,
  clockReadsOf,
  importsOf,
  type Parse,
  sourceFiles,
  unlistedReads,
} from "@gerlines/config/wall-clock-reads";
import { describe, expect, it } from "vitest";
import { parseAst } from "vitest/node";

const parseWithLang = parseAst as unknown as (code: string, options: { lang: string }) => AstNode;
const parse: Parse = (file, code) => ({
  program: parseWithLang(code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" }),
});

const SRC = new URL(".", import.meta.url).pathname;
const PACKAGES = new URL("../../../packages/", import.meta.url).pathname;
const PACKAGE_NAMES = [
  "assistant-contract",
  "assistant-evals",
  "assistant-grounding",
  "assistant-tools",
  "config",
  "db",
  "geo",
  "i18n",
  "live-frame",
  "schema",
  "ui",
];

interface Listed extends ClockRead {
  readonly why: string;
}

const AGE = "when an answer arrived, on the same clock as the ticker its age is measured against";
const FIRST =
  "only before the map has an instant: the bounds and defaults of a picker, never a read or a shown date";

/**
 * The device's clock is not the world's: a replay or a playback shows another day. Every read of it in the app and its
 * packages, found on the parsed tree, is listed with why the device's clock is right there. A time that is shown, sent
 * to the API or decides what is shown takes the instant the map shows instead (`useShownTime`, `useWorldMinute`,
 * `useBoardClock`).
 */
const LISTED: readonly Listed[] = [
  {
    file: "web/assistant/chat/conversations.ts",
    within: "useConversations > keep > next > updatedAt",
    read: "Date.now",
    why: "orders saved conversations, never shown",
  },
  { file: "web/hooks/use-frame-trip.ts", within: "fresh", read: "Date.now", why: "cache lifetime" },
  {
    file: "web/hooks/use-frame-trip.ts",
    within: "seedTripOfKey > at",
    read: "Date.now",
    why: "cache lifetime",
  },
  {
    file: "web/hooks/use-now.ts",
    within: "useNow",
    read: "Date.now",
    why: "the ticker of answer ages",
  },
  {
    file: "web/hooks/use-now.ts",
    within: "useNow > timer",
    read: "Date.now",
    why: "the ticker of answer ages",
  },
  {
    file: "web/hooks/use-train-detail.ts",
    within: "useTrainDetail > load > step",
    read: "Date.now",
    why: AGE,
  },
  {
    file: "web/inview/InViewHost.tsx",
    within: "InViewHost > announcer > now",
    read: "Date.now",
    why: "the gap between two spoken summaries",
  },
  {
    file: "web/journeys/PlannerForm.tsx",
    within: "TimeRow > mapLocal",
    read: "Date.now",
    why: FIRST,
  },
  {
    file: "web/live/live-trains.ts",
    within: "LiveTrains > buildCars",
    read: "Date.now",
    why: "a default for tests: the runtime passes the map's plan time",
  },
  {
    file: "web/live/live.worker.ts",
    within: "wall",
    read: "performance.timeOrigin",
    why: "the engine's wall time, which the replay offset turns into the map's plan time (a test build's stepping hook may pin it)",
  },
  {
    file: "web/live/shape-store.ts",
    within: "ShapeStore > constructor",
    read: "Date.now",
    why: "retry and absence windows",
  },
  {
    file: "web/motion/worker-client.ts",
    within: "createMotionClient",
    read: "performance.timeOrigin",
    why: "turns frame time stamps into Unix time for the engine",
  },
  {
    file: "web/profile/use-profile-range.ts",
    within: "useProfileRange > today",
    read: "Date.now",
    why: FIRST,
  },
  {
    file: "web/profile/use-profile.ts",
    within: "remember > at",
    read: "Date.now",
    why: "cache lifetime",
  },
  {
    file: "web/profile/use-profile.ts",
    within: "remembered",
    read: "Date.now",
    why: "cache lifetime",
  },
  {
    file: "web/search/search-client.ts",
    within: "fetchSearch > retryAfterMs",
    read: "Date.now",
    why: "turns a Retry-After date into a wait",
  },
  {
    file: "web/search/use-retry-wait.ts",
    within: "useRetryWait",
    read: "Date.now",
    why: "the wait before a retry",
  },
  {
    file: "web/search/use-retry-wait.ts",
    within: "useRetryWait > timer",
    read: "Date.now",
    why: "the wait before a retry",
  },
  {
    file: "web/search/use-search.ts",
    within: "useSearch > timer > retryAt",
    read: "Date.now",
    why: "the end of a Retry-After wait",
  },
  { file: "web/stats/shown-day.ts", within: "shownDayNow", read: "Date.now", why: FIRST },
  { file: "web/stats/shown-day.ts", within: "useShownDay", read: "Date.now", why: FIRST },
  {
    file: "web/stats/use-cooldown.ts",
    within: "useCooldown > end",
    read: "Date.now",
    why: "a cooldown",
  },
  {
    file: "web/stats/use-cooldown.ts",
    within: "useCooldown > timer > rest",
    read: "Date.now",
    why: "a cooldown",
  },
  { file: "web/status/use-data-status.ts", within: "useDataStatus", read: "Date.now", why: AGE },
  {
    file: "packages/assistant-tools/api-client.ts",
    within: "ApiClient > constructor",
    read: "Date.now",
    why: "when a tool read was fetched, in the answer's provenance; the instant asked for goes in its `at`",
  },
  {
    file: "packages/db/runner.ts",
    within: "acquireLock > deadline",
    read: "Date.now",
    why: "the deadline of a migration lock",
  },
  {
    file: "packages/db/runner.ts",
    within: "acquireLock",
    read: "Date.now",
    why: "the deadline of a migration lock",
  },
];

/** Who may read the device's ticker, and for what. */
const USE_NOW_IMPORTERS: Record<string, string> = {
  "components/train/card/LiveTrainCard.tsx":
    "the age of the card's answer; the train's place takes the map's instant",
  "status/StatusPanel.tsx": "the age of the data status answer",
};

function allReads(): ClockRead[] {
  const web = sourceFiles(SRC).map((file) => ({ ...file, name: `web/${file.name}` }));
  const packages = PACKAGE_NAMES.flatMap((name) =>
    sourceFiles(`${PACKAGES}${name}/src`).map((file) => ({
      ...file,
      name: `packages/${name}/${file.name}`,
    })),
  );
  return [...web, ...packages].flatMap((file) => clockReadsOf(file.name, file.code, parse));
}

const FORMS: readonly (readonly [string, readonly string[]])[] = [
  ["const a = Date.now();", ["Date.now"]],
  ["export const clock = { now: Date.now };", ["Date.now"]],
  ["const t = new Date().getTime();", ["new Date()"]],
  ["const s = Date();", ["Date()"]],
  ["const s = globalThis.Date();", ["Date()"]],
  ["const t = new window.Date();", ["new Date()"]],
  ["const { now } = Date;", ["Date as a value"]],
  ["const D = Date; D.now();", ["Date as a value"]],
  ["const t = Date\n  .now();", ["Date.now"]],
  ["const t = Reflect.construct(Date, []);", ["Date as a value"]],
  ["const s = Intl.DateTimeFormat().format();", ["format() of the present"]],
  ["const o = performance.timeOrigin;", ["performance.timeOrigin"]],
  ["const i = Temporal.Now.instant();", ["Temporal.Now"]],
  ["const t = Date.parse(at); const d = new Date(at); const u = Date.UTC(2026, 0, 1);", []],
  ["const ok = value instanceof Date; let d: Date | null = null;", []],
  ["// Date.now()\nconst text = 'Date.now()';\n/* new Date() */", []],
  ["const t = performance.now();", []],
];

describe("reads of the device's clock", () => {
  it("are found on the parsed tree in every form, and nothing else is", () => {
    expect(
      FORMS.map(([code]) => clockReadsOf("form.ts", code, parse).map((read) => read.read)),
    ).toEqual(FORMS.map(([, reads]) => reads));
  });

  it("happen only where listed, each with its reason", () => {
    expect(unlistedReads(allReads(), LISTED)).toEqual({ unlisted: [], gone: [] });
    for (const read of LISTED) expect(read.why.length, read.file).toBeGreaterThan(8);
  });

  it("reach the device's ticker only through the listed importers", () => {
    const importers = sourceFiles(SRC)
      .filter((file) =>
        importsOf(file.name, file.code, parse).some((source) => /\/use-now(\.ts)?$/.test(source)),
      )
      .map((file) => file.name)
      .sort();
    expect(importers).toEqual(Object.keys(USE_NOW_IMPORTERS).sort());
  });
});

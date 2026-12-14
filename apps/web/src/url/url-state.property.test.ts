import { REACH_MAX_MINUTES } from "@gerlines/schema/constants";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  PLANNER_CATEGORIES,
  PLANNER_PARAMS,
  PLANNER_PRESETS,
  type PlannerUrl,
  parsePlannerUrl,
  readablePlannerSearch,
  TRANSFER_BUFFERS,
  VIA_STAY_MAX,
  writePlannerUrl,
} from "../journeys/planner-url.ts";
import { JOURNEY_ORDERS } from "../journeys/reliable-order.ts";
import { LAND_CODES } from "../map/style/map-styles.ts";
import { AT_PARAM, atOf, writeAt } from "../playback/playback-url.ts";
import { REACH_STEP_MINUTES } from "../reach/steps.ts";
import type { PeriodChoice } from "../stats/periods.ts";
import {
  type AddressArea,
  parseStatsAddress,
  STATS_PARAMS,
  type StatsAddress,
  writeStatsAddress,
} from "../stats/stats-address.ts";
import { STATS_VIEWS } from "../stats/store.ts";
import {
  formatCamera,
  parseUrlView,
  readableSearch,
  URL_PARAMS,
  type UrlView,
  writeUrlView,
} from "./url-state.ts";

const RUNS = { seed: 20_261_211, numRuns: 200 } as const;
const DAY_MS = 86_400_000;
const FROM = Date.UTC(2024, 0, 1);
const UNTIL = Date.UTC(2030, 11, 31);

const uuid = fc.uuid().map((id) => id.toLowerCase());
const day = fc
  .integer({ min: FROM, max: UNTIL })
  .map((ms) => new Date(ms).toISOString().slice(0, 10));

const camera = fc.record({
  zoom: fc.integer({ min: 350, max: 1700 }).map((value) => value / 100),
  lat: fc.integer({ min: -8_500_000, max: 8_500_000 }).map((value) => value / 100_000),
  lon: fc.integer({ min: -18_000_000, max: 18_000_000 }).map((value) => value / 100_000),
});

const view: fc.Arbitrary<UrlView> = fc
  .record({
    pick: fc.constantFrom("train", "station", "none"),
    id: uuid,
    reach: fc.option(
      fc
        .integer({ min: 1, max: REACH_MAX_MINUTES / REACH_STEP_MINUTES })
        .map((step) => step * REACH_STEP_MINUTES),
      { nil: undefined },
    ),
    land: fc.option(fc.constantFrom(...LAND_CODES), { nil: null }),
    camera: fc.option(camera, { nil: null }),
  })
  .map(({ pick, id, reach, land, camera }) => ({
    train: pick === "train" ? id : null,
    station: pick === "station" ? id : null,
    land,
    camera,
    ...(pick === "station" && reach !== undefined ? { reach } : {}),
  }));

const LINE_CHARS = [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzÄÖÜäöüß+ -"];
const TRAIN_CHARS = [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"];
const textOf = (chars: readonly string[], maxLength: number) =>
  fc.array(fc.constantFrom(...chars), { minLength: 1, maxLength }).map((list) => list.join(""));

const area: fc.Arbitrary<AddressArea | null> = fc.oneof(
  fc.constant(null),
  uuid.map((id) => ({ kind: "station", id }) as const),
  textOf(LINE_CHARS, 16)
    .filter((name) => name.trim() === name)
    .map((name) => ({ kind: "line", name }) as const),
  textOf(TRAIN_CHARS, 12).map((number) => ({ kind: "train", number }) as const),
);

const period: fc.Arbitrary<PeriodChoice> = fc.oneof(
  fc.constant({ kind: "today" } as const),
  fc.constantFrom(7, 30).map((count) => ({ kind: "days", count }) as PeriodChoice),
  fc
    .record({ year: fc.integer({ min: 2024, max: 2030 }), month: fc.integer({ min: 1, max: 12 }) })
    .map(({ year, month }) => ({ kind: "month", year, month }) as const),
  fc.tuple(day, fc.integer({ min: 0, max: 365 })).map(
    ([from, length]) =>
      ({
        kind: "custom",
        from,
        to: new Date(Date.parse(from) + length * DAY_MS).toISOString().slice(0, 10),
      }) as const,
  ),
);

/** Outlook and Track record are of all of Germany: their address names no area. */
const stats: fc.Arbitrary<StatsAddress> = fc
  .record({ view: fc.constantFrom(...STATS_VIEWS), period, area })
  .map((shown) => (shown.view === "history" ? shown : { ...shown, area: null }));

const OPERATOR_CHARS = [..."abcdefghijklmnopqrstuvwxyzÄäöüßé0123456789 .&-"];
const operatorTerm = fc
  .tuple(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyzÄöü0123456789"), textOf(OPERATOR_CHARS, 39))
  .map(([first, rest]) => `${first}${rest}`)
  .filter((term) => term.trim().length >= 2);
const operator = fc
  .array(operatorTerm, { minLength: 1, maxLength: 5 })
  .map((terms) => terms.join(","))
  .filter((text) => text.trim() === text);

const localTime = fc
  .tuple(day, fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }))
  .map(
    ([date, hour, minute]) =>
      `${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  );

const categories = fc
  .subarray([...PLANNER_CATEGORIES], { minLength: 1, maxLength: PLANNER_CATEGORIES.length - 1 })
  .map((list) => PLANNER_CATEGORIES.filter((category) => list.includes(category)));

const planner: fc.Arbitrary<PlannerUrl> = fc
  .record({
    open: fc.boolean(),
    from: fc.option(uuid, { nil: null }),
    to: fc.option(uuid, { nil: null }),
    time: fc.option(localTime, { nil: null }),
    arriveBy: fc.boolean(),
    categories: fc.option(categories, { nil: null }),
    operator: fc.option(operator, { nil: null }),
    via: fc.option(uuid, { nil: null }),
    viaStay: fc.integer({ min: 0, max: VIA_STAY_MAX }),
    preset: fc.constantFrom(...PLANNER_PRESETS),
    transferBuffer: fc.constantFrom(...TRANSFER_BUFFERS),
    order: fc.constantFrom(...JOURNEY_ORDERS),
    selected: fc.option(fc.stringMatching(/^[0-9a-f]{16}$/), { nil: null }),
  })
  .map((value) => ({
    ...value,
    viaStay: value.via === null ? 0 : value.viaStay,
    selected: value.from === null || value.to === null ? null : value.selected,
  }));

const moment = fc.option(fc.integer({ min: FROM / 1000, max: UNTIL / 1000 }), { nil: null });

const NAMES = [
  ...Object.values(URL_PARAMS),
  ...Object.values(STATS_PARAMS),
  ...Object.values(PLANNER_PARAMS),
  AT_PARAM,
  "panel",
  "lang",
  "theme",
  "replay",
];
const piece = fc.oneof(
  fc.string({ maxLength: 12 }),
  fc.string({ unit: "binary", maxLength: 12 }),
  fc.constantFrom(
    "%",
    "%zz",
    "%E0%A4%A",
    "%2C",
    "+",
    ",",
    "=",
    "&",
    "?",
    "#",
    " ",
    "-0",
    "1e3",
    "NaN",
    "\u0000",
  ),
  uuid,
  uuid.map((id) => id.toUpperCase()),
  fc.integer({ min: -400, max: 400 }).map(String),
);
const NEAR_VALUES = [
  "1",
  "0",
  "DE-BE",
  "de-by",
  "DE-XX",
  "7d",
  "30d",
  "2025-03",
  "2023-12",
  "2025-13",
  "2025-01-01,2025-01-31",
  "2025-01-31,2025-01-01",
  "history",
  "record",
  "S 1",
  "ICE 1",
  "RE1",
  "reg",
  "hsr,reg",
  "hsr,bus",
  "metronom",
  "a",
  "60",
  "721",
  "5",
  "10",
  "reliable",
  "regional",
  "0123456789abcdef",
  "2026-03-29T02:30",
  "2026-02-30T10:00",
  "2026-11-13T17:00:00Z",
  "2026-11-13T25:00:00Z",
  "12.00,52.50000,13.40000",
  "3.4,52,13",
  "17,85,180",
  "15",
  "359",
  "1000",
];
const nearValue = fc.oneof(fc.constantFrom(...NEAR_VALUES), uuid, piece);
const nearAddress = fc
  .array(fc.tuple(fc.constantFrom(...NAMES), nearValue), { minLength: 1, maxLength: 12 })
  .map(
    (pairs) => `?${pairs.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&")}`,
  );

const garbage = fc.oneof(
  nearAddress,
  nearAddress,
  fc.string({ maxLength: 60 }),
  fc.string({ unit: "binary", maxLength: 60 }),
  fc
    .array(
      fc.tuple(fc.oneof(fc.constantFrom(...NAMES), piece), fc.array(piece, { maxLength: 3 })),
      {
        maxLength: 10,
      },
    )
    .chain((pairs) =>
      fc
        .boolean()
        .map(
          (question) =>
            `${question ? "?" : ""}${pairs.map(([name, parts]) => `${name}=${parts.join("")}`).join("&")}`,
        ),
    ),
);

function writeAll(
  shown: { view: UrlView; stats: StatsAddress; planner: PlannerUrl; at: number | null },
  order: readonly number[],
): string {
  const writers = [
    (search: string) => writeUrlView(search, shown.view),
    (search: string) => writeStatsAddress(search, shown.stats),
    (search: string) => writePlannerUrl(search, shown.planner),
    (search: string) => writeAt(search, shown.at),
  ];
  return order.reduce((search, index) => (writers[index] as (s: string) => string)(search), "");
}

const LAND_SET: ReadonlySet<string> = new Set(LAND_CODES);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function expectValidView(read: UrlView): void {
  if (read.train !== null) expect(read.train).toMatch(UUID);
  if (read.station !== null) expect(read.station).toMatch(UUID);
  expect(read.train !== null && read.station !== null).toBe(false);
  if (read.land !== null) expect(LAND_SET.has(read.land)).toBe(true);
  if (read.camera !== null) {
    expect(read.camera.zoom).toBeGreaterThanOrEqual(3.5);
    expect(read.camera.zoom).toBeLessThanOrEqual(17);
    expect(Math.abs(read.camera.lat)).toBeLessThanOrEqual(85);
    expect(Math.abs(read.camera.lon)).toBeLessThanOrEqual(180);
  }
  if (read.reach !== undefined) {
    expect(read.station).not.toBeNull();
    expect(read.reach % REACH_STEP_MINUTES).toBe(0);
    expect(read.reach).toBeGreaterThanOrEqual(REACH_STEP_MINUTES);
    expect(read.reach).toBeLessThanOrEqual(REACH_MAX_MINUTES);
  }
}

const withoutUnread = ({ unreadStation: _, ...rest }: UrlView): UrlView => rest;

describe("address round trips", () => {
  it("reads back every valid view, statistics and planner, whatever order they were written in", () => {
    fc.assert(
      fc.property(
        view,
        stats,
        planner,
        moment,
        fc.shuffledSubarray([0, 1, 2, 3], { minLength: 4, maxLength: 4 }),
        (shownView, shownStats, shownPlanner, at, order) => {
          const search = writeAll(
            { view: shownView, stats: shownStats, planner: shownPlanner, at },
            order,
          );
          expect(parseUrlView(search)).toEqual(shownView);
          expect(parseStatsAddress(search)).toEqual(shownStats);
          expect(parsePlannerUrl(search)).toEqual(shownPlanner);
          expect(atOf(search)).toBe(at);
          expect(readableSearch(search)).toBe(search);
          expect(readablePlannerSearch(search)).toBe(search);
        },
      ),
      RUNS,
    );
  });

  it("writes each part without touching the others", () => {
    fc.assert(
      fc.property(view, view, stats, planner, (first, second, shownStats, shownPlanner) => {
        const base = writePlannerUrl(writeStatsAddress("", shownStats), shownPlanner);
        const search = writeUrlView(writeUrlView(base, first), second);
        expect(parseUrlView(search)).toEqual(second);
        expect(parseStatsAddress(search)).toEqual(shownStats);
        expect(parsePlannerUrl(search)).toEqual(shownPlanner);
        expect(parseStatsAddress(writeStatsAddress(search, null))).toEqual({
          view: "history",
          period: { kind: "today" },
          area: null,
        });
        expect(parseUrlView(writeStatsAddress(search, null))).toEqual(second);
      }),
      RUNS,
    );
  });
});

describe("garbage in the address", () => {
  it("never throws and always reads as a valid view", () => {
    fc.assert(
      fc.property(garbage, (search) => {
        const read = parseUrlView(search);
        expectValidView(read);
        const again = parseUrlView(writeUrlView("", read));
        const rounded =
          read.camera === null
            ? null
            : (() => {
                const [zoom, lat, lon] = formatCamera(read.camera).split(",").map(Number) as [
                  number,
                  number,
                  number,
                ];
                return { zoom, lat, lon };
              })();
        expect(again).toEqual({ ...withoutUnread(read), camera: rounded });
        expect(parseUrlView(writeUrlView("", again))).toEqual(again);
      }),
      RUNS,
    );
  });

  it("reads the same view after the unreadable parameters are dropped", () => {
    fc.assert(
      fc.property(garbage, (search) => {
        const readable = readableSearch(search);
        expect(parseUrlView(readable)).toEqual(withoutUnread(parseUrlView(search)));
        expect(atOf(readable)).toBe(atOf(search));
        expect(readableSearch(readable)).toBe(readable);
      }),
      RUNS,
    );
  });

  it("never throws in the statistics address and writes back what it read", () => {
    fc.assert(
      fc.property(garbage, (search) => {
        const read = parseStatsAddress(search);
        expect(STATS_VIEWS).toContain(read.view);
        expect(parseStatsAddress(writeStatsAddress("", read))).toEqual(read);
        expect(parseStatsAddress(writeStatsAddress(search, read))).toEqual(read);
      }),
      RUNS,
    );
  });

  it("never throws in the planner address, writes back what it read and drops only what it cannot read", () => {
    fc.assert(
      fc.property(garbage, (search) => {
        const read = parsePlannerUrl(search);
        expect(parsePlannerUrl(writePlannerUrl("", read))).toEqual(read);
        expect(parsePlannerUrl(writePlannerUrl(search, read))).toEqual(read);
        const readable = readablePlannerSearch(search);
        expect(parsePlannerUrl(readable)).toEqual(read);
        expect(readablePlannerSearch(readable)).toBe(readable);
      }),
      RUNS,
    );
  });
});

describe("a planner parameter named twice", () => {
  it("is read by its first value, before and after the unreadable ones are dropped", () => {
    const id = "00000000-0000-1000-8000-000000000000";
    const search = `?jvia=1&jvia=${id}&train=1`;
    expect(parsePlannerUrl(search).via).toBeNull();
    expect(readablePlannerSearch(search)).toBe("?train=1");
    expect(readablePlannerSearch(`?jvia=${id}&jvia=1`)).toBe(`?jvia=${id}`);
  });
});

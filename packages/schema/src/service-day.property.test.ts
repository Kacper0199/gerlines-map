import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  addDays,
  gtfsDateToIso,
  gtfsTimeToSeconds,
  localDate,
  serviceDayReference,
  serviceInstant,
} from "./service-day.ts";

const RUNS = { seed: 20_261_211, numRuns: 200 } as const;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const FIRST_YEAR = 2024;
const LAST_YEAR = 2030;

function lastSundayUtc(year: number, monthIndex: number): number {
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0));
  return Date.UTC(year, monthIndex, lastDay.getUTCDate() - lastDay.getUTCDay(), 1);
}

const SWITCHES = Array.from(
  { length: LAST_YEAR - FIRST_YEAR + 1 },
  (_, index) => FIRST_YEAR + index,
).flatMap((year) => [lastSundayUtc(year, 2), lastSundayUtc(year, 9)]);

function berlinOffsetMs(epochMs: number): number {
  const year = new Date(epochMs).getUTCFullYear();
  const summer = epochMs >= lastSundayUtc(year, 2) && epochMs < lastSundayUtc(year, 9);
  return summer ? 2 * HOUR_MS : HOUR_MS;
}

const berlinDateOf = (epochMs: number) =>
  new Date(epochMs + berlinOffsetMs(epochMs)).toISOString().slice(0, 10);

const SPRING_DAYS = new Set(SWITCHES.filter((_, index) => index % 2 === 0).map(berlinDateOf));
const AUTUMN_DAYS = new Set(SWITCHES.filter((_, index) => index % 2 === 1).map(berlinDateOf));

const START = Date.UTC(FIRST_YEAR, 0, 1);
const END = Date.UTC(LAST_YEAR + 1, 0, 1) - 1;

const anyInstant = fc.integer({ min: START, max: END });
const nearSwitch = fc
  .tuple(fc.constantFrom(...SWITCHES), fc.integer({ min: -26 * HOUR_MS, max: 26 * HOUR_MS }))
  .map(([at, shift]) => at + shift);
const instant = fc.oneof(anyInstant, nearSwitch);

const anyDate = fc
  .integer({ min: START, max: END })
  .map((ms) => new Date(ms).toISOString().slice(0, 10));
const switchDate = fc
  .tuple(fc.constantFrom(...SPRING_DAYS, ...AUTUMN_DAYS), fc.integer({ min: -1, max: 1 }))
  .map(([date, shift]) => addDays(date, shift));
const serviceDate = fc.oneof(anyDate, switchDate);

const two = (value: number) => String(value).padStart(2, "0");
const gtfsTime = (seconds: number) =>
  `${two(Math.floor(seconds / 3600))}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;

describe("service day properties, 2024 to 2030 in Europe/Berlin", () => {
  it("names the Berlin calendar date of any instant, DST change days included", () => {
    fc.assert(
      fc.property(instant, (at) => {
        expect(localDate(at)).toBe(berlinDateOf(at));
      }),
      RUNS,
    );
  });

  it("never goes back as time goes forward", () => {
    fc.assert(
      fc.property(instant, fc.integer({ min: 0, max: 3 * DAY_MS }), (at, step) => {
        expect(localDate(at) <= localDate(at + step)).toBe(true);
      }),
      RUNS,
    );
  });

  it("puts GTFS time zero at local noon minus 12 hours", () => {
    fc.assert(
      fc.property(serviceDate, (date) => {
        const noonWall = Date.parse(`${date}T12:00:00Z`);
        const noon = noonWall - berlinOffsetMs(noonWall - HOUR_MS);
        expect(serviceDayReference(date)).toBe(noon - 12 * HOUR_MS);
        expect(localDate(serviceInstant(date, 12 * 3600))).toBe(date);
      }),
      RUNS,
    );
  });

  it("spaces service days 24 hours apart, 23 before the spring change and 25 before the autumn change", () => {
    fc.assert(
      fc.property(serviceDate, (date) => {
        const next = addDays(date, 1);
        const length = serviceDayReference(next) - serviceDayReference(date);
        const expected = SPRING_DAYS.has(next) ? 23 : AUTUMN_DAYS.has(next) ? 25 : 24;
        expect(length).toBe(expected * HOUR_MS);
      }),
      RUNS,
    );
  });
});

describe("GTFS times past 24:00", () => {
  const seconds = fc.integer({ min: 0, max: 48 * 3600 - 1 });

  it("reads every written time back, hours past 24 included", () => {
    fc.assert(
      fc.property(seconds, (value) => {
        expect(gtfsTimeToSeconds(gtfsTime(value))).toBe(value);
      }),
      RUNS,
    );
  });

  it("refuses minutes or seconds of 60 and more", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 47 }),
        fc.integer({ min: 0, max: 99 }),
        fc.integer({ min: 0, max: 99 }),
        (hours, minutes, secs) => {
          fc.pre(minutes >= 60 || secs >= 60);
          expect(gtfsTimeToSeconds(`${two(hours)}:${two(minutes)}:${two(secs)}`)).toBeNull();
        },
      ),
      RUNS,
    );
  });

  it("reads one, two and three digit hours", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 999 }),
        fc.integer({ min: 0, max: 59 }),
        fc.integer({ min: 0, max: 59 }),
        fc.boolean(),
        (hours, minutes, secs, padded) => {
          const hourText = padded ? two(hours) : String(hours);
          expect(gtfsTimeToSeconds(`${hourText}:${two(minutes)}:${two(secs)}`)).toBe(
            hours * 3600 + minutes * 60 + secs,
          );
        },
      ),
      RUNS,
    );
  });

  it("never throws on garbage and reads only H:MM:SS with ASCII digits", () => {
    const digits = (maxLength: number) =>
      fc.array(fc.constantFrom(..."0123456789"), { maxLength }).map((list) => list.join(""));
    const garbage = fc.oneof(
      fc.string({ maxLength: 12 }),
      fc.string({ unit: "binary", maxLength: 12 }),
      fc
        .tuple(digits(4), digits(3), digits(3), fc.constantFrom(":", ".", " ", "：", "٫"))
        .map(([h, m, sec, sep]) => [h, m, sec].join(sep)),
      fc.constantFrom(
        "８:05:00",
        "8:05:00 ",
        " 8:05:00",
        "-1:00:00",
        "+1:00:00",
        "1e1:00:00",
        "08:05",
        "08:05:00:00",
      ),
    );
    fc.assert(
      fc.property(garbage, (text) => {
        const read = gtfsTimeToSeconds(text);
        const parts = text.split(":");
        const ascii = (part: string) => [...part].every((char) => char >= "0" && char <= "9");
        const valid =
          parts.length === 3 &&
          parts.every(ascii) &&
          (parts[0] as string).length >= 1 &&
          (parts[0] as string).length <= 3 &&
          (parts[1] as string).length === 2 &&
          (parts[2] as string).length === 2 &&
          Number(parts[1]) < 60 &&
          Number(parts[2]) < 60;
        expect(read).toBe(
          valid ? Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]) : null,
        );
      }),
      RUNS,
    );
  });

  it("counts seconds from the service day's reference, also on the next calendar day", () => {
    fc.assert(
      fc.property(serviceDate, seconds, (date, value) => {
        const at = serviceInstant(date, value);
        expect(at - serviceDayReference(date)).toBe(value * 1000);
        if (value >= 26 * 3600 && value <= 46 * 3600) expect(localDate(at)).toBe(addDays(date, 1));
        if (value >= 2 * 3600 && value <= 22 * 3600) expect(localDate(at)).toBe(date);
      }),
      RUNS,
    );
  });

  it("reads back every service date in both GTFS forms", () => {
    fc.assert(
      fc.property(serviceDate, (date) => {
        expect(gtfsDateToIso(date)).toBe(date);
        expect(gtfsDateToIso(date.replaceAll("-", ""))).toBe(date);
      }),
      RUNS,
    );
  });
});

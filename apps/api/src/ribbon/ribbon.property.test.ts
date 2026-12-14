import { addDays, localDate } from "@gerlines/schema/service-day";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { berlinMidnight, quartersOf, STEP_MS } from "./ribbon.ts";

const RUNS = { seed: 20_261_211, numRuns: 200 } as const;
const HOUR_MS = 3_600_000;
const FIRST_YEAR = 2024;
const LAST_YEAR = 2030;

function lastSunday(year: number, monthIndex: number): string {
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0));
  return new Date(Date.UTC(year, monthIndex, lastDay.getUTCDate() - lastDay.getUTCDay()))
    .toISOString()
    .slice(0, 10);
}

const YEARS = Array.from({ length: LAST_YEAR - FIRST_YEAR + 1 }, (_, index) => FIRST_YEAR + index);
const SPRING_DAYS = new Set(YEARS.map((year) => lastSunday(year, 2)));
const AUTUMN_DAYS = new Set(YEARS.map((year) => lastSunday(year, 9)));

const anyDate = fc
  .integer({ min: Date.UTC(FIRST_YEAR, 0, 1), max: Date.UTC(LAST_YEAR, 11, 31) })
  .map((ms) => new Date(ms).toISOString().slice(0, 10));
const switchDate = fc
  .tuple(fc.constantFrom(...SPRING_DAYS, ...AUTUMN_DAYS), fc.integer({ min: -1, max: 1 }))
  .map(([date, shift]) => addDays(date, shift));
const date = fc.oneof(anyDate, switchDate);

describe("ribbon quarter hours, 2024 to 2030 in Europe/Berlin", () => {
  it("sum to the day length: 92 on the spring change, 100 on the autumn change, 96 otherwise", () => {
    fc.assert(
      fc.property(date, (day) => {
        const quarters = quartersOf(day);
        const expected = SPRING_DAYS.has(day) ? 92 : AUTUMN_DAYS.has(day) ? 100 : 96;
        expect(quarters).toHaveLength(expected);
        expect(quarters.length * STEP_MS).toBe(
          berlinMidnight(addDays(day, 1)) - berlinMidnight(day),
        );
      }),
      RUNS,
    );
  });

  it("start at the day's local midnight, step by a quarter hour and all lie in that day", () => {
    fc.assert(
      fc.property(date, (day) => {
        const quarters = quartersOf(day);
        const first = quarters[0] as number;
        expect(localDate(first)).toBe(day);
        expect(localDate(first - 1)).toBe(addDays(day, -1));
        expect(new Date(first).getUTCMinutes()).toBe(0);
        expect([HOUR_MS, 2 * HOUR_MS]).toContain(Date.parse(`${day}T00:00:00Z`) - first);
        for (const [index, at] of quarters.entries()) {
          expect(at - first).toBe(index * STEP_MS);
          expect(localDate(at)).toBe(day);
        }
        expect(localDate((quarters.at(-1) as number) + STEP_MS)).toBe(addDays(day, 1));
      }),
      RUNS,
    );
  });

  it("tile consecutive days without a gap or an overlap", () => {
    fc.assert(
      fc.property(date, (day) => {
        const today = quartersOf(day);
        const tomorrow = quartersOf(addDays(day, 1));
        expect((today.at(-1) as number) + STEP_MS).toBe(tomorrow[0]);
      }),
      RUNS,
    );
  });
});

import { describe, expect, it } from "vitest";
import { berlinDay } from "../stats/periods.ts";
import { berlinDayInstant, steppedTime } from "./shown-time.ts";

describe("berlinDayInstant", () => {
  it("names the Berlin day in the hour after midnight, which UTC still counts to the day before", () => {
    const afterMidnight = Date.parse("2026-11-13T23:30:00Z");
    const named = berlinDayInstant(afterMidnight);
    expect(named).toBe(Date.parse("2026-11-14T11:00:00Z"));
    expect(berlinDay(named ?? 0)).toBe("2026-11-14");
    expect(new Date(steppedTime(afterMidnight, 86_400_000) ?? 0).toISOString()).toContain(
      "2026-11-13",
    );
  });

  it("is one instant for the whole Berlin day, in summer as in winter", () => {
    expect(berlinDayInstant(Date.parse("2026-11-13T23:00:00Z"))).toBe(
      berlinDayInstant(Date.parse("2026-11-14T22:59:59Z")),
    );
    expect(berlinDayInstant(Date.parse("2026-07-01T22:00:00Z"))).toBe(
      Date.parse("2026-07-02T11:00:00Z"),
    );
    expect(berlinDayInstant(Date.parse("2026-07-01T21:59:00Z"))).toBe(
      Date.parse("2026-07-01T11:00:00Z"),
    );
  });

  it("is null while the map has no time", () => {
    expect(berlinDayInstant(undefined)).toBeNull();
  });
});

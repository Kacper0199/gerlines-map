import { describe, expect, it } from "vitest";
import { profileRange, profileToday } from "./use-profile-range.ts";

const TODAY = "2026-11-08";

describe("profileRange", () => {
  it("takes the last 30 days when the statistics period is Today", () => {
    expect(profileRange({ kind: "today" }, TODAY)).toEqual({
      from: "2026-10-10",
      to: "2026-11-08",
    });
  });

  it("follows the period chosen in the statistics panel", () => {
    expect(profileRange({ kind: "days", count: 7 }, TODAY)).toEqual({
      from: "2026-11-02",
      to: TODAY,
    });
    expect(profileRange({ kind: "month", year: 2026, month: 9 }, TODAY)).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
    });
  });

  it("falls back to 30 days for a custom period that is not valid", () => {
    expect(profileRange({ kind: "custom", from: "2026-11-05", to: "2026-11-01" }, TODAY)).toEqual({
      from: "2026-10-10",
      to: TODAY,
    });
  });

  it("counts back from the day the map shows, and from the device's day only before the engine has said its time", () => {
    const recorded = Date.parse("2026-11-13T05:30:00Z");
    const device = Date.parse("2026-12-03T01:00:00Z");
    expect(profileToday(recorded, device)).toBe("2026-11-13");
    expect(profileToday(undefined, device)).toBe("2026-12-03");
    expect(profileRange({ kind: "today" }, profileToday(recorded, device))).toEqual({
      from: "2026-10-15",
      to: "2026-11-13",
    });
  });
});

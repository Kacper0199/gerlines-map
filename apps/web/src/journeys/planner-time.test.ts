import { describe, expect, it } from "vitest";
import {
  calendarKey,
  clampDay,
  clockOf,
  dayOf,
  monthGrid,
  monthOf,
  parseClock,
  shiftDay,
  shiftMonth,
  withClock,
  withDay,
} from "./planner-time.ts";

describe("parseClock", () => {
  it.each([
    ["17:45", "17:45"],
    ["1745", "17:45"],
    ["17.45", "17:45"],
    ["17 45", "17:45"],
    ["9:05", "09:05"],
    ["905", "09:05"],
    ["9", "09:00"],
    ["17", "17:00"],
    [" 7:3 ", "07:03"],
    ["0", "00:00"],
    ["23:59", "23:59"],
  ])("reads %s as %s", (text, clock) => {
    expect(parseClock(text)).toBe(clock);
  });

  it.each(["", "24:00", "17:60", "abc", "12345", "1:2:3", "-1", "25"])("refuses %s", (text) => {
    expect(parseClock(text)).toBeNull();
  });
});

describe("day and clock of a Berlin local time", () => {
  it("splits and joins", () => {
    expect(clockOf("2026-11-13T17:09")).toBe("17:09");
    expect(dayOf("2026-11-13T17:09")).toBe("2026-11-13");
    expect(monthOf("2026-11-13")).toBe("2026-11");
    expect(withClock("2026-11-13T17:09", "08:30")).toBe("2026-11-13T08:30");
    expect(withDay("2026-11-13T17:09", "2026-11-15")).toBe("2026-11-15T17:09");
  });
});

describe("calendar keys", () => {
  it("moves by days and weeks across a month edge", () => {
    expect(calendarKey("ArrowRight", "2026-11-30")).toBe("2026-12-01");
    expect(calendarKey("ArrowLeft", "2026-12-01")).toBe("2026-11-30");
    expect(calendarKey("ArrowDown", "2026-11-27")).toBe("2026-12-04");
    expect(calendarKey("ArrowUp", "2026-12-03")).toBe("2026-11-26");
  });

  it("goes to the ends of the week and by months, keeping the date where the month has it", () => {
    expect(calendarKey("Home", "2026-11-13")).toBe("2026-11-09");
    expect(calendarKey("End", "2026-11-13")).toBe("2026-11-15");
    expect(calendarKey("PageDown", "2026-01-31")).toBe("2026-02-28");
    expect(calendarKey("PageUp", "2026-03-15")).toBe("2026-02-15");
    expect(calendarKey("Tab", "2026-03-15")).toBeNull();
  });

  it("keeps a day inside the range", () => {
    expect(clampDay("2026-11-01", "2026-11-12", "2027-01-11")).toBe("2026-11-12");
    expect(clampDay("2027-02-01", "2026-11-12", "2027-01-11")).toBe("2027-01-11");
    expect(clampDay("2026-12-24", "2026-11-12", "2027-01-11")).toBe("2026-12-24");
  });
});

describe("calendar steps", () => {
  it("moves by days and months across year ends", () => {
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDay("2026-03-01", -7)).toBe("2026-02-22");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });

  it("lays a month out in weeks from Monday, blanks outside the month", () => {
    const weeks = monthGrid("2026-11");
    expect(weeks[0]).toEqual([null, null, null, null, null, null, "2026-11-01"]);
    expect(weeks.at(-1)).toEqual(["2026-11-30", null, null, null, null, null, null]);
    expect(weeks.flat().filter(Boolean)).toHaveLength(30);
    expect(weeks.every((week) => week.length === 7)).toBe(true);
  });
});

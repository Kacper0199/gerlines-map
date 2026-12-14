import { describe, expect, it } from "vitest";
import { readableReport, reportRows } from "./report-text.ts";

const day = (iso: string) => `day ${iso}`;

describe("the test report in short rows", () => {
  it("splits the registry's paragraph at its sentences and semicolons, each row starting with a capital", () => {
    expect(
      reportRows(
        "It held 81.6 % of the days; on the four weeks after, it held 64.3 %. The same recipe was off by 1.6 points. Nothing is shown.",
      ),
    ).toEqual([
      "It held 81.6 % of the days.",
      "On the four weeks after, it held 64.3 %.",
      "The same recipe was off by 1.6 points.",
      "Nothing is shown.",
    ]);
  });

  it("keeps a decimal, a percent and an abbreviation inside its row", () => {
    expect(reportRows("Brier 0.1205 against 0.1229 (DB's rule). Judged on 28 days.")).toEqual([
      "Brier 0.1205 against 0.1229 (DB's rule).",
      "Judged on 28 days.",
    ]);
  });

  it("writes whole ISO dates as days and a minus before a number as a minus sign", () => {
    expect(
      readableReport(
        "On 185 days from 2026-03-27 to 2026-09-27 (difference -0.9, -1.3 to -0.6)",
        day,
      ),
    ).toBe("On 185 days from day 2026-03-27 to day 2026-09-27 (difference −0.9, −1.3 to −0.6)");
  });

  it("leaves a hyphen inside a word, a month and a short date alone", () => {
    expect(readableReport("Newey-West, 7-day blocks, 2025-08, Mondays 06-23", day)).toBe(
      "Newey-West, 7-day blocks, 2025-08, Mondays 06-23",
    );
  });
});

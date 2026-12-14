import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { trainedDelayMinutes, wholeDelayMinutes, wholeDelayMinutesOrNull } from "./minutes.ts";

interface RuleRow {
  readonly seconds: number;
  readonly minute_shown: number;
  readonly late_6: boolean;
  readonly late_16: boolean;
}

const RULE = JSON.parse(
  readFileSync(
    new URL("../../../pipelines/predict/tests/fixtures/minute-rule.json", import.meta.url),
    "utf8",
  ),
) as { readonly rows: readonly RuleRow[] };

describe("wholeDelayMinutes, the scorer's minute rule (D-092)", () => {
  it("has rows on both sides of zero and of both late rules", () => {
    expect(RULE.rows.length).toBeGreaterThan(20);
    expect(RULE.rows.some((row) => row.seconds < 0)).toBe(true);
    expect(RULE.rows.some((row) => row.late_16)).toBe(true);
  });

  it.each(RULE.rows)("shows $seconds s as $minute_shown min", ({ seconds, minute_shown }) => {
    expect(wholeDelayMinutes(seconds)).toBe(minute_shown);
    expect(wholeDelayMinutesOrNull(seconds)).toBe(minute_shown);
  });

  it("shows +6 exactly where a stop counts as late by 6, and +16 where it counts as late by 16", () => {
    for (const row of RULE.rows) {
      expect(wholeDelayMinutes(row.seconds) >= 6, `${row.seconds} s`).toBe(row.late_6);
      expect(wholeDelayMinutes(row.seconds) >= 16, `${row.seconds} s`).toBe(row.late_16);
    }
  });

  it("gives no negative zero and keeps a malformed value malformed", () => {
    for (const seconds of [-59, -30, -1, -0]) {
      expect(Object.is(wholeDelayMinutes(seconds), 0), `${seconds} s`).toBe(true);
    }
    expect(wholeDelayMinutes(Number.NaN)).toBeNaN();
  });

  it("keeps a missing delay missing", () => {
    expect(wholeDelayMinutesOrNull(null)).toBeNull();
    expect(wholeDelayMinutesOrNull(undefined)).toBeNull();
  });
});

describe("trainedDelayMinutes, the minute the forecast table was trained on", () => {
  it("rounds down, so it differs from the shown minute only for an early train", () => {
    for (const row of RULE.rows) {
      const trained = trainedDelayMinutes(row.seconds);
      expect(trained, `${row.seconds} s`).toBe(Math.floor(row.seconds / 60));
      if (row.seconds >= 0 || row.seconds % 60 === 0) expect(trained).toBe(row.minute_shown);
      else expect(trained).toBe(row.minute_shown - 1);
    }
    expect(Object.is(trainedDelayMinutes(-0), 0)).toBe(true);
  });
});

describe("the module", () => {
  it("imports nothing, so the map's first load can read it without the schemas", () => {
    const source = readFileSync(new URL("./minutes.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/^import /m);
  });
});

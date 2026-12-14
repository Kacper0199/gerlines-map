import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCardModel } from "../components/train/model.ts";
import { MINUTE, T0, testDetail } from "../components/train/test-detail.ts";
import { type DelayClass, delayClassOf, wholeDelayMinutes } from "./delay.ts";
import { labelOf } from "./label-mode.ts";

interface RuleRow {
  readonly seconds: number;
  readonly minute_shown: number;
  readonly late_6: boolean;
  readonly late_16: boolean;
}

const RULE = JSON.parse(
  readFileSync(
    new URL("../../../../pipelines/predict/tests/fixtures/minute-rule.json", import.meta.url),
    "utf8",
  ),
) as { readonly rows: readonly RuleRow[] };

const NOW = T0 + 30 * MINUTE;

function classOfMinute(minute: number): DelayClass {
  if (minute >= 15) return "severe";
  if (minute >= 6) return "major";
  if (minute >= 3) return "minor";
  return "ok";
}

describe("the minute rule the scorer counts by (D-092)", () => {
  it("has rows on both sides of every minute it decides", () => {
    expect(RULE.rows.length).toBeGreaterThan(20);
    expect(RULE.rows.some((row) => row.seconds < 0)).toBe(true);
    expect(RULE.rows.some((row) => row.late_16)).toBe(true);
  });

  it.each(RULE.rows)("shows $seconds s as $minute_shown min", ({ seconds, minute_shown }) => {
    expect(wholeDelayMinutes(seconds)).toBe(minute_shown);
  });

  it("gives no negative zero and keeps a malformed value malformed rather than on time", () => {
    expect(Object.is(wholeDelayMinutes(-30), 0)).toBe(true);
    expect(Object.is(wholeDelayMinutes(-0), 0)).toBe(true);
    expect(wholeDelayMinutes(Number.NaN)).toBeNaN();
  });

  it("shows +6 exactly where the stop counts as late by 6, and +16 where it counts as late by 16", () => {
    for (const row of RULE.rows) {
      expect(wholeDelayMinutes(row.seconds) >= 6, `${row.seconds} s`).toBe(row.late_6);
      expect(wholeDelayMinutes(row.seconds) >= 16, `${row.seconds} s`).toBe(row.late_16);
    }
  });

  it("colours a train by the minute it shows", () => {
    for (const row of RULE.rows) {
      const shown = delayClassOf({ delay: row.seconds, realtime: true, foreign: false });
      expect(shown, `${row.seconds} s`).toBe(classOfMinute(row.minute_shown));
    }
  });

  it("labels a train on the map with the minute it shows, from 3 minutes", () => {
    for (const row of RULE.rows) {
      const label = labelOf("delay", {
        line: "RE 1",
        trainNumber: 4001,
        delay: row.seconds,
        realtime: true,
        foreign: false,
      });
      expect(label, `${row.seconds} s`).toBe(row.minute_shown >= 3 ? `+${row.minute_shown}` : "");
    }
  });

  it("gives the card head and every stop of the card the minute it shows", () => {
    for (const row of RULE.rows) {
      const base = testDetail();
      const detail = testDetail({
        delaySeconds: row.seconds,
        stops: base.stops.map((stop) => ({
          ...stop,
          arrivalDelaySeconds: stop.arrivalDelaySeconds === null ? null : row.seconds,
          departureDelaySeconds: stop.departureDelaySeconds === null ? null : row.seconds,
        })),
      });
      const model = buildCardModel(detail, NOW);
      expect(model.delayMinutes, `${row.seconds} s`).toBe(row.minute_shown);
      for (const stop of model.stops) {
        for (const minutes of [stop.arrivalDelayMinutes, stop.departureDelayMinutes]) {
          if (minutes !== null) expect(minutes, `${row.seconds} s`).toBe(row.minute_shown);
        }
      }
    }
  });
});

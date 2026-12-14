import { describe, expect, it } from "vitest";
import { type GroundingContext, ground, type Language } from "../src/index.ts";
import { turnOf } from "./frozen.ts";

function render(
  draft: string,
  context: Omit<GroundingContext, "language">,
  language: Language = "en",
) {
  return ground(draft, { ...context, language });
}

const train = { calls: turnOf("train-typical") };
const stats = { calls: turnOf("stats-network-today") };
const month = { calls: turnOf("month-network", [0]) };
const status = { calls: turnOf("data-status") };
const segments = { calls: turnOf("segments-typical") };

describe("resolving and rendering a reference", () => {
  it.each([
    ["{{0:delayMinutes}}", "en", "62 minutes"],
    ["{{0:delayMinutes}}", "de", "62 Minuten"],
    ["{{0:delayMinutes}}", "pl", "62 minuty"],
    ["{{0:delayMinutes|gen}}", "pl", "62 minut"],
    ["{{0:delayMinutes|hm}}", "en", "1 hour 2 minutes"],
    ["{{0:delayMinutes|hm}}", "de", "1 Stunde 2 Minuten"],
    ["{{0:delayMinutes|hm}}", "pl", "1 godzina 2 minuty"],
    ["{{0:stops.2.arrival.predicted}}", "en", "17:09"],
    ["{{0:stops.S4.arrival.predicted}}", "de", "17:09"],
    ["{{0:stops.2.arrival.predicted|date}}", "en", "25 October 2026"],
    ["{{0:stops.2.arrival.predicted|date}}", "de", "25. Oktober 2026"],
    ["{{0:stops.2.arrival.predicted|day}}", "pl", "25 października"],
    ["{{0:stops.2.platformScheduled}}", "en", "1"],
    ["{{0:stops.2.arrival.predicted|rel}}", "en", "8 minutes"],
    ["{{0:stops.2.arrival.predicted-stops.2.arrival.scheduled}}", "en", "62 minutes"],
    ["{{0:stops.2.arrival.scheduled-stops.2.arrival.predicted|cmp}}", "en", "62 minutes earlier"],
    ["{{0:stops.2.arrival.predicted-stops.0.departure.predicted|cmp}}", "de", "191 Minuten später"],
    ["{{0:stops.2.arrival.delayMinutes-stops.2.departure.delayMinutes|cmp}}", "pl", "bez różnicy"],
    ["{{0:stops.2.arrival.delayMinutes+stops.2.departure.delayMinutes}}", "pl", "124 minuty"],
    ["{{0:delayMinutes|acc}}", "pl", "62 minuty"],
    ["{{0:stops.0.departure.delayMinutes|acc}}", "pl", "23 minuty"],
    ["{{0:train.serviceDate}}", "pl", "25 października 2026"],
    ["{{0:train.serviceDate|month}}", "pl", "październik 2026"],
    ["{{0:stops.2.arrival.predicted|month}}", "de", "Oktober 2026"],
    ["{{0:stops.2.arrival.predicted|time}}", "en", "17:09"],
  ] as const)("%s in %s is %s", (draft, language, shown) => {
    const grounded = render(draft, train, language);
    expect(grounded.refusals).toEqual([]);
    expect(grounded.answer).toBe(shown);
  });

  it.each([
    ["{{0:summary.punctual6Percent}}", "en", "89.6%"],
    ["{{0:summary.punctual6Percent}}", "de", "89,6 %"],
    ["{{0:summary.punctual6Percent}}", "pl", "89,6%"],
    ["{{0:summary.punctual6Percent|0}}", "en", "90%"],
    ["{{0:summary.stops}}", "en", "320,732"],
    ["{{0:summary.stops}}", "de", "320.732"],
    ["{{0:summary.stops}}", "pl", "320 732"],
    ["{{0:summary.meanDelayMinutes}}", "de", "2,1 Minuten"],
    ["{{0:summary.meanDelayMinutes}}", "pl", "2,1 minuty"],
    ["{{0:summary.cancelled/summary.stops}}", "en", "3.0%"],
    ["{{0:summary.cancelled/summary.stops|2}}", "de", "2,99 %"],
    [
      "{{0:summary.punctual6Percent}} {{0:summary.punctual6Percent|limit}}",
      "en",
      "89.6% 6 minutes",
    ],
    [
      "{{0:summary.punctual16Percent}} {{0:summary.punctual16Percent|limit}}",
      "pl",
      "97,1% 16 minut",
    ],
  ] as const)("%s in %s is %s", (draft, language, shown) => {
    const grounded = render(draft, stats, language);
    expect(grounded.refusals).toEqual([]);
    expect(grounded.answer).toBe(shown);
  });

  it("renders the hours, seconds and signed gains of other results", () => {
    expect(render("{{0:byHour.7.hour}} to {{0:byHour.7.hour|end}}", month).answer).toBe(
      "07:00 to 08:00",
    );
    expect(render("{{0:byHour.7.punctual6Percent}}", month).answer).toBe("69.0%");
    expect(render("{{0:byHour.7.punctual6Percent|0}}", month).answer).toBe("69%");
    expect(render("{{0:live.staleAfterSeconds}}", status).answer).toBe("30 seconds");
    expect(render("{{0:sources.0.staleAfterSeconds}}", status, "de").answer).toBe("10 Minuten");
    expect(render("{{0:segments.0.allTrains.meanGainMinutes}}", segments).answer).toBe(
      "-0.6 minutes",
    );
  });

  it("gives the missing state for a null value, never a number", () => {
    for (const [draft, context] of [
      ["{{0:currentDelayMinutes}}", train],
      ["{{0:stops.0.arrival.scheduled}}", train],
      ["{{0:stops.2.platformActual}}", train],
      ["{{0:live.frameAgeSeconds}}", status],
      ["{{0:router.latencyMs}}", status],
    ] as const) {
      const grounded = render(draft, context, "de");
      expect(grounded.references[0]?.status, draft).toBe("missing");
      expect(grounded.answer).toBe("nicht bekannt");
      expect(grounded.ok).toBe(true);
    }
  });

  it.each([
    ["{{1:delayMinutes}}", "unknown_call"],
    ["{{0:nothing}}", "unknown_path"],
    ["{{0:stops.99.name}}", "unknown_path"],
    ["{{0:stops.S99.arrival.predicted}}", "unknown_path"],
    ["{{0:delayMinutes.value}}", "unknown_path"],
    ["{{0:stops.2.name}}", "text_value"],
    ["{{0:train.operator}}", "text_value"],
    ["{{0:stops.2.cancelled}}", "not_a_value"],
    ["{{0:stops.2.index}}", "not_a_value"],
    ["{{0:stops}}", "not_a_value"],
    ["{{0:delayBasis}}", "not_a_value"],
    ["{{0:delayMinutes|1}}", "form_not_permitted"],
    ["{{0:delayMinutes|date}}", "form_not_permitted"],
    ["{{0:delayMinutes|rel}}", "form_not_permitted"],
    ["{{0:delayMinutes|limit}}", "form_not_permitted"],
    ["{{0:delayMinutes|hm|0}}", "form_not_permitted"],
    ["{{0:delayMinutes-delayMinutes}}", "derivation_not_permitted"],
    ["{{0:delayMinutes-stops.2.arrival.predicted}}", "derivation_not_permitted"],
    ["{{0:delayMinutes-stopsTotal}}", "derivation_not_permitted"],
    ["{{0:stops.2.arrival.delayMinutes-stops.1.arrival.delayMinutes}}", "derivation_not_permitted"],
    ["{{0:stops.2.arrival.predicted+stops.2.arrival.scheduled}}", "derivation_not_permitted"],
    ["{{0:delayMinutes|cmp}}", "form_not_permitted"],
    ["{{0:delayMinutes|gen|acc}}", "malformed"],
    ["{{0:delayMinutes}", "malformed"],
    ["{{ 0:delayMinutes }}", "malformed"],
    ["{{0:100-delayMinutes}}", "malformed"],
  ] as const)("%s fails as %s", (draft, reason) => {
    const grounded = render(draft, train);
    expect(grounded.ok).toBe(false);
    expect(grounded.refusals[0]).toMatchObject({ kind: "reference", reason });
    expect(grounded.answer).not.toMatch(draft.endsWith("}}") ? /\{\{|\d/ : /\{\{/);
  });

  it.each([
    ["{{0:summary.punctual6Percent-summary.punctual16Percent}}", "derivation_not_permitted"],
    ["{{0:summary.cancelled/summary.observed}}", "derivation_not_permitted"],
    ["{{0:summary.stops/summary.cancelled}}", "derivation_not_permitted"],
    ["{{0:summary.cancelled/summary.stops|0}}", "form_not_permitted"],
    ["{{0:summary.cancelled/byCategory.0.stops}}", "derivation_not_permitted"],
    ["{{0:summary.meanDelayMinutes-byCategory.0.punctual6Percent}}", "derivation_not_permitted"],
    ["{{0:summary.meanDelayMinutes|limit}}", "form_not_permitted"],
  ] as const)("%s fails as %s", (draft, reason) => {
    expect(render(draft, stats).refusals[0]).toMatchObject({ kind: "reference", reason });
  });

  it("refuses a call of an earlier question and a call that failed", () => {
    expect(render("{{3:delayMinutes}}", { ...train, earlierCalls: [3] }).refusals[0]).toMatchObject(
      {
        reason: "earlier_turn",
      },
    );
    expect(
      render("{{0:delayMinutes}}", { calls: turnOf("train-unknown") }).refusals[0],
    ).toMatchObject({
      reason: "call_failed",
    });
  });

  it("names a row by a handle it holds and reports the row by position", () => {
    const grounded = render("{{0:stops.S4.arrival.predicted}}", train);
    expect(grounded.references[0]).toMatchObject({
      status: "value",
      path: "data.stops.2.arrival.predicted",
      measure: "instant",
      value: "2026-10-25T17:09:00+01:00",
      form: "value",
    });
  });

  it("states a derivation and its second path", () => {
    const grounded = render("{{0:summary.cancelled/summary.stops}}", stats);
    expect(grounded.references[0]).toMatchObject({
      path: "data.summary.cancelled",
      other: "data.summary.stops",
      operator: "/",
      derivation: "share_of_counts",
      measure: "percent",
    });
  });
});

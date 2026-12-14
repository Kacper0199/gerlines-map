import { describe, expect, it } from "vitest";
import { formatReference, occurrences, parseReference, REFERENCE_MAX } from "../src/index.ts";
import { openTail } from "../src/syntax.ts";

describe("the reference syntax", () => {
  it.each([
    ["0:delayMinutes", { call: 0, path: ["delayMinutes"], operator: null, other: null, forms: [] }],
    [
      "1:stops.2.arrival.predicted|date",
      {
        call: 1,
        path: ["stops", "2", "arrival", "predicted"],
        operator: null,
        other: null,
        forms: ["date"],
      },
    ],
    [
      "12:stops.S4.arrival.delayMinutes",
      {
        call: 12,
        path: ["stops", "S4", "arrival", "delayMinutes"],
        operator: null,
        other: null,
        forms: [],
      },
    ],
    [
      "0:summary.cancelled/summary.stops|2",
      {
        call: 0,
        path: ["summary", "cancelled"],
        operator: "/",
        other: ["summary", "stops"],
        forms: ["2"],
      },
    ],
    [
      "3:journeys.0.durationMinutes|hm|gen",
      {
        call: 3,
        path: ["journeys", "0", "durationMinutes"],
        operator: null,
        other: null,
        forms: ["hm", "gen"],
      },
    ],
  ])("reads %s", (inner, expected) => {
    const parsed = parseReference(inner);
    expect(parsed).toEqual({ ok: true, reference: expected });
    if (parsed.ok) expect(formatReference(parsed.reference)).toBe(`{{${inner}}}`);
  });

  it.each([
    ["delayMinutes", "no colon"],
    ["01:delayMinutes", "the call is a number"],
    ["100:delayMinutes", "the call is a number"],
    ["0: delayMinutes", "is not a field"],
    ["0:DelayMinutes", "is not a field"],
    ["0:2.delayMinutes", "a path starts with a field name"],
    ["0:stops.02.delayMinutes", "is not a field"],
    ["0:delayMinutes|percent", "unknown form"],
    ["0:delayMinutes|0|1", "at most one number of decimals"],
    ["0:delayMinutes|hm|date", "at most one of"],
    ["0:delayMinutes|hm|hm", "given twice"],
    ["0:a-b-c", "is not a field"],
    ["0:a.b.c.d.e.f.g.h.i", "at most 8 parts"],
    ["0:stops.X4.name", "is not a field"],
  ])("refuses %s", (inner, detail) => {
    const parsed = parseReference(inner);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.detail).toContain(detail);
  });

  it("finds references and openings that never close", () => {
    const text = `a {{0:x}} b {{1:y|0}} c {{ never ${"x".repeat(REFERENCE_MAX)}`;
    expect(occurrences(text)).toEqual([
      { start: 2, end: 9, inner: "0:x" },
      { start: 12, end: 21, inner: "1:y|0" },
      { start: 24, end: 26, inner: null },
    ]);
  });

  it("holds back an opening whose close may still come, and a final brace", () => {
    expect(openTail("is {{0:delay")).toBe(3);
    expect(openTail("is {{0:delayMinutes}")).toBe(3);
    expect(openTail("is {{0:delayMinutes}} late {")).toBe(27);
    expect(openTail("is {{0:delayMinutes}} late")).toBe(26);
    expect(openTail(`{{${"x".repeat(REFERENCE_MAX)}`)).toBe(REFERENCE_MAX + 2);
  });
});

import { Board } from "@gerlines/schema";
import { describe, expect, it } from "vitest";
import { assembleBoard } from "./assemble.ts";
import { answerOf, EVENING, fixtureText, inputOf } from "./fixtures.test-support.ts";
import { otherInstant, planSlots, utcIso } from "./time.ts";

const at = (iso: string) => Date.parse(iso);

describe("German local time", () => {
  it("writes an instant in UTC to the second", () => {
    expect(utcIso(at("2026-11-12T18:48:42.900+01:00"))).toBe("2026-11-12T17:48:42Z");
    expect(utcIso(at("2026-10-25T02:30:00+01:00"))).toBe("2026-10-25T01:30:00Z");
  });

  it("finds the second instant of a wall time only in the repeated autumn hour", () => {
    expect(otherInstant(at("2026-10-25T00:30:00Z"))).toBe(at("2026-10-25T01:30:00Z"));
    expect(otherInstant(at("2026-10-25T01:30:00Z"))).toBe(at("2026-10-25T00:30:00Z"));
    expect(otherInstant(at("2026-10-25T02:30:00Z"))).toBeNull();
    expect(otherInstant(at("2027-10-31T01:59:00Z"))).toBe(at("2027-10-31T00:59:00Z"));
    expect(otherInstant(at("2027-10-24T00:30:00Z"))).toBeNull();
    expect(otherInstant(at("2026-03-29T00:30:00Z"))).toBeNull();
    expect(otherInstant(at("2026-11-12T23:30:00Z"))).toBeNull();
  });

  it("asks for the plan hours of a window, never the skipped spring hour, the repeated autumn hour once", () => {
    const hours = (from: string, to: string) =>
      planSlots(at(from), at(to)).map((slot) => `${slot.date} ${slot.hh} ${slot.yymmdd}`);
    expect(hours("2026-11-12T22:30:00Z", "2026-11-13T00:10:00Z")).toEqual([
      "2026-11-12 23 261112",
      "2026-11-13 00 261113",
      "2026-11-13 01 261113",
    ]);
    expect(hours("2026-03-29T00:00:00Z", "2026-03-29T02:00:00Z")).toEqual([
      "2026-03-29 01 260329",
      "2026-03-29 03 260329",
    ]);
    expect(hours("2026-10-25T00:00:00Z", "2026-10-25T02:30:00Z")).toEqual([
      "2026-10-25 02 261025",
      "2026-10-25 03 261025",
    ]);
  });
});

const S19 = "805572946089679034-2611121723-12";

/** The real answers with the times of S19 32012 moved to another day (edited, marked so in the test names). */
function moved(times: Record<string, string>): (text: string) => string {
  return (text) => {
    const start = text.indexOf(`<s id="${S19}"`);
    const end = text.indexOf("</s>", start);
    let block = text.slice(start, end);
    for (const [from, to] of Object.entries(times)) block = block.replaceAll(from, to);
    return text.slice(0, start) + block + text.slice(end);
  };
}

function boardOn(
  edit: (text: string) => string,
  fetched: { plan: string; changes: string },
  when: string,
  from: string,
): Board {
  const answers = [
    answerOf({ ...EVENING.plan, at: fetched.plan }, edit(fixtureText(EVENING.plan.file))),
    answerOf({ ...EVENING.changes, at: fetched.changes }, edit(fixtureText(EVENING.changes.file))),
  ];
  return Board.parse(assembleBoard(inputOf(answers, when, from, 60)));
}

describe("the clock changes (edited real answers: S19 32012 moved to the switch nights)", () => {
  it("spring: a delay across the skipped hour is minutes, not an hour more", () => {
    const edit = moved({
      'pt="2611121800"': 'pt="2603290158"',
      'pt="2611121801"': 'pt="2603290159"',
      'ct="2611121800"': 'ct="2603290303"',
      'ct="2611121802"': 'ct="2603290304"',
    });
    const result = boardOn(
      edit,
      { plan: "2026-03-28T23:00:00Z", changes: "2026-03-29T00:58:00Z" },
      "2026-03-29T00:58:30Z",
      "2026-03-29T00:30:00Z",
    );
    expect(result.window).toEqual({
      from: "2026-03-29T00:30:00Z",
      to: "2026-03-29T01:30:00Z",
      minutes: 60,
    });
    expect(result.departures.find((row) => row.stopId === S19)).toMatchObject({
      scheduledTime: "2026-03-29T00:59:00Z",
      predictedTime: "2026-03-29T01:04:00Z",
      delaySeconds: 300,
      repeatedHour: false,
    });
  });

  it("autumn: a planned time in the repeated hour takes the instant nearer to the changed time", () => {
    const edit = moved({
      'pt="2611121800"': 'pt="2610250229"',
      'pt="2611121801"': 'pt="2610250230"',
      'ct="2611121800"': 'ct="2610250234"',
      'ct="2611121802"': 'ct="2610250235"',
    });
    const result = boardOn(
      edit,
      { plan: "2026-10-24T23:00:00Z", changes: "2026-10-25T01:20:00Z" },
      "2026-10-25T01:20:30Z",
      "2026-10-25T01:00:00Z",
    );
    expect(result.departures.find((row) => row.stopId === S19)).toMatchObject({
      scheduledTime: "2026-10-25T01:30:00Z",
      predictedTime: "2026-10-25T01:35:00Z",
      delaySeconds: 300,
      repeatedHour: true,
    });
  });

  it("autumn: without a changed time the plan keeps the first instant and the row says the hour repeats", () => {
    const edit = moved({ 'pt="2611121801"': 'pt="2610250230"' });
    const result = boardOn(
      edit,
      { plan: "2026-10-24T23:00:00Z", changes: "2026-10-25T03:00:00Z" },
      "2026-10-25T00:10:00Z",
      "2026-10-25T00:00:00Z",
    );
    expect(result.departures.find((row) => row.stopId === S19)).toMatchObject({
      scheduledTime: "2026-10-25T00:30:00Z",
      predictedTime: null,
      repeatedHour: true,
    });
  });
});

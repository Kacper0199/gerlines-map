import { readFileSync } from "node:fs";
import { parseIrisTimetable } from "../../db-apis/iris.ts";
import type { BoardAnswer, BoardInput } from "./assemble.ts";
import { PLAN_LOOKBACK_MS } from "./assemble.ts";
import { planSlots } from "./time.ts";

export const FIXTURES = new URL("../../../test/fixtures/signals/board/", import.meta.url);
export const KOELN = 8000207;

/** A fixture answer: real DB Timetables answers of 2026-11-12 (Köln Hbf unless named), cut to a few stops; stops with a persons code are invented. */
export interface Recorded {
  readonly endpoint: "plan" | "fchg";
  readonly file: string;
  readonly at: string;
  readonly eva?: number;
  /** For a plan answer, the hour it was asked for (`YYMMDD/HH`). */
  readonly slot?: string;
}

/** A parsed fixture answer; a plan answer keeps the hour it was asked for. */
export type FixtureAnswer = BoardAnswer & { readonly slot?: string };

const plan = (file: string, at: string, slot: string): Recorded => ({
  endpoint: "plan",
  file,
  at,
  slot,
});
const fchg = (file: string, at: string): Recorded => ({ endpoint: "fchg", file, at });

/** Fetched on 2026-11-12 (plan of 18:00, changes at 18:48:42). */
export const EVENING = {
  plan: plan("iris-plan-8000207-20261112T174841Z.xml", "2026-11-12T17:48:41Z", "261112/18"),
  changes: fchg("iris-fchg-8000207-20261112T174842Z.xml", "2026-11-12T17:48:42Z"),
};
/** Recorded by the recorder: ICE 620 with an added call at Köln Hbf. */
export const ADDED = fchg("iris-fchg-8000207-20261112T202709Z.xml", "2026-11-12T20:27:09.205Z");
/** Recorded by the recorder: the plans of 23:00 and 00:00 and two change answers around midnight. */
export const MIDNIGHT = {
  plan23: plan("iris-plan-8000207-20261112T190431Z.xml", "2026-11-12T19:04:31.796Z", "261112/23"),
  plan00: plan("iris-plan-8000207-20261112T200227Z.xml", "2026-11-12T20:02:27.114Z", "261113/00"),
  early: fchg("iris-fchg-8000207-20261112T221809Z.xml", "2026-11-12T22:18:09.284Z"),
  late: fchg("iris-fchg-8000207-20261112T224509Z.xml", "2026-11-12T22:45:09.190Z"),
};
/** Recorded by the recorder at Dortmund Hbf: EUR 9471 planned as two IRIS trips, the older one cancelled whole. */
export const REPLACED = {
  plan: {
    ...plan("iris-plan-8000080-20261112T180845Z.xml", "2026-11-12T18:08:45.532Z", "261112/22"),
    eva: 8000080,
  },
  changes: {
    ...fchg("iris-fchg-8000080-20261112T222716Z.xml", "2026-11-12T22:27:16.028Z"),
    eva: 8000080,
  },
};

/** Recorded by the recorder at Frankfurt(M) Flughafen: RE 4267 moved from 8070004 Regio 1 to 8070003 platform 5. */
export const MOVED = {
  plan: {
    ...plan("iris-plan-8070004-20261111T162929Z.xml", "2026-11-11T16:29:29.692Z", "261111/20"),
    eva: 8070004,
  },
  regional: {
    ...fchg("iris-fchg-8070004-20261111T192829Z.xml", "2026-11-11T19:28:29.275Z"),
    eva: 8070004,
  },
  longDistance: {
    ...fchg("iris-fchg-8070003-20261111T192826Z.xml", "2026-11-11T19:28:26.887Z"),
    eva: 8070003,
  },
};

export function fixtureText(file: string): string {
  return readFileSync(new URL(file, FIXTURES), "utf8");
}

export function answerOf(recorded: Recorded, text = fixtureText(recorded.file)): FixtureAnswer {
  const observedAt = Date.parse(recorded.at);
  const eva = recorded.eva ?? KOELN;
  const timetable = parseIrisTimetable(text, eva, observedAt);
  return {
    eva,
    endpoint: recorded.endpoint,
    observedAt,
    station: timetable.station,
    stops: timetable.stops,
    ...(recorded.slot ? { slot: recorded.slot } : {}),
  };
}

/**
 * The input the loader would give: answers fetched by `at` only (per EVA the newest change answer), slots of the
 * window and the lookback per EVA. The station is `station`, else the first answer's EVA.
 */
export function inputOf(
  answers: readonly FixtureAnswer[],
  at: string,
  from: string,
  minutes: number,
  station?: number,
): BoardInput {
  const atMs = Date.parse(at);
  const fromMs = Date.parse(from);
  const eva = station ?? answers[0]?.eva ?? KOELN;
  const evas = [...new Set([eva, ...answers.map((answer) => answer.eva)])];
  const known = answers.filter((answer) => answer.observedAt <= atMs);
  const changes = evas.flatMap((item) =>
    known
      .filter((answer) => answer.endpoint === "fchg" && answer.eva === item)
      .sort((a, b) => b.observedAt - a.observedAt)
      .slice(0, 1),
  );
  const firstOf = (item: number) => {
    const times = answers.filter((answer) => answer.eva === item).map((a) => a.observedAt);
    return times.length > 0 ? Math.min(...times) : null;
  };
  return {
    eva,
    evas,
    at: atMs,
    from: fromMs,
    minutes,
    plans: known.filter((answer) => answer.endpoint === "plan"),
    changes,
    slots: evas.flatMap((item) => slotsOf(known, item, fromMs, fromMs + minutes * 60_000)),
    recordedSince: evas.map((item) => ({ eva: item, at: firstOf(item) })),
  };
}

/** The plan hours of the window and the lookback, each with the fixture answer asked for it, if one is known. */
function slotsOf(known: readonly FixtureAnswer[], eva: number, from: number, to: number) {
  const inside = new Set(planSlots(from, to).map((slot) => `${slot.yymmdd}/${slot.hh}`));
  return planSlots(from - PLAN_LOOKBACK_MS, to).map((slot) => {
    const key = `${slot.yymmdd}/${slot.hh}`;
    const answer = known.find((item) => item.slot === key && item.eva === eva);
    return {
      slot,
      eva,
      inWindow: inside.has(key),
      knownAt: answer ? answer.observedAt : null,
      stops: answer ? answer.stops.length : null,
    };
  });
}

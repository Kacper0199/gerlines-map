import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { dbApiSources } from "../sources.ts";
import type { FetchRecord, Outcome } from "../storage/sidecar.ts";
import { VirtualClock } from "../testing/virtual-clock.ts";
import {
  type CatchUpAnswer,
  CatchUpPacer,
  catchUpAnswer,
  catchUpPlans,
  catchUpStatus,
  countsAsFailure,
  IRIS_PLAN_SERVED_HOURS_BACK,
  MISSING_IN_A_ROW_ENDING_A_TURN,
  type OwedPlan,
  owedPlanHours,
  PLAN_CATCH_UP_PROVENANCE,
  PLAN_CATCH_UP_TRIES,
  recentRecords,
} from "./plan-catch-up.ts";

const HOUR = 3_600_000;
const FIXTURES = fileURLToPath(
  new URL("../../test/fixtures/db-apis/plan-catch-up", import.meta.url),
);
const BASE = "https://apis.deutschebahn.com/db-api-marketplace/apis/timetables/v1/plan/8000105";
const credentials = { dbCredentials: { clientId: "made-up-id", apiKey: "made-up-key" } };
const frankfurt = dbApiSources(credentials).find((source) => source.id === "db-iris-plan-8000105");
if (!frankfurt?.catchUp) throw new Error("the Frankfurt plan source has no catch-up");
const frankfurtCatchUp = frankfurt.catchUp;
const slotOf = (owed: readonly OwedPlan[]) => owed.map((item) => item.url.slice(BASE.length + 1));

function record(
  url: string,
  outcome: Outcome,
  status: number | null,
  startedAt = "2026-11-13T00:00:00.000Z",
): FetchRecord {
  return {
    v: 1,
    type: "fetch",
    source: "db-iris-plan-8000105",
    run: "0199f000-0000-7000-8000-000000000000",
    writer: "live",
    url,
    method: "GET",
    startedAt,
    observedAt: startedAt,
    durationMs: 30,
    outcome,
    status,
    headers: {},
  };
}

describe("owedPlanHours", () => {
  it("owes Frankfurt Hbf's eight plan hours 13:00 to 20:00 at the wake of 2026-11-12, the one that leaves DB's window first at the head, from the recorded sidecars", async () => {
    const wake = Date.parse("2026-11-12T17:08:38.300Z");
    const owed = await frankfurtCatchUp.owed(FIXTURES, "db-iris-plan-8000105", wake);
    expect(slotOf(owed)).toEqual([
      "261112/13",
      "261112/14",
      "261112/15",
      "261112/16",
      "261112/17",
      "261112/18",
      "261112/19",
      "261112/20",
    ]);
    const records = await recentRecords(FIXTURES, "db-iris-plan-8000105", wake);
    expect(records.length).toBe(32);
  });

  it("owes every hour DB serves to a source without records: 13 back, the current one and those its polls asked ahead", () => {
    const now = Date.parse("2026-11-13T05:10:00Z");
    const owed = owedPlanHours({
      records: [],
      now,
      offsetMs: 36_000,
      planUrl: (hour) => `${BASE}/${new Date(hour).toISOString()}`,
    });
    expect(owed).toHaveLength(IRIS_PLAN_SERVED_HOURS_BACK + 1 + 3);
    expect(owed[0]?.hour).toBe(Date.parse("2026-11-12T16:00:00Z"));
    expect(owed.at(-1)?.hour).toBe(Date.parse("2026-11-13T08:00:00Z"));
    const hours = owed.map((item) => item.hour);
    expect(hours).toEqual([...hours].sort((a, b) => a - b));
    const early = owedPlanHours({
      records: [],
      now: Date.parse("2026-11-13T05:00:20Z"),
      offsetMs: 36_000,
      planUrl: (hour) => String(hour),
    });
    expect(early.at(-1)?.hour).toBe(Date.parse("2026-11-13T07:00:00Z"));
  });

  it("leaves out a stored hour, a 404 or 410 for an hour 12 hours old or more, and an hour given up after three answers that were neither", () => {
    const now = Date.parse("2026-11-13T05:10:00Z");
    const url = (slot: string) => `${BASE}/${slot}`;
    const asked = "2026-11-13T05:05:00.000Z";
    const records = [
      record(url("261113/09"), "stored", 200),
      record(url("261113/08"), "not-modified", 304),
      record(url("261112/17"), "http-error", 404, asked),
      record(url("261112/18"), "http-error", 410, asked),
      ...Array.from({ length: PLAN_CATCH_UP_TRIES }, () =>
        record(url("261113/05"), "invalid", 200),
      ),
      record(url("261113/04"), "invalid", 200),
      record(url("261113/04"), "too-large", 200),
      record(url("261113/03"), "failure", null),
      record(url("261113/03"), "http-error", 429),
      record(url("261113/03"), "http-error", 503),
      record(url("261113/03"), "http-error", 408),
    ];
    const owed = owedPlanHours({
      records,
      now,
      offsetMs: 36_000,
      planUrl: (hour) => url(slotKeyOf(hour)),
    });
    const slots = slotOf(owed);
    expect(slots.slice(-5)).toEqual([
      "261113/02",
      "261113/03",
      "261113/04",
      "261113/06",
      "261113/07",
    ]);
    const givenUp = owedPlanHours({
      records: [...records, record(url("261113/04"), "http-error", 400)],
      now,
      offsetMs: 36_000,
      planUrl: (hour) => url(slotKeyOf(hour)),
    });
    expect(slotOf(givenUp)).not.toContain("261113/04");
    expect(slotOf(givenUp)).toContain("261113/03");
    for (const gone of ["261113/09", "261113/08", "261112/17", "261112/18", "261113/05"]) {
      expect(slots).not.toContain(gone);
    }
  });

  it("counts a 404 for an hour younger than 12 hours as one of its tries, so a short run of 404s writes off nothing", () => {
    const now = Date.parse("2026-11-13T05:10:00Z");
    const url = (slot: string) => `${BASE}/${slot}`;
    const young = (status: number) =>
      record(url("261112/22"), "http-error", status, "2026-11-13T05:05:00.000Z");
    const owedWith = (records: readonly FetchRecord[]) =>
      slotOf(
        owedPlanHours({ records, now, offsetMs: 36_000, planUrl: (hour) => url(slotKeyOf(hour)) }),
      );
    expect(owedWith([young(404)])).toContain("261112/22");
    expect(owedWith([young(404), young(410)])).toContain("261112/22");
    expect(owedWith([young(404), young(404), young(410)])).not.toContain("261112/22");
    expect(PLAN_CATCH_UP_TRIES).toBe(3);
  });

  it("asks the repeated autumn hour 02:00 once and never a spring hour twice", () => {
    const autumn = owedPlanHours({
      records: [],
      now: Date.parse("2026-10-25T05:10:00Z"),
      offsetMs: 0,
      planUrl: (hour) => `${BASE}/${slotKeyOf(hour)}`,
    });
    const slots = slotOf(autumn);
    expect(slots.filter((slot) => slot === "261025/02")).toHaveLength(1);
    expect(new Set(slots).size).toBe(slots.length);
    expect(slots).toContain("261025/01");
    expect(slots).toContain("261025/03");
  });
});

function slotKeyOf(hour: number): string {
  const local = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin",
    year: "2-digit",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(hour));
  const part = (type: string) => local.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}${part("month")}${part("day")}/${part("hour")}`;
}

describe("CatchUpPacer", () => {
  const start = Date.parse("2026-11-13T05:00:00Z");
  const pacing = { spacingMs: 20_000, coolDownMs: 60_000, quietWaitMs: 1_600 };

  it("grants one turn at a time, then the highest priority waiting, after the spacing or after the cool-down that a slow admission asks for", async () => {
    const clock = new VirtualClock(start);
    const pacer = new CatchUpPacer(pacing);
    const signal = new AbortController().signal;
    const granted: [number, number][] = [];
    const ask = (priority: number, waited: number) =>
      pacer.turn(clock, priority, start + HOUR, signal).then((grant) => {
        granted.push([priority, clock.now() - start]);
        void clock.sleep(100).then(() => grant?.done(waited));
      });
    const all = Promise.all([ask(1, 0), ask(3, 5_000), ask(2, 0), ask(3, 0)]);
    await clock.runUntil(start + 10 * 60_000);
    await all;
    expect(granted).toEqual([
      [1, 0],
      [3, 20_100],
      [3, 80_200],
      [2, 100_300],
    ]);
  });

  it("returns null at the waiter's next regular poll and when its signal aborts", async () => {
    const clock = new VirtualClock(start);
    const pacer = new CatchUpPacer(pacing);
    const stop = new AbortController();
    const first = await pacer.turn(clock, 9, start + HOUR, stop.signal);
    const late = pacer.turn(clock, 1, start + 5_000, stop.signal);
    const aborted = pacer.turn(clock, 2, start + HOUR, stop.signal);
    void clock.sleep(7_000).then(() => stop.abort());
    await clock.runUntil(start + 60_000);
    expect(first).not.toBeNull();
    expect(await late).toBeNull();
    expect(await aborted).toBeNull();
    expect(pacer.waiting).toBe(0);
  });
});

describe("catchUpPlans", () => {
  const start = Date.parse("2026-11-13T05:00:00Z");
  const owed: OwedPlan[] = [1, 2, 3, 4].map((hour) => ({ hour, url: `u${hour}` }));
  const quick = { spacingMs: 0, coolDownMs: 0, quietWaitMs: 1_600 };

  async function turn(answer: (url: string) => CatchUpAnswer["answer"]): Promise<string[]> {
    const clock = new VirtualClock(start);
    const asked: string[] = [];
    const sent = catchUpPlans({
      owed,
      pacer: new CatchUpPacer(quick),
      clock,
      until: start + HOUR,
      signal: new AbortController().signal,
      held: () => false,
      fetch: async (url) => {
        asked.push(url);
        return { waitedMs: 0, answer: answer(url) };
      },
    });
    await clock.runUntil(start + 60_000);
    expect(await sent).toBe(asked.length);
    return asked;
  }

  it("asks each owed hour in order, goes on after an hour DB no longer serves, and stops at any other failure", async () => {
    expect(await turn(() => "served")).toEqual(["u1", "u2", "u3", "u4"]);
    expect(
      await turn((url) => (url === "u1" || url === "u2" ? "not-available" : "served")),
    ).toEqual(["u1", "u2", "u3", "u4"]);
    expect(await turn((url) => (url === "u2" ? "failed" : "served"))).toEqual(["u1", "u2"]);
    expect(await turn((url) => (url === "u1" ? "not-available" : "failed"))).toEqual(["u1", "u2"]);
  });

  it("goes on after one or two young 404s in a row and ends the turn at the third", async () => {
    const missing = (urls: readonly string[]) => (url: string) =>
      urls.includes(url) ? ("missing" as const) : ("served" as const);
    expect(await turn(missing(["u1", "u2"]))).toEqual(["u1", "u2", "u3", "u4"]);
    expect(await turn(missing(["u1", "u3"]))).toEqual(["u1", "u2", "u3", "u4"]);
    expect(await turn(missing(["u1", "u2", "u3"]))).toEqual(["u1", "u2", "u3"]);
    expect(MISSING_IN_A_ROW_ENDING_A_TURN).toBe(3);
  });

  it("gives the pacer's next turn to the hour that leaves DB's window soonest, whichever source owes it", async () => {
    const clock = new VirtualClock(start);
    const pacer = new CatchUpPacer({ spacingMs: 12_000, coolDownMs: 20_000, quietWaitMs: 1_600 });
    const signal = new AbortController().signal;
    const asked: string[] = [];
    const source = (name: string, hours: readonly number[]) =>
      catchUpPlans({
        owed: hours.map((hour) => ({ hour: start - hour * HOUR, url: `${name}-${hour}h` })),
        pacer,
        clock,
        until: start + HOUR,
        signal,
        held: () => false,
        fetch: async (url) => {
          asked.push(url);
          await clock.sleep(50);
          return { waitedMs: 0, answer: "served" };
        },
      });
    const busy = await pacer.turn(clock, 0, start + HOUR, signal);
    const both = Promise.all([source("newer", [2, 1]), source("older", [12, 11, 3])]);
    void clock.sleep(1_000).then(() => busy?.done(0));
    await clock.runUntil(start + 10 * 60_000);
    await both;
    expect(asked).toEqual(["older-12h", "older-11h", "older-3h", "newer-2h", "newer-1h"]);
  });

  it("asks nothing while the recorder holds the source back", async () => {
    const clock = new VirtualClock(start);
    const sent = catchUpPlans({
      owed,
      pacer: new CatchUpPacer(quick),
      clock,
      until: start + HOUR,
      signal: new AbortController().signal,
      held: () => true,
      fetch: async () => ({ waitedMs: 0, answer: "served" }),
    });
    await clock.runUntil(start + 60_000);
    expect(await sent).toBe(0);
  });
});

describe("a catch-up answer and the source's failures", () => {
  const url = (slot: string) => `${BASE}/${slot}`;
  const catchUp = (slot: string, outcome: Outcome, status: number | null, retryAfter?: string) => ({
    ...record(url(slot), outcome, status, "2026-11-13T05:05:00.000Z"),
    provenance: PLAN_CATCH_UP_PROVENANCE,
    headers: retryAfter === undefined ? {} : { "retry-after": retryAfter },
  });

  it("counts every failed regular fetch, and a failed catch-up only when DB asked to slow down", () => {
    expect(countsAsFailure(record(url("261113/09"), "http-error", 404))).toBe(true);
    expect(countsAsFailure(record(url("261113/09"), "stored", 200))).toBe(false);
    expect(countsAsFailure(catchUp("261112/16", "http-error", 404))).toBe(false);
    expect(countsAsFailure(catchUp("261112/16", "failure", null))).toBe(false);
    expect(countsAsFailure(catchUp("261112/16", "http-error", 503))).toBe(false);
    expect(countsAsFailure(catchUp("261112/16", "http-error", 429))).toBe(true);
    expect(countsAsFailure(catchUp("261112/16", "http-error", 503, "120"))).toBe(true);
    expect(countsAsFailure(catchUp("261112/16", "stored", 200))).toBe(false);
  });

  it("tells a served hour, an hour DB no longer serves and a failure apart for the turn", () => {
    expect(catchUpAnswer(catchUp("261112/16", "stored", 200))).toBe("served");
    expect(catchUpAnswer(catchUp("261112/16", "unchanged", 200))).toBe("served");
    expect(catchUpAnswer(catchUp("261112/16", "not-modified", 304))).toBe("served");
    expect(catchUpAnswer(catchUp("261112/16", "http-error", 404))).toBe("not-available");
    expect(catchUpAnswer(catchUp("261112/16", "http-error", 410))).toBe("not-available");
    expect(catchUpAnswer(catchUp("261112/16", "http-error", 404, "120"))).toBe("failed");
    expect(catchUpAnswer(catchUp("261112/22", "http-error", 404))).toBe("missing");
    expect(catchUpAnswer(catchUp("261112/22", "http-error", 410))).toBe("missing");
    expect(catchUpAnswer(catchUp("261112/18", "http-error", 404))).toBe("not-available");
    for (const [outcome, status] of [
      ["failure", null],
      ["http-error", 408],
      ["http-error", 429],
      ["http-error", 500],
      ["http-error", 503],
      ["http-error", 400],
      ["http-error", 403],
      ["invalid", 200],
      ["too-large", 200],
    ] as const) {
      expect(catchUpAnswer(catchUp("261112/16", outcome, status)), `${outcome} ${status}`).toBe(
        "failed",
      );
    }
    expect(catchUpAnswer(null)).toBe("failed");
  });

  it("sums up for the status what is owed and the hours a catch-up found not available, in either order", () => {
    const newestFirst = [7, 6, 5].map((hours) => ({
      hour: Date.parse("2026-11-13T00:00:00Z") + hours * HOUR,
      url: "",
    }));
    expect(catchUpStatus([], newestFirst)).toEqual(catchUpStatus([], [...newestFirst].reverse()));
    const owed = [5, 6, 7].map((hours) => ({
      hour: Date.parse("2026-11-13T00:00:00Z") + hours * HOUR,
      url: "",
    }));
    const summary = catchUpStatus(
      [
        catchUp("261112/16", "http-error", 404),
        catchUp("261112/17", "http-error", 404),
        catchUp("261112/17", "http-error", 404),
        catchUp("261112/18", "http-error", 410),
        record(url("261112/19"), "http-error", 404),
        catchUp("261112/20", "http-error", 500),
        catchUp("261112/22", "http-error", 404),
      ],
      owed,
    );
    expect(summary).toEqual({
      owed: 3,
      newestOwed: "2026-11-13T07:00:00.000Z",
      oldestOwed: "2026-11-13T05:00:00.000Z",
      notAvailable: 3,
      newestNotAvailable: "2026-11-12T17:00:00.000Z",
    });
    expect(catchUpStatus([], [])).toEqual({
      owed: 0,
      newestOwed: null,
      oldestOwed: null,
      notAvailable: 0,
      newestNotAvailable: null,
    });
  });
});

import { Board, type BoardRow } from "@gerlines/schema";
import { describe, expect, it } from "vitest";
import { NEUTRAL_CAUSE } from "../causes.ts";
import { assembleBoard, callsOf } from "./assemble.ts";
import {
  ADDED,
  answerOf,
  EVENING,
  fixtureText,
  inputOf,
  MIDNIGHT,
  MOVED,
  REPLACED,
  type Recorded,
} from "./fixtures.test-support.ts";

const S19 = "805572946089679034-2611121723-12";
const ICE_28 = "-8932280174819851842-2611121541-6";
const ICE_INVENTED = "9999000000000000007-2611122053-10";
const IC_INVENTED = "-9999000000000000006-2611120857-26";
const RB_10438 = "8163619317220085532-2611121705-14";
const RE_10039 = "-6088731707356939215-2611121815-2";
const S6_56127 = "-1739595645994651322-2611121833-10";
const ICE_2909 = "-3205199237433997691-2611121636-4";
const S19_CHANGES_ONLY = "7063061437792056255-2611121732-8";

function board(
  recorded: readonly Recorded[],
  at: string,
  from: string,
  minutes = 60,
  edit: (text: string, file: string) => string = (text) => text,
): Board {
  const answers = recorded.map((item) => answerOf(item, edit(fixtureText(item.file), item.file)));
  return Board.parse(assembleBoard(inputOf(answers, at, from, minutes)));
}

const evening = (edit?: (text: string, file: string) => string) =>
  board([EVENING.plan, EVENING.changes], "2026-11-12T17:48:42Z", "2026-11-12T17:00:00Z", 60, edit);

/** An hour of the same answers around an invented row, whose times lie outside the evening. */
const inventedWindow = (from: string, edit?: (text: string, file: string) => string) =>
  board([EVENING.plan, EVENING.changes], "2026-11-12T17:48:42Z", from, 60, edit);

function row(rows: readonly BoardRow[], stopId: string): BoardRow {
  const found = rows.find((item) => item.stopId === stopId);
  if (!found) throw new Error(`no row for ${stopId}`);
  return found;
}

describe("the board of Köln Hbf, 18:00 to 19:00 on 2026-11-12, from the answers the mockup used", () => {
  const result = evening();

  it("lists each stop once per list, in planned order, a through train in both lists", () => {
    expect(result.departures.map((item) => item.stopId)).toEqual([
      ICE_2909,
      S19_CHANGES_ONLY,
      S19,
      ICE_28,
      RE_10039,
      S6_56127,
    ]);
    expect(result.arrivals.map((item) => item.stopId)).toEqual([
      IC_INVENTED,
      ICE_2909,
      S19_CHANGES_ONLY,
      S19,
      ICE_28,
      RB_10438,
      RE_10039,
      S6_56127,
    ]);
  });

  it("gives planned and expected times with the offset, and a delay only beside both", () => {
    expect(row(result.departures, S19)).toMatchObject({
      scheduledTime: "2026-11-12T17:01:00Z",
      predictedTime: "2026-11-12T17:02:00Z",
      delaySeconds: 60,
      state: "scheduled",
      destinationOrOrigin: "Troisdorf",
      train: { category: "S", number: "32012", line: "S19", filter: "S" },
      platform: { scheduled: "10 A-B", actual: "10 A-B", changed: false },
      planMissing: false,
      repeatedHour: false,
    });
    expect(row(result.arrivals, S19)).toMatchObject({
      scheduledTime: "2026-11-12T17:00:00Z",
      delaySeconds: 0,
      destinationOrOrigin: "Düren",
    });
  });

  it("tells a platform change from another sector of the same track", () => {
    expect(row(result.departures, ICE_28)).toMatchObject({
      state: "changed",
      delaySeconds: 540,
      platform: { scheduled: "5 A-C", actual: "4 A-C", changed: true },
      reasons: ["operational.crew"],
    });
    expect(row(result.departures, ICE_2909).platform).toEqual({
      scheduled: "7",
      actual: "7 D-G",
      changed: false,
    });
  });

  it("cancels a departure without an expected time and says the run goes on (it arrives, invented row)", () => {
    const invented = inventedWindow("2026-11-12T15:30:00Z");
    const departure = row(invented.departures, IC_INVENTED);
    expect(departure).toMatchObject({
      state: "cancelled",
      cancelledScope: "stop",
      cancelledAt: "2026-11-12T14:47:00Z",
      predictedTime: null,
      delaySeconds: null,
      destinationOrOrigin: "Beispielstadt Nord",
    });
    expect(departure.calls.every((call) => call.state === "cancelled")).toBe(true);
    expect(row(invented.arrivals, IC_INVENTED)).toMatchObject({
      state: "scheduled",
      cancelledScope: null,
      predictedTime: "2026-11-12T17:40:00Z",
      delaySeconds: 118 * 60,
    });
  });

  it("follows a changed path: added calls and the new destination", () => {
    const departure = row(result.departures, S6_56127);
    expect(departure.state).toBe("changed");
    expect(departure.destinationOrOrigin).toBe("Bergisch Gladbach");
    expect(departure.calls.slice(-3)).toEqual([
      { name: "Köln-Dellbrück", state: "scheduled" },
      { name: "Duckterath", state: "added" },
      { name: "Bergisch Gladbach", state: "added" },
    ]);
    expect(departure.reasons).toEqual(["construction", "operational.congestion"]);
  });

  it("leaves out a call the feed hides and counts it", () => {
    expect(result.departures.some((item) => item.stopId === RB_10438)).toBe(false);
    expect(row(result.arrivals, RB_10438).scheduledTime).toBe("2026-11-12T17:12:00Z");
    expect(result.hiddenCalls).toBe(1);
  });

  it("lists a stop the plan answer holds twice once", () => {
    expect(result.departures.filter((item) => item.stopId === RE_10039)).toHaveLength(1);
    expect(result.arrivals.filter((item) => item.stopId === RE_10039)).toHaveLength(1);
  });

  it("lists stops of the changes alone with what they give and nothing guessed", () => {
    expect(row(result.departures, S19_CHANGES_ONLY)).toMatchObject({
      planMissing: true,
      scheduledTime: null,
      predictedTime: "2026-11-12T17:01:00Z",
      delaySeconds: null,
      train: { category: null, number: null, line: "S19", filter: null },
      platform: { scheduled: null, actual: null, changed: false },
      destinationOrOrigin: null,
      calls: [],
      state: "scheduled",
    });
    expect(row(result.departures, ICE_2909)).toMatchObject({
      planMissing: true,
      scheduledTime: "2026-11-12T16:53:00Z",
      predictedTime: "2026-11-12T17:12:00Z",
      train: { category: "ICE", number: "2909" },
    });
  });

  it("says when its data was fetched and names the source and licence", () => {
    expect(result.realtime).toEqual({
      state: "current",
      knownAt: "2026-11-12T17:48:42Z",
      ageSeconds: 0,
      freshSeconds: 600,
      maxAgeSeconds: 7200,
      answers: [{ eva: 8000207, knownAt: "2026-11-12T17:48:42Z", held: "stops", stops: 9 }],
    });
    expect(result.coverage.state).toBe("complete");
    expect(result.planSlots.filter((slot) => slot.inWindow)).toEqual([
      {
        date: "2026-11-12",
        hour: 18,
        eva: 8000207,
        inWindow: true,
        knownAt: "2026-11-12T17:48:41Z",
        held: "stops",
        stops: 8,
      },
    ]);
    expect(result.knownAt).toBe("2026-11-12T17:48:42Z");
    expect(result.station).toEqual({ eva: 8000207, name: "Köln Hbf", evas: [8000207] });
    expect(result.source).toMatchObject({
      id: "db-iris",
      name: "DB Timetables",
      licence: { id: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
      attribution: "Deutsche Bahn AG",
      holders: [{ name: "Deutsche Bahn AG", role: "publisher" }],
    });
  });

  it("is the same board whatever order the answers come in, and the same when made again", () => {
    const again = board(
      [EVENING.changes, EVENING.plan],
      "2026-11-12T17:48:42Z",
      "2026-11-12T17:00:00Z",
    );
    expect(JSON.stringify(again)).toBe(JSON.stringify(result));
    expect(JSON.stringify(evening())).toBe(JSON.stringify(result));
  });
});

describe("the window's edges", () => {
  const at = "2026-11-12T18:48:42+01:00";
  const edges = (from: string, minutes: number) =>
    board([EVENING.plan, EVENING.changes], at, from, minutes);

  it("takes a row scheduled or predicted at exactly from", () => {
    const result = edges("2026-11-12T18:01:00+01:00", 10);
    expect(result.departures.map((item) => item.stopId)).toEqual([S19_CHANGES_ONLY, S19]);
    expect(row(result.departures, S19).scheduledTime).toBe(result.window.from);
    expect(row(result.departures, S19_CHANGES_ONLY).predictedTime).toBe(result.window.from);
  });

  it("leaves out a row scheduled at exactly to", () => {
    const result = edges("2026-11-12T18:01:00+01:00", 10);
    expect(result.window.to).toBe("2026-11-12T17:11:00Z");
    expect(row(result.arrivals, ICE_28).scheduledTime).toBe("2026-11-12T17:06:00Z");
    expect(result.departures.some((item) => item.stopId === ICE_28)).toBe(false);
  });

  it("places a cancelled row by its scheduled time, never by the feed's last changed time", () => {
    const late = edges("2026-11-12T18:35:00+01:00", 10);
    expect(late.departures.some((item) => item.stopId === IC_INVENTED)).toBe(false);
    expect(row(late.arrivals, IC_INVENTED).predictedTime).toBe("2026-11-12T17:40:00Z");
    const scheduled = edges("2026-11-12T16:50:00+01:00", 1);
    expect(scheduled.departures.map((item) => item.stopId)).toEqual([IC_INVENTED]);
  });
});

describe("the neutral class on a board", () => {
  const neutralIds = ["invented-message-22", "invented-message-16"];

  const INTERLOCKING = 'id="invented-message-19" t="d" c="40"';

  it("gives a cause that involves persons as the neutral code and nothing else of its message", () => {
    const late = inventedWindow("2026-11-12T21:30:00Z");
    const early = inventedWindow("2026-11-12T15:30:00Z");
    expect(row(late.departures, ICE_INVENTED).reasons).toEqual([NEUTRAL_CAUSE]);
    expect(row(early.departures, IC_INVENTED).reasons).toEqual([
      "infrastructure.interlocking",
      NEUTRAL_CAUSE,
    ]);
    const text = JSON.stringify([late, early]);
    for (const id of neutralIds) expect(text).not.toContain(id);
    expect(text).not.toMatch(/"(code|priority|validFrom|validTo|messageId|messages)"/);
  });

  it("applies the class by cause whatever the message type (invented row: a police category)", () => {
    const result = inventedWindow("2026-11-12T15:30:00Z", (text) =>
      text.replaceAll(INTERLOCKING, 'id="invented-message-19" t="h" cat="POLIZEIEINSATZ"'),
    );
    expect(row(result.departures, IC_INVENTED).reasons).toEqual([NEUTRAL_CAUSE]);
    expect(row(result.departures, IC_INVENTED).notes).toEqual([]);
  });

  it.each(["13", "67"])(
    "gives the police code %s as the neutral code and nothing else (invented row, D-103)",
    (code) => {
      const result = inventedWindow("2026-11-12T15:30:00Z", (text) =>
        text.replaceAll(INTERLOCKING, `id="invented-message-19" t="d" c="${code}"`),
      );
      expect(row(result.departures, IC_INVENTED).reasons).toEqual([NEUTRAL_CAUSE]);
      expect(JSON.stringify(result)).not.toMatch(
        /external\.authority|operational\.border_control|"(code|messageId|messages)"/,
      );
    },
  );

  it("drops a message outside its validity and a deleted one (edited real answer)", () => {
    const result = evening((text) =>
      text
        .replace(
          'from="2606112100" to="2611160400" cat="BAUARBEITEN" ts="2611121509" ts-tts="26-11-12 15:09:38.235"',
          'from="2611130600" to="2611160400" cat="BAUARBEITEN" ts="2611121509" ts-tts="26-11-12 15:09:38.235"',
        )
        .replaceAll('t="d" c="51"', 't="d" c="51" del="1"'),
    );
    expect(row(result.departures, S19).reasons).toEqual([]);
    expect(row(result.departures, ICE_28).reasons).toEqual([]);
  });
});

describe("a board as known at an instant", () => {
  it("never shows what was fetched after it", () => {
    const beforeChanges = board(
      [EVENING.plan, EVENING.changes],
      "2026-11-12T17:48:41.500Z",
      "2026-11-12T17:00:00Z",
    );
    expect(beforeChanges.realtime).toMatchObject({ state: "none", knownAt: null });
    expect(beforeChanges.departures.every((item) => item.predictedTime === null)).toBe(true);
    expect(row(beforeChanges.departures, ICE_28)).toMatchObject({
      state: "scheduled",
      platform: { scheduled: "5 A-C", actual: "5 A-C", changed: false },
      reasons: [],
    });
    const beforePlan = board(
      [EVENING.plan, EVENING.changes],
      "2026-11-12T17:48:40Z",
      "2026-11-12T17:00:00Z",
    );
    expect(beforePlan.departures).toEqual([]);
    expect(beforePlan.knownAt).toBeNull();
  });

  it("shows a path change only from the answer that first holds it", () => {
    const answers = [MIDNIGHT.plan23, MIDNIGHT.plan00, MIDNIGHT.early, MIDNIGHT.late];
    const id = "-1789962302144368302-2611122242-4";
    const early = board(answers, "2026-11-12T22:20:00Z", "2026-11-12T22:20:00Z");
    expect(row(early.arrivals, id)).toMatchObject({
      state: "scheduled",
      predictedTime: "2026-11-12T22:57:00Z",
      platform: { scheduled: "5 A-C", actual: "5 D-G", changed: false },
    });
    expect(early.realtime.knownAt).toBe("2026-11-12T22:18:09Z");
    const late = board(answers, "2026-11-12T22:46:00Z", "2026-11-12T22:20:00Z");
    expect(row(late.arrivals, id).state).toBe("changed");
    expect(row(late.arrivals, id).calls).toEqual([
      { name: "Düsseldorf Hbf", state: "scheduled" },
      { name: "Neuss Hbf", state: "cancelled" },
      { name: "Dormagen", state: "cancelled" },
    ]);
  });

  it("marks changes older than ten minutes as stale and does not apply them after two hours", () => {
    const answers = [MIDNIGHT.plan23, MIDNIGHT.plan00, MIDNIGHT.late];
    const stale = board(answers, "2026-11-12T22:56:10Z", "2026-11-12T22:50:00Z");
    expect(stale.realtime).toMatchObject({ state: "stale", ageSeconds: 660 });
    const input = inputOf(
      answers.map((item) => answerOf(item)),
      "2026-11-13T00:45:10Z",
      "2026-11-12T22:50:00Z",
      60,
    );
    const old = Board.parse(assembleBoard({ ...input, changes: [] }));
    expect(old.realtime).toMatchObject({ state: "none", knownAt: null, ageSeconds: null });
    expect(old.departures.every((item) => item.predictedTime === null)).toBe(true);
  });
});

describe("midnight", () => {
  const answers = [MIDNIGHT.plan23, MIDNIGHT.plan00, MIDNIGHT.late];
  const result = board(answers, "2026-11-12T22:46:00Z", "2026-11-12T22:40:00Z");

  it("reads the plans of both days and keeps the rows in time order across the date change", () => {
    const times = result.departures.map((item) => item.scheduledTime);
    expect(times).toEqual([...times].sort());
    expect(times).toEqual([
      "2026-11-12T22:31:00Z",
      "2026-11-12T22:56:00Z",
      "2026-11-12T22:57:00Z",
      "2026-11-12T23:07:00Z",
      "2026-11-12T23:14:00Z",
      "2026-11-12T23:17:00Z",
    ]);
    expect(result.window).toEqual({
      from: "2026-11-12T22:40:00Z",
      to: "2026-11-12T23:40:00Z",
      minutes: 60,
    });
  });

  it("gives a delay across midnight and an early arrival as a negative delay", () => {
    expect(row(result.departures, "9196165267678705306-2611122028-22")).toMatchObject({
      scheduledTime: "2026-11-12T22:57:00Z",
      predictedTime: "2026-11-12T23:16:00Z",
      delaySeconds: 19 * 60,
      reasons: ["operational.overtaking"],
    });
    expect(row(result.arrivals, "5926473462606976417-2611121926-11")).toMatchObject({
      train: { category: "ICE", number: "619" },
      scheduledTime: "2026-11-12T23:11:00Z",
      predictedTime: "2026-11-12T23:08:00Z",
      delaySeconds: -180,
      notes: ["quality.catering"],
    });
  });

  it("lists a train planned before the window that is expected inside it", () => {
    expect(row(result.departures, "-1789962302144368302-2611122242-4")).toMatchObject({
      scheduledTime: "2026-11-12T22:31:00Z",
      predictedTime: "2026-11-12T23:00:00Z",
    });
  });
});

describe("an added call", () => {
  it("is added, with the plan the changes repeat and without a plan answer", () => {
    const result = board([ADDED], "2026-11-12T20:27:10Z", "2026-11-12T20:00:00Z");
    expect(row(result.departures, "2721476196163475506-2611121613-100")).toMatchObject({
      state: "added",
      planMissing: true,
      train: { category: "ICE", number: "620", line: null, filter: "F" },
      scheduledTime: "2026-11-12T19:24:00Z",
      predictedTime: "2026-11-12T20:34:00Z",
      delaySeconds: 70 * 60,
      destinationOrOrigin: "Dortmund Hbf",
      reasons: ["operational.rolling_stock"],
    });
    expect(row(result.arrivals, "2721476196163475506-2611121613-100").calls.at(-1)).toEqual({
      name: "Köln Messe/Deutz Gl.11-12",
      state: "cancelled",
    });
  });
});

describe("a cancelled run (edited real answer: both calls of RE 10039 cancelled, both paths empty)", () => {
  it("says the run is cancelled, not only the stop", () => {
    const result = evening((text, file) =>
      file.includes("fchg")
        ? text
            .replace(
              '<ar ct="2611121823" l="RE22">',
              '<ar ct="2611121823" l="RE22" cs="c" clt="2611121700" cpth="">',
            )
            .replace(
              '<dp ct="2611121826" l="RE22">',
              '<dp ct="2611121826" l="RE22" cs="c" clt="2611121700" cpth="">',
            )
        : text,
    );
    for (const list of [result.departures, result.arrivals]) {
      expect(row(list, RE_10039)).toMatchObject({
        state: "cancelled",
        cancelledScope: "run",
        cancelledAt: "2026-11-12T16:00:00Z",
        predictedTime: null,
      });
    }
  });
});

describe("a train planned under two IRIS trips (Dortmund Hbf, EUR 9471, the older trip cancelled whole)", () => {
  it("lists the train once, by the trip that runs, and counts the replaced one", () => {
    const result = board(
      [REPLACED.plan, REPLACED.changes],
      "2026-11-12T22:30:00Z",
      "2026-11-12T21:30:00Z",
    );
    expect(result.arrivals.map((item) => item.stopId)).toEqual([
      "-6825751764758464702-2611121752-9",
    ]);
    expect(result.arrivals[0]).toMatchObject({
      train: { category: "EUR", number: "9471" },
      scheduledTime: "2026-11-12T21:40:00Z",
      predictedTime: "2026-11-12T22:31:00Z",
      state: "scheduled",
    });
    expect(result.replacedCalls).toBe(1);
  });

  it("keeps the cancelled trip when no other trip of the train runs (edited real answer: running trip removed)", () => {
    const result = board(
      [REPLACED.plan, REPLACED.changes],
      "2026-11-12T22:30:00Z",
      "2026-11-12T21:30:00Z",
      60,
      (text) => text.replace(/<s id="-6825751764758464702-2611121752-9"[\s\S]*?<\/s>/, ""),
    );
    expect(result.arrivals).toHaveLength(1);
    expect(result.arrivals[0]).toMatchObject({
      stopId: "-6825751764758464702-2611121753-8",
      state: "cancelled",
      cancelledScope: "run",
      cancelledAt: "2026-11-12T13:37:00Z",
    });
    expect(result.replacedCalls).toBe(0);
  });
});

describe("a call moved between two station numbers (RE 4267, Frankfurt(M) Flughafen, 2026-11-11)", () => {
  const answers = [MOVED.plan, MOVED.regional, MOVED.longDistance].map((item) => answerOf(item));
  const result = Board.parse(
    assembleBoard(inputOf(answers, "2026-11-11T19:28:30Z", "2026-11-11T19:30:00Z", 60, 8070003)),
  );

  it("is one row on the added stop with the scheduled platform of the cancelled one, in both lists", () => {
    for (const [list, scheduledTime, predictedTime, delaySeconds] of [
      [result.arrivals, "2026-11-11T19:34:00Z", "2026-11-11T19:40:00Z", 360],
      [result.departures, "2026-11-11T19:36:00Z", "2026-11-11T19:41:00Z", 300],
    ] as const) {
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        stopId: "2805882215028788438-2611111902-100",
        eva: 8070003,
        train: { category: "RE", number: "4267", line: "RE2" },
        scheduledTime,
        predictedTime,
        delaySeconds,
        platform: { scheduled: "Regio 1", actual: "5", changed: true },
        state: "changed",
        cancelledScope: null,
        planMissing: false,
      });
    }
    expect(result.movedCalls).toBe(2);
  });

  it("leaves both stops as they are when the scheduled times differ (edited real answer)", () => {
    const edited = [MOVED.plan, MOVED.regional, MOVED.longDistance].map((item) =>
      answerOf(
        item,
        fixtureText(item.file).replace('pt="2611112036" ps="a"', 'pt="2611112037" ps="a"'),
      ),
    );
    const apart = Board.parse(
      assembleBoard(inputOf(edited, "2026-11-11T19:28:30Z", "2026-11-11T19:30:00Z", 60, 8070003)),
    );
    expect(apart.departures.map((row) => row.state).sort()).toEqual(["added", "cancelled"]);
    expect(apart.arrivals).toHaveLength(1);
    expect(apart.movedCalls).toBe(1);
  });
});

describe("callsOf", () => {
  it("merges the planned and the current path in running order", () => {
    expect(callsOf(["A", "B", "C"], ["A", "X", "C"])).toEqual([
      { name: "A", state: "scheduled" },
      { name: "X", state: "added" },
      { name: "B", state: "cancelled" },
      { name: "C", state: "scheduled" },
    ]);
    expect(callsOf(["A", "B"], [])).toEqual([
      { name: "A", state: "cancelled" },
      { name: "B", state: "cancelled" },
    ]);
    expect(callsOf(null, ["A"])).toEqual([{ name: "A", state: null }]);
    expect(callsOf(["A"], null)).toEqual([{ name: "A", state: "scheduled" }]);
    expect(callsOf(null, null)).toEqual([]);
  });
});

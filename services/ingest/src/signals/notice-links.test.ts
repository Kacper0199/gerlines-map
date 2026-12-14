import { readFileSync } from "node:fs";
import { serviceInstant } from "@gerlines/schema/service-day";
import { describe, expect, it } from "vitest";
import { parseIrisTimetable } from "../db-apis/iris.ts";
import { Matcher } from "../realtime/matcher.ts";
import { type StaticTrip, Timetable } from "../realtime/timetable.ts";
import { LinkBook, type LinkRow } from "./notice-links.ts";

const DATE = "2026-11-11";
const H = 3600;
const place = (eva: number) => `00000000-0000-5000-8000-${String(eva).padStart(12, "0")}`;
const FRANKFURT = 8000105;
const MANNHEIM = 8000244;
const KARLSRUHE = 8000191;
const evas = [FRANKFURT, MANNHEIM, KARLSRUHE];

function trip(
  tripKey: string,
  stops: number[],
  times: number[],
  extra: Partial<StaticTrip>,
): StaticTrip {
  return {
    tripKey,
    routeKey: "R",
    serviceKey: "S",
    operatorId: "op",
    trainNumber: null,
    categoryCode: "rfast",
    isForeign: false,
    stopPoints: stops.map((eva) => `p${eva}`),
    stopPlaces: stops.map(place),
    stopSequences: Int32Array.from(stops, (_, index) => index),
    arrivals: Int32Array.from(times),
    departures: Int32Array.from(times, (time) => time + 60),
    ...extra,
  };
}

function matcher(trips: StaticTrip[]): Matcher {
  return new Matcher(
    new Timetable({
      feedVersionId: 2,
      feedVersion: "v2",
      publishedOn: "2026-11-02",
      trips,
      calendars: new Map([
        [
          "S",
          {
            weekdays: 127,
            startDate: "2026-11-01",
            endDate: "2026-12-12",
            added: new Set(),
            removed: new Set(),
          },
        ],
      ]),
      routes: new Map(),
      stopPoints: new Map(
        evas.map((eva) => [`p${eva}`, { stopPlaceId: place(eva), platform: null }]),
      ),
      stopPlaces: new Map(
        evas.map((eva) => [
          place(eva),
          {
            name: String(eva),
            eva,
            uic: null,
            lon: null,
            lat: null,
            countryCode: "DE",
            dhid: null,
          },
        ]),
      ),
      delfiStopPoints: new Map(),
      delfiStopPlaces: new Map(),
    }),
  );
}

/** IRIS local time (`YYMMDDHHmm`, CET in November) of seconds after midnight of the service day. */
function irisTime(seconds: number): string {
  const local = new Date(serviceInstant(DATE, seconds) + 3_600_000);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${String(local.getUTCFullYear()).slice(2)}${two(local.getUTCMonth() + 1)}${two(local.getUTCDate())}${two(local.getUTCHours())}${two(local.getUTCMinutes())}`;
}

function answer(eva: number, body: string) {
  return parseIrisTimetable(
    Buffer.from(`<timetable station="S${eva}" eva="${eva}">${body}</timetable>`),
    eva,
  ).stops;
}

const T0 = Date.parse("2026-11-11T05:00:00Z");
const RE_TRIP = "-7001-2611110900";
const RE = trip("RE4543", [MANNHEIM, KARLSRUHE, FRANKFURT], [9 * H, 10 * H, 11 * H], {
  trainNumber: "4543",
});
const label = `<tl f="N" t="p" o="800" c="RE" n="4543"/>`;

function book(): LinkBook {
  const links = new LinkBook();
  links.add(
    answer(MANNHEIM, `<s id="${RE_TRIP}-1">${label}<dp pt="${irisTime(9 * H + 60)}" pp="3"/></s>`),
    T0,
  );
  links.add(
    answer(FRANKFURT, `<s id="${RE_TRIP}-7">${label}<ar pt="${irisTime(11 * H)}" pp="9"/></s>`),
    T0 + 3_600_000,
  );
  links.add(
    answer(FRANKFURT, `<s id="${RE_TRIP}-7"><m id="r1" t="d" c="43"/></s>`),
    T0 + 7_200_000,
  );
  return links;
}

const byKey = (rows: readonly LinkRow[]) => new Map(rows.map((row) => [row.stopKey, row]));

describe("LinkBook", () => {
  it("links every IRIS stop of a regional trip by train number with its stop index", () => {
    const rows = byKey(book().link(matcher([RE]), RE_TRIP));
    const run = matcher([RE]).timetable.runsOn(DATE).get("RE4543");
    expect(rows.get(`${RE_TRIP}-1`)).toMatchObject({
      serviceDate: DATE,
      outcome: "linked",
      tripInstanceId: run?.instanceId,
      stopIndex: 0,
      method: "train_number",
      decidedBy: "only_candidate",
      competitors: 0,
      reason: null,
    });
    expect(rows.get(`${RE_TRIP}-7`)).toMatchObject({ outcome: "linked", stopIndex: 2 });
  });

  it("dates a link from the first answer after which the match no longer changed, a stop from its own", () => {
    const rows = byKey(book().link(matcher([RE]), RE_TRIP));
    expect(rows.get(`${RE_TRIP}-1`)?.knownAt).toBe(T0);
    expect(rows.get(`${RE_TRIP}-7`)?.knownAt).toBe(T0 + 3_600_000);
  });

  it("dates a link from the answer that settled it when an earlier answer matched another train", () => {
    const early = trip("RE4543x", [MANNHEIM, KARLSRUHE], [9 * H, 9 * H + 1800], {
      trainNumber: "4543",
      operatorId: "other",
    });
    const rows = byKey(book().link(matcher([RE, early]), RE_TRIP));
    const run = matcher([RE]).timetable.runsOn(DATE).get("RE4543");
    expect(rows.get(`${RE_TRIP}-1`)).toMatchObject({
      outcome: "linked",
      tripInstanceId: run?.instanceId,
      decidedBy: "more_stops",
      knownAt: T0 + 3_600_000,
    });
  });

  it("places a stop that only a change answer named, by its station", () => {
    const links = book();
    links.add(
      answer(KARLSRUHE, `<s id="${RE_TRIP}-4"><m id="r2" t="q" c="80"/></s>`),
      T0 + 9_000_000,
    );
    const row = byKey(links.link(matcher([RE]), RE_TRIP)).get(`${RE_TRIP}-4`);
    expect(row).toMatchObject({ outcome: "linked", stopIndex: 1, knownAt: T0 + 9_000_000 });
  });

  it("links nothing when two trains of the number cannot be told apart, and says so", () => {
    const twin = { ...RE, tripKey: "RE4543b", operatorId: "other" };
    const rows = book().link(matcher([RE, twin]), RE_TRIP);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({
        outcome: "contested",
        tripInstanceId: null,
        stopIndex: null,
        method: null,
        competitors: 2,
        reason: "ambiguous_train_number",
      });
    }
  });

  it("links nothing when the run was chosen only by the kind IRIS names", () => {
    const ice = trip("ICE4543", [MANNHEIM, KARLSRUHE, FRANKFURT], [9 * H, 10 * H, 11 * H], {
      trainNumber: "4543",
      categoryCode: "hsr",
      operatorId: "other",
    });
    const rows = book().link(matcher([RE, ice]), RE_TRIP);
    for (const row of rows) {
      expect(row).toMatchObject({
        outcome: "contested",
        tripInstanceId: null,
        method: "train_number",
        decidedBy: "kind",
        competitors: 1,
        reason: "chosen_by_kind",
      });
    }
  });

  it("keeps a stop the matched run does not call at unlinked", () => {
    const links = book();
    links.add(answer(8000096, `<s id="${RE_TRIP}-0"><m id="r3" t="d" c="43"/></s>`), T0 + 60_000);
    const row = byKey(links.link(matcher([RE]), RE_TRIP)).get(`${RE_TRIP}-0`);
    expect(row).toMatchObject({
      outcome: "unplaced",
      tripInstanceId: null,
      method: "train_number",
      reason: "stop_not_on_run",
    });
  });

  it("gives the matcher's reason when nothing matched", () => {
    const rows = book().link(matcher([]), RE_TRIP);
    expect(rows.map((row) => [row.outcome, row.reason])).toEqual([
      ["unmatched", "train_number_not_in_timetable"],
      ["unmatched", "train_number_not_in_timetable"],
    ]);
  });

  it("lists the trips that start on the given days", () => {
    const links = book();
    links.add(answer(FRANKFURT, `<s id="-9-2611120030-2"><ar pt="2611120035"/></s>`), T0);
    expect(links.tripsStartingOn(new Set([DATE]))).toEqual([RE_TRIP]);
    expect(links.tripsStartingOn(new Set(["2026-11-12"]))).toEqual(["-9-2611120030"]);
  });
});

describe("LinkBook on the recorded Frankfurt answers", () => {
  const PLAN = readFileSync(
    new URL("../../test/fixtures/signals/iris-plan-8000105-20261111T040107Z.xml", import.meta.url),
    "utf8",
  );
  const STOP = "-3780156030550027616-2611110639-22";
  const TRIP_ID = "-3780156030550027616-2611110639";
  const RB = trip("RB15444", [MANNHEIM, FRANKFURT], [7 * H, 8 * H + 780], {
    trainNumber: "15444",
    categoryCode: "reg",
  });
  const EARLY = Date.parse("2026-11-11T03:01:07Z");
  const RECORDED = Date.parse("2026-11-11T04:01:07Z");
  const read = (xml: string, at: number) =>
    parseIrisTimetable(Buffer.from(xml), FRANKFURT, at).stops;

  it("dates a link from the answer that corrected a planned time, not from the stop's first sighting", () => {
    const links = new LinkBook();
    links.add(read(PLAN.replace('pt="2611110813"', 'pt="2611110713"'), EARLY), EARLY);
    links.add(read(PLAN, RECORDED), RECORDED);
    const [row] = links.link(matcher([RB]), TRIP_ID);
    expect(row).toMatchObject({ stopKey: STOP, outcome: "linked", knownAt: RECORDED });
  });

  it("dates a link from the answer that named the train's own number, not from an earlier display name", () => {
    const links = new LinkBook();
    const unlabelled = PLAN.replace(/<tl [^>]*\/>/, "").replace('fb="RB67"', 'fb="RB 15445"');
    links.add(read(unlabelled, EARLY), EARLY);
    links.add(read(PLAN, RECORDED), RECORDED);
    const [row] = links.link(matcher([RB]), TRIP_ID);
    expect(row).toMatchObject({ stopKey: STOP, outcome: "linked", knownAt: RECORDED });
  });
});

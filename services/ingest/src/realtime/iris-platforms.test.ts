import { serviceInstant } from "@gerlines/schema/service-day";
import { describe, expect, it } from "vitest";
import { type IrisStop, parseIrisTimetable } from "../db-apis/iris.ts";
import { IrisPlans } from "./iris.ts";
import { IrisPlatforms } from "./iris-platforms.ts";
import { Matcher } from "./matcher.ts";
import { type StaticTrip, Timetable } from "./timetable.ts";

const DATE = "2026-10-29";
const EVA = 8000105;
const PLACE = "00000000-0000-5000-8000-000000000001";
const NEXT = "00000000-0000-5000-8000-000000000002";
const T0 = serviceInstant(DATE, 30_000);
const STOP = { placeId: PLACE, schedArr: null, schedDep: serviceInstant(DATE, 36_000) / 1000 };

function trip(tripKey: string, trainNumber: string): StaticTrip {
  return {
    tripKey,
    routeKey: "R",
    serviceKey: "S",
    operatorId: "op",
    trainNumber,
    categoryCode: "reg",
    stopPlaces: [PLACE, NEXT],
    stopPoints: ["p1", "p2"],
    stopSequences: Int32Array.of(0, 1),
    arrivals: Int32Array.of(36_000, 37_800),
    departures: Int32Array.of(36_000, 37_800),
  } as unknown as StaticTrip;
}

function table(trips: StaticTrip[]): Timetable {
  return new Timetable({
    feedVersionId: 1,
    feedVersion: "v1",
    timezone: "Europe/Berlin",
    trips,
    routes: new Map([["R", { shortName: "RE 1", routeType: 2, categoryCode: "reg" }]]),
    calendars: new Map([
      [
        "S",
        {
          weekdays: 127,
          startDate: DATE,
          endDate: DATE,
          added: new Set<string>(),
          removed: new Set<string>(),
        },
      ],
    ]),
    stopPoints: new Map(),
    stopPlaces: new Map(
      [PLACE, NEXT].map((id, index) => [
        id,
        {
          name: id,
          eva: EVA + index,
          uic: null,
          lon: null,
          lat: null,
          countryCode: "DE",
          dhid: null,
        },
      ]),
    ),
    delfiStopPoints: new Map(),
  } as unknown as ConstructorParameters<typeof Timetable>[0]);
}

function plan(number: string, platform: string | null, id = "111", time = "1000"): IrisStop[] {
  const pp = platform === null ? "" : ` pp="${platform}"`;
  const body = `<timetable station="X"><s id="${id}-2610291000-1" eva="${EVA}"><tl f="N" t="p" o="80" c="RE" n="${number}"/><dp pt="261029${time}"${pp}/></s></timetable>`;
  return [...parseIrisTimetable(Buffer.from(body), EVA, T0).stops];
}

function book(trips: StaticTrip[]) {
  const timetable = table(trips);
  const plans = new IrisPlans();
  const platforms = new IrisPlatforms(plans, new Matcher(timetable));
  return {
    platforms,
    run: (key: string) => timetable.runsOn(DATE).get(key)?.instanceId ?? "",
    learn: (stops: IrisStop[], seen: number) => platforms.learn(plans.add(stops, seen), seen),
  };
}

describe("IrisPlatforms", () => {
  it("names the track IRIS planned for the same instance and stop, as on the sign", () => {
    const { platforms, run, learn } = book([trip("A", "4711")]);
    learn(plan("4711", "Gl. 7"), T0);
    expect(platforms.trackOf(run("A"), STOP, T0)).toBe("7");
    expect(platforms.trackOf(run("A"), { ...STOP, placeId: NEXT }, T0)).toBeNull();
    expect(platforms.trackOf("another", STOP, T0)).toBeNull();
  });

  it("does not know a track before the answer that named it, also when the time came earlier", () => {
    const { platforms, run, learn } = book([trip("A", "4711")]);
    learn(plan("4711", null), T0);
    learn(plan("4711", "7"), T0 + 60_000);
    expect(platforms.trackOf(run("A"), STOP, T0 + 59_999)).toBeNull();
    expect(platforms.trackOf(run("A"), STOP, T0 + 60_000)).toBe("7");
  });

  it("names nothing for another number or another time", () => {
    const { platforms, run, learn } = book([trip("A", "4711")]);
    learn(plan("4712", "7"), T0);
    learn(plan("4711", "8", "222", "1005"), T0);
    expect(platforms.trackOf(run("A"), STOP, T0)).toBeNull();
  });

  it("names nothing where two IRIS trips of one instance plan different tracks", () => {
    const { platforms, run, learn } = book([trip("A", "4711")]);
    learn(plan("4711", "7"), T0);
    learn(plan("4711", "8", "222"), T0 + 1);
    expect(platforms.trackOf(run("A"), STOP, T0)).toBe("7");
    expect(platforms.trackOf(run("A"), STOP, T0 + 1)).toBeNull();
  });
});

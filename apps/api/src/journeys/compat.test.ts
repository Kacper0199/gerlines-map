import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createApp, JOURNEYS_PATH } from "../app.ts";
import { loadPlanFixture } from "../router/fixtures.ts";
import { createRouterClient } from "../router/motis.ts";
import { fixedWindowLimiter } from "../search/rate-limit.ts";

const BERLIN = "de:11000:900003201";
const MUENCHEN = "de:09162:100";
const HAMBURG = "de:02000:10950";
const KOELN = "de:05315:11201";
const BREMEN = "de:04011:13927";
const AUGSBURG = "de:09761:100";
const FRANKFURT = "de:06412:10";
const DRESDEN = "de:14612:28";
const TIME = "time=2026-10-27T07:00:00%2B01:00";

interface PinCase {
  readonly name: string;
  readonly query: string;
  /** The recorded answer per page cursor; `first` answers the call without one. */
  readonly pages: Readonly<Record<string, string>>;
}

const HAMBURG_PAGES = {
  first: "motis-plan-berlin-hamburg.json",
  "LATER|1793106600": "motis-plan-berlin-hamburg-later.json",
  "LATER|1793128200": "motis-plan-berlin-hamburg-later-2.json",
  "EARLIER|1793080800": "motis-plan-berlin-hamburg-earlier.json",
  "EARLIER|1793051100": "motis-plan-berlin-hamburg-earlier-2.json",
};

const CASES: readonly PinCase[] = [
  {
    name: "Berlin to München, defaults",
    query: `from=${BERLIN}&to=${MUENCHEN}&${TIME}`,
    pages: { first: "motis-plan-berlin-muenchen.json" },
  },
  {
    name: "Berlin to München, high-speed and long-distance",
    query: `from=${BERLIN}&to=${MUENCHEN}&${TIME}&categories=hsr,ld`,
    pages: { first: "motis-plan-berlin-muenchen.json" },
  },
  {
    name: "Berlin to München, fastest, three results, geometry",
    query: `from=${BERLIN}&to=${MUENCHEN}&${TIME}&sort=fastest&results=3&geometry=true`,
    pages: { first: "motis-plan-berlin-muenchen.json" },
  },
  {
    name: "Berlin to München, direct only, latest departure",
    query: `from=${BERLIN}&to=${MUENCHEN}&${TIME}&maxChanges=0&sort=latestDeparture`,
    pages: { first: "motis-plan-berlin-muenchen.json" },
  },
  {
    name: "Berlin to Hamburg, Flix, filled up over three pages",
    query: `from=${BERLIN}&to=${HAMBURG}&${TIME}&operators=Flix`,
    pages: HAMBURG_PAGES,
  },
  {
    name: "Berlin to Hamburg, Flix, earlier cursor, partial",
    query: `from=${BERLIN}&to=${HAMBURG}&operators=Flix&cursor=EARLIER%7C1793080800`,
    pages: HAMBURG_PAGES,
  },
  {
    name: "Berlin to Hamburg, fewest changes without FlixTrain",
    query: `from=${BERLIN}&to=${HAMBURG}&${TIME}&sort=fewestChanges&exclude=flx`,
    pages: HAMBURG_PAGES,
  },
  {
    name: "Berlin to Hamburg, arrive by, metronom",
    query: `from=${BERLIN}&to=${HAMBURG}&time=2026-10-27T10:00:00Z&arriveBy=true&operators=metronom`,
    pages: { first: "motis-plan-berlin-hamburg-arrive-by.json" },
  },
  {
    name: "Hamburg to Köln without high-speed and without IC",
    query: `from=${HAMBURG}&to=${KOELN}&${TIME}&categories=ld,night,rfast,reg,sbahn,urban,bus,other&exclude=ic`,
    pages: { first: "motis-plan-hamburg-koeln-no-hsr.json" },
  },
  {
    name: "Arnhem to Basel, night trains",
    query: `from=nl:4:18038&to=ch:1:sloid:10&time=2026-10-27T20:30:00Z&categories=night`,
    pages: { first: "motis-plan-arnhem-basel-ld.json" },
  },
  {
    name: "Amsterdam to Basel without night trains",
    query: `from=000008400058&to=ch:1:sloid:10&time=2026-10-27T19:00:00Z&categories=hsr,ld,rfast,reg,sbahn`,
    pages: { first: "motis-plan-amsterdam-basel-interlined.json" },
  },
  {
    name: "Bremen to Hamburg, fast regional only",
    query: `from=${BREMEN}&to=${HAMBURG}&${TIME}&categories=rfast`,
    pages: { first: "motis-plan-bremen-hamburg-regional.json" },
  },
  {
    name: "München to Augsburg, Arverio only",
    query: `from=${MUENCHEN}&to=${AUGSBURG}&${TIME}&categories=rfast,reg,sbahn&operators=Arverio`,
    pages: { first: "motis-plan-muenchen-augsburg-regional.json" },
  },
  {
    name: "München to Augsburg, avoiding Arverio",
    query: `from=${MUENCHEN}&to=${AUGSBURG}&${TIME}&categories=rfast,reg,sbahn&avoidOperators=Arverio`,
    pages: { first: "motis-plan-muenchen-augsburg-regional.json" },
  },
  {
    name: "Frankfurt to Dresden without high-speed",
    query: `from=${FRANKFURT}&to=${DRESDEN}&${TIME}&categories=ld,night,rfast,reg,sbahn`,
    pages: { first: "motis-plan-frankfurt-dresden-no-hsr.json" },
  },
  {
    name: "invalid query",
    query: "from=x&to=x&categories=ice&arriveBy=1",
    pages: {},
  },
  {
    name: "same origin and destination",
    query: `from=${BERLIN}&to=${BERLIN}`,
    pages: {},
  },
];

/**
 * What each query above answered and asked the router before journeys v2:
 * the status, the SHA-256 of the body and the plan URLs in order. Journeys v2 adds options; a
 * query without them must answer byte for byte as before.
 */
const PINNED: Readonly<Record<string, { status: number; sha256: string; plans: string[] }>> = {
  "Berlin to München, defaults": {
    status: 200,
    sha256: "162f819480de4b6c987e58a3fe7166946497ca68e765e078ebe0ea60e311bf1c",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A09162%3A100&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&directModes=&numItineraries=5&detailedLegs=false&joinInterlinedLegs=false",
    ],
  },
  "Berlin to München, high-speed and long-distance": {
    status: 200,
    sha256: "cc942803f255f4b580b90f3c8410119065c46f2995a0f533e55da0e5fcfcc4bc",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A09162%3A100&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&transitModes=HIGHSPEED_RAIL%2CLONG_DISTANCE&directModes=&numItineraries=5&detailedLegs=false&joinInterlinedLegs=false",
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A09162%3A100&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&transitModes=HIGHSPEED_RAIL%2CLONG_DISTANCE&directModes=&numItineraries=5&detailedLegs=false&joinInterlinedLegs=false&pageCursor=LATER%7C1793087040",
    ],
  },
  "Berlin to München, fastest, three results, geometry": {
    status: 200,
    sha256: "f5d70967e151fbd88edd710251349db591443841982d898df9206fa8871b14bd",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A09162%3A100&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&directModes=&numItineraries=5&detailedLegs=true&detailedTransfers=false&joinInterlinedLegs=false",
    ],
  },
  "Berlin to München, direct only, latest departure": {
    status: 200,
    sha256: "62b252e3033b8a89396ffac77c8e646af501deea55320863f86d321244bd2e1e",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A09162%3A100&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&directModes=&numItineraries=5&maxTransfers=0&detailedLegs=false&joinInterlinedLegs=false",
    ],
  },
  "Berlin to Hamburg, Flix, filled up over three pages": {
    status: 200,
    sha256: "d3d31fc22b232c139b5e40273292f092987dcd391e873eae4ee9e4b3f486f3e5",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A02000%3A10950&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false",
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A02000%3A10950&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false&pageCursor=LATER%7C1793106600",
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A02000%3A10950&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false&pageCursor=LATER%7C1793128200",
    ],
  },
  "Berlin to Hamburg, Flix, earlier cursor, partial": {
    status: 200,
    sha256: "510bcbd59ab7dd15c80ee223c199ded0311cb55cf65113ad02e709a91f75461a",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A02000%3A10950&time=2026-10-27T05%3A59%3A00.000Z&arriveBy=false&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false&pageCursor=EARLIER%7C1793080800",
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A02000%3A10950&time=2026-10-27T05%3A59%3A00.000Z&arriveBy=false&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false&pageCursor=EARLIER%7C1793051100",
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A02000%3A10950&time=2026-10-27T05%3A59%3A00.000Z&arriveBy=false&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false&pageCursor=EARLIER%7C1793023740",
    ],
  },
  "Berlin to Hamburg, fewest changes without FlixTrain": {
    status: 200,
    sha256: "17657d16177277575fca1a5b3496ba0c378edb4ea3be32ac3e8a13936279bfba",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A02000%3A10950&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false",
    ],
  },
  "Berlin to Hamburg, arrive by, metronom": {
    status: 200,
    sha256: "b12b34641d69c8d8f2ad322e915cd5972f41b3c628bb57a0affe6184276a0cf8",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A02000%3A10950&time=2026-10-27T10%3A00%3A00.000Z&arriveBy=true&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false",
      "/api/v6/plan?fromPlace=de-DELFI_de%3A11000%3A900003201&toPlace=de-DELFI_de%3A02000%3A10950&time=2026-10-27T10%3A00%3A00.000Z&arriveBy=true&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false&pageCursor=EARLIER%7C1793085060",
    ],
  },
  "Hamburg to Köln without high-speed and without IC": {
    status: 200,
    sha256: "92fbc6886cb6973c5026e406531cc2be012882b427f0ffcbb3a55e80a4c6f70f",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A02000%3A10950&toPlace=de-DELFI_de%3A05315%3A11201&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&transitModes=LONG_DISTANCE%2CNIGHT_RAIL%2CREGIONAL_RAIL%2CSUBURBAN%2CSUBWAY%2CTRAM%2CFUNICULAR%2CBUS%2CCOACH%2CFERRY%2CAERIAL_LIFT%2COTHER&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false",
      "/api/v6/plan?fromPlace=de-DELFI_de%3A02000%3A10950&toPlace=de-DELFI_de%3A05315%3A11201&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&transitModes=LONG_DISTANCE%2CNIGHT_RAIL%2CREGIONAL_RAIL%2CSUBURBAN%2CSUBWAY%2CTRAM%2CFUNICULAR%2CBUS%2CCOACH%2CFERRY%2CAERIAL_LIFT%2COTHER&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false&pageCursor=LATER%7C1793096160",
    ],
  },
  "Arnhem to Basel, night trains": {
    status: 200,
    sha256: "a8e78e4c1a434a56eb64fed9c1c1f9d8626b2f6c1c617c9117c4734bfc935270",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_nl%3A4%3A18038&toPlace=de-DELFI_ch%3A1%3Asloid%3A10&time=2026-10-27T20%3A30%3A00.000Z&arriveBy=false&transitModes=NIGHT_RAIL&directModes=&numItineraries=5&detailedLegs=false&joinInterlinedLegs=false",
    ],
  },
  "Amsterdam to Basel without night trains": {
    status: 200,
    sha256: "9c5c18ee9c1cd0d5e5a5513649695a9a0264fec22bbaca1b1d7b360fb7970009",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_000008400058&toPlace=de-DELFI_ch%3A1%3Asloid%3A10&time=2026-10-27T19%3A00%3A00.000Z&arriveBy=false&transitModes=HIGHSPEED_RAIL%2CLONG_DISTANCE%2CREGIONAL_RAIL%2CSUBURBAN&directModes=&numItineraries=5&detailedLegs=false&joinInterlinedLegs=false",
    ],
  },
  "Bremen to Hamburg, fast regional only": {
    status: 200,
    sha256: "26281df5e69e2d89cbe0e764bfe18d4081c33f6f2e4377c97837a515ec538753",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A04011%3A13927&toPlace=de-DELFI_de%3A02000%3A10950&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&transitModes=REGIONAL_RAIL&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false",
    ],
  },
  "München to Augsburg, Arverio only": {
    status: 200,
    sha256: "e25bc2779c049d8a7da147a53b2297aeb7b04bbe4d20157308cd6d393464c536",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A09162%3A100&toPlace=de-DELFI_de%3A09761%3A100&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&transitModes=REGIONAL_RAIL%2CSUBURBAN&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false",
    ],
  },
  "München to Augsburg, avoiding Arverio": {
    status: 200,
    sha256: "3cc85a2c7c7a2746ee3fb7ae883692690a55101fc7f52155afeca4daf2b8cb87",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A09162%3A100&toPlace=de-DELFI_de%3A09761%3A100&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&transitModes=REGIONAL_RAIL%2CSUBURBAN&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false",
      "/api/v6/plan?fromPlace=de-DELFI_de%3A09162%3A100&toPlace=de-DELFI_de%3A09761%3A100&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&transitModes=REGIONAL_RAIL%2CSUBURBAN&directModes=&numItineraries=12&detailedLegs=false&joinInterlinedLegs=false&pageCursor=LATER%7C1793099700",
    ],
  },
  "Frankfurt to Dresden without high-speed": {
    status: 200,
    sha256: "ac4a8a42649310e5e489e00740df2a414f465f940df1ab99f86de8f3805abe64",
    plans: [
      "/api/v6/plan?fromPlace=de-DELFI_de%3A06412%3A10&toPlace=de-DELFI_de%3A14612%3A28&time=2026-10-27T06%3A00%3A00.000Z&arriveBy=false&transitModes=LONG_DISTANCE%2CNIGHT_RAIL%2CREGIONAL_RAIL%2CSUBURBAN&directModes=&numItineraries=5&detailedLegs=false&joinInterlinedLegs=false",
    ],
  },
  "invalid query": {
    status: 400,
    sha256: "14394ed3fc2167366761e7850335c3ad88ae3ffa79979e534709f5e20febd370",
    plans: [],
  },
  "same origin and destination": {
    status: 400,
    sha256: "7cada814e55670e1fa7837aaeca88957b7e11db803c11478e075412fd63b3d0b",
    plans: [],
  },
};

function stubRouter(pages: PinCase["pages"]) {
  const plans: string[] = [];
  const fetch = (async (input: URL | Request | string) => {
    const url = new URL(String(input));
    plans.push(`${url.pathname}?${url.searchParams.toString()}`);
    const name = pages[url.searchParams.get("pageCursor") ?? "first"];
    if (name === undefined) {
      return new Response(JSON.stringify({ error: "no recorded page" }), { status: 500 });
    }
    return new Response(JSON.stringify(loadPlanFixture(name)), { status: 200 });
  }) as typeof globalThis.fetch;
  return {
    plans,
    client: createRouterClient({
      baseUrl: "http://127.0.0.1:8092",
      userAgent: "gerlines/0.0.0",
      fetch,
    }),
  };
}

async function rawAnswer(pin: PinCase) {
  const { plans, client } = stubRouter(pin.pages);
  const app = createApp({
    router: { client, datasetTag: "de-DELFI" },
    journeyLimiter: fixedWindowLimiter({ limit: 1_000, windowMs: 60_000 }),
    logger: { error: () => undefined },
    now: () => Date.parse("2026-10-27T05:59:00Z"),
  });
  const response = await app.request(`${JOURNEYS_PATH}?${pin.query}`);
  return { status: response.status, text: await response.text(), plans };
}

function pinOf(text: string): string {
  return createHash("sha256").update(withoutAdditions(text)).digest("hex");
}

async function answer(pin: PinCase) {
  const { status, text, plans } = await rawAnswer(pin);
  return { status, sha256: pinOf(text), plans };
}

type Leg = Record<string, unknown>;

/**
 * The body as before the additions to v1: the sources block, appended last, and each transit leg's product, so the
 * rest is compared byte for byte; both are checked on their own below. A walk leg keeps every field it has.
 */
function withoutAdditions(text: string): string {
  const body = JSON.parse(text) as Record<string, unknown>;
  if (!("sources" in body) && !Array.isArray(body.journeys)) return text;
  const { sources: _sources, ...rest } = body;
  const journeys = (rest.journeys as { legs: Leg[] }[] | undefined)?.map((journey) => ({
    ...journey,
    legs: journey.legs.map((leg) => {
      if (leg.kind !== "transit") return leg;
      const { product: _product, ...v1 } = leg;
      return v1;
    }),
  }));
  return JSON.stringify(journeys === undefined ? rest : { ...rest, journeys });
}

describe("the v1 pins and the additions", () => {
  const defaults = CASES.find((pin) => pin.name === "Berlin to München, defaults") as PinCase;

  it("fail when a product appears on a walk leg, and hold when only transit legs carry one", async () => {
    const { text } = await rawAnswer(defaults);
    const body = JSON.parse(text) as { journeys: { legs: Leg[] }[] };
    expect(pinOf(text)).toBe(PINNED[defaults.name]?.sha256);
    const walk = body.journeys
      .flatMap((journey) => journey.legs)
      .find((leg) => leg.kind === "walk");
    expect(walk).toBeDefined();
    if (walk) walk.product = "ICE";
    expect(pinOf(JSON.stringify(body))).not.toBe(PINNED[defaults.name]?.sha256);
  });
});

describe("the product of a journeys leg", () => {
  it("reads the product of a line's name without a search index, and none for a line filed by number", async () => {
    const { client } = stubRouter({ first: "motis-plan-berlin-muenchen.json" });
    const app = createApp({
      router: { client, datasetTag: "de-DELFI" },
      logger: { error: () => undefined },
      now: () => Date.parse("2026-10-27T05:59:00Z"),
    });
    const body = (await (
      await app.request(`${JOURNEYS_PATH}?from=${BERLIN}&to=${MUENCHEN}&${TIME}`)
    ).json()) as { journeys: { legs: Leg[] }[] };
    const products = body.journeys.map((journey) =>
      journey.legs
        .filter((leg) => leg.kind === "transit")
        .map((leg) => [leg.line, leg.product, Object.keys(leg).indexOf("product")]),
    );
    expect(products).toEqual([
      [["29", null, 5]],
      [
        ["U5", null, 5],
        ["S2", "S", 5],
        ["29", null, 5],
      ],
      [
        ["FEX", "FEX", 5],
        ["29", null, 5],
      ],
      [
        ["12", null, 5],
        ["28", null, 5],
      ],
      [["28", null, 5]],
    ]);
  });
});

describe("the sources block of a journeys answer", () => {
  it("names the router's dataset as built from the DELFI timetable over the legs' days, appended after the v1 fields", async () => {
    const { client } = stubRouter({ first: "motis-plan-berlin-muenchen.json" });
    const app = createApp({
      router: { client, datasetTag: "de-DELFI" },
      logger: { error: () => undefined },
      now: () => Date.parse("2026-10-27T05:59:00Z"),
    });
    const body = (await (
      await app.request(`${JOURNEYS_PATH}?from=${BERLIN}&to=${MUENCHEN}&${TIME}`)
    ).json()) as Record<string, unknown>;
    expect(Object.keys(body).at(-1)).toBe("sources");
    expect(body.sources).toEqual([
      {
        id: "delfi-gtfs",
        role: "router",
        name: "DELFI national GTFS timetable",
        attribution: "DELFI e.V.",
        licence: { id: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
        link: "https://www.opendata-oepnv.de/ht/de/organisation/delfi/startseite",
        version: "de-DELFI",
        from: "2026-10-27",
        to: "2026-10-27",
      },
    ]);
  });
});

/**
 * `PIN_PRINT=1` prints the values instead of asserting them, to pin a deliberate v1 change by hand;
 * under `CI` it fails, so a pipeline can never pass without comparing.
 */
export function pinMode(env: Readonly<Record<string, string | undefined>>): "assert" | "print" {
  if (env.PIN_PRINT !== "1") return "assert";
  if (env.CI)
    throw new Error("PIN_PRINT=1 prints the pins instead of checking them; unset it in CI");
  return "print";
}

describe("journeys v1 queries answer as before journeys v2", () => {
  it.each(CASES.map((pin) => [pin.name, pin] as const))("%s", async (name, pin) => {
    const got = await answer(pin);
    if (pinMode(process.env) === "print") {
      process.stdout.write(`PIN ${JSON.stringify([name, got])}\n`);
      return;
    }
    expect(got).toEqual(PINNED[name]);
  });
});

describe("pinMode", () => {
  it("asserts unless PIN_PRINT=1, and refuses to print under CI", () => {
    expect(pinMode({})).toBe("assert");
    expect(pinMode({ PIN_PRINT: "0", CI: "true" })).toBe("assert");
    expect(pinMode({ PIN_PRINT: "1" })).toBe("print");
    expect(() => pinMode({ PIN_PRINT: "1", CI: "true" })).toThrow(/CI/);
  });
});

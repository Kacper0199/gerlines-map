import { writeFileSync } from "node:fs";
import {
  type Journey,
  JourneysResponse,
  type JourneyVia,
  type TransitLeg,
} from "@gerlines/schema/journeys";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { JOURNEYS_PATH } from "../app.ts";
import { readRouterConfig } from "../router/config.ts";
import { nextWeekdayAt } from "../router/local-time.ts";
import { createRouterClient } from "../router/motis.ts";
import { fixedWindowLimiter } from "../search/rate-limit.ts";
import { registerJourneyRoutes } from "./routes.ts";

const TUESDAY = 2;
const config = readRouterConfig(process.env, "0.0.0");
const morning = nextWeekdayAt(Date.now(), TUESDAY, 7, "Europe/Berlin");
const afternoon = nextWeekdayAt(Date.now(), TUESDAY, 17, "Europe/Berlin");

const STOP = {
  berlin: "de:11000:900003201",
  muenchen: "de:09162:100",
  hamburg: "de:02000:10950",
  bremen: "de:04011:13927",
  koeln: "de:05315:11201",
  frankfurt: "de:06412:10",
  dresden: "de:14612:28",
  leipzig: "de:14713:8010205",
  erfurt: "de:16051:8010101",
  nuernberg: "de:09564:510",
  wuerzburg: "de:09663:177",
  osnabrueck: "de:03404:71612",
  hannover: "de:03241:31",
  magdeburg: "de:15003:8010224",
  lueneburg: "de:03355:8000238",
  uelzen: "de:03360:92160",
  ingolstadt: "de:09161:9000",
  rosenheim: "de:09163:9",
  salzburg: "at:45:50002",
  bonn: "de:05314:61101",
  kiel: "de:01002:49079",
  luebeck: "de:01003:57819",
  regensburg: "de:09362:11090",
  passau: "de:09262:156",
  hof: "de:09464:19",
  bamberg: "de:09461:20010",
  trier: "de:07211:1318",
  oberbettingen: "de:07233:30669",
  stendal: "de:15090:8010334",
} as const;

/** The stops.txt row the search index gives Oberbettingen-Hillesheim, a station the importer synthesised. */
const ROUTABLE: Readonly<Record<string, string>> = {
  [STOP.oberbettingen]: "de:07233:30669:2:2_G",
};

interface Scripted {
  readonly name: string;
  readonly from: string;
  readonly to: string;
  readonly via: readonly string[];
  readonly stays: readonly number[];
  readonly extra?: string;
  readonly time?: string;
}

const QUERIES: readonly Scripted[] = [
  {
    name: "Berlin to München via Erfurt, 60",
    from: STOP.berlin,
    to: STOP.muenchen,
    via: [STOP.erfurt],
    stays: [60],
  },
  {
    name: "Berlin to München via Erfurt, 0 (stay in the train)",
    from: STOP.berlin,
    to: STOP.muenchen,
    via: [STOP.erfurt],
    stays: [0],
  },
  {
    name: "Berlin to München via Erfurt 30 and Nürnberg 45",
    from: STOP.berlin,
    to: STOP.muenchen,
    via: [STOP.erfurt, STOP.nuernberg],
    stays: [30, 45],
  },
  {
    name: "Hamburg to Köln via Osnabrück, 30, buffer 10",
    from: STOP.hamburg,
    to: STOP.koeln,
    via: [STOP.osnabrueck],
    stays: [30],
    extra: "&transferBuffer=10",
  },
  {
    name: "Hamburg to München via Würzburg, 90, fast",
    from: STOP.hamburg,
    to: STOP.muenchen,
    via: [STOP.wuerzburg],
    stays: [90],
    extra: "&preset=fast",
  },
  {
    name: "Köln to Nürnberg via Würzburg, 0",
    from: STOP.koeln,
    to: STOP.nuernberg,
    via: [STOP.wuerzburg],
    stays: [0],
  },
  {
    name: "Frankfurt to Dresden via Leipzig, 120, fastest",
    from: STOP.frankfurt,
    to: STOP.dresden,
    via: [STOP.leipzig],
    stays: [120],
    extra: "&sort=fastest",
  },
  {
    name: "Berlin to Hamburg via Stendal, 20 (a detour)",
    from: STOP.berlin,
    to: STOP.hamburg,
    via: [STOP.stendal],
    stays: [20],
  },
  {
    name: "Bremen to Hamburg via Lüneburg, 15 (a detour)",
    from: STOP.bremen,
    to: STOP.hamburg,
    via: [STOP.lueneburg],
    stays: [15],
  },
  {
    name: "München to Nürnberg via Ingolstadt, 10",
    from: STOP.muenchen,
    to: STOP.nuernberg,
    via: [STOP.ingolstadt],
    stays: [10],
  },
  {
    name: "München to Salzburg via Rosenheim, 45",
    from: STOP.muenchen,
    to: STOP.salzburg,
    via: [STOP.rosenheim],
    stays: [45],
  },
  {
    name: "Köln to Frankfurt via Bonn, 30, regional",
    from: STOP.koeln,
    to: STOP.frankfurt,
    via: [STOP.bonn],
    stays: [30],
    extra: "&preset=regional",
  },
  {
    name: "Kiel to Berlin via Hamburg, 60",
    from: STOP.kiel,
    to: STOP.berlin,
    via: [STOP.hamburg],
    stays: [60],
  },
  {
    name: "Leipzig to Nürnberg via Erfurt, 15",
    from: STOP.leipzig,
    to: STOP.nuernberg,
    via: [STOP.erfurt],
    stays: [15],
  },
  {
    name: "Hamburg to Leipzig via Magdeburg, 30",
    from: STOP.hamburg,
    to: STOP.leipzig,
    via: [STOP.magdeburg],
    stays: [30],
  },
  {
    name: "Dresden to Nürnberg via Hof, 20, regional",
    from: STOP.dresden,
    to: STOP.nuernberg,
    via: [STOP.hof],
    stays: [20],
    extra: "&preset=regional",
  },
  {
    name: "Nürnberg to Passau via Regensburg, 40",
    from: STOP.nuernberg,
    to: STOP.passau,
    via: [STOP.regensburg],
    stays: [40],
  },
  {
    name: "Köln to Trier via Oberbettingen-Hillesheim, 30 (routable row)",
    from: STOP.koeln,
    to: STOP.trier,
    via: [STOP.oberbettingen],
    stays: [30],
  },
  {
    name: "Berlin to München via Erfurt, 60, arrive by 17:00",
    from: STOP.berlin,
    to: STOP.muenchen,
    via: [STOP.erfurt],
    stays: [60],
    extra: "&arriveBy=true",
    time: afternoon,
  },
  {
    name: "Hamburg to München via Hannover 20 and Bamberg 30, mostReliable",
    from: STOP.hamburg,
    to: STOP.muenchen,
    via: [STOP.hannover, STOP.bamberg],
    stays: [20, 30],
    extra: "&sort=mostReliable",
  },
];

const transitLegs = (journey: Journey) =>
  journey.legs.filter((leg): leg is TransitLeg => leg.kind === "transit");

/**
 * Checked here, apart from the API's matcher: the stop id the journey visited is the via
 * id or lies under it in the DHID tree, a `_G` id read as its stop.
 */
function underVia(stopId: string | null, via: string): boolean {
  if (stopId === null) return false;
  const plain = stopId.replace(/_G(?=:|$)/gu, "");
  return plain === via || plain.startsWith(`${via}:`);
}

/**
 * The visit is a stop of the answer's own legs: a leg arrives there at the visit's arrival or leaves
 * there at its departure; in the train, the visit lies within a train's run. Its stop lies under the via id.
 */
function visitInLegs(journey: Journey, visit: JourneyVia): boolean {
  if (!underVia(visit.visitedStopId, visit.stopId)) return false;
  const legs = transitLegs(journey);
  if (visit.inTrain) {
    const at = Date.parse(visit.arrival ?? "");
    return legs.some((leg) => Date.parse(leg.departure) <= at && Date.parse(leg.arrival) >= at);
  }
  return journey.legs.some(
    (leg) =>
      (leg.to.stopId === visit.visitedStopId && leg.arrival === visit.arrival) ||
      (leg.from.stopId === visit.visitedStopId && leg.departure === visit.departure),
  );
}

interface Row {
  readonly name: string;
  readonly status: number;
  readonly journeys: number;
  readonly located: number;
  readonly stayKept: number;
  readonly inTrain: number;
  readonly matchedBy: Readonly<Record<string, number>>;
  readonly smallestStayMin: (number | null)[];
  readonly asked: readonly number[];
  readonly routerCalls: number;
  readonly ms: number;
}

const rows: Row[] = [];

describe.skipIf(!config)(
  "journeys with via stops against a running MOTIS (WP-15.1, 20 queries)",
  () => {
    const app = new Hono();
    if (config) {
      registerJourneyRoutes(app, {
        router: { client: createRouterClient(config), datasetTag: config.datasetTag },
        logger: { error: (line) => void process.stderr.write(`${line}\n`) },
        limiter: fixedWindowLimiter({ limit: 1_000, windowMs: 60_000 }),
        routableStop: (stopId) => ROUTABLE[stopId] ?? null,
      });
    }

    it.each(QUERIES.map((query) => [query.name, query] as const))(
      "%s",
      async (_name, scripted) => {
        const params = new URLSearchParams({
          from: scripted.from,
          to: scripted.to,
          time: scripted.time ?? morning,
          via: scripted.via.join(","),
          viaStay: scripted.stays.join(","),
        });
        const started = performance.now();
        const response = await app.request(`${JOURNEYS_PATH}?${params}${scripted.extra ?? ""}`);
        const ms = Math.round(performance.now() - started);
        expect(response?.status).toBe(200);
        const body = JourneysResponse.parse(await response?.json());
        const visits = body.journeys.map((journey) => journey.via ?? []);
        const flat = visits.flat();
        const row: Row = {
          name: scripted.name,
          status: response?.status ?? 0,
          journeys: body.journeys.length,
          located: body.journeys.filter((journey) =>
            (journey.via ?? []).every((visit) => visit.found && visitInLegs(journey, visit)),
          ).length,
          stayKept: body.journeys.filter((journey) =>
            (journey.via ?? []).every((visit) => (visit.stayS ?? -1) >= visit.minimumStayS),
          ).length,
          inTrain: flat.filter((visit) => visit.inTrain).length,
          matchedBy: flat.reduce<Record<string, number>>((counts, visit) => {
            const key = visit.matchedBy ?? "none";
            counts[key] = (counts[key] ?? 0) + 1;
            return counts;
          }, {}),
          smallestStayMin: scripted.via.map((_, index) => {
            const stays = visits
              .map((list) => list[index]?.stayS ?? null)
              .filter((s) => s !== null);
            return stays.length === 0 ? null : Math.round(Math.min(...stays) / 60);
          }),
          asked: scripted.stays,
          routerCalls: body.routerCalls,
          ms,
        };
        rows.push(row);
        expect(body.journeys.length).toBeGreaterThan(0);
        expect(row.located).toBe(row.journeys);
        expect(row.stayKept).toBe(row.journeys);
        expect(body.routerCalls).toBeLessThanOrEqual(3);
        if (process.env.VIA_RUN_OUT) {
          writeFileSync(process.env.VIA_RUN_OUT, `${JSON.stringify(rows, null, 1)}\n`);
        }
      },
      90_000,
    );
  },
);

import type { AnswerSource } from "@gerlines/schema/sources";
import { describe, expect, it } from "vitest";
import { ApiClient } from "../src/api-client.ts";
import { berlinTime, percent, tenthMinutes, wholeMinutes } from "../src/format.ts";
import { IdLedger } from "../src/ledger.ts";
import { dataText } from "../src/text.ts";
import { STATS_SCOPES, STATS_SECTIONS, stats } from "../src/tools/stats.ts";
import { CONVERSATIONS } from "./cases.ts";
import { BASE_URL, replay } from "./conversation.ts";

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const HANDLE = /^[TSLPOJ][1-9]\d{0,3}$/;
/** Labels the tools write themselves: leg modes, router states, the basis a stop without one has (D-065). */
const OWN_LABELS = new Set<string>([
  "train",
  "walk",
  "ok",
  "unavailable",
  "not_configured",
  "unknown",
  "b1",
  "not_checked",
  "no_number",
  "unusable_number",
  ...STATS_SECTIONS,
  ...STATS_SCOPES,
]);

/** Numbers and texts in a value; with `lengths`, the length of each list counts as a number too. */
function leaves(value: unknown, numbers: number[], strings: string[], lengths = false): void {
  if (typeof value === "number") numbers.push(value);
  else if (typeof value === "string") strings.push(value);
  else if (Array.isArray(value)) {
    if (lengths) numbers.push(value.length);
    for (const item of value) leaves(item, numbers, strings, lengths);
  } else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) leaves(item, numbers, strings, lengths);
  }
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Every number and text a projection may show, derived from the recorded answers and the inputs. */
function traceable(raw: unknown, inputs: unknown) {
  const numbers: number[] = [];
  const strings: string[] = [];
  leaves(raw, numbers, strings, true);
  leaves(inputs, numbers, strings, true);
  const allowedNumbers = new Set<number>();
  for (const n of numbers) {
    for (const derived of [n, wholeMinutes(n), tenthMinutes(n), percent(n), round1(n), n / 60]) {
      if (derived !== null) allowedNumbers.add(derived);
    }
  }
  const allowedStrings = new Set<string>(OWN_LABELS);
  for (const s of strings) {
    allowedStrings.add(s);
    allowedStrings.add(dataText(s));
    allowedStrings.add(s.replace(/^0+(?=\d)/, ""));
    if (ISO_INSTANT.test(s)) allowedStrings.add(berlinTime(s));
  }
  return { allowedNumbers, allowedStrings };
}

describe.each(CONVERSATIONS)("$id", (conversation) => {
  it("shows no number and no text that the recorded answers and the inputs do not hold", async () => {
    const run = await replay(conversation);
    const { allowedNumbers, allowedStrings } = traceable(
      run.fixture.exchanges.map((exchange) => exchange.body),
      conversation.steps.map((step) => step.input),
    );
    for (const result of run.rows) {
      if (!result.ok) continue;
      const numbers: number[] = [];
      const strings: string[] = [];
      leaves(result.data, numbers, strings);
      for (const n of numbers) expect(allowedNumbers, `number ${n} in ${result.tool}`).toContain(n);
      for (const s of strings) {
        if (HANDLE.test(s)) continue;
        expect(allowedStrings, `text ${s} in ${result.tool}`).toContain(s);
      }
    }
  });
});

describe("what the projections keep", () => {
  it("shows the newest 31 day rows of all groups together, with their total, on 30 recorded days", async () => {
    const conversation = CONVERSATIONS.find((c) => c.id === "month-train");
    if (!conversation) throw new Error("missing case");
    const run = await replay(conversation);
    const raw = run.fixture.exchanges[0]?.body as { groups: { byDay: { day: string }[] }[] };
    const result = run.rows[0];
    if (!result?.ok) throw new Error("no result");
    const data = result.data as {
      groups: { total: number; table: unknown[] };
      groupDays: { total: number; table: { group: number; day: string }[] };
      delayHistogram: unknown[];
    };
    const all = raw.groups.slice(0, 6).flatMap((group) => group.byDay.map((day) => day.day));
    expect(raw.groups.length).toBeGreaterThan(1);
    expect(all.length).toBeGreaterThan(31);
    expect(data.groupDays.total).toBe(all.length);
    expect(data.groupDays.table).toHaveLength(31);
    const newest = [...all].sort().slice(-31);
    expect(data.groupDays.table.map((row) => row.day).sort()).toEqual(newest);
    expect(data.delayHistogram.length).toBeLessThanOrEqual(37);
  });

  it("gives every journey of a mostReliable answer its reliability, and each via visit", async () => {
    const conversation = CONVERSATIONS.find((c) => c.id === "journeys-v2");
    if (!conversation) throw new Error("missing case");
    const run = await replay(conversation);
    const result = run.rows.at(-1);
    if (!result?.ok) throw new Error("no result");
    const data = result.data as {
      query: { sort: string; via: unknown[] | null; transferBufferMinutes: number | null };
      journeys: { reliability: unknown; via: unknown[] | null }[];
    };
    expect(data.query.sort).toBe("mostReliable");
    expect(data.query.via).toHaveLength(1);
    expect(data.query.transferBufferMinutes).toBe(5);
    expect(data.journeys.length).toBeGreaterThan(0);
    for (const journey of data.journeys) {
      expect(journey.reliability).not.toBeNull();
      expect(journey.via).toHaveLength(1);
    }
  });

  it("keeps every train of every journey, the last one into Dresden Hbf, with the walks folded in", async () => {
    const conversation = CONVERSATIONS.find((c) => c.id === "journeys-frankfurt-dresden");
    if (!conversation) throw new Error("missing case");
    const run = await replay(conversation);
    const raw = run.fixture.exchanges.find((exchange) =>
      exchange.path.startsWith("/api/v1/journeys?"),
    )?.body as {
      journeys: { legs: { kind: string; durationS: number; to: { name: string } }[] }[];
    };
    const result = run.rows[2];
    if (!result?.ok) throw new Error("no result");
    const journeys = (
      result.data as {
        journeys: {
          trains: {
            walkMinutesBefore: number | null;
            walkMinutesAfter: number | null;
            to: { name: string | null };
          }[];
        }[];
      }
    ).journeys;
    journeys.forEach((journey, i) => {
      const legs = raw.journeys[i]?.legs ?? [];
      const transit = legs.filter((leg) => leg.kind === "transit");
      expect(journey.trains).toHaveLength(transit.length);
      expect(journey.trains.at(-1)?.to.name).toBe(transit.at(-1)?.to.name);
      const walked = legs
        .filter((leg) => leg.kind === "walk")
        .reduce((sum, leg) => sum + leg.durationS, 0);
      const folded = journey.trains.reduce(
        (sum, train) => sum + (train.walkMinutesBefore ?? 0) + (train.walkMinutesAfter ?? 0),
        0,
      );
      expect(Math.abs(folded * 60 - walked)).toBeLessThanOrEqual(30 * journey.trains.length + 30);
    });
    expect(journeys.every((journey) => journey.trains.at(-1)?.to.name === "Dresden Hbf")).toBe(
      true,
    );
  });

  it("keeps every number of the network summary, in the units its field names state", async () => {
    const conversation = CONVERSATIONS.find((c) => c.id === "stats-network-all");
    if (!conversation) throw new Error("missing case");
    const run = await replay(conversation);
    const raw = run.fixture.exchanges[0]?.body as { summary: Record<string, number | null> };
    const result = run.rows[0];
    if (!result?.ok) throw new Error("no result");
    const summary = (result.data as { summary: Record<string, number | null> }).summary;
    expect(summary.stops).toBe(raw.summary.stops);
    expect(summary.observedArrivals).toBe(raw.summary.observedArrivals);
    expect(summary.punctual6Percent).toBe(percent(raw.summary.punctual6));
    expect(summary.medianDelayMinutes).toBe(tenthMinutes(raw.summary.medianDelayS));
    expect(summary.maxDelayMinutes).toBe(tenthMinutes(raw.summary.maxDelayS));
    expect(Object.keys(summary)).toHaveLength(Object.keys(raw.summary).length);
  });

  it("keeps the train's head delay as the map card rounds it, and every shown stop's times", async () => {
    const conversation = CONVERSATIONS.find((c) => c.id === "train-worst");
    if (!conversation) throw new Error("missing case");
    const run = await replay(conversation);
    const raw = run.fixture.exchanges[0]?.body as {
      delaySeconds: number | null;
      stops: {
        index: number;
        scheduledArrival: string | null;
        predictedArrival: string | null;
        arrivalDelaySeconds: number | null;
        platformActual: string | null;
      }[];
    };
    const result = run.rows[0];
    if (!result?.ok) throw new Error("no result");
    const data = result.data as {
      delayMinutes: number | null;
      stopsTotal: number;
      stops: {
        index: number;
        arrival: {
          scheduled: string;
          predicted: string | null;
          delayMinutes: number | null;
        } | null;
        platformActual: string | null;
      }[];
    };
    expect(data.delayMinutes).toBe(wholeMinutes(raw.delaySeconds));
    expect(data.stopsTotal).toBe(raw.stops.length);
    const berlinOrNull = (instant: string | null) =>
      instant === null ? null : berlinTime(instant);
    for (const stop of data.stops) {
      const source = raw.stops.find((candidate) => candidate.index === stop.index);
      expect(source, `stop ${stop.index}`).toBeDefined();
      expect([
        stop.arrival?.scheduled ?? null,
        stop.arrival?.predicted ?? null,
        stop.arrival?.delayMinutes ?? null,
        stop.platformActual,
      ]).toEqual([
        berlinOrNull(source?.scheduledArrival ?? null),
        berlinOrNull(source?.predictedArrival ?? null),
        wholeMinutes(source?.arrivalDelaySeconds ?? null),
        source?.platformActual ?? null,
      ]);
    }
    expect(data.stops[0]?.index).toBe(raw.stops[0]?.index);
    expect(data.stops.at(-1)?.index).toBe(raw.stops.at(-1)?.index);
  });

  it("names the train's sources and licences as the answer gives them", async () => {
    const conversation = CONVERSATIONS.find((c) => c.id === "train-typical");
    if (!conversation) throw new Error("missing case");
    const run = await replay(conversation);
    const raw = run.fixture.exchanges[0]?.body as {
      provenance: { sourceName: string; licence?: { id: string }; feedObservedAt: string | null };
      forecast: { sourceName: string; licence: { id: string } } | null;
    };
    const result = run.rows[0];
    if (!result?.ok) throw new Error("no result");
    const [data, forecast] = result.provenance.sources;
    expect(data?.name).toBe(raw.provenance.sourceName);
    expect(data?.licence).toBe(raw.provenance.licence?.id ?? null);
    expect(result.provenance.dataTime).toBe(
      raw.provenance.feedObservedAt === null ? null : berlinTime(raw.provenance.feedObservedAt),
    );
    if (raw.forecast) {
      expect(forecast?.name).toBe(raw.forecast.sourceName);
      expect(forecast?.licence).toBe(raw.forecast.licence.id);
    }
  });

  it.each([
    ["stats-network-today", 0, 0],
    ["find-place-polish", 0, 0],
    ["journeys-berlin-hamburg", 2, 2],
    ["reliability-trains", 0, 0],
    ["month-segments-worst", 0, 0],
  ])(
    "%s names the route's sources block as the answer gives it, nothing filled in",
    async (id, step, exchange) => {
      const conversation = CONVERSATIONS.find((c) => c.id === id);
      if (!conversation) throw new Error("missing case");
      const run = await replay(conversation);
      const raw = run.fixture.exchanges[exchange]?.body as { sources: AnswerSource[] };
      const result = run.rows[step];
      if (!result?.ok) throw new Error("no result");
      expect(raw.sources.length).toBeGreaterThan(0);
      expect(result.provenance.sourcesInAnswer).toBe(true);
      expect(result.provenance.sources).toEqual(
        raw.sources.map((source) => ({
          role: source.role,
          name: source.name,
          attribution: source.attribution,
          licence: source.licence.id,
          licenceUrl: source.licence.url,
          holders: [],
          version: source.version,
          from: source.from,
          to: source.to,
          versions: null,
        })),
      );
    },
  );

  it("starts the network's sources on the first day of its figures, a feed with stops abroad only left out", async () => {
    const conversation = CONVERSATIONS.find((c) => c.id === "stats-network-all");
    if (!conversation) throw new Error("missing case");
    const run = await replay(conversation);
    const raw = run.fixture.exchanges[0]?.body as {
      byDay: { day: string }[];
      sources: AnswerSource[];
    };
    expect(raw.byDay[0]?.day).toBe("2026-10-25");
    expect(raw.sources.map((source) => source.from).sort()[0]).toBe(raw.byDay[0]?.day);
    expect(raw.sources.some((source) => source.id === "pl-pkpic-gtfs-rt")).toBe(false);
  });

  it("says when a route names no source instead of filling one in", async () => {
    const conversation = CONVERSATIONS.find((c) => c.id === "stats-network-today");
    if (!conversation) throw new Error("missing case");
    const run = await replay(conversation);
    const raw = structuredClone(run.fixture.exchanges[0]?.body) as {
      freshness: { refreshedAt: string | null };
      sources?: unknown;
    };
    delete raw.sources;
    const result = await stats.execute(conversation.steps[0]?.input, {
      api: new ApiClient({
        baseUrl: BASE_URL,
        fetch: async () => new Response(JSON.stringify(raw), { status: 200 }),
      }),
      ledger: new IdLedger(),
    });
    if (!result.ok) throw new Error("no result");
    expect(result.provenance.sourcesInAnswer).toBe(false);
    expect(result.provenance.sources).toEqual([]);
    expect(result.provenance.dataTime).toBe(
      raw.freshness.refreshedAt === null ? null : berlinTime(raw.freshness.refreshedAt),
    );
    expect(result.provenance.dataTimeKind).toBe(
      raw.freshness.refreshedAt === null ? "none" : "statistics_refreshed",
    );
  });

  it("writes times across the change from summer to winter time with their own offsets", () => {
    expect(berlinTime("2026-10-25T00:30:00Z")).toBe("2026-10-25T02:30:00+02:00");
    expect(berlinTime("2026-10-25T01:30:00Z")).toBe("2026-10-25T02:30:00+01:00");
    expect(berlinTime("2026-03-29T01:30:00Z")).toBe("2026-03-29T03:30:00+02:00");
  });

  it("truncates delays like the map card and rounds statistics to one decimal", () => {
    expect(wholeMinutes(89)).toBe(1);
    expect(wholeMinutes(90)).toBe(1);
    expect(wholeMinutes(119)).toBe(1);
    expect(wholeMinutes(359)).toBe(5);
    expect(wholeMinutes(360)).toBe(6);
    expect(wholeMinutes(-90)).toBe(-1);
    expect(Object.is(wholeMinutes(-20), 0)).toBe(true);
    expect(wholeMinutes(null)).toBeNull();
    expect(tenthMinutes(123)).toBe(2.1);
    expect(percent(0.87349)).toBe(87.3);
    expect(percent(null)).toBeNull();
  });
});

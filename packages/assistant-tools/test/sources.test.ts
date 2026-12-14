import type { AnswerSource } from "@gerlines/schema/sources";
import { describe, expect, it } from "vitest";
import { ApiClient } from "../src/api-client.ts";
import { IdLedger } from "../src/ledger.ts";
import { PROVENANCE_SOURCES_MAX, resultText } from "../src/result.ts";
import { dataStatus } from "../src/tools/data-status.ts";
import { find } from "../src/tools/find.ts";
import { BASE_URL } from "./conversation.ts";

const STATION = "01234567-89ab-4def-8123-456789abcdef";

const WIKIDATA: AnswerSource = {
  id: "wikidata",
  role: "aliases",
  name: "Wikidata",
  attribution: "Wikidata contributors",
  licence: { id: "CC0-1.0", url: "https://creativecommons.org/publicdomain/zero/1.0/" },
  link: "https://www.wikidata.org/",
  version: "2026-11-13",
  from: null,
  to: null,
};

function answering(body: unknown) {
  return new ApiClient({
    baseUrl: BASE_URL,
    fetch: async () => new Response(JSON.stringify(body), { status: 200 }),
  });
}

function search(results: unknown[], sources: AnswerSource[] | undefined) {
  return {
    query: "Monachium",
    serviceDate: "2026-10-25",
    timetableVersion: "1",
    results,
    ...(sources ? { sources } : {}),
  };
}

const station = {
  kind: "station",
  id: STATION,
  name: "München Hbf",
  lon: 11.5583,
  lat: 48.1402,
  eva: 8000261,
  dhid: "de:09162:6",
  stopId: "de:09162:6",
  lines: ["S1"],
  trainsToday: 1200,
  foundAs: "Monachium",
};
const place = {
  kind: "place",
  id: "town:09162000",
  type: "town",
  name: "Munich",
  region: "Bavaria",
  landCode: "DE-BY",
  lon: 11.5755,
  lat: 48.1372,
  bbox: null,
  foundAs: "Monachium",
};

describe("find passes foundAs and the route's sources", () => {
  it("keeps the alias through which a station and a place were found, as stored", async () => {
    const result = await find.execute(
      { query: "Monachium" },
      { api: answering(search([station, place], [WIKIDATA])), ledger: new IdLedger() },
    );
    if (!result.ok) throw new Error(result.error.code);
    const rows = find.rows(result);
    if (!rows.ok) throw new Error("no rows");
    expect(rows.data.results.map((row) => ("foundAs" in row ? row.foundAs : undefined))).toEqual([
      "Monachium",
      "Monachium",
    ]);
    expect(result.provenance).toMatchObject({
      sourcesInAnswer: true,
      sources: [
        {
          role: "aliases",
          name: "Wikidata",
          licence: "CC0-1.0",
          version: "2026-11-13",
          from: null,
          to: null,
        },
      ],
    });
  });

  it("gives foundAs null for a result found by its own name, and no sources from an older answer", async () => {
    const own = { ...station };
    delete (own as { foundAs?: string }).foundAs;
    const result = await find.execute(
      { query: "München Hbf" },
      { api: answering(search([own], undefined)), ledger: new IdLedger() },
    );
    if (!result.ok) throw new Error(result.error.code);
    expect(resultText(result)).toContain('"foundAs":null');
    expect(result.provenance).toMatchObject({ sourcesInAnswer: false, sources: [] });
  });

  it("refuses an answer naming more sources than a result holds rather than leave one out", async () => {
    const many = Array.from({ length: PROVENANCE_SOURCES_MAX + 1 }, (_, i) => ({
      ...WIKIDATA,
      id: `feed-${i}`,
      name: `Feed ${i}`,
    }));
    const result = await find.execute(
      { query: "Monachium" },
      { api: answering(search([station], many)), ledger: new IdLedger() },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("response_too_large");
  });

  it("data_status gives each feed's licence and names no source of its own", async () => {
    const feed = {
      id: "pl-pkpic",
      name: "PKP Intercity",
      kind: "neighbours",
      country: "PL",
      recordedAt: null,
      dataTime: null,
      staleAfterSeconds: 300,
      state: "not_recorded",
      licence: { id: "CC-BY-4.0 AND LicenseRef-PKP-PLK-reuse", url: null },
      attribution: "PKP Intercity and PKP Polskie Linie Kolejowe S.A.",
    };
    const status = {
      at: "2026-11-14T22:00:00.000Z",
      live: {
        confirmedAt: null,
        frameAgeSeconds: null,
        staleAfterSeconds: 30,
        state: "not_recorded",
      },
      sources: [feed, { ...feed, id: "be-sncb", licence: null, attribution: null }],
    };
    const api = new ApiClient({
      baseUrl: BASE_URL,
      fetch: async (url) =>
        url.pathname === "/api/v1/status"
          ? new Response(JSON.stringify(status), { status: 200 })
          : new Response(JSON.stringify({ status: "not_configured" }), { status: 503 }),
    });
    const result = await dataStatus.execute({}, { api, ledger: new IdLedger() });
    if (!result.ok) throw new Error(result.error.code);
    const rows = dataStatus.rows(result);
    if (!rows.ok) throw new Error("no rows");
    expect(rows.data.sources.map((row) => row.licence)).toEqual([
      "CC-BY-4.0 AND LicenseRef-PKP-PLK-reuse",
      null,
    ]);
    expect(result.provenance).toMatchObject({ sourcesInAnswer: true, sources: [] });
  });

  it("drops a licence the result's pattern cannot hold instead of passing it on", async () => {
    const odd = { ...WIKIDATA, licence: { id: "CC0 1.0 (Wikidata)", url: null } };
    const result = await find.execute(
      { query: "Monachium" },
      { api: answering(search([station], [odd])), ledger: new IdLedger() },
    );
    if (!result.ok) throw new Error(result.error.code);
    expect(result.provenance.sources[0]?.licence).toBeNull();
  });
});

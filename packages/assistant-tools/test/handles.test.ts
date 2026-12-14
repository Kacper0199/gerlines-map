import { describe, expect, it } from "vitest";
import { ApiClient, type FetchLike } from "../src/api-client.ts";
import { IdLedger } from "../src/ledger.ts";
import type { ToolResult } from "../src/result.ts";
import { BASE_URL, fixtureOf, replayFetch, toolNamed } from "./conversation.ts";

/** Recorded answers for the lookups; every other request is noted and answered not_configured. */
function noting(fixtures: string[]): { fetch: FetchLike; asked: string[] } {
  const replay = replayFetch(
    fixtures.flatMap((id) => fixtureOf(id).exchanges),
    0,
  );
  const asked: string[] = [];
  const fetch: FetchLike = async (url, init) => {
    if (url.pathname === "/api/v1/search") return replay(url, init);
    asked.push(decodeURIComponent(`${url.pathname}${url.search}`.replaceAll("+", " ")));
    return new Response('{"error":"not_configured"}', { status: 503 });
  };
  return { fetch, asked };
}

function context(fetch: FetchLike, ledger = new IdLedger()) {
  return { api: new ApiClient({ baseUrl: BASE_URL, fetch }), ledger };
}

function codeOf(result: ToolResult<unknown>): string {
  return result.ok ? "ok" : result.error.code;
}

describe("handles mean what find said they mean", () => {
  it("narrows stats to the line and operator of an L handle", async () => {
    const { fetch, asked } = noting(["find-line"]);
    const ctx = context(fetch);
    await toolNamed("find").execute({ query: "RE1", limit: 8 }, ctx);
    await toolNamed("stats").execute({ scope: "line", line: "L2" }, ctx);
    expect(asked).toEqual(["/api/v1/stats/lines/RE1?category=rfast&operator=national-express"]);
  });

  it("reads a T handle as its number, category and operator where the route takes them", async () => {
    const { fetch, asked } = noting(["find-trains"]);
    const ctx = context(fetch);
    await toolNamed("find").execute({ query: "S1", limit: 8 }, ctx);
    await toolNamed("stats").execute({ scope: "train", train: "T1" }, ctx);
    await toolNamed("segment_profile").execute({ train: "T1" }, ctx);
    await toolNamed("journey_reliability").execute({ trains: [{ train: "T1" }] }, ctx);
    expect(asked).toEqual([
      "/api/v1/stats/trains/38132?category=sbahn",
      "/api/v1/stats/trains/38132/segments?category=sbahn",
      "/api/v1/journeys/reliability?train=sbahn~38132~DB Regio AG Mitte Region Südwest",
    ]);
  });

  it("reads a P handle as the Land it lies in, and refuses one without a Land", async () => {
    const { fetch, asked } = noting(["find-many", "find-place-polish"]);
    const ctx = context(fetch);
    await toolNamed("find").execute({ query: "Berlin", limit: 8 }, ctx);
    await toolNamed("stats").execute({ scope: "land", place: "P1" }, ctx);
    expect(asked).toEqual(["/api/v1/stats/lands/DE-BE"]);
    await toolNamed("find").execute({ query: "Monachium", language: "pl" }, ctx);
    const town = await toolNamed("stats").execute({ scope: "land", place: "P4" }, ctx);
    expect(codeOf(town)).toBe("invalid_input");
    expect(asked).toHaveLength(1);
  });

  it("refuses a handle of the wrong kind with a typed error, before any request", async () => {
    const { fetch, asked } = noting(["find-trains"]);
    const ctx = context(fetch);
    await toolNamed("find").execute({ query: "S1", limit: 8 }, ctx);
    const cases: [string, Record<string, unknown>][] = [
      ["train_status", { train: "S1" }],
      ["station", { station: "T1" }],
      ["stats", { scope: "station", station: "L1" }],
      ["stats", { scope: "line", line: "S1" }],
      ["stats", { scope: "train", train: "L1" }],
      ["segment_profile", { train: "S2" }],
      ["journeys", { from: "T1", to: "S1" }],
      ["journey_reliability", { journey: "T1" }],
    ];
    for (const [tool, input] of cases) {
      const result = await toolNamed(tool).execute(input, ctx);
      expect(codeOf(result), `${tool} ${JSON.stringify(input)}`).toBe("wrong_handle_kind");
    }
    expect(asked).toEqual([]);
  });

  it("keeps a text that looks like a handle as text: lineName S1 is the S-Bahn line", async () => {
    const { fetch, asked } = noting(["find-trains"]);
    const ctx = context(fetch);
    await toolNamed("find").execute({ query: "S1", limit: 8 }, ctx);
    expect(ctx.ledger.resolve("S1", "station").ok).toBe(true);
    await toolNamed("stats").execute({ scope: "line", lineName: "S1" }, ctx);
    await toolNamed("stats").execute({ scope: "train", number: "T1" }, ctx);
    expect(asked).toEqual(["/api/v1/stats/lines/S1", "/api/v1/stats/trains/T1"]);
  });

  it("asks for one subject per scope", async () => {
    const { fetch, asked } = noting([]);
    const ctx = context(fetch);
    for (const input of [
      { scope: "line" },
      { scope: "line", line: "L1", lineName: "RE1" },
      { scope: "train", train: "T1", number: "705" },
      { scope: "land", land: "DE-BY", place: "P1" },
    ]) {
      expect(codeOf(await toolNamed("stats").execute(input, ctx))).toBe("invalid_input");
    }
    expect(codeOf(await toolNamed("segment_profile").execute({}, ctx))).toBe("invalid_input");
    expect(asked).toEqual([]);
  });
});

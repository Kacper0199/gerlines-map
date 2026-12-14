import { describe, expect, it } from "vitest";
import { ApiClient, type FetchLike } from "../src/api-client.ts";
import { IdLedger } from "../src/ledger.ts";
import { BASE_URL, fixtureOf, replayFetch, toolNamed } from "./conversation.ts";

interface Row {
  status: string;
  number: string | null;
  line: string | null;
  reason?: string;
}

describe("journey_reliability over a journey handle", () => {
  it("keeps every train of the journey, one without a number as not checked", async () => {
    const recorded = fixtureOf("journeys-frankfurt-dresden").exchanges;
    const replay = replayFetch(recorded, 0);
    const asked: URL[] = [];
    const fetch: FetchLike = async (url, init) => {
      if (url.pathname !== "/api/v1/journeys/reliability") return replay(url, init);
      asked.push(url);
      const trains = url.searchParams.getAll("train").map((value) => {
        const [category, number] = value.split("~");
        return { status: "missing", category, number, operator: null, reason: "no_observations" };
      });
      return new Response(
        JSON.stringify({
          period: { from: "2026-09-26", to: "2026-10-25", days: 30 },
          refreshedAt: null,
          trains,
        }),
        { status: 200 },
      );
    };
    const context = { api: new ApiClient({ baseUrl: BASE_URL, fetch }), ledger: new IdLedger() };
    for (const query of ["Frankfurt (Main) Hbf", "Dresden Hbf"]) {
      await toolNamed("find").execute({ query, kinds: ["station"], limit: 1 }, context);
    }
    const planned = await toolNamed("journeys").execute(
      {
        from: "S1",
        to: "S2",
        time: "2026-10-27T07:00:00+01:00",
        categories: ["ld", "night", "rfast", "reg", "sbahn"],
        results: 5,
      },
      context,
    );
    if (!planned.ok) throw new Error(planned.error.code);
    const plannedRows = toolNamed("journeys").rows(planned);
    if (!plannedRows.ok) throw new Error("no rows");
    const firstTrains = (plannedRows.data as { journeys: { trains: unknown[] }[] }).journeys[0]
      ?.trains;
    const result = await toolNamed("journey_reliability").execute({ journey: "J1" }, context);
    if (!result.ok) throw new Error(result.error.code);
    const expanded = toolNamed("journey_reliability").rows(result);
    if (!expanded.ok) throw new Error("no rows");
    const rows = (expanded.data as { trains: Row[] }).trains;
    expect(rows).toHaveLength(firstTrains?.length ?? -1);
    const unchecked = rows.filter((row) => row.status === "not_checked");
    expect(unchecked.length).toBeGreaterThan(0);
    expect(unchecked.every((row) => row.number === null && row.reason === "no_number")).toBe(true);
    expect(unchecked.map((row) => row.line)).toContain("FLX10");
    expect(asked[0]?.searchParams.getAll("train")).toHaveLength(rows.length - unchecked.length);
  });

  it("answers without a request when no train of the journey has a number", async () => {
    const ledger = new IdLedger();
    ledger.register({
      kind: "journey",
      id: "0123456789abcdef",
      label: "a journey the viewer has open",
      trains: [
        { category: "ld", number: null, line: "FLX10", operator: null, unchecked: "no_number" },
      ],
    });
    const fetch: FetchLike = async () => {
      throw new Error("no request may be made");
    };
    const result = await toolNamed("journey_reliability").execute(
      { journey: "J1" },
      { api: new ApiClient({ baseUrl: BASE_URL, fetch }), ledger },
    );
    if (!result.ok) throw new Error(result.error.code);
    const expanded = toolNamed("journey_reliability").rows(result);
    if (!expanded.ok) throw new Error("no rows");
    expect(expanded.data).toEqual({
      period: null,
      trains: [
        {
          status: "not_checked",
          category: "ld",
          number: null,
          line: "FLX10",
          operator: null,
          reason: "no_number",
        },
      ],
    });
    expect(result.provenance.routes).toEqual([]);
  });
});

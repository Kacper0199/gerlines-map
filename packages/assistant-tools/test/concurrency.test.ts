import { describe, expect, it } from "vitest";
import { ApiClient, type FetchLike } from "../src/api-client.ts";
import { IdLedger, LEDGER_MAX_ENTRIES } from "../src/ledger.ts";
import type { ToolResult } from "../src/result.ts";
import { BASE_URL, type Exchange, fixtureOf, toolNamed } from "./conversation.ts";

const TRAIN = "d7700b1a-207d-5b7e-8e7d-597a4f712aa4";

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Recorded answers with a delay, and a live store that is down for every train. */
function slowFetch(exchanges: readonly Exchange[]): FetchLike {
  return async (url) => {
    const path = `${url.pathname}${url.search}`;
    if (path.startsWith("/api/v1/trains/")) {
      await wait(30);
      return new Response('{"error":"live_unavailable"}', {
        status: 503,
        headers: { "retry-after": "5" },
      });
    }
    const exchange = exchanges.find((candidate) => candidate.path === path);
    if (!exchange) throw new Error(`no recorded answer for ${path}`);
    await wait(10);
    return new Response(JSON.stringify(exchange.body), { status: exchange.status });
  };
}

function firstStation(result: ToolResult<unknown>): { station: string; name: string } {
  if (!result.ok) throw new Error(result.error.code);
  const found = (result.data as { results: { kind: string; station: string; name: string }[] })
    .results;
  const station = found.find((item) => item.kind === "station");
  if (!station) throw new Error("no station");
  return station;
}

describe("tool calls that run at the same time on one ledger", () => {
  it("keeps the handles a successful call showed when a concurrent call fails", async () => {
    const exchanges = [...fixtureOf("find-many").exchanges, ...fixtureOf("find-station").exchanges];
    const ledger = new IdLedger();
    ledger.register({ kind: "train", id: TRAIN, label: "the train the viewer has open" });
    const context = {
      api: new ApiClient({ baseUrl: BASE_URL, fetch: slowFetch(exchanges) }),
      ledger,
    };
    const [found, failed] = await Promise.all([
      toolNamed("find").execute({ query: "Berlin", limit: 8 }, context),
      toolNamed("train_status").execute({ train: "T1" }, context),
    ]);
    expect(!failed.ok && failed.error.code).toBe("unavailable");
    const shown = firstStation(found);
    expect(shown.station).toBe("S1");
    const resolved = ledger.resolve("S1", "station");
    expect(resolved.ok && resolved.entry.label).toBe(shown.name);

    const next = firstStation(await toolNamed("find").execute({ query: "Köln Hbf" }, context));
    expect(next.station).not.toBe("S1");
    const still = ledger.resolve("S1", "station");
    expect(still.ok && still.entry.label).toBe(shown.name);
  });

  it("refuses a snapshot while a call runs, so a restore can never give that call's S1 again", async () => {
    const exchanges = [...fixtureOf("find-many").exchanges, ...fixtureOf("find-station").exchanges];
    const ledger = new IdLedger();
    const context = {
      api: new ApiClient({ baseUrl: BASE_URL, fetch: slowFetch(exchanges) }),
      ledger,
    };
    const pending = toolNamed("find").execute({ query: "Berlin", limit: 8 }, context);
    await wait(2);
    expect(ledger.snapshot()).toEqual({ ok: false, code: "calls_running", running: 1 });
    const berlin = firstStation(await pending);
    expect(berlin.station).toBe("S1");
    const taken = ledger.snapshot();
    if (!taken.ok) throw new Error(taken.code);
    const restored = IdLedger.restore(JSON.parse(JSON.stringify(taken.snapshot)));
    if (!restored.ok) throw new Error("not restored");
    const later = {
      api: new ApiClient({ baseUrl: BASE_URL, fetch: slowFetch(exchanges) }),
      ledger: restored.ledger,
    };
    const koeln = firstStation(await toolNamed("find").execute({ query: "Köln Hbf" }, later));
    expect(koeln.station).not.toBe("S1");
    const kept = restored.ledger.resolve("S1", "station");
    expect(kept.ok && kept.entry.label).toBe(berlin.name);
  });

  it("gives no number twice when a failing call comes between two successful ones", async () => {
    const exchanges = [
      ...fixtureOf("journeys-berlin-hamburg").exchanges,
      ...fixtureOf("find-many").exchanges,
    ];
    const ledger = new IdLedger();
    const context = {
      api: new ApiClient({ baseUrl: BASE_URL, fetch: slowFetch(exchanges) }),
      ledger,
    };
    const first = await toolNamed("find").execute(
      { query: "Berlin Hbf", kinds: ["station"], limit: 1 },
      context,
    );
    expect(firstStation(first).station).toBe("S1");
    while (ledger.size < LEDGER_MAX_ENTRIES - 2) {
      ledger.register({
        kind: "place",
        id: `filler-${ledger.size}`,
        label: "filler",
        landCode: null,
      });
    }
    const failing = await toolNamed("find").execute({ query: "Berlin", limit: 8 }, context);
    expect(!failing.ok && failing.error.code).toBe("ledger_full");
    expect(ledger.size).toBe(LEDGER_MAX_ENTRIES - 2);
    expect(ledger.resolve("S2", "station").ok).toBe(false);

    const third = await toolNamed("find").execute(
      { query: "Hamburg Hbf", kinds: ["station"], limit: 1 },
      context,
    );
    const hamburg = firstStation(third).station;
    expect(hamburg).not.toBe("S1");
    expect(hamburg).not.toBe("S2");
    expect(ledger.resolve(hamburg, "station").ok).toBe(true);
    const berlin = ledger.resolve("S1", "station");
    expect(berlin.ok && berlin.entry.label).toBe(firstStation(first).name);
  });
});

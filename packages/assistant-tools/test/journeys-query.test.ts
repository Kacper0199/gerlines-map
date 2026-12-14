import { describe, expect, it } from "vitest";
import { ApiClient } from "../src/api-client.ts";
import { IdLedger } from "../src/ledger.ts";
import { BASE_URL, toolNamed } from "./conversation.ts";

async function askedFor(input: Record<string, unknown>): Promise<URLSearchParams> {
  const requests: URL[] = [];
  const ledger = new IdLedger();
  const station = (id: string, label: string, stopId: string) =>
    ledger.register({ kind: "station", id, label, stopId } as never);
  station("3688c271-ff27-50c6-922b-ac8a840f4f55", "Berlin Hbf", "de:11000:900003201");
  station("1bf0e9ce-b622-583b-a8b8-7f70e88b550e", "Köln Hbf", "de:05315:11201");
  const fetch = async (url: URL) => {
    requests.push(url);
    if (url.pathname.includes("/stations/")) {
      return Response.json({ error: "not here" }, { status: 503 });
    }
    return Response.json({ error: "router_unavailable" }, { status: 503 });
  };
  const api = new ApiClient({ baseUrl: BASE_URL, fetch, now: () => 0 });
  await toolNamed("journeys").execute({ from: "S1", to: "S2", ...input }, { api, ledger });
  const asked = requests.find(({ pathname }) => pathname === "/api/v1/journeys");
  if (!asked) throw new Error(`no journeys request: ${requests.map(String).join(" ")}`);
  return asked.searchParams;
}

describe("the journeys the assistant asks for", () => {
  it("names the planner's kinds of train and lets replacement buses in, so no coach comes", async () => {
    const query = await askedFor({});
    expect(query.get("categories")).toBe("hsr,ld,night,rfast,reg,sbahn");
    expect(query.get("replacementBuses")).toBe("true");
  });

  it("asks for the named categories alone", async () => {
    const query = await askedFor({ categories: ["reg"] });
    expect(query.get("categories")).toBe("reg");
    expect(query.has("replacementBuses")).toBe(false);
  });
});

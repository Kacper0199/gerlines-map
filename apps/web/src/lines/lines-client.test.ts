import { describe, expect, it, vi } from "vitest";
import lineExample from "../../../../packages/schema/examples/line.json" with { type: "json" };
import { atMinute, fetchLine, fetchLines, fetchLineTrips, withQuery } from "./lines-client.ts";

function answering(status: number, body: unknown, headers: Record<string, string> = {}) {
  return vi.fn(async (_url: string) => new Response(JSON.stringify(body), { status, headers }));
}

describe("withQuery", () => {
  it("leaves out what is empty and encodes the rest", () => {
    expect(
      withQuery("/api/v1/lines", { q: "köln", land: null, cursor: undefined, sort: "", limit: 5 }),
    ).toBe("/api/v1/lines?q=k%C3%B6ln&limit=5");
    expect(withQuery("/api/v1/lines", {})).toBe("/api/v1/lines");
  });
});

describe("atMinute", () => {
  it("asks for the minute of the map's clock, and for nothing without one", () => {
    expect(atMinute(Date.parse("2026-11-13T15:04:59.900Z"))).toBe("2026-11-13T15:04:00.000Z");
    expect(atMinute(null)).toBeUndefined();
  });
});

describe("the line reads", () => {
  it("passes the instant and reads a line", async () => {
    const fetch = answering(200, lineExample);
    const result = await fetchLine("re1.ostdeutsche-eisenbahn-gmbh", "2026-11-07T10:00:00.000Z", {
      fetch,
    });
    expect(fetch.mock.calls[0]?.[0]).toBe(
      "/api/v1/lines/re1.ostdeutsche-eisenbahn-gmbh?at=2026-11-07T10%3A00%3A00.000Z",
    );
    expect(result.kind).toBe("ok");
  });

  it("asks only for running lines when told to", async () => {
    const fetch = answering(200, {});
    await fetchLines({ running: true, category: "sbahn" }, { fetch });
    await fetchLines({ running: false }, { fetch });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/lines?running=true&category=sbahn");
    expect(fetch.mock.calls[1]?.[0]).toBe("/api/v1/lines");
  });

  it("names the failure and how long to wait", async () => {
    expect(
      await fetchLine("x.y", undefined, { fetch: answering(404, { error: "not_found" }) }),
    ).toEqual({ kind: "not-found" });
    expect(
      await fetchLine("x.y", undefined, {
        fetch: answering(503, { error: "not_configured" }),
      }),
    ).toEqual({ kind: "not-configured" });
    expect(
      await fetchLineTrips("x.y", undefined, {
        fetch: answering(429, { error: "rate_limited" }, { "retry-after": "7" }),
      }),
    ).toEqual({ kind: "rate-limited", retryAfterS: 7 });
  });

  it("does not trust an answer that is not the contract", async () => {
    expect(await fetchLine("x.y", undefined, { fetch: answering(200, { line: 1 }) })).toEqual({
      kind: "unreadable",
    });
  });

  it("says the server cannot be reached", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError("network");
    });
    expect(await fetchLine("x.y", undefined, { fetch })).toEqual({ kind: "unreachable" });
  });
});

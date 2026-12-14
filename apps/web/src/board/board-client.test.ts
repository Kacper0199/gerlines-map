import { describe, expect, it } from "vitest";
import { type BoardRequest, boardUrl, fetchBoard } from "./board-client.ts";
import { BOARD_NOW, boardAnswer, boardRow, KOELN } from "./fixtures.ts";

const REQUEST: BoardRequest = {
  stationId: KOELN,
  direction: "departures",
  at: BOARD_NOW,
  back: 0,
  minutes: 60,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("the board client", () => {
  it("asks as known at the map's instant and names the start only for an earlier window", () => {
    expect(boardUrl(REQUEST, null)).toBe(
      `/api/v1/stations/${KOELN}/board?at=2026-11-13T15%3A00%3A00.000Z&direction=departures&minutes=60&limit=200`,
    );
    expect(boardUrl({ ...REQUEST, back: 60 }, null)).toContain("from=2026-11-13T14%3A00%3A00.000Z");
    expect(boardUrl({ ...REQUEST, at: null, back: 60 }, null)).not.toMatch(/at=|from=/);
  });

  it("joins the pages of a long window", async () => {
    const asked: string[] = [];
    const answer = await fetchBoard(REQUEST, {
      fetch: async (url) => {
        asked.push(url);
        return url.includes("cursor=")
          ? json(boardAnswer([boardRow({ minute: 9 })], { total: 2 }))
          : json(boardAnswer([boardRow({ minute: 4 })], { total: 2, nextCursor: "abc" }));
      },
    });
    expect(asked).toHaveLength(2);
    expect(answer.kind === "ok" && answer.board.rows).toHaveLength(2);
    expect(answer.kind === "ok" && answer.board.nextCursor).toBeNull();
  });

  it("tells a day without a timetable from a station that does not exist", async () => {
    const asked = async (body: unknown, status: number) =>
      (await fetchBoard(REQUEST, { fetch: async () => json(body, status) })).kind;
    expect(await asked({ error: "no_timetable" }, 404)).toBe("no-timetable");
    expect(await asked({ error: "not_found" }, 404)).toBe("not-found");
    expect(await asked({ error: "not_configured" }, 503)).toBe("not-configured");
    expect(await asked({ error: "boards_unavailable" }, 503)).toBe("unavailable");
    expect(await asked({ rows: [] }, 200)).toBe("unreadable");
  });

  it("says unreachable without a connection and throws when it was stopped", async () => {
    const down = async () => {
      throw new TypeError("no network");
    };
    expect(await fetchBoard(REQUEST, { fetch: down })).toEqual({ kind: "unreachable" });
    const stopped = AbortSignal.abort();
    await expect(fetchBoard(REQUEST, { fetch: down, signal: stopped })).rejects.toThrow();
  });
});

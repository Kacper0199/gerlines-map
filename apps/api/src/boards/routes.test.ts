import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { BOARD_NEW_DAY_RATE_LIMIT, BOARD_NEW_MINUTE_RATE_LIMIT } from "../limits.ts";
import { type ReadGate, readGate } from "../stats/reads.ts";
import { boardHttp } from "./http.ts";
import type { PickerService } from "./pickers.ts";
import { registerBoardRoutes, registerPickerRoutes } from "./routes.ts";
import type { BoardQuery } from "./service.ts";

const PATH = "/api/v1/stations/4eda9b92-2ddf-5610-b59b-ed665a8b2610/board";
const AT = "2026-11-10T15:20:00Z";

function app() {
  const asked: BoardQuery[] = [];
  const hono = new Hono();
  const http = boardHttp({
    logger: { error: () => undefined },
    now: () => Date.parse(AT),
    peerAddress: () => "192.0.2.1",
  });
  registerBoardRoutes(hono, http, {
    board: async (query) => {
      asked.push(query);
      return null;
    },
  });
  return { hono, asked };
}

describe("the budgets of what is not in memory", () => {
  const statuses = async (held: { day: boolean; minute: boolean }, path: string, count: number) => {
    const hono = new Hono();
    const http = boardHttp({
      logger: { error: () => undefined },
      now: () => Date.parse(AT),
      peerAddress: () => "192.0.2.1",
      holdsDay: () => held.day,
    });
    registerPickerRoutes(hono, http, {
      holdsMinute: () => held.minute,
      running: async () => null,
    } as unknown as PickerService);
    registerBoardRoutes(hono, http, { board: async () => null });
    const list: number[] = [];
    for (let i = 0; i < count; i += 1) list.push((await hono.request(`${path}?at=${AT}`)).status);
    return { passed: list.filter((status) => status === 404).length, last: list.at(-1) };
  };
  const RUNNING = "/api/v1/trains/running";

  it("refuses a client that keeps asking for days nobody holds, for any station id", async () => {
    const found = await statuses({ day: false, minute: true }, PATH, 100);
    expect(found).toEqual({ passed: BOARD_NEW_DAY_RATE_LIMIT, last: 429 });
  });

  it("refuses a client that keeps asking for running trains of minutes nobody holds", async () => {
    const found = await statuses({ day: true, minute: false }, RUNNING, 100);
    expect(found).toEqual({ passed: BOARD_NEW_MINUTE_RATE_LIMIT, last: 429 });
  });

  it("leaves the whole route budget to what is in memory, and boards to any minute of a held day", async () => {
    expect((await statuses({ day: true, minute: true }, RUNNING, 120)).passed).toBe(120);
    expect((await statuses({ day: true, minute: false }, PATH, 120)).passed).toBe(120);
  });
});

describe("reads at the same time", () => {
  const slowBoards = (reads: ReadGate) => {
    const hono = new Hono();
    let started = 0;
    const http = boardHttp({
      logger: { error: () => undefined },
      now: () => Date.parse(AT),
      peerAddress: () => "192.0.2.1",
      reads,
    });
    registerBoardRoutes(hono, http, {
      board: async () => {
        started += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return null;
      },
    });
    return { hono, started: () => started };
  };

  it("reads twenty identical board requests once and answers every one", async () => {
    const { hono, started } = slowBoards(readGate(1));
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => hono.request(`${PATH}?at=${AT}`)),
    );
    expect(answers.map((answer) => answer.status)).toEqual(Array(20).fill(404));
    expect(started()).toBe(1);
  });

  it("refuses a request that joined a read whose wait for the gate ran out, without reading", async () => {
    const gate = readGate(1, { waitMs: 50 });
    gate.tryEnter();
    const { hono, started } = slowBoards(gate);
    const answers = await Promise.all([
      hono.request(`${PATH}?at=${AT}`),
      hono.request(`${PATH}?at=${AT}`),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([503, 503]);
    expect(answers[1]?.headers.get("retry-after")).not.toBeNull();
    expect(started()).toBe(0);
    expect(gate.waiting()).toBe(0);
  });

  it("lets a different board wait for the gate instead of refusing it", async () => {
    const { hono, started } = slowBoards(readGate(1, { waitMs: 1_000 }));
    const other = PATH.replace("4eda9b92", "5eda9b92");
    const answers = await Promise.all([
      hono.request(`${PATH}?at=${AT}`),
      hono.request(`${other}?at=${AT}`),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([404, 404]);
    expect(started()).toBe(2);
  });
});

describe("the board route", () => {
  it("passes from as the start of the window, and nothing without it", async () => {
    const { hono, asked } = app();
    await hono.request(`${PATH}?at=${AT}&from=2026-11-10T13:20:00Z`);
    await hono.request(`${PATH}?at=${AT}`);
    expect(asked[0]).toMatchObject({
      at: Date.parse(AT),
      from: Date.parse("2026-11-10T13:20:00Z"),
    });
    expect(asked[1]).not.toHaveProperty("from");
  });

  it("refuses a from more than 12 hours from at", async () => {
    const { hono, asked } = app();
    const answer = await hono.request(`${PATH}?at=${AT}&from=2026-11-11T04:00:00Z`);
    expect(answer.status).toBe(400);
    expect(await answer.json()).toMatchObject({
      error: "invalid_request",
      issues: [{ path: "from" }],
    });
    expect(asked).toEqual([]);
  });

  it("answers a board it cannot find with 404 that no shared cache keeps", async () => {
    const { hono } = app();
    const answer = await hono.request(`${PATH}?at=${AT}`);
    expect(answer.status).toBe(404);
    expect(answer.headers.get("cache-control")).toBe("no-store");
  });
});

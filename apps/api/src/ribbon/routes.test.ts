import { DayRibbon } from "@gerlines/schema/day-ribbon";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.ts";
import { BOARD_NEW_DAY_RATE_LIMIT } from "../limits.ts";
import { RibbonService } from "./service.ts";

const NOW = Date.parse("2026-11-13T16:20:00Z");

function storeOf() {
  return {
    measured: vi.fn(async () =>
      Array.from({ length: 96 }, (_, quarter) => ({ quarter, running: 1000, late: 100 + quarter })),
    ),
    unmeasured: vi.fn(async () => [{ quarter: 3, running: 50 }]),
    recorded: vi.fn(async () => new Set(Array.from({ length: 96 }, (_, index) => index).slice(2))),
    warnings: vi.fn(async () => []),
    firstWarningFile: vi.fn(async () => Date.parse("2026-11-13T15:00:00Z")),
    sourceIds: vi.fn(async () => []),
  };
}

function appOf(store = storeOf()) {
  const ribbon = new RibbonService({
    store,
    timetable: { version: async () => ({ id: 53, label: "2026-11-09" }) },
    catalog: { block: async () => [] },
    logger: { error: () => undefined },
    now: () => NOW,
  });
  const boards = { ribbon } as never;
  return { store, app: createApp({ boards, now: () => NOW }) };
}

const PATH = "/api/v1/stats/day-ribbon";

describe("GET /api/v1/stats/day-ribbon", () => {
  it("answers the day up to the instant and nothing after it", async () => {
    const { app } = appOf();
    const response = await app.request(`${PATH}?date=2026-11-13&at=2026-11-13T14:10:00Z`);
    expect(response.status).toBe(200);
    const body = DayRibbon.parse(await response.json());
    expect(body.elapsed).toBe(61);
    expect(body.recorded).toBe(59);
    expect(body.quarters[0]).toBeNull();
    expect(body.quarters[3]).toEqual({ running: 1100, measured: 1000, late: 103 });
    expect(body.quarters[60]).not.toBeNull();
    expect(body.quarters[61]).toBeNull();
    expect(body.warningsRecorded).toBe(false);
  });

  it("takes now without at, and reads a day once for every instant", async () => {
    const { app, store } = appOf();
    const now = DayRibbon.parse(await (await app.request(`${PATH}?date=2026-11-13`)).json());
    expect(now.elapsed).toBe(70);
    expect(now.warningsRecorded).toBe(true);
    await app.request(`${PATH}?date=2026-11-13&at=2026-11-13T10:00:00Z`);
    expect(store.measured).toHaveBeenCalledTimes(1);
  });

  it("charges days it does not hold to the budget of new days, whatever the instant", async () => {
    const { app } = appOf();
    const statuses: number[] = [];
    for (let day = 1; day <= 28; day += 1) {
      const date = `2026-02-${String(day).padStart(2, "0")}`;
      statuses.push((await app.request(`${PATH}?date=${date}`)).status);
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(BOARD_NEW_DAY_RATE_LIMIT);
    expect(statuses.at(-1)).toBe(429);
    const held = `${PATH}?date=2026-02-${BOARD_NEW_DAY_RATE_LIMIT}`;
    expect((await app.request(held)).status).toBe(200);
  });

  it("refuses a missing or wrong date and is not configured without a database", async () => {
    const { app } = appOf();
    expect((await app.request(PATH)).status).toBe(400);
    expect((await app.request(`${PATH}?date=2026-13-40`)).status).toBe(400);
    expect((await createApp({}).request(`${PATH}?date=2026-11-13`)).status).toBe(503);
  });
});

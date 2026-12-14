import { StationNotices, TrainNotices } from "@gerlines/schema/signals";
import { NEUTRAL_CAUSE_CODE } from "@gerlines/schema/signals/persons";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { fixedWindowLimiter } from "../search/rate-limit.ts";
import {
  AT,
  LEAKED,
  LEAKY_ROWS,
  leakyStore,
  STATION,
  STATION_EVA,
  TRAINS,
  TRIP,
} from "./persons-rows.test-support.ts";
import { registerSignalRoutes } from "./routes.ts";
import { SignalsService } from "./service.ts";
import type { NoticeRow } from "./store.ts";

/**
 * Rule 1 of docs/signals.md at the two notice routes, when the read below them judged nothing: the answer of a route
 * is the last place a persons notice can be reduced.
 */
const NOW = Date.parse(AT);

function app(rows?: readonly NoticeRow[]) {
  const hono = new Hono();
  registerSignalRoutes(hono, {
    service: new SignalsService(leakyStore(rows), () => NOW),
    logger: { error: () => undefined },
    now: () => NOW,
    limiter: fixedWindowLimiter({ limit: 1000, windowMs: 60_000, now: () => NOW }),
  });
  return hono;
}

const ROUTES = [
  {
    name: "station",
    path: `/api/v1/stations/${STATION}/notices?at=${AT}`,
    contract: StationNotices,
  },
  { name: "train", path: `/api/v1/trains/${TRIP}/notices?at=${AT}`, contract: TrainNotices },
] as const;

const neutralOf = (train: (typeof TRAINS)[number]) => ({
  neutral: true,
  causeCode: NEUTRAL_CAUSE_CODE,
  eva: STATION_EVA,
  train: { category: "XX", number: train.number, line: null },
  scheduledAt: `2030-01-01T${train.planned}:00.000Z`,
  sourceId: "db-iris",
});

describe.each(ROUTES)("rule 1 at the $name notices route", ({ path, contract }) => {
  it("serves every persons row as the class, the station, the train and the planned time, and nothing else", async () => {
    const response = await app().request(path);
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = contract.parse(JSON.parse(text));
    const neutral = body.notices.filter((notice) => notice.neutral);
    expect(neutral).toEqual([
      ...TRAINS.filter((train) => train.shows === "neutral").map(neutralOf),
      { ...neutralOf(TRAINS[5]), scheduledAt: "2030-01-01T14:30:00.000Z" },
    ]);
    expect(text).not.toMatch(LEAKED);
  });

  it("serves two persons messages of one train and stop as one notice, so the answer holds no count of them", async () => {
    const body = contract.parse(await (await app().request(path)).json());
    expect(LEAKY_ROWS.filter((row) => row.train_number === "990001")).toHaveLength(2);
    expect(body.notices.filter((notice) => notice.train.number === "990001")).toHaveLength(1);
    expect(body.truncated).toBe(false);
    const many = Array.from({ length: 40 }, () => LEAKY_ROWS[0] as NoticeRow);
    const collapsed = contract.parse(await (await app(many).request(path)).json());
    expect(collapsed.notices).toHaveLength(1);
  });

  it("puts no persons notice on a trip, whatever link its row carries", async () => {
    const body = contract.parse(await (await app().request(path)).json());
    for (const notice of body.notices.filter((item) => item.neutral)) {
      expect(Object.keys(notice).sort()).toEqual([
        "causeCode",
        "eva",
        "neutral",
        "scheduledAt",
        "sourceId",
        "train",
      ]);
    }
    expect(JSON.stringify(body.notices)).not.toContain(TRIP);
  });

  it("leaves the notice of a cause that involves no person whole", async () => {
    const body = contract.parse(await (await app().request(path)).json());
    expect(body.notices.filter((notice) => !notice.neutral)).toEqual([
      expect.objectContaining({
        causeCode: "operational.preceding_train",
        sourceCode: 43,
        train: { category: "XX", number: "990005", line: null },
        firstSeenAt: "2030-01-01T09:13:00.000Z",
      }),
    ]);
  });
});

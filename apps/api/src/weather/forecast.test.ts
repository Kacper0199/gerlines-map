import { readFileSync } from "node:fs";
import { StationForecast } from "@gerlines/schema/signals";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { fixedWindowLimiter } from "../search/rate-limit.ts";
import { SignalsService } from "../signals/service.ts";
import type { SignalStore, StationPlaceRow } from "../signals/store.ts";
import { type ReadGate, readGate } from "../stats/reads.ts";
import { parseMosmix } from "./mosmix.ts";
import type { MosmixRead } from "./mosmix-client.ts";
import { registerWeatherRoutes } from "./routes.ts";

const KOELN = "3f8a1a52-6b0c-4e44-9a55-0d6f3c1e2a10";
const NOWHERE = "9b0e7d1c-2f4a-4c55-8e66-1a2b3c4d5e6f";
const LOST = "0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const NOW = Date.parse("2026-11-17T23:20:00Z");
const FORECAST = parseMosmix(
  readFileSync(new URL("../../test/fixtures/mosmix-l-K2221-trimmed.kml", import.meta.url)).toString(
    "latin1",
  ),
);
const FETCHED = Date.parse("2026-11-17T22:30:00Z");

const PLACES: Record<string, StationPlaceRow> = {
  [KOELN]: { lat: 50.943, lon: 6.9589, height_m: 53 },
  [NOWHERE]: { lat: 35.0, lon: -30.0, height_m: null },
  [LOST]: { lat: null, lon: null, height_m: null },
};

const store = {
  async station(id: string) {
    return PLACES[id] ? { stop_place_id: id, name: "A station", eva: null } : null;
  },
  async stationPlace(id: string) {
    return PLACES[id] ?? null;
  },
} as unknown as SignalStore;

function app(
  read: MosmixRead | null,
  asked: string[] = [],
  extra: { limit?: number; reads?: ReadGate; during?: () => void } = {},
) {
  const hono = new Hono();
  registerWeatherRoutes(hono, {
    service: new SignalsService(store, () => NOW),
    mosmix: read
      ? {
          read: async (point: string) => {
            asked.push(point);
            extra.during?.();
            return read;
          },
        }
      : undefined,
    logger: { error: () => undefined },
    now: () => NOW,
    limiter: fixedWindowLimiter({ limit: extra.limit ?? 100, windowMs: 60_000, now: () => NOW }),
    ...(extra.reads ? { reads: extra.reads } : {}),
  });
  return hono;
}

const fresh: MosmixRead = { status: "forecast", forecast: FORECAST, fetchedAt: FETCHED };

describe("GET /api/v1/stations/{id}/weather/forecast", () => {
  it("serves the steps from the first at or after now at the station's point, as of the run, with DWD's line", async () => {
    const asked: string[] = [];
    const response = await app(fresh, asked).request(
      `/api/v1/stations/${KOELN}/weather/forecast?hours=3`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=30");
    const body = StationForecast.parse(await response.json());
    expect(asked).toEqual(["K2221"]);
    expect(body.status).toBe("forecast");
    expect(body.point).toMatchObject({ id: "K2221", role: "band", heightDifferenceM: -8 });
    expect(body.run).toEqual({
      product: "MOSMIX_L",
      issuedAt: "2026-11-17T21:00:00.000Z",
      fetchedAt: "2026-11-17T22:30:00.000Z",
    });
    expect(body.hours.map((hour) => hour.time)).toEqual([
      "2026-11-18T00:00:00.000Z",
      "2026-11-18T01:00:00.000Z",
      "2026-11-18T02:00:00.000Z",
    ]);
    expect(body.sources).toEqual([
      {
        id: "dwd-mosmix-l",
        name: "DWD MOSMIX_L point forecasts",
        licence: { id: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
        attribution: "Quelle: Deutscher Wetterdienst",
        link: "https://opendata.dwd.de/weather/local_forecasts/mos/MOSMIX_L/",
        display: "show",
        newestKnownAt: "2026-11-17T22:30:00.000Z",
      },
    ]);
  });

  it("says stale, unavailable, no point and no position, with no hours where it has none", async () => {
    const stale = await app({ ...fresh, status: "stale" }).request(
      `/api/v1/stations/${KOELN}/weather/forecast`,
    );
    const staleBody = StationForecast.parse(await stale.json());
    expect(staleBody.status).toBe("stale");
    expect(staleBody.hours).toHaveLength(4);

    const down = StationForecast.parse(
      await (
        await app({ status: "unavailable" }).request(`/api/v1/stations/${KOELN}/weather/forecast`)
      ).json(),
    );
    expect(down).toMatchObject({ status: "unavailable", run: null, hours: [] });
    expect(down.sources).toHaveLength(1);

    const asked: string[] = [];
    const far = StationForecast.parse(
      await (
        await app(fresh, asked).request(`/api/v1/stations/${NOWHERE}/weather/forecast`)
      ).json(),
    );
    expect(far).toMatchObject({
      status: "no_point",
      point: null,
      run: null,
      hours: [],
      sources: [],
    });
    const lost = StationForecast.parse(
      await (await app(fresh, asked).request(`/api/v1/stations/${LOST}/weather/forecast`)).json(),
    );
    expect(lost.status).toBe("no_position");
    expect(asked).toEqual([]);
  });

  it("refuses bad input, answers 404 for an unknown station and 503 without a client", async () => {
    const hono = app(fresh);
    for (const hours of ["0", "241", "2.5", "x", "-1"]) {
      const response = await hono.request(
        `/api/v1/stations/${KOELN}/weather/forecast?hours=${hours}`,
      );
      expect(response.status).toBe(400);
    }
    expect((await hono.request("/api/v1/stations/nope/weather/forecast")).status).toBe(400);
    expect(
      (await hono.request("/api/v1/stations/11111111-2222-4333-8444-555555555555/weather/forecast"))
        .status,
    ).toBe(404);
    const unconfigured = await app(null).request(`/api/v1/stations/${KOELN}/weather/forecast`);
    expect(unconfigured.status).toBe(503);
    expect(await unconfigured.json()).toEqual({ error: "not_configured" });
  });

  it("serves 48 hours by default and 240 at most", async () => {
    const start = Date.parse("2026-11-18T00:00:00Z");
    const long = {
      ...FORECAST,
      hours: Array.from({ length: 247 }, (_, index) => ({
        ...FORECAST.hours[0],
        time: new Date(start + index * 3_600_000).toISOString(),
      })) as typeof FORECAST.hours,
    };
    const read: MosmixRead = { status: "forecast", forecast: long, fetchedAt: FETCHED };
    const path = `/api/v1/stations/${KOELN}/weather/forecast`;
    const all = StationForecast.parse(await (await app(read).request(`${path}?hours=240`)).json());
    expect(all.hours).toHaveLength(240);
    expect(all.hours[239]?.time).toBe("2026-11-27T23:00:00.000Z");
    const plain = StationForecast.parse(await (await app(read).request(path)).json());
    expect(plain.hours).toHaveLength(48);
  });

  it("holds no database slot while DWD answers, answers 503 when the gate is full and 429 past the limit", async () => {
    const gate = readGate(1);
    let free: boolean | null = null;
    const path = `/api/v1/stations/${KOELN}/weather/forecast`;
    const during = () => {
      free = gate.tryEnter(1);
      if (free) gate.leave(1);
    };
    expect((await app(fresh, [], { reads: gate, during }).request(path)).status).toBe(200);
    expect(free).toBe(true);

    expect(gate.tryEnter(1)).toBe(true);
    const busy = await app(fresh, [], { reads: gate }).request(path);
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("5");
    expect(await busy.json()).toEqual({ error: "signals_unavailable" });
    gate.leave(1);

    const limited = app(fresh, [], { limit: 1 });
    expect((await limited.request(path)).status).toBe(200);
    const over = await limited.request(path);
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).not.toBeNull();
  });
});

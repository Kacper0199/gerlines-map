import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ALL_TOOLS,
  ApiClient,
  IdLedger,
  MAP_TOOLS,
  resultText,
  TOOLS,
  type ToolDefinition,
  type ToolResult,
} from "../src/index.ts";

const AT = "2026-11-13T16:00:00Z";
const STATION_ID = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
const LINE_ID = "s1.db-regio-ag-nrw";

const SOURCES_OF_BOARD = JSON.parse(
  readFileSync(new URL("./fixtures-map/board.json", import.meta.url), "utf8"),
).sources.map((source: { name: string }) => source.name) as string[];

const FIXTURES: readonly (readonly [RegExp, string])[] = [
  [/\/stations\/[^/]+\/board$/, "board"],
  [/\/trains\/running$/, "running"],
  [/\/lines$/, "lines"],
  [/\/lines\/[^/]+\/profile$/, "profile"],
  [/\/warnings$/, "warnings-land"],
  [/\/forecasts\/outlook$/, "outlook"],
  [/\/forecasts\/disruption-durations$/, "durations"],
];

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures-map/${name}.json`, import.meta.url), "utf8");
}

function world() {
  const requests: URL[] = [];
  const api = new ApiClient({
    baseUrl: "http://api.invalid",
    now: () => Date.parse(AT),
    fetch: async (url) => {
      requests.push(url);
      const found = FIXTURES.find(([pattern]) => pattern.test(url.pathname));
      return found
        ? new Response(fixture(found[1]), { headers: { "content-type": "application/json" } })
        : new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    },
  });
  const ledger = new IdLedger();
  const station = ledger.register({ kind: "station", id: STATION_ID, label: "Köln Hbf" });
  const line = ledger.register({
    kind: "line",
    id: LINE_ID,
    label: "S 1",
    line: "S1",
    category: "sbahn",
    operatorId: "db-regio-ag-nrw",
  });
  return { api, ledger, requests, station, line };
}

interface Rows {
  readonly ok: true;
  readonly data: Record<string, unknown>;
  readonly provenance: { routes: string[]; dataTime: string | null; sources: { name: string }[] };
}

async function run(name: string, input: unknown, at: string | null = AT) {
  const setup = world();
  const tool = MAP_TOOLS.find((item) => item.name === name) as ToolDefinition;
  const columns = await tool.execute(input, {
    api: setup.api,
    ledger: setup.ledger,
    ...(at === null ? {} : { at }),
  });
  const rows = tool.rows(columns) as ToolResult<unknown>;
  return { ...setup, tool, columns, rows: rows as unknown as Rows };
}

describe("the tools over the routes that read at the map's instant", () => {
  it("stand after the first eight in one fixed list", () => {
    expect(ALL_TOOLS.map((tool) => tool.name)).toEqual([
      ...TOOLS.map((tool) => tool.name),
      "station_board",
      "running_trains",
      "lines",
      "line_profile",
      "warnings",
      "outlook",
      "disruption_durations",
    ]);
  });

  it.each([
    ["station_board", (s: { station: string }) => ({ station: s.station }), true],
    ["running_trains", () => ({ category: "hsr" }), true],
    ["lines", () => ({ query: "RE1" }), true],
    ["line_profile", (s: { line: string }) => ({ line: s.line }), true],
    ["warnings", () => ({ land: "DE-SH" }), true],
    ["outlook", () => ({}), true],
    ["disruption_durations", () => ({}), false],
  ] as const)(
    "%s answers within its budget and passes the map's instant on",
    async (name, input, takesAt) => {
      const setup = world();
      const { columns, requests, tool } = await run(name, input(setup));
      expect(columns.ok, JSON.stringify(columns).slice(0, 300)).toBe(true);
      expect(resultText(columns).length).toBeLessThanOrEqual(tool.budget.worstChars);
      expect(resultText(columns).length).toBeGreaterThan(tool.budget.typicalChars / 4);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.searchParams.get("at")).toBe(takesAt ? AT : null);
      const without = await run(name, input(setup), null);
      expect(without.requests[0]?.searchParams.has("at")).toBe(false);
      expect(JSON.stringify(columns)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);
    },
  );

  it("gives the board with handles, whole minutes and Berlin times", async () => {
    const { rows, ledger, station } = await run("station_board", { station: "S1", limit: 8 });
    expect(station).toBe("S1");
    const data = rows.data as {
      station: { name: string };
      at: string;
      total: number;
      realtime: string;
      rows: {
        train: string;
        title: string;
        scheduled: string;
        delayMinutes: number | null;
        state: string;
      }[];
    };
    expect(data.station.name).toBe("Köln Hbf");
    expect(data.at).toBe("2026-11-13T17:00:00+01:00");
    expect(data.total).toBe(65);
    expect(data.realtime).toBe("current");
    expect(data.rows).toHaveLength(8);
    expect(data.rows[0]).toMatchObject({ train: "T1", title: "RB48", delayMinutes: 24 });
    expect(data.rows[0]?.scheduled).toBe("2026-11-13T16:36:00+01:00");
    expect(ledger.resolve("T1", "train")).toMatchObject({
      ok: true,
      entry: { id: "8ae78adf-ba9e-50b9-b440-0f3771aa9694", label: "RB48" },
    });
    expect(rows.provenance.routes).toEqual(["/api/v1/stations/{id}/board"]);
    expect(rows.provenance.dataTime).toBe("2026-11-13T16:59:12+01:00");
    expect(rows.provenance.sources.map((source) => source.name)).toEqual(SOURCES_OF_BOARD);
  });

  it("gives running trains most delayed first and a line with a handle the profile takes", async () => {
    const running = await run("running_trains", { category: "hsr", limit: 6 });
    const trains = (running.rows.data as { trains: { delayMinutes: number | null }[] }).trains;
    const delays = trains.map((row) => row.delayMinutes ?? 0);
    expect(delays).toEqual([...delays].sort((a, b) => b - a));
    expect(running.requests[0]?.searchParams.get("sort")).toBe("delay");
    const found = await run("lines", { query: "RE1" });
    const first = (
      found.rows.data as { lines: { line: string; name: string; lengthMetres: number }[] }
    ).lines[0];
    expect(first).toMatchObject({ line: "L2", name: "RE 1", lengthMetres: 137_500 });
    expect(found.ledger.resolve("L2", "line")).toMatchObject({
      ok: true,
      entry: { id: "re1.ostdeutsche-eisenbahn-gmbh", line: "RE1" },
    });
  });

  it("gives a line's sections in minutes, percent and km/h", async () => {
    const { rows, requests } = await run("line_profile", { line: "L1", days: 7 });
    expect(requests[0]?.pathname).toBe(`/api/v1/lines/${LINE_ID}/profile`);
    const data = rows.data as {
      days: number;
      directions: { from: string; sections: Record<string, unknown>[] }[];
    };
    expect(data.days).toBe(2);
    expect(data.directions).toHaveLength(2);
    expect(data.directions[0]?.sections[3]).toEqual({
      from: "Dortmund Universität",
      to: "Dortmund Oespel",
      status: "known",
      runs: 42,
      medianChangeMinutes: 0,
      worstRunsChangeMinutes: 1,
      losingPercent: 23.8,
      gainingPercent: 11.9,
      meanChangeMinutes: 0.3,
      medianDelayMinutes: 1,
      scheduledKmh: 77.5,
      observedKmh: 77.5,
    });
  });

  it("gives warnings as the authority worded them, and refuses a call without a Land or a station", async () => {
    const { rows } = await run("warnings", { land: "DE-SH" });
    const data = rows.data as { total: number; warnings: Record<string, unknown>[] };
    expect(data.total).toBe(4);
    expect(data.warnings[0]).toMatchObject({
      event: "gale-force gusts",
      headline: "Official WARNING of GALE-FORCE GUSTS",
      severity: "moderate",
      group: "wind",
      validTo: "2026-11-13T18:00:00+01:00",
    });
    for (const input of [{}, { land: "DE-SH", station: "S1" }]) {
      const refused = await run("warnings", input);
      expect(refused.columns).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      expect(refused.requests).toEqual([]);
    }
  });

  it("gives the outlook with the registry's own sentence and says when tomorrow is not shown", async () => {
    const { rows } = await run("outlook", {});
    const data = rows.data as {
      state: string;
      statement: string;
      tomorrow: string;
      tomorrowShown: boolean;
      entities: Record<string, unknown>[];
    };
    expect(data.state).toBe("may_be_shown");
    expect(data.statement).toMatch(/^On 185 days from 2026-03-27 to 2026-09-27/);
    expect(data.tomorrow).toBe("2026-11-14");
    expect(data.tomorrowShown).toBe(false);
    expect(data.entities[0]).toEqual({
      id: "germany",
      lastDay: "2026-10-31",
      lastSharePercent: 87.8,
      observedArrivals: 376_190,
      targetDay: "2026-11-01",
      usualPercent: 89.2,
      lowPercent: 88.4,
      expectedPercent: 89.9,
      highPercent: 91.3,
      days: 185,
      rangeHeldPercent: 81.6,
    });
  });

  it("gives how long past disruptions of a cause lasted, only for the classes that may be shown", async () => {
    const { rows } = await run("disruption_durations", {});
    const data = rows.data as {
      pooled: Record<string, number>;
      classes: Record<string, unknown>[];
    };
    expect(data.pooled).toEqual({ runs: 1_737_954, typicalMinutes: 91, mostWithinMinutes: 352 });
    expect(data.classes.find((item) => item.id === "infrastructureSignal")).toEqual({
      id: "infrastructureSignal",
      level: "cause",
      runs: 73_586,
      typicalMinutes: 79,
      mostWithinMinutes: 227,
    });
    expect(data.classes.map((item) => item.id)).toContain("operationalPrecedingTrain");
  });

  it("answers a route that fails with a typed error and no data", async () => {
    const setup = world();
    const unknown = setup.ledger.register({
      kind: "line",
      id: "no-such-line",
      label: "X",
      line: "X",
      category: "reg",
      operatorId: null,
    });
    const tool = MAP_TOOLS.find((item) => item.name === "line_profile") as ToolDefinition;
    const api = new ApiClient({
      baseUrl: "http://api.invalid",
      fetch: async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 }),
    });
    const result = await tool.execute({ line: unknown }, { api, ledger: setup.ledger, at: AT });
    expect(result).toMatchObject({ ok: false, error: { code: "not_found" } });
    const handle = await tool.execute({ line: "S1" }, { api, ledger: setup.ledger, at: AT });
    expect(handle).toMatchObject({ ok: false, error: { code: "wrong_handle_kind" } });
  });
});

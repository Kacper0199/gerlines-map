import { readdirSync, readFileSync } from "node:fs";
import { NEUTRAL_CAUSE_CODE } from "@gerlines/schema/signals/persons";
import { describe, expect, it } from "vitest";
import { ApiClient } from "./api-client.ts";
import { IdLedger } from "./ledger.ts";
import { resultText } from "./result.ts";
import type { ToolDefinition } from "./tool.ts";
import { ALL_TOOLS, MAP_TOOLS } from "./tools/index.ts";

/**
 * Rule 1 of docs/signals.md for the assistant's tools (rule 2: every consumer carries its own test). The tools read
 * the public API only. No tool reads a notice route today; the ones that read an answer which can carry a cause are
 * the station board (the API's rows hold cause classes), the past durations of disruptions (one row per cause class)
 * and the warnings. Each must pass on nothing of a cause that involves persons, also when the answer holds more than
 * it should. The station, train and message below are invented.
 */
const SOURCE = new URL("./", import.meta.url);
const FIXTURES = new URL("../test/fixtures-map/", import.meta.url);
const AT = "2026-11-13T16:00:00Z";

const ROUTES: readonly (readonly [RegExp, string])[] = [
  [/\/stations\/[^/]+\/board$/, "board"],
  [/\/trains\/running$/, "running"],
  [/\/lines$/, "lines"],
  [/\/lines\/[^/]+\/profile$/, "profile"],
  [/\/warnings$/, "warnings-land"],
  [/\/forecasts\/outlook$/, "outlook"],
  [/\/forecasts\/disruption-durations$/, "durations"],
];

const INPUTS: Readonly<Record<string, (handles: { station: string; line: string }) => unknown>> = {
  station_board: ({ station }) => ({ station }),
  running_trains: () => ({ category: "hsr" }),
  lines: () => ({ query: "RE1" }),
  line_profile: ({ line }) => ({ line }),
  warnings: () => ({ land: "DE-SH" }),
  outlook: () => ({}),
  disruption_durations: () => ({}),
};

/** What a notice about persons would carry if a route handed it over whole. */
const LEAK = {
  noticeId: "invented-message-17",
  sourceCode: 7,
  himCategory: "POLIZEIEINSATZ",
  causeText: "Personen im Gleis",
  notice: {
    neutral: false,
    kind: "delay_cause",
    causeCode: NEUTRAL_CAUSE_CODE,
    sourceCode: 7,
    noticeId: "invented-message-17",
    detail: { text: "Personen im Gleis" },
    firstSeenAt: "2030-01-01T10:43:00.000Z",
  },
};

const LEAKED =
  /invented-message-17|POLIZEIEINSATZ|Personen|sourceCode|noticeId|himCategory|causeText|external\.emergency|externalEmergency|emergency|10:43/i;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** `value` with the leak added to every object in it, and the neutral class in every list of causes. */
function withLeak(value: Json): Json {
  if (Array.isArray(value)) return value.map(withLeak);
  if (value === null || typeof value !== "object") return value;
  const out: { [key: string]: Json } = { ...LEAK };
  for (const [key, item] of Object.entries(value)) {
    out[key] = key === "causes" ? [NEUTRAL_CAUSE_CODE] : withLeak(item);
  }
  return out;
}

function sourceFiles(folder: URL, prefix = ""): { path: string; text: string }[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(new URL(`${entry.name}/`, folder), `${path}/`);
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) return [];
    return [{ path, text: readFileSync(new URL(entry.name, folder), "utf8") }];
  });
}

async function run(name: string, change: (answer: Json) => Json) {
  const tool = MAP_TOOLS.find((item) => item.name === name) as ToolDefinition;
  const api = new ApiClient({
    baseUrl: "http://api.invalid",
    now: () => Date.parse(AT),
    fetch: async (url) => {
      const fixture = ROUTES.find(([pattern]) => pattern.test(url.pathname))?.[1];
      if (fixture === undefined) return new Response("{}", { status: 404 });
      const answer = JSON.parse(readFileSync(new URL(`${fixture}.json`, FIXTURES), "utf8")) as Json;
      return new Response(JSON.stringify(change(answer)), {
        headers: { "content-type": "application/json" },
      });
    },
  });
  const ledger = new IdLedger();
  const station = ledger.register({
    kind: "station",
    id: "4eda9b92-2ddf-5610-b59b-ed665a8b2610",
    label: "Beispielstadt Hbf",
  });
  const line = ledger.register({
    kind: "line",
    id: "s1.db-regio-ag-nrw",
    label: "S 1",
    line: "S1",
    category: "sbahn",
    operatorId: "db-regio-ag-nrw",
  });
  const input = INPUTS[name]?.({ station, line });
  const columns = await tool.execute(input, { api, ledger, at: AT });
  return { columns, text: `${resultText(columns)} ${JSON.stringify(tool.rows(columns))}` };
}

describe("rule 1 in the assistant's tools", () => {
  const files = sourceFiles(SOURCE);

  it("reads no notice route and no alert: a tool that starts to brings its own persons test", () => {
    const routes = files.flatMap((file) => file.text.match(/["'`]\/api\/v1\/[^"'`]*/g) ?? []);
    expect(routes.length).toBeGreaterThan(15);
    expect(routes.filter((route) => /notice|alert/i.test(route))).toEqual([]);
  });

  it("names no table of the database and brings no database client: the public API is its only source", () => {
    const tables = /\balert_(?:message|scope)\b|\btrain_notice\w*|\bnotice_link\w*|\bcause_map\w*/;
    const clients = /from\s+["'](?:pg|kysely|@gerlines\/db)["']/;
    expect(files.length).toBeGreaterThan(20);
    expect(
      files.filter((file) => tables.test(file.text) || clients.test(file.text)).map((f) => f.path),
    ).toEqual([]);
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(Object.keys(manifest.dependencies).sort()).toEqual(["@gerlines/schema", "zod"]);
  });

  it("covers every tool over the routes that can carry a cause", () => {
    expect(Object.keys(INPUTS).sort()).toEqual(MAP_TOOLS.map((tool) => tool.name).sort());
    expect(ALL_TOOLS.length - MAP_TOOLS.length).toBe(8);
  });

  it.each(Object.keys(INPUTS))(
    "%s passes on nothing of a persons notice, whatever the answer holds beside its own fields",
    async (name) => {
      const plain = await run(name, (answer) => answer);
      expect(plain.columns.ok, plain.text.slice(0, 300)).toBe(true);
      const leaking = await run(name, withLeak);
      expect(leaking.columns.ok, leaking.text.slice(0, 300)).toBe(true);
      expect(leaking.text).not.toMatch(LEAKED);
      expect(leaking.text.length).toBeGreaterThan(200);
    },
  );

  it("gives the neutral class no row of past durations, shown or not, and no figure of it", async () => {
    const figures = { episodes: 987654, quantiles: { p25: 4321, p50: 5432, p75: 6543, p90: 7654 } };
    for (const shown of [false, true]) {
      const { columns, text } = await run("disruption_durations", (answer) => {
        const durations = answer as { classes: Json[] };
        return {
          ...durations,
          classes: [
            { id: NEUTRAL_CAUSE_CODE, level: "cause", shown, ...figures },
            ...durations.classes,
          ],
        };
      });
      expect(columns.ok).toBe(true);
      expect(text, `shown ${shown}`).not.toMatch(/emergency|987654|5432|7654/i);
      expect(text).toMatch(/construction/);
    }
  });
});

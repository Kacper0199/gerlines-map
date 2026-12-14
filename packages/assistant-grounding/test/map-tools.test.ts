import { readFileSync } from "node:fs";
import { ApiClient, IdLedger, MAP_TOOLS, type ToolDefinition } from "@gerlines/assistant-tools";
import { describe, expect, it } from "vitest";
import { ground, type Language, schemaLeaves } from "../src/index.ts";

const FIXTURES = new URL("../../assistant-tools/test/fixtures-map/", import.meta.url);

async function resultOf(name: string, file: string, input: unknown, ledger = new IdLedger()) {
  const tool = MAP_TOOLS.find((item) => item.name === name) as ToolDefinition;
  const api = new ApiClient({
    baseUrl: "http://api.invalid",
    fetch: async () => new Response(readFileSync(new URL(`${file}.json`, FIXTURES), "utf8")),
  });
  return tool.execute(input, { api, ledger, at: "2026-11-13T16:00:00Z" });
}

async function render(
  name: string,
  file: string,
  input: unknown,
  draft: string,
  language: Language = "en",
  ledger = new IdLedger(),
) {
  const result = await resultOf(name, file, input, ledger);
  return ground(draft, { language, calls: [{ number: 0, tool: name, result }] });
}

function stationLedger(): IdLedger {
  const ledger = new IdLedger();
  ledger.register({
    kind: "station",
    id: "4eda9b92-2ddf-5610-b59b-ed665a8b2610",
    label: "Köln Hbf",
  });
  return ledger;
}

describe("the measure of every value of the tools at the map's instant", () => {
  it("leaves no number without a measure", () => {
    const leaves = MAP_TOOLS.flatMap((tool) =>
      schemaLeaves(tool).map((leaf) => ({ tool: tool.name, ...leaf })),
    );
    expect(leaves.filter((leaf) => leaf.kind.kind === "no_measure")).toEqual([]);
    expect(leaves.filter((leaf) => leaf.kind.kind === "measure").length).toBeGreaterThan(50);
  });

  it("renders a board row's delay and times, and names the train as it stands", async () => {
    const answer = await render(
      "station_board",
      "board",
      { station: "S1", limit: 8 },
      "RB48 was due at {{0:rows.0.scheduled}} and left {{0:rows.T1.delayMinutes}} late, at {{0:rows.0.expected}}. The board holds {{0:total}} departures in the next {{0:windowMinutes}}.",
      "en",
      stationLedger(),
    );
    expect(answer.refusals).toEqual([]);
    expect(answer.answer).toBe(
      "RB48 was due at 16:36 and left 24 minutes late, at 17:00. The board holds 65 departures in the next 60 minutes.",
    );
  });

  it("renders a line's section in German and a running train in Polish", async () => {
    const ledger = new IdLedger();
    ledger.register({
      kind: "line",
      id: "s1.db-regio-ag-nrw",
      label: "S 1",
      line: "S1",
      category: "sbahn",
      operatorId: null,
    });
    const section = await render(
      "line_profile",
      "profile",
      { line: "L1" },
      "Zwischen Dortmund Universität und Dortmund Oespel verloren {{0:directions.0.sections.3.losingPercent}} der {{0:directions.0.sections.3.runs}} Fahrten Zeit, bei {{0:directions.0.sections.3.observedKmh}}.",
      "de",
      ledger,
    );
    expect(section.refusals).toEqual([]);
    expect(section.answer).toMatch(
      /^Zwischen Dortmund Universität und Dortmund Oespel verloren 23,8\s% der 42 Fahrten Zeit, bei 77,5 km\/h\.$/,
    );
    const running = await render(
      "running_trains",
      "running",
      { category: "hsr" },
      "Teraz jedzie {{0:total}} takich pociągów, a najbardziej opóźniony ma {{0:trains.0.delayMinutes}} opóźnienia.",
      "pl",
    );
    expect(running.refusals).toEqual([]);
    expect(running.answer).toMatch(
      /^Teraz jedzie \d+ takich pociągów, a najbardziej opóźniony ma \d+ minut/,
    );
  });

  it("renders the outlook by an entity's code and a warning's end, and refuses the registry's numbers in a model's own words", async () => {
    const result = await resultOf("outlook", "outlook", {});
    const statement = (result as { data: { statement: string } }).data.statement;
    const outlook = ground(
      "For {{0:entities.germany.targetDay|date}} the forecast expects {{0:entities.germany.expectedPercent}} of arrivals on time, between {{0:entities.germany.lowPercent}} and {{0:entities.germany.highPercent}}.",
      { language: "en", calls: [{ number: 0, tool: "outlook", result }] },
    );
    expect(outlook.refusals).toEqual([]);
    expect(outlook.answer).toBe(
      "For 1 November 2026 the forecast expects 89.9% of arrivals on time, between 88.4% and 91.3%.",
    );
    expect(statement).toContain("was off by 1.3 points on average");
    expect(
      ground(statement, { language: "en", calls: [{ number: 0, tool: "outlook", result }] }).ok,
    ).toBe(false);
    const invented = ground("The forecast was off by 1.3 points on average.", {
      language: "en",
      calls: [{ number: 0, tool: "outlook", result }],
    });
    expect(invented.ok).toBe(false);
    const warning = await render(
      "warnings",
      "warnings-land",
      { land: "DE-SH" },
      "A warning of gale-force gusts is in force until {{0:warnings.0.validTo}}, one of {{0:total}}.",
    );
    expect(warning.refusals).toEqual([]);
    expect(warning.answer).toBe("A warning of gale-force gusts is in force until 18:00, one of 4.");
  });

  it("renders how long past disruptions lasted", async () => {
    const answer = await render(
      "disruption_durations",
      "durations",
      {},
      "A signal failure typically lasted {{0:classes.infrastructureSignal.typicalMinutes}}, and most had ended within {{0:classes.infrastructureSignal.mostWithinMinutes|hm}} ({{0:pooled.runs}} runs of every cause).",
    );
    expect(answer.refusals).toEqual([]);
    expect(answer.answer).toBe(
      "A signal failure typically lasted 79 minutes, and most had ended within 3 hours 47 minutes (1,737,954 runs of every cause).",
    );
  });
});

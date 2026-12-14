import { readFileSync } from "node:fs";
import { TOOLS } from "@gerlines/assistant-tools";
import { describe, expect, it } from "vitest";
import { clock, formatNumber, ground, schemaLeaves, wholeMinutesTruncated } from "../src/index.ts";
import { frozenSets } from "./frozen.ts";

const allLeaves = TOOLS.flatMap((tool) =>
  schemaLeaves(tool).map((leaf) => ({ tool: tool.name, ...leaf })),
);

describe("the measure of every value of every tool", () => {
  it("leaves no number of any result schema without a measure or a reason", () => {
    expect(allLeaves.filter((leaf) => leaf.kind.kind === "no_measure")).toEqual([]);
  });

  it("takes the unit from the field name or the schema format, and declares counts and hours here", () => {
    const declaredHere = allLeaves
      .filter((leaf) => leaf.kind.kind === "measure" && leaf.kind.basis === "declared_here")
      .map((leaf) => `${leaf.tool} ${leaf.path}`);
    expect(declaredHere.length).toBe(DECLARED_HERE_COUNT);
    expect(
      allLeaves.filter(
        (leaf) => leaf.kind.kind === "measure" && leaf.kind.basis !== "declared_here",
      ).length,
    ).toBe(FROM_SCHEMA_COUNT);
  });
});

const DECLARED_HERE_COUNT = 84;
const FROM_SCHEMA_COUNT = 145;

const ISO_CLOCK = /T(\d{2}:\d{2}):\d{2}[+-]\d{2}:\d{2}$/;

function* instantsOf(value: unknown): Generator<string> {
  if (typeof value === "string" && ISO_CLOCK.test(value)) yield value;
  else if (Array.isArray(value)) for (const item of value) yield* instantsOf(item);
  else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) yield* instantsOf(item);
  }
}

function* tenthsOf(value: unknown): Generator<number> {
  if (typeof value === "number" && !Number.isInteger(value)) yield value;
  else if (Array.isArray(value)) for (const item of value) yield* tenthsOf(item);
  else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) yield* tenthsOf(item);
  }
}

describe("agreement with the tool package's own formatting", () => {
  const results = frozenSets().flatMap((set) => set.calls.map((call) => call.result));

  it("shows every time of every frozen result as the tool package's Berlin time, to the minute", () => {
    const instants = results.flatMap((result) => [...instantsOf(result)]);
    expect(instants.length).toBeGreaterThan(300);
    for (const instant of instants) {
      expect(clock(Date.parse(instant), "en"), instant).toBe(ISO_CLOCK.exec(instant)?.[1]);
    }
  });

  it("shows every one-decimal value of every frozen result with the same digits", () => {
    const values = results.flatMap((result) => [...tenthsOf(result)]);
    expect(values.length).toBeGreaterThan(500);
    for (const value of values) {
      expect(formatNumber(value, 1, "en").replace(/,/g, ""), String(value)).toBe(value.toFixed(1));
    }
  });

  it("truncates seconds to whole minutes where the tool package rounds a delay (D-092)", () => {
    const seconds: number[] = [];
    for (const name of ["train-typical", "train-worst", "train-paging"]) {
      const text = readFileSync(
        new URL(`../../assistant-tools/test/fixtures/${name}.json`, import.meta.url),
        "utf8",
      );
      for (const match of text.matchAll(/"(?:arrival|departure)?[dD]elaySeconds":\s*(-?\d+)/g)) {
        seconds.push(Number(match[1]));
      }
    }
    const rounded = (value: number) => Math.sign(value) * Math.round(Math.abs(value) / 60);
    const differ = seconds.filter((value) => rounded(value) !== wholeMinutesTruncated(value));
    expect({ delays: seconds.length, differ: differ.length }).toEqual(RECORDED_DELAYS);
  });

  it("renders a seconds value as whole minutes toward zero", () => {
    const calls = [
      {
        number: 0,
        tool: "data_status",
        result: frozenSets().find((set) => set.id === "data-status")?.calls[0]?.result,
      },
    ];
    expect(ground("{{0:sources.0.staleAfterSeconds}}", { language: "en", calls }).answer).toBe(
      "10 minutes",
    );
  });
});

const RECORDED_DELAYS = { delays: 233, differ: 0 };

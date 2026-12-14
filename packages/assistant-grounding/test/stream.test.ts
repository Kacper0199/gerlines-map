import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  endStream,
  type GroundingContext,
  ground,
  pushChunk,
  type StreamStep,
  startStream,
  type TurnCall,
} from "../src/index.ts";
import { frozenSet, turnOf } from "./frozen.ts";

const calls = turnOf("train-typical");
const context: GroundingContext = { language: "en", calls };

const FRAGMENTS = [
  "The RE7 is ",
  "{{0:delayMinutes}}",
  " late",
  ", due at ",
  "{{0:stops.S4.arrival.predicted}}",
  "{{0:stops.2.platformActual}}",
  "{{0:stops.9.name}}",
  "{{0:delayMinutes",
  "{",
  "}}",
  "{{ 0:x }}",
  " one of them",
  " only one",
  " 62",
  " zwei",
  " Hamm (Westf) Hbf",
  " RE 7",
  " ICE 104",
  ".",
  "\n1. ",
  " ",
];

const drafts = fc
  .array(fc.constantFrom(...FRAGMENTS), { maxLength: 24 })
  .map((parts) => parts.join(""));

function chunked(draft: string, cuts: readonly number[]): string[] {
  const points = [...new Set(cuts.map((cut) => cut % (draft.length + 1)))].sort((a, b) => a - b);
  const chunks: string[] = [];
  let from = 0;
  for (const point of points) {
    chunks.push(draft.slice(from, point));
    from = point;
  }
  chunks.push(draft.slice(from));
  return chunks;
}

function stream(draft: string, cuts: readonly number[], at: GroundingContext = context) {
  let state = startStream(at);
  const steps: StreamStep[] = [];
  for (const chunk of chunked(draft, cuts)) {
    const step = pushChunk(state, chunk);
    steps.push(step);
    state = step.state;
  }
  steps.push(endStream(state));
  return steps;
}

describe("the stream", () => {
  it("gives, chunk by chunk, exactly what the whole draft gives", () => {
    fc.assert(
      fc.property(drafts, fc.array(fc.nat(), { maxLength: 12 }), (draft, cuts) => {
        const whole = ground(draft, context);
        const steps = stream(draft, cuts);
        expect(steps.map((step) => step.text).join("")).toBe(whole.answer);
        expect(steps.flatMap((step) => step.references)).toEqual(whole.references);
        expect(steps.flatMap((step) => step.refusals)).toEqual(whole.refusals);
        expect(steps[steps.length - 1]?.held).toBe("");
      }),
      { numRuns: 300 },
    );
  });

  it("never gives out a number word before the word after it has arrived", () => {
    const padding = "The train left Hamm on time and then lost time on the way, and it is one";
    const first = pushChunk(startStream(context), padding);
    expect(first.text).toBe(padding.slice(0, -"is one".length));
    expect(first.held).toBe("is one");
    const second = endStream(pushChunk(first.state, " of the late ones.").state);
    expect(first.text + second.text).toBe(`${padding} of the late ones.`);
    expect(second.refusals).toEqual([]);
    const pushed = pushChunk(startStream(context), `${padding}. Only one train.`);
    const refusals = [...pushed.refusals, ...endStream(pushed.state).refusals];
    expect(refusals.map((item) => (item.kind === "bare_number" ? item.text : item.kind))).toEqual([
      "one",
      "one",
    ]);
  });

  it("holds an open reference back until it closes", () => {
    const first = pushChunk(startStream(context), "It is {{0:delay");
    expect(first.text).toBe("");
    expect(first.held).toBe("It is {{0:delay");
    const second = pushChunk(first.state, "Minutes}} late.");
    expect(first.text + second.text).toBe("It is 62 minutes ");
    expect(second.references.map((reference) => reference.text)).toEqual(["62 minutes"]);
  });
});

describe("rendering", () => {
  it("leaves no reference syntax in any answer", () => {
    fc.assert(
      fc.property(drafts, (draft) => {
        expect(ground(draft, context).answer).not.toContain("{{");
      }),
      { numRuns: 300 },
    );
  });

  it("gives back text without references as it is", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 120 }), (text) => {
        fc.pre(!text.includes("{{"));
        expect(ground(text, context).answer).toBe(text);
      }),
      { numRuns: 500 },
    );
  });

  it("never reads a third-party name with the syntax as a reference", () => {
    const planted = (name: string): TurnCall[] => {
      const call = structuredClone(frozenSet("train-typical").calls[0]) as {
        tool: string;
        result: { data: { stops: { rows: unknown[][] } } };
      };
      (call.result.data.stops.rows[2] as unknown[])[1] = name;
      return [{ number: 0, tool: call.tool, result: call.result }];
    };
    const names = fc
      .array(
        fc.constantFrom("Drensteinfurt", " ", "{{", "}}", "0:delayMinutes", "|hm", "0", "{", "}"),
        {
          minLength: 1,
          maxLength: 8,
        },
      )
      .map((parts) => parts.join("").trim())
      .filter((name) => name.includes("{{") && name.length > 2);
    fc.assert(
      fc.property(names, (name) => {
        const grounded = ground(`It stops at ${name} soon.`, {
          language: "en",
          calls: planted(name),
        });
        expect(grounded.references.filter((reference) => reference.status !== "failed")).toEqual(
          [],
        );
        expect(grounded.answer).not.toContain("{{");
      }),
      { numRuns: 200 },
    );
  });
});

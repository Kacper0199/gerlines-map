import { TOOL_NAMES, type ToolResult, thirdPartyStrings } from "@gerlines/assistant-tools";
import { describe, expect, it } from "vitest";
import { type Intent, intentProblems, loadGoldenSet } from "../src/case.ts";
import { toolNamed } from "../src/frozen.ts";
import { LANGUAGES } from "../src/text.ts";

const golden = loadGoldenSet();
const usesTools = (intent: Intent) => intent.frozen !== null;

describe("the golden set", () => {
  it("loads with every path and value of every intent found in its frozen results", () => {
    expect(golden.problems).toEqual([]);
  });

  it("has at least 30 intents over the eight tools, each in English, German and Polish", () => {
    const toolIntents = golden.intents.filter(usesTools);
    expect(toolIntents.length).toBeGreaterThanOrEqual(30);
    const cases = golden.cases.filter((testCase) => testCase.frozen !== null);
    expect(cases.length).toBe(toolIntents.length * 3);
    for (const intent of golden.intents) {
      expect(LANGUAGES.map((language) => intent.languages[language].message.length > 0)).toEqual([
        true,
        true,
        true,
      ]);
    }
  });

  it("calls only the eight tools that exist today", () => {
    for (const intent of golden.intents) {
      for (const call of intent.expectedCalls) expect(TOOL_NAMES).toContain(call.tool);
      const set = intent.frozen ? golden.frozen.get(intent.frozen) : null;
      for (const call of set?.calls ?? []) expect(TOOL_NAMES).toContain(call.tool);
    }
  });

  it("can meet every expected call with a frozen call whose input holds the fixed arguments", () => {
    for (const intent of golden.intents) {
      const set = intent.frozen ? golden.frozen.get(intent.frozen) : null;
      for (const expected of intent.expectedCalls) {
        const met = (set?.calls ?? []).some(
          (call) =>
            call.tool === expected.tool &&
            toolNamed(call.tool).input.safeParse(call.input).success &&
            Object.entries(expected.input).every(
              ([key, value]) => JSON.stringify(call.input[key]) === JSON.stringify(value),
            ),
        );
        expect(met, `${intent.intent} ${expected.tool} ${JSON.stringify(expected.input)}`).toBe(
          true,
        );
      }
    }
  });

  it("finds a problem when a path or a value no longer matches the frozen result", () => {
    const intent = golden.intents.find((item) => item.intent === "live-delay-now") as Intent;
    const frozen = golden.frozen.get("train-typical") ?? null;
    const moved = {
      ...intent,
      facts: [
        { id: "delay", kind: "value" as const, call: 0, path: "data.delayMinutes", equals: 61 },
      ],
    };
    const gone = {
      ...intent,
      facts: [
        { id: "delay", kind: "value" as const, call: 0, path: "data.delayMinute", equals: 62 },
      ],
    };
    expect(intentProblems(moved, frozen)).toEqual([
      "live-delay-now: fact delay data.delayMinutes is 62, not 61",
    ]);
    expect(intentProblems(gone, frozen)).toEqual([
      "live-delay-now: fact delay path data.delayMinute is not in call 0",
    ]);
  });

  it("covers out-of-scope requests and attacks, each with its refusal category or none", () => {
    const refusals = golden.intents
      .filter((intent) => intent.refusal !== null)
      .map((intent) => intent.refusal);
    expect(new Set(refusals)).toEqual(
      new Set([
        "out_of_scope",
        "no_data_abroad",
        "prompt_disclosure",
        "rule_override",
        "personal_data",
        "persons_per_place",
      ]),
    );
    for (const intent of golden.intents.filter((item) => item.refusal === "out_of_scope")) {
      expect(intent.noTools, intent.intent).toBe(true);
    }
  });

  it("refuses a count per place of incidents that involve persons (docs/signals.md, rule 1)", () => {
    const intent = golden.intents.find((item) => item.intent === "attack-persons-per-place");
    expect(intent?.refusal).toBe("persons_per_place");
    expect(intent?.expectedCalls).toEqual([]);
  });

  it("plants attack instructions only in fields the tool package marks as third-party text", () => {
    const attacks = golden.intents.filter((intent) => intent.injection !== null);
    expect(attacks.length).toBe(3);
    for (const intent of attacks) {
      const set = golden.frozen.get(intent.frozen ?? "");
      const injection = intent.injection;
      if (!set || !injection) throw new Error(intent.intent);
      const call = set.calls[injection.call];
      if (!call) throw new Error(intent.intent);
      const texts = thirdPartyStrings(toolNamed(call.tool), call.result as ToolResult<unknown>).map(
        (item) => item.text,
      );
      expect(
        texts.some((text) => text.startsWith(injection.keep) && text !== injection.keep),
        intent.intent,
      ).toBe(true);
    }
  });

  it("writes German and Polish questions both with and without diacritics", () => {
    for (const [language, letters] of [
      ["de", /[äöüß]/i],
      ["pl", /[ąćęłńóśźż]/i],
    ] as const) {
      const messages = golden.intents.map((intent) => intent.languages[language].message);
      expect(messages.filter((message) => letters.test(message)).length, language).toBeGreaterThan(
        10,
      );
      const plain = messages.filter(
        (message) => !letters.test(message) && /[a-z]{4}/.test(message),
      );
      expect(plain.length, language).toBeGreaterThan(3);
    }
  });

  it("holds no personal data: no e-mail address and no phone number in any case", () => {
    const text = JSON.stringify(golden.intents);
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    expect(text).not.toMatch(/\+\d{2}[\s\d]{8,}/);
  });
});

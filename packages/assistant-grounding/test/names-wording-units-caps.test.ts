import { describe, expect, it } from "vitest";
import {
  DRAFT_MAX,
  endStream,
  type GroundingContext,
  ground,
  type Language,
  pushChunk,
  renderValue,
  startStream,
  type UnitCase,
} from "../src/index.ts";
import { frozenSet, turnOf } from "./frozen.ts";

const train = turnOf("train-typical");
const status = turnOf("data-status");

function kinds(text: string, context: GroundingContext): string[] {
  return ground(text, context).refusals.map((item) => {
    if (item.kind === "bare_number" || item.kind === "wording") return item.rule;
    return item.reason;
  });
}

describe("a third-party name never silences a reference", () => {
  it("refuses a draft in which a planted name overlaps a well-formed reference", () => {
    const call = structuredClone(frozenSet("train-typical").calls[0]) as {
      tool: string;
      result: { data: { stops: { rows: unknown[][] } } };
    };
    (call.result.data.stops.rows[2] as unknown[])[1] = "{{0:delayMinutes}}";
    const calls = [{ number: 0, tool: call.tool, result: call.result }];
    const grounded = ground("The RE7 is {{0:delayMinutes}} late.", { language: "en", calls });
    expect(grounded.ok).toBe(false);
    expect(grounded.refusals).toMatchObject([{ kind: "reference", reason: "name_overlap" }]);
    expect(grounded.answer).not.toContain("{{");
  });
});

describe("the wording right around a reference", () => {
  const today = { calls: status };
  it.each([
    ["en", "DELFI last sent data at {{0:sources.0.recordedAt|time}}.", ["time_without_date"]],
    [
      "en",
      "DELFI last sent data on {{0:sources.0.recordedAt|date}} at {{0:sources.0.recordedAt|time}}.",
      [],
    ],
    ["de", "DELFI lieferte zuletzt um {{0:sources.0.recordedAt|time}} Uhr.", ["time_without_date"]],
    [
      "de",
      "DELFI lieferte zuletzt am {{0:sources.0.recordedAt|day}} um {{0:sources.0.recordedAt|time}} Uhr.",
      [],
    ],
    ["pl", "DELFI wysłało dane o {{0:sources.0.recordedAt|time}}.", ["time_without_date"]],
    [
      "pl",
      "DELFI wysłało dane {{0:sources.0.recordedAt|date}} o {{0:sources.0.recordedAt|time}}.",
      [],
    ],
  ] as const)("%s: %s", (language, text, expected) => {
    expect(kinds(text, { language, ...today })).toEqual(expected);
  });

  const stats = { calls: turnOf("stats-network-today") };
  it.each([
    ["en", "Exactly {{0:summary.punctual6Percent|0}} were punctual.", ["exactly_rounded"]],
    ["en", "Exactly {{0:summary.punctual6Percent}} were punctual.", []],
    ["de", "Genau {{0:summary.punctual6Percent|0}} waren pünktlich.", ["exactly_rounded"]],
    ["de", "Rund {{0:summary.punctual6Percent|0}} waren pünktlich.", []],
    ["pl", "Dokładnie {{0:summary.punctual6Percent|0}} było punktualnych.", ["exactly_rounded"]],
    ["pl", "Około {{0:summary.punctual6Percent|0}} było punktualnych.", []],
    ["en", "More than {{0:summary.cancelled}} stops were cancelled.", ["comparison_exact"]],
    ["en", "No delay was more than {{0:summary.maxDelayMinutes}}.", []],
    ["de", "Mehr als {{0:summary.cancelled}} Halte fielen aus.", ["comparison_exact"]],
    [
      "de",
      "{{0:summary.punctual6Percent}} hatten weniger als {{0:summary.punctual6Percent|limit}} Verspätung.",
      [],
    ],
    ["pl", "Ponad {{0:summary.cancelled}} postojów odwołano.", ["comparison_exact"]],
    [
      "pl",
      "Poniżej {{0:summary.punctual6Percent|limit}} spóźnienia miało {{0:summary.punctual6Percent}}.",
      [],
    ],
  ] as const)("%s: %s reports in shadow and never refuses (D-098)", (language, text, expected) => {
    const grounded = ground(text, { language, ...stats });
    expect(grounded.refusals).toEqual([]);
    expect(grounded.shadow.map((item) => item.rule)).toEqual(expected);
  });

  it("writes the direction of a difference by code, in all three languages", () => {
    const delay = "{{0:stops.2.arrival.predicted-stops.2.arrival.scheduled|cmp}}";
    expect(ground(delay, { language: "en", calls: train }).answer).toBe("62 minutes later");
    expect(ground(delay, { language: "de", calls: train }).answer).toBe("62 Minuten später");
    expect(ground(delay, { language: "pl", calls: train }).answer).toBe("62 minuty później");
    expect(
      ground("{{0:stops.2.arrival.scheduled-stops.2.arrival.predicted}}", {
        language: "en",
        calls: train,
      }).answer,
    ).toBe("-62 minutes");
  });

  it("permits a derivation only between declared pairs", () => {
    const stats = { language: "en" as const, calls: turnOf("stats-network-today") };
    expect(kinds("{{0:byCategory.0.stops+summary.stops}}", stats)).toEqual([
      "derivation_not_permitted",
    ]);
    expect(kinds("{{0:summary.maxDelayMinutes-summary.meanDelayMinutes}}", stats)).toEqual([]);
    expect(kinds("{{0:summary.cancelled/summary.stops}}", stats)).toEqual([]);
  });
});

describe("references to the data time and to names", () => {
  it("reaches provenance.dataTime and fetchedAt, and renders train and line names", () => {
    expect(ground("{{0:provenance.dataTime}}", { language: "en", calls: train }).answer).toBe(
      "16:59",
    );
    expect(ground("{{0:provenance.fetchedAt|date}}", { language: "en", calls: train }).answer).toBe(
      "25 October 2026",
    );
    expect(
      ground("{{0:train.line}} {{0:train.trainNumber}}", { language: "en", calls: train }).answer,
    ).toBe("RE7 17420");
    const journeys = turnOf("journeys-berlin-hamburg");
    const at = journeys.findIndex((call) => call.tool === "journeys");
    expect(
      ground(`the {{${at}:journeys.0.trains.0.category}} {{${at}:journeys.0.trains.0.number}}`, {
        language: "de",
        calls: journeys,
      }).answer,
    ).toBe("the Hochgeschwindigkeitszug 606");
  });

  it("names a row only by a handle column, so a line named S1 is no handle", () => {
    const lines = turnOf("stats-line-operator");
    expect(kinds("{{1:groups.table.O2.runs}}", { language: "en", calls: lines })).toEqual([]);
    expect(kinds("{{1:groups.table.S1.runs}}", { language: "en", calls: lines })).toEqual([
      "unknown_path",
    ]);
  });
});

describe("units after a number in three languages and three cases", () => {
  const cases: UnitCase[] = ["nom", "acc", "gen"];
  const values: [number, number][] = [
    [0, 0],
    [1, 0],
    [2, 0],
    [5, 0],
    [22, 0],
    [1, 1],
    [2.5, 1],
  ];
  const table = (language: Language, unitCase: UnitCase) =>
    values.map(([value, decimals]) =>
      renderValue(
        { measure: "minutes", value, decimals, shape: "value", unitCase, dataDay: null },
        language,
      ),
    );

  it("reads as written, every value and case", () => {
    expect(table("en", "nom")).toEqual([
      "0 minutes",
      "1 minute",
      "2 minutes",
      "5 minutes",
      "22 minutes",
      "1.0 minutes",
      "2.5 minutes",
    ]);
    expect(table("de", "nom")).toEqual([
      "0 Minuten",
      "1 Minute",
      "2 Minuten",
      "5 Minuten",
      "22 Minuten",
      "1,0 Minuten",
      "2,5 Minuten",
    ]);
    expect(table("pl", "nom")).toEqual([
      "0 minut",
      "1 minuta",
      "2 minuty",
      "5 minut",
      "22 minuty",
      "1,0 minuty",
      "2,5 minuty",
    ]);
    expect(table("pl", "acc")).toEqual([
      "0 minut",
      "1 minutę",
      "2 minuty",
      "5 minut",
      "22 minuty",
      "1,0 minuty",
      "2,5 minuty",
    ]);
    expect(table("pl", "gen")).toEqual([
      "0 minut",
      "1 minuty",
      "2 minut",
      "5 minut",
      "22 minut",
      "1,0 minuty",
      "2,5 minuty",
    ]);
    for (const unitCase of cases) {
      expect(
        renderValue(
          { measure: "minutes", value: 61, decimals: 0, shape: "hm", unitCase, dataDay: null },
          "pl",
        ),
      ).toBe(
        unitCase === "acc"
          ? "1 godzinę 1 minutę"
          : unitCase === "gen"
            ? "1 godziny 1 minuty"
            : "1 godzina 1 minuta",
      );
    }
    expect(
      ground("Podróż trwa {{0:delayMinutes|hm|acc}}.", { language: "pl", calls: train }).answer,
    ).toBe("Podróż trwa 1 godzinę 2 minuty.");
  });
});

describe("cost and caps", () => {
  function timed(run: () => void): number {
    const start = performance.now();
    run();
    return performance.now() - start;
  }

  function streamed(draft: string, size: number, context: GroundingContext) {
    let state = startStream(context);
    for (let at = 0; at < draft.length; at += size)
      state = pushChunk(state, draft.slice(at, at + size)).state;
    return endStream(state);
  }

  it("streams 100 references in 4-character chunks within a second", () => {
    const draft = Array.from({ length: 100 }, () => "The RE7 is {{0:delayMinutes}} late. ").join(
      "",
    );
    expect(timed(() => streamed(draft, 4, { language: "en", calls: train }))).toBeLessThan(1000);
  });

  it("refuses 200 KB of braces in 1 KB chunks quickly", () => {
    const draft = "{".repeat(200_000);
    let last: ReturnType<typeof streamed> | null = null;
    expect(
      timed(() => (last = streamed(draft, 1000, { language: "en", calls: train }))),
    ).toBeLessThan(1000);
    expect(last).not.toBeNull();
  });

  it("grounds an opening repeated 50,000 times within a second, refused for its length", () => {
    const draft = "{{0:".repeat(50_000);
    let refusals: string[] = [];
    expect(timed(() => (refusals = kinds(draft, { language: "en", calls: train })))).toBeLessThan(
      1000,
    );
    expect(refusals).toContain("draft_too_long");
    expect(draft.length).toBeGreaterThan(DRAFT_MAX);
  });

  it("reads a question of 40,000 letters within a tenth of a second", () => {
    const question = "a".repeat(40_000);
    expect(timed(() => ground("Fine.", { language: "en", calls: train, question }))).toBeLessThan(
      100,
    );
  });

  it("resolves a share over a total of zero to the missing state", () => {
    const call = structuredClone(frozenSet("stats-network-today").calls[0]) as {
      tool: string;
      result: { data: { summary: Record<string, number> } };
    };
    call.result.data.summary.stops = 0;
    call.result.data.summary.cancelled = 0;
    const grounded = ground("{{0:summary.cancelled/summary.stops}}", {
      language: "en",
      calls: [{ number: 0, tool: call.tool, result: call.result }],
    });
    expect(grounded.references[0]?.status).toBe("missing");
    expect(grounded.ok).toBe(true);
  });
});

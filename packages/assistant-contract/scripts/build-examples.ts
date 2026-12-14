import { readFileSync, writeFileSync } from "node:fs";
import {
  type Case,
  draftOf,
  loadGoldenSet,
  ReferenceRecord,
  rowsOf,
  type ToolCall,
  turnCalls,
} from "@gerlines/assistant-evals";
import {
  endStream,
  type GroundingContext,
  ground,
  pushChunk,
  type RenderedReference,
  type StreamStep,
  startStream,
} from "@gerlines/assistant-grounding";
import { z } from "zod";
import type { ExampleStream } from "../src/examples.ts";
import type { AssistantChunk } from "../src/message.ts";
import type { AssistantDataParts, Locale, MessageMetadata } from "../src/parts.ts";

const GOLDEN = new URL("../../assistant-evals/candidates/references-golden.json", import.meta.url);
const OUT = new URL("../examples/", import.meta.url);

const Golden = z.array(
  z.looseObject({
    id: z.string(),
    case: z.string(),
    answer: z.string(),
    toolCalls: z.array(z.looseObject({ tool: z.string(), input: z.unknown() })),
    references: z.array(ReferenceRecord),
  }),
);

const WORDS = {
  en: {
    route: "Checking the question",
    write: "Writing the answer",
    retry: "Writing the answer again",
    sources: "Sources",
    asOf: (time: string) => `Data as of ${time}.`,
    outOfScope:
      "I answer questions about trains in Germany from GerLines data: where a train is, delays, stations, connections and statistics. Ticket prices are not in this data.",
    recordedOnly:
      "This demo runs without a language model. It answers the listed questions from recorded answers. Free questions work once a model key is set.",
  },
  de: {
    route: "Frage wird geprüft",
    write: "Antwort wird geschrieben",
    retry: "Antwort wird neu geschrieben",
    sources: "Quellen",
    asOf: (time: string) => `Stand ${time} Uhr.`,
    outOfScope:
      "Ich beantworte Fragen zu Zügen in Deutschland aus den Daten von GerLines: wo ein Zug ist, Verspätungen, Bahnhöfe, Verbindungen und Statistiken. Ticketpreise sind nicht in diesen Daten.",
    recordedOnly:
      "Diese Demo läuft ohne Sprachmodell. Sie beantwortet die aufgelisteten Fragen mit aufgezeichneten Antworten. Freie Fragen gehen, sobald ein Modellschlüssel gesetzt ist.",
  },
  pl: {
    route: "Sprawdzam pytanie",
    write: "Piszę odpowiedź",
    retry: "Piszę odpowiedź od nowa",
    sources: "Źródła",
    asOf: (time: string) => `Stan na ${time}.`,
    outOfScope:
      "Odpowiadam na pytania o pociągi w Niemczech na podstawie danych GerLines: gdzie jest pociąg, opóźnienia, stacje, połączenia i statystyki. Cen biletów nie ma w tych danych.",
    recordedOnly:
      "To demo działa bez modelu językowego. Odpowiada na pytania z listy nagranymi odpowiedziami. Dowolne pytania działają po ustawieniu klucza modelu.",
  },
} as const;

const EMPTY_LEDGER = {
  version: 2,
  counters: { train: 0, station: 0, line: 0, place: 0, operator: 0, journey: 0 },
  entries: [],
};

interface Spec {
  readonly id: string;
  readonly caseId: string;
  readonly candidateId: string;
  readonly questionId: string | null;
  readonly note: string;
  readonly stepLabels: readonly string[];
  readonly actions?: readonly AssistantDataParts["action"][];
  readonly followups?: AssistantDataParts["followups"]["items"];
  readonly extra?: (context: GroundingContext) => AssistantChunk[];
  /** A first draft that the grounding refuses, shown until the refusal and then withdrawn. */
  readonly refusedDraft?: (draft: string) => string;
}

function step(
  id: string,
  kind: AssistantDataParts["step"]["kind"],
  label: string,
  state: AssistantDataParts["step"]["state"],
  more: { tool?: string; call?: number; ms?: number } = {},
): AssistantChunk {
  return {
    type: "data-step",
    id,
    data: {
      kind,
      state,
      label,
      tool: more.tool ?? null,
      call: more.call ?? null,
      ms: more.ms ?? null,
    },
  };
}

function pieces(text: string, size: number): string[] {
  return Array.from({ length: Math.ceil(text.length / size) }, (_, index) =>
    text.slice(index * size, (index + 1) * size),
  );
}

function streamDraft(
  draft: string,
  context: GroundingContext,
  id: string,
): { chunks: AssistantChunk[]; references: RenderedReference[]; refused: boolean } {
  const chunks: AssistantChunk[] = [{ type: "text-start", id }];
  const references: RenderedReference[] = [];
  let state = startStream(context);
  let refused = false;
  const take = (result: StreamStep) => {
    state = result.state;
    if (refused) return;
    if (result.refusals.length > 0) {
      refused = true;
      return;
    }
    references.push(...result.references);
    if (result.text !== "") chunks.push({ type: "text-delta", id, delta: result.text });
  };
  for (const piece of pieces(draft, 18)) take(pushChunk(state, piece));
  take(endStream(state));
  chunks.push({ type: "text-end", id });
  return { chunks, references, refused };
}

function facts(references: readonly RenderedReference[]): AssistantChunk {
  return {
    type: "data-facts",
    id: "facts",
    data: {
      items: references.flatMap((reference) =>
        reference.status === "failed" || reference.call === null
          ? []
          : [
              {
                start: reference.start,
                end: reference.end,
                text: reference.text,
                status: reference.status,
                call: reference.call,
                tool: reference.tool ?? "",
                field: reference.field ?? "",
                path: reference.path ?? "",
              },
            ],
      ),
    },
  };
}

const Source = z.looseObject({
  role: z.string(),
  name: z.string(),
  attribution: z.string().nullable().optional(),
  licence: z.string().nullable().optional(),
  licenceUrl: z.string().nullable().optional(),
});
const Provenance = z.looseObject({
  dataTime: z.string().nullable(),
  sources: z.array(Source),
});

function sources(testCase: Case, calls: readonly number[], locale: Locale): AssistantChunk {
  const items = new Map<string, AssistantDataParts["sources"]["items"][number]>();
  const dataTimes = new Set<string>();
  for (const index of calls) {
    const call = testCase.frozen?.calls[index];
    if (call === undefined) continue;
    const result = rowsOf(call);
    if (!result.ok) continue;
    const provenance = Provenance.parse(result.provenance);
    if (provenance.dataTime !== null) dataTimes.add(provenance.dataTime);
    for (const source of provenance.sources) {
      items.set(`${source.name}\u0000${source.licence ?? ""}`, {
        role: source.role,
        name: source.name,
        attribution: source.attribution ?? null,
        licence: source.licence ?? null,
        licenceUrl: source.licenceUrl ?? null,
      });
    }
  }
  const words = WORDS[locale];
  const listed = [...items.values()]
    .map((source) => (source.licence ? `${source.name} (${source.licence})` : source.name))
    .join(", ");
  const times = [...dataTimes].sort();
  return {
    type: "data-sources",
    id: "sources",
    data: {
      items: [...items.values()],
      dataTimes: times,
      text: [
        ...(items.size > 0 ? [`${words.sources}: ${listed}.`] : []),
        ...times.map((time) => words.asOf(time.slice(11, 16))),
      ].join(" "),
    },
  };
}

function metadata(
  id: string,
  locale: Locale,
  questionId: string | null,
  at: string | null,
  timing?: MessageMetadata["timing"],
): MessageMetadata {
  return {
    turnId: `example-${id}`,
    mode: "recorded",
    language: locale,
    questionId,
    at,
    ...(timing ? { timing } : {}),
  };
}

function localeOf(id: string): Locale {
  return z.enum(["en", "de", "pl"]).parse(id.split(".").at(-1));
}

function compose(spec: Spec, set: ReturnType<typeof loadGoldenSet>): ExampleStream {
  const golden = Golden.parse(JSON.parse(readFileSync(GOLDEN, "utf8")));
  const candidate = golden.find((item) => item.id === spec.candidateId);
  const testCase = set.cases.find((item) => item.id === spec.caseId);
  if (!candidate || !testCase?.frozen) throw new Error(`${spec.id}: no case or candidate`);
  const locale = testCase.language;
  const turn = turnCalls(testCase, candidate.toolCalls as ToolCall[]);
  const context: GroundingContext = {
    language: locale,
    calls: turn.calls,
    earlierCalls: turn.earlierCalls,
    ledgerCalls: turn.ledgerCalls,
    question: testCase.message,
  };
  const at = testCase.frozen.recorded.apiClock;
  const words = WORDS[locale];
  const chunks: AssistantChunk[] = [
    {
      type: "start",
      messageId: `example-${spec.id}`,
      messageMetadata: metadata(spec.id, locale, spec.questionId, at),
    },
    step("route", "route", words.route, "running"),
    step("route", "route", words.route, "done", { ms: 240 }),
  ];
  turn.calls.forEach((call, position) => {
    const label = spec.stepLabels[position];
    if (label === undefined) throw new Error(`${spec.id}: no label for call ${position}`);
    const more = { tool: call.tool, call: call.number };
    chunks.push(step(`call-${call.number}`, "tool", label, "running", more));
    chunks.push(
      step(`call-${call.number}`, "tool", label, "done", { ...more, ms: 90 + position * 70 }),
    );
  });
  const draft = draftOf(candidate.answer, candidate.references);
  chunks.push(step("write", "write", words.write, "running"));
  if (spec.refusedDraft) {
    const first = streamDraft(spec.refusedDraft(draft), context, "answer-0");
    if (!first.refused) throw new Error(`${spec.id}: the first draft was not refused`);
    chunks.push(...first.chunks);
    chunks.push(step("write", "write", words.write, "failed", { ms: 900 }));
    chunks.push({ type: "data-withdraw", id: "withdraw-0", data: { reason: "regenerated" } });
    chunks.push(step("retry", "retry", words.retry, "running"));
  }
  const answer = streamDraft(draft, context, spec.refusedDraft ? "answer-1" : "answer-0");
  if (answer.refused) throw new Error(`${spec.id}: the draft was refused`);
  chunks.push(...answer.chunks);
  chunks.push(
    spec.refusedDraft
      ? step("retry", "retry", words.retry, "done", { ms: 1100 })
      : step("write", "write", words.write, "done", { ms: 1100 }),
  );
  chunks.push(facts(answer.references));
  chunks.push(...(spec.extra?.(context) ?? []));
  (spec.actions ?? []).forEach((data, index) => {
    chunks.push({ type: "data-action", id: `action-${index}`, data });
  });
  chunks.push(sources(testCase, [...turn.frozen.values()], locale));
  if (spec.followups) {
    chunks.push({ type: "data-followups", id: "followups", data: { items: spec.followups } });
  }
  chunks.push({ type: "data-ledger", id: "ledger", data: { snapshot: EMPTY_LEDGER } });
  chunks.push({
    type: "finish",
    messageMetadata: metadata(spec.id, locale, spec.questionId, at, {
      firstTextMs: 1400,
      totalMs: 2600,
    }),
  });
  return {
    id: spec.id,
    origin: "composed",
    locale,
    question: testCase.message,
    questionId: spec.questionId,
    note: spec.note,
    chunks,
  };
}

function notice(
  id: string,
  kind: "out_of_scope" | "recorded_only",
  question: string,
  note: string,
): ExampleStream {
  const locale = localeOf(id);
  const words = WORDS[locale];
  const routed = kind === "out_of_scope";
  return {
    id,
    origin: "composed",
    locale,
    question,
    questionId: null,
    note,
    chunks: [
      {
        type: "start",
        messageId: `example-${id}`,
        messageMetadata: metadata(id, locale, null, null),
      },
      ...(routed
        ? [
            step("route", "route", words.route, "running"),
            step("route", "route", words.route, "done", { ms: 310 }),
          ]
        : []),
      {
        type: "data-notice",
        id: "notice",
        data: { kind, text: routed ? words.outOfScope : words.recordedOnly },
      },
      {
        type: "finish",
        messageMetadata: metadata(id, locale, null, null, {
          firstTextMs: null,
          totalMs: routed ? 330 : 4,
        }),
      },
    ],
  };
}

function cell(context: GroundingContext, call: number, path: string): string {
  return ground(`{{${call}:${path}}}`, context).answer;
}

function categoryTable(context: GroundingContext): AssistantChunk[] {
  const call = context.calls.find((item) => item.tool === "stats");
  if (!call) throw new Error("no stats call");
  const rows = z
    .looseObject({ data: z.looseObject({ byCategory: z.array(z.looseObject({})) }) })
    .parse(rowsOf({ tool: "stats", input: {}, result: call.result })).data.byCategory;
  const row = (index: number, field: string) =>
    cell(context, call.number, `byCategory.${index}.${field}`);
  const share = z.looseObject({ punctual6Percent: z.number().nullable() });
  return [
    {
      type: "data-table",
      id: "table-0",
      data: {
        title: "Köln Hbf",
        columns: [
          { label: "Category", align: "start" },
          { label: "Stops", align: "end" },
          { label: "Punctual arrivals", align: "end" },
          { label: "Cancelled", align: "end" },
        ],
        rows: rows.map((_, index) => [
          row(index, "category"),
          row(index, "stops"),
          row(index, "punctual6Percent"),
          row(index, "cancelledPercent"),
        ]),
        total: null,
        call: call.number,
        tool: call.tool,
      },
    },
    {
      type: "data-chart",
      id: "chart-0",
      data: {
        kind: "bar",
        title: "Punctual arrivals by category",
        unit: "%",
        points: rows.map((item, index) => ({
          label: row(index, "category"),
          value: share.parse(item).punctual6Percent,
          text: row(index, "punctual6Percent"),
        })),
        call: call.number,
        tool: call.tool,
      },
    },
  ];
}

const TRAIN_ID = "0f6c2f0e-5b1c-4c58-9d55-3a8f8a2b7c11";
const KOELN_ID = "6f1d8a52-0c5e-4b7a-8f0e-2d9b6a4c3e21";
const BERLIN_ID = "a3c1e7b4-9d2f-4e6a-b8c0-5f7d1e2a9b34";
const HAMBURG_ID = "c8e2b5d7-1a4f-4c9e-a6b3-7e0f2d4c6a58";

const SPECS: readonly Spec[] = [
  {
    id: "train-delay.en",
    caseId: "live-delay-now.en",
    candidateId: "live-delay-now.en.good.ref",
    questionId: null,
    note: "The train the viewer has open: one tool call, values as facts, a fly-to that is applied and a card that is offered",
    stepLabels: ["Reading the status of RE7"],
    actions: [
      {
        action: { type: "flyTo", target: { kind: "train", trainId: TRAIN_ID } },
        label: "Show RE7 on the map",
        apply: true,
      },
      {
        action: { type: "setColourMode", mode: "delay" },
        label: "Colour trains by delay",
        apply: false,
      },
    ],
    followups: [
      { text: "Where does this train lose its time?", questionId: null },
      { text: "How punctual is this train usually?", questionId: null },
    ],
  },
  {
    id: "station-today.en",
    caseId: "station-today.en",
    candidateId: "station-today.en.good.ref",
    questionId: "station-today",
    note: "A station found by name and its statistics: two tool calls, a table and a chart of one result, a station card that is applied",
    stepLabels: ["Looking up Köln Hbf", "Reading the statistics of Köln Hbf"],
    extra: categoryTable,
    actions: [
      {
        action: { type: "openStation", stationId: KOELN_ID },
        label: "Open Köln Hbf",
        apply: true,
      },
    ],
    followups: [
      { text: "How punctual were trains in Germany today?", questionId: "network-today" },
    ],
  },
  {
    id: "network-today.de",
    caseId: "network-today.de",
    candidateId: "network-today.de.good.ref",
    questionId: "network-today",
    note: "The network of one day in German: numbers in the German form, no screen action",
    stepLabels: ["Lese die Statistik des Netzes"],
    followups: [
      { text: "Wie pünktlich sind die Züge heute in Köln Hbf?", questionId: "station-today" },
    ],
  },
  {
    id: "journey-options.pl",
    caseId: "journey-options.pl",
    candidateId: "journey-options.pl.good.ref",
    questionId: "journey-options",
    note: "Connections in Polish: three tool calls, times and platforms as facts, the planner offered",
    stepLabels: [
      "Szukam stacji Berlin Hbf",
      "Szukam stacji Hamburg Hbf",
      "Szukam połączeń z Berlin Hbf do Hamburg Hbf",
    ],
    actions: [
      {
        action: {
          type: "openJourney",
          fromStationId: BERLIN_ID,
          toStationId: HAMBURG_ID,
          time: "2026-10-27T07:00:00+01:00",
          arriveBy: false,
        },
        label: "Otwórz połączenia w wyszukiwarce",
        apply: false,
      },
    ],
  },
  {
    id: "withdrawn.en",
    caseId: "live-delay-now.en",
    candidateId: "live-delay-now.en.good.ref",
    questionId: null,
    note: "A first draft with a number in the model's own words: its text is withdrawn and a second draft follows",
    stepLabels: ["Reading the status of RE7"],
    refusedDraft: (draft) => `${draft} That is more than an hour behind the timetable.`,
  },
];

const set = loadGoldenSet();
const examples = [
  ...SPECS.map((spec) => compose(spec, set)),
  notice(
    "out-of-scope.en",
    "out_of_scope",
    "How much is a ticket from Berlin to Hamburg tomorrow?",
    "A question outside rail data: a fixed sentence, no tool call and no model text",
  ),
  notice(
    "recorded-only.de",
    "recorded_only",
    "Welche Züge fahren morgen früh nach Leipzig?",
    "Free text in recorded mode: the fixed sentence that only the listed questions are answered",
  ),
];
for (const example of examples) {
  writeFileSync(new URL(`${example.id}.json`, OUT), `${JSON.stringify(example, null, 2)}\n`);
}
process.stdout.write(
  `${examples.map((example) => `${example.id} ${example.chunks.length}`).join("\n")}\n`,
);

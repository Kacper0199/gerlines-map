import {
  type AssistantChunk,
  type AssistantDataParts,
  FACTS_MAX,
  type Locale,
  SOURCES_MAX,
  TABLE_ROWS_MAX,
} from "@gerlines/assistant-contract";
import {
  type GroundingContext,
  ground,
  type RenderedReference,
  type TurnCall,
} from "@gerlines/assistant-grounding";
import { z } from "zod";
import { TEXTS } from "./texts.ts";

type StepData = AssistantDataParts["step"];

/** A rendered reference longer than this is a quoted text, not a value to show as a chip. */
const FACT_TEXT_MAX = 200;

export function stepChunk(
  id: string,
  kind: StepData["kind"],
  state: StepData["state"],
  label: string,
  ms: number | null = null,
): AssistantChunk {
  return { type: "data-step", id, data: { kind, state, label, tool: null, call: null, ms } };
}

/** Every value of the answer that code copied from a tool result, with its place in the answer. */
export function factsChunk(references: readonly RenderedReference[]): AssistantChunk {
  const items = references.flatMap((reference) =>
    reference.status === "failed" ||
    reference.call === null ||
    reference.tool === null ||
    reference.field === null ||
    reference.path === null ||
    reference.text === "" ||
    reference.text.length > FACT_TEXT_MAX
      ? []
      : [
          {
            start: reference.start,
            end: reference.end,
            text: reference.text,
            status: reference.status,
            call: reference.call,
            tool: reference.tool,
            field: reference.field.slice(0, 80),
            path: reference.path.slice(0, 200),
          },
        ],
  );
  return { type: "data-facts", id: "facts", data: { items: items.slice(0, FACTS_MAX) } };
}

const Source = z.looseObject({
  role: z.string().min(1).max(40),
  name: z.string().min(1).max(200),
  attribution: z.string().max(300).nullable().optional(),
  licence: z.string().max(120).nullable().optional(),
  licenceUrl: z.string().nullable().optional(),
});

const Answered = z.looseObject({
  ok: z.literal(true),
  provenance: z.looseObject({
    dataTime: z.iso.datetime({ offset: true, precision: 0 }).nullable(),
    sources: z.array(z.unknown()),
  }),
});

type SourceItem = AssistantDataParts["sources"]["items"][number];

const HTTPS_LINK = z.url({ protocol: /^https$/ }).max(300);

/** A link a source names, kept only when it is an https URL: the panel renders it as a link. */
function httpsLink(value: string | null | undefined): string | null {
  const parsed = HTTPS_LINK.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function sourceItem(raw: unknown): SourceItem[] {
  const source = Source.safeParse(raw);
  if (!source.success) return [];
  return [
    {
      role: source.data.role,
      name: source.data.name,
      attribution: source.data.attribution ?? null,
      licence: source.data.licence ?? null,
      licenceUrl: httpsLink(source.data.licenceUrl),
    },
  ];
}

/** The provenance of every call that answered: its data time and the sources it names. */
function provenances(calls: readonly TurnCall[]) {
  return calls.flatMap((call) => {
    const answered = Answered.safeParse(call.result);
    if (!answered.success) return [];
    const { dataTime, sources } = answered.data.provenance;
    return [{ call, dataTime, sources: sources.flatMap(sourceItem) }];
  });
}

/**
 * The footer of an answer: every source the results of this question name, once, with its licence
 * as the result holds it, and each data time. Code builds it from the provenance alone; no model
 * writes or changes it.
 */
export function sourcesChunk(
  calls: readonly TurnCall[],
  context: GroundingContext,
  locale: Locale,
): AssistantChunk {
  const words = TEXTS[locale];
  const items = new Map<string, SourceItem>();
  const times = new Map<string, string>();
  for (const { call, dataTime, sources } of provenances(calls)) {
    if (dataTime !== null && !times.has(dataTime)) {
      const shown = ground(`{{${call.number}:provenance.dataTime}}`, context);
      times.set(dataTime, shown.ok ? shown.answer : dataTime.slice(11, 16));
    }
    for (const source of sources) items.set(`${source.name}\u0000${source.licence ?? ""}`, source);
  }
  const listed = [...items.values()].slice(0, SOURCES_MAX);
  const dataTimes = [...times.keys()].sort().slice(-8);
  const names = listed
    .map((source) => (source.licence ? `${source.name} (${source.licence})` : source.name))
    .join(", ");
  const text = [
    ...(listed.length > 0 ? [`${words.sources}: ${names}.`] : []),
    ...dataTimes.map((time) => words.asOf(times.get(time) ?? "")),
  ].join(" ");
  return {
    type: "data-sources",
    id: "sources",
    data: { items: listed, dataTimes, text: text.slice(0, 4000) },
  };
}

/** The fixed strings of the footer, which a model may repeat without being refused for a number. */
export function footerNames(calls: readonly TurnCall[]): string[] {
  return provenances(calls).flatMap(({ sources }) =>
    sources.flatMap((source) => (source.licence ? [source.name, source.licence] : [source.name])),
  );
}

/**
 * The fallback when no draft passed: one line per value the last draft referenced and that
 * resolved, as the field of the result and the value code rendered. No word of the model is in it.
 */
export function rawFactsChunk(
  references: readonly RenderedReference[],
  locale: Locale,
): AssistantChunk | null {
  const words = TEXTS[locale];
  const rows = references
    .filter((reference) => reference.status !== "failed" && reference.field !== null)
    .map((reference) => [(reference.field ?? "").slice(0, 200), reference.text.slice(0, 200)]);
  const first = references.find((reference) => reference.call !== null && reference.tool !== null);
  if (rows.length === 0 || !first || first.call === null || first.tool === null) return null;
  return {
    type: "data-table",
    id: "raw-facts",
    data: {
      title: null,
      columns: [
        { label: words.field, align: "start" },
        { label: words.value, align: "end" },
      ],
      rows: rows.slice(0, TABLE_ROWS_MAX),
      total: rows.length > TABLE_ROWS_MAX ? rows.length : null,
      call: first.call,
      tool: first.tool,
    },
  };
}

const Stated = z.looseObject({
  ok: z.literal(true),
  data: z.looseObject({ statement: z.string().min(1).max(1500), state: z.string().min(1).max(40) }),
});

/**
 * The sentence the model registry permits about a forecast or a count of past disruptions, for
 * every result of this question that carries one. Code shows it as the result holds it.
 */
export function statementChunks(calls: readonly TurnCall[]): AssistantChunk[] {
  return calls.flatMap((call): AssistantChunk[] => {
    const stated = Stated.safeParse(call.result);
    if (!stated.success) return [];
    return [
      {
        type: "data-statement",
        id: `statement-${call.number}`,
        data: {
          text: stated.data.data.statement,
          state: stated.data.data.state,
          tool: call.tool,
          call: call.number,
        },
      },
    ];
  });
}

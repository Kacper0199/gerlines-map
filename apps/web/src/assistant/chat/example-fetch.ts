import {
  ASSISTANT_PATHS,
  assistantLocaleFor,
  type Capabilities,
  ChatRequest,
  LOCALES,
} from "@gerlines/assistant-contract";
import {
  EXAMPLES,
  type ExampleStream,
  exampleResponse,
  withActions,
} from "@gerlines/assistant-contract/examples";
import { type FetchLike, fetchSearch } from "../../search/search-client.ts";
import { useAppStore } from "../../state/store.ts";
import { tripOfSelection } from "../screen/selection.ts";

const CHUNK_DELAY_MS = 110;

const NEEDS: Readonly<Record<string, "train" | "station">> = { "train-delay.en": "train" };
const REFUSED = new Set(["out-of-scope.en", "recorded-only.de"]);

function suggestionIdOf(example: ExampleStream): string {
  return example.questionId ?? example.id;
}

function capabilities(search: URLSearchParams): Capabilities {
  const locale = search.get("locale");
  const recorded = new URLSearchParams(globalThis.location?.search).get("mode") !== "live";
  return {
    version: 1,
    mode: recorded ? "recorded" : "live",
    offReason: null,
    freeText: !recorded,
    locale: assistantLocaleFor(locale ?? "en"),
    languages: [...LOCALES],
    note: null,
    limits: { questionMaxChars: 2000, messagesMax: 40, questionsPerSession: 30 },
    suggestions: Object.values(EXAMPLES)
      .filter((example) => !REFUSED.has(example.id))
      .map((example) => ({
        id: suggestionIdOf(example),
        text: example.question,
        needs: NEEDS[example.id] ?? null,
        recorded: true,
      })),
  };
}

function exampleFor(request: ChatRequest): ExampleStream | undefined {
  const question = request.messages
    .findLast((message) => message.role === "user")
    ?.parts.map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("");
  const all = Object.values(EXAMPLES);
  return (
    all.find((example) => suggestionIdOf(example) === request.questionId) ??
    all.find((example) => example.question === question) ??
    EXAMPLES["out-of-scope.en"]
  );
}

/** The examples hold made-up ids, so their stations are looked up by name and their train is the selected one. */
const STATION_NAMES: Readonly<Record<string, string>> = {
  "6f1d8a52-0c5e-4b7a-8f0e-2d9b6a4c3e21": "Köln Hbf",
  "a3c1e7b4-9d2f-4e6a-b8c0-5f7d1e2a9b34": "Berlin Hbf",
  "c8e2b5d7-1a4f-4c9e-a6b3-7e0f2d4c6a58": "Hamburg Hbf",
};

async function stationIds(): Promise<ReadonlyMap<string, string>> {
  const found = await Promise.all(
    Object.entries(STATION_NAMES).map(async ([made, name]) => {
      const answer = await fetchSearch(name, "en", {
        fetch: (...args) => globalThis.fetch(...args),
      });
      const results = answer.kind === "ok" ? answer.results : [];
      return [made, results.find((result) => result.kind === "station")?.id ?? made] as const;
    }),
  );
  return new Map(found);
}

async function withWorldIds(example: ExampleStream): Promise<ExampleStream> {
  const ids = await stationIds();
  const trainId = tripOfSelection(useAppStore.getState().selectedId);
  const real = (id: string) => ids.get(id) ?? id;
  return withActions(example, (action) => {
    if (action.type === "openStation") return { ...action, stationId: real(action.stationId) };
    if (action.type === "openJourney") {
      const { fromStationId, toStationId } = action;
      return { ...action, fromStationId: real(fromStationId), toStationId: real(toStationId) };
    }
    if (trainId !== null && action.type === "flyTo" && action.target.kind === "train") {
      return { ...action, target: { kind: "train", trainId } };
    }
    return action;
  });
}

/** The assistant service as the example streams play it, for building the panel without the service. */
export const exampleFetch: FetchLike = async (input, init) => {
  const url = new URL(input, globalThis.location?.origin ?? "http://localhost");
  if (url.pathname === ASSISTANT_PATHS.capabilities) {
    return Response.json(capabilities(url.searchParams));
  }
  const request = ChatRequest.parse(JSON.parse(String(init?.body)));
  const example = exampleFor(request);
  if (example === undefined) return new Response(null, { status: 500 });
  return exampleResponse(await withWorldIds(example), {
    chunkDelayMs: CHUNK_DELAY_MS,
    ...(init?.signal ? { signal: init.signal } : {}),
  });
};

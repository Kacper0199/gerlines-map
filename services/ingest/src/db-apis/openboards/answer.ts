import {
  type OpenBoardsArrival,
  OpenBoardsArrivalAnswer,
  type OpenBoardsDeparture,
  OpenBoardsDepartureAnswer,
  type OpenBoardsMessages,
} from "@gerlines/schema/openboards";
import type { OpenBoardsList } from "./client.ts";

type Entry = OpenBoardsDeparture | OpenBoardsArrival;
type TransportRef = NonNullable<Entry["replacedBy"]>[number];

/** One departure or arrival, with its own id and the trains it continues from or as, whichever list it is in. */
export type OpenBoardsEntry = Omit<Entry, "departureId" | "arrivalId"> & {
  readonly entryId: string;
  readonly continuesFrom: readonly TransportRef[];
  readonly continuesAs: readonly TransportRef[];
};

/**
 * An OpenBoards answer read through the contract. Of the free texts only the disruption descriptions survive, in
 * memory, for the board to classify and then drop.
 */
export interface OpenBoardsAnswer {
  readonly list: OpenBoardsList;
  readonly entries: readonly OpenBoardsEntry[];
  readonly messages: OpenBoardsMessages;
  readonly consideredStopPlaces: readonly string[];
  readonly truncatedTransportTypes: readonly string[];
  /** Stop place id to its German name (else the first name given). */
  readonly names: ReadonlyMap<string, string>;
  /** The name of the station the answer is for, when it names one. */
  readonly station: string | null;
}

type Named = { readonly localizedNames: readonly { language: string; name: string }[] };

const nameOf = (item: Named): string | undefined =>
  (item.localizedNames.find((entry) => entry.language === "deu") ?? item.localizedNames[0])?.name;

/**
 * Parses an answer body; throws with a fixed text when it is not JSON (the parser's own message quotes the body), and
 * with the paths of the fields that break the contract, never with their values.
 */
export function parseOpenBoardsAnswer(
  list: OpenBoardsList,
  body: Buffer | string,
): OpenBoardsAnswer {
  const text = typeof body === "string" ? body : body.toString("utf8");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`OpenBoards ${list} answer is not JSON (${Buffer.byteLength(text)} bytes)`);
  }
  const schema = list === "departures" ? OpenBoardsDepartureAnswer : OpenBoardsArrivalAnswer;
  const result = schema.safeParse(json);
  if (!result.success) {
    const paths = result.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "(root)"} ${issue.code}`);
    throw new Error(`OpenBoards ${list} answer breaks the contract: ${paths.join("; ")}`);
  }
  const answer = result.data;
  const raw: readonly Entry[] =
    ("departures" in answer ? answer.departures : "arrivals" in answer ? answer.arrivals : []) ??
    [];
  const entries = raw.map((entry): OpenBoardsEntry => {
    const { departureId, arrivalId, continuationFor, continuationBy, ...rest } = entry as Partial<
      OpenBoardsDeparture & OpenBoardsArrival
    > &
      Entry;
    return {
      ...rest,
      entryId: departureId ?? arrivalId ?? "",
      continuesFrom: continuationFor ?? [],
      continuesAs: continuationBy ?? [],
    };
  });
  const names = new Map<string, string>();
  for (const place of answer.stopPlaces ?? []) {
    const name = nameOf(place);
    if (name) names.set(place.evaNumber, name);
  }
  const station = answer.stations?.map(nameOf).find((name) => name !== undefined) ?? null;
  return {
    list,
    entries,
    messages: answer.messages ?? {},
    consideredStopPlaces: answer.meta.consideredStopPlaces,
    truncatedTransportTypes: answer.meta.truncatedTransportTypes ?? [],
    names,
    station,
  };
}

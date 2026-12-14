import {
  type AssistantDataParts,
  COLOUR_MODES,
  LAYER_IDS,
  ScreenAction,
} from "@gerlines/assistant-contract";
import { berlinTime, type HandleKind, type LedgerEntry } from "@gerlines/assistant-tools";
import { z } from "zod";
import { colourName, layerName, TEXTS } from "./texts.ts";
import type { TurnState } from "./turn-state.ts";

const handle = z.string().max(5).optional();

export const SHOW_ACTIONS = [
  "fly_to_train",
  "fly_to_station",
  "fly_to_land",
  "open_train",
  "open_station",
  "open_line",
  "set_layer",
  "set_time",
  "set_colour_mode",
  "open_journey",
] as const;

export const ShowInput = z.strictObject({
  action: z.enum(SHOW_ACTIONS),
  train: handle.describe("A T handle, for fly_to_train and open_train"),
  station: handle.describe("An S handle, for fly_to_station and open_station"),
  place: handle.describe("A P handle of a Land, for fly_to_land"),
  line: handle.describe("An L handle, for open_line"),
  layer: z.enum(LAYER_IDS).optional().describe("For set_layer"),
  visible: z.boolean().optional().describe("For set_layer"),
  time: z
    .string()
    .max(40)
    .nullable()
    .optional()
    .describe(
      "For set_time and open_journey: an ISO 8601 instant with its offset, such as 2026-10-25T17:00:00+01:00. For set_time, null goes back to the newest time",
    ),
  mode: z.enum(COLOUR_MODES).optional().describe("For set_colour_mode"),
  from: handle.describe("An S handle, for open_journey"),
  to: handle.describe("An S handle, for open_journey"),
  arriveBy: z.boolean().optional().describe("For open_journey: the time is an arrival time"),
});

export type ShowInput = z.infer<typeof ShowInput>;

export const SHOW_DESCRIPTION =
  "Changes what the viewer's map shows. Use it when the viewer asks to see, show, open or go to something, or when the answer is about one train, station or line that the map can show. It takes only handles that earlier tool results gave, never a name or an id. At most three per answer. It returns ok and applied, or an error code, and gives no data. applied false means the viewer only gets a button to show it: then never write that you showed, opened or moved anything, offer it instead.";

export type ShowError = "unknown_handle" | "invalid_input";

export type Shown =
  | { readonly ok: true; readonly part: AssistantDataParts["action"] }
  | { readonly ok: false; readonly error: ShowError };

interface Draft {
  readonly action: unknown;
  readonly label: string;
}

type Words = (typeof TEXTS)["en"]["action"];
type Maker = (input: ShowInput, state: TurnState, words: Words) => Draft | ShowError;

type EntryOf<K extends HandleKind> = Extract<LedgerEntry, { kind: K }>;

const INSTANT = z.iso.datetime({ offset: true, precision: 0 });

function entry<K extends HandleKind>(
  state: TurnState,
  value: string | undefined,
  kind: K,
): EntryOf<K> | null {
  if (value === undefined) return null;
  const resolved = state.ledger.resolve(value, kind);
  return resolved.ok ? resolved.entry : null;
}

function timeAllowed(value: string | null | undefined): boolean {
  return value === undefined || value === null || INSTANT.safeParse(value).success;
}

function shownTime(instant: string): string {
  return berlinTime(Date.parse(instant)).slice(0, 16).replace("T", " ");
}

const train =
  (open: boolean): Maker =>
  (input, state, words) => {
    const found = entry(state, input.train, "train");
    if (found === null) return "unknown_handle";
    return open
      ? { action: { type: "openTrain", trainId: found.id }, label: words.open(found.label) }
      : {
          action: { type: "flyTo", target: { kind: "train", trainId: found.id } },
          label: words.showOnMap(found.label),
        };
  };

const station =
  (open: boolean): Maker =>
  (input, state, words) => {
    const found = entry(state, input.station, "station");
    if (found === null) return "unknown_handle";
    return open
      ? { action: { type: "openStation", stationId: found.id }, label: words.open(found.label) }
      : {
          action: { type: "flyTo", target: { kind: "station", stationId: found.id } },
          label: words.showOnMap(found.label),
        };
  };

const MAKERS: Readonly<Record<ShowInput["action"], Maker>> = {
  fly_to_train: train(false),
  open_train: train(true),
  fly_to_station: station(false),
  open_station: station(true),
  fly_to_land: (input, state, words) => {
    const place = entry(state, input.place, "place");
    if (place === null || place.landCode === null) return "unknown_handle";
    return {
      action: { type: "flyTo", target: { kind: "land", landCode: place.landCode } },
      label: words.showOnMap(place.label),
    };
  },
  open_line: (input, state, words) => {
    const line = entry(state, input.line, "line");
    if (line === null) return "unknown_handle";
    return {
      action: { type: "openLine", lineId: line.id, line: line.line, operatorId: line.operatorId },
      label: words.open(line.label),
    };
  },
  set_layer: (input, state, words) => {
    if (input.layer === undefined || input.visible === undefined) return "invalid_input";
    return {
      action: { type: "setLayer", layer: input.layer, visible: input.visible },
      label: words.layer(layerName(state.language, input.layer), input.visible),
    };
  },
  set_time: (input, _state, words) => {
    if (input.time === undefined || !timeAllowed(input.time)) return "invalid_input";
    return {
      action: { type: "setTime", at: input.time },
      label: words.time(input.time === null ? null : shownTime(input.time)),
    };
  },
  set_colour_mode: (input, state, words) => {
    if (input.mode === undefined) return "invalid_input";
    return {
      action: { type: "setColourMode", mode: input.mode },
      label: words.colour(colourName(state.language, input.mode)),
    };
  },
  open_journey: (input, state, words) => {
    const from = entry(state, input.from, "station");
    const to = entry(state, input.to, "station");
    if (from === null || to === null) return "unknown_handle";
    if (!timeAllowed(input.time)) return "invalid_input";
    return {
      action: {
        type: "openJourney",
        fromStationId: from.id,
        toStationId: to.id,
        time: input.time ?? null,
        arriveBy: input.arriveBy ?? false,
      },
      label: words.journey(from.label, to.label),
    };
  },
};

/**
 * The screen action a `show` call asks for. Every handle is resolved through the id ledger of the
 * conversation, so the action carries only ids the API issued or the viewer's own selection, and
 * the result is checked against the contract before it leaves.
 */
export function screenAction(input: ShowInput, state: TurnState): Shown {
  const draft = MAKERS[input.action](input, state, TEXTS[state.language].action);
  if (typeof draft === "string") return { ok: false, error: draft };
  const parsed = ScreenAction.safeParse(draft.action);
  if (!parsed.success) return { ok: false, error: "invalid_input" };
  return {
    ok: true,
    part: { action: parsed.data, label: draft.label.slice(0, 200), apply: state.apply },
  };
}

import { z } from "zod";

export const COLOUR_MODES = ["category", "delay", "operator"] as const;
export const LAYER_IDS = ["rail", "stations", "warnings", "weather", "works"] as const;

const uuid = z.uuid();
const instant = z.iso.datetime({ offset: true, precision: 0 });
const landCode = z.string().regex(/^DE-[A-Z]{2}$/);

/**
 * What the assistant may do to the screen. Every id is one the API issued in this conversation or
 * that came in as validated client context; the service resolves the model's handles and never
 * passes a handle or a free text on. An action is reversible and reads nothing back.
 */
export const ScreenAction = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("flyTo"),
    target: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("train"), trainId: uuid }),
      z.strictObject({ kind: z.literal("station"), stationId: uuid }),
      z.strictObject({ kind: z.literal("land"), landCode }),
    ]),
  }),
  z.strictObject({ type: z.literal("openTrain"), trainId: uuid }),
  z.strictObject({ type: z.literal("openStation"), stationId: uuid }),
  z.strictObject({
    type: z.literal("openLine"),
    lineId: z.string().min(1).max(160),
    line: z.string().min(1).max(80),
    operatorId: z.string().max(80).nullable(),
  }),
  z.strictObject({
    type: z.literal("setLayer"),
    layer: z.enum(LAYER_IDS),
    visible: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("setTime"),
    /** The instant the map should show; null goes back to the newest instant of the world. */
    at: instant.nullable(),
  }),
  z.strictObject({ type: z.literal("setColourMode"), mode: z.enum(COLOUR_MODES) }),
  z.strictObject({
    type: z.literal("openJourney"),
    fromStationId: uuid,
    toStationId: uuid,
    time: instant.nullable(),
    arriveBy: z.boolean(),
  }),
]);

export type ScreenAction = z.infer<typeof ScreenAction>;
export type ScreenActionType = ScreenAction["type"];

export const SCREEN_ACTION_TYPES = [
  "flyTo",
  "openTrain",
  "openStation",
  "openLine",
  "setLayer",
  "setTime",
  "setColourMode",
  "openJourney",
] as const satisfies readonly ScreenActionType[];

/** Most screen actions of one answer. */
export const ACTIONS_MAX = 3;

import { z } from "zod";

/**
 * The answer of DB OpenBoards (`POST /open-boards/v1/departures` and `/arrivals`) as far as the station board reads
 * it: strict on the fields the board maps, tolerant of every other field (unknown keys are dropped), each list bounded.
 * Kept apart from the shared contracts (`@gerlines/schema/openboards`), since it is a source's shape, not ours.
 *
 * Texts: a disruption's descriptions are read only so the board can classify them in memory under the persons rule
 * (docs/signals.md rule 1, D-101) and then drop them; a board never holds one. Notes and attributes keep their ids
 * and codes only.
 */

const StopPlaceId = z.string().regex(/^\d{1,9}$/);
const TransportType = z.string().regex(/^[A-Z_]{1,40}$/);
const Label = z.string().trim().min(1).max(200);
const Text = z.string().max(20_000);
const ObInstant = z.iso.datetime({ offset: true });
const ObStopRef = z.object({ evaNumber: StopPlaceId });
const ObStopRefWithCancel = ObStopRef.extend({ cancelled: z.boolean().optional() });
const ObLine = z.object({ name: Label });
const ObPlatform = z.object({ name: Label.optional() });

const ObTransportRef = z.object({
  category: Label,
  journeyNumber: z.int().nonnegative(),
  line: ObLine.optional(),
});

const ObTransport = ObTransportRef.extend({
  type: TransportType,
  via: z
    .array(
      z.object({
        evaNumber: StopPlaceId,
        displayPriority: z.int(),
        cancelled: z.boolean().optional(),
        additional: z.boolean().optional(),
      }),
    )
    .max(200)
    .optional(),
  replacementTransport: z.object({ realType: TransportType }).optional(),
});

const ObJourneyInfo = z.object({
  origin: ObStopRefWithCancel,
  destination: ObStopRefWithCancel,
  differingOrigin: ObStopRef.optional(),
  differingDestination: ObStopRef.optional(),
  journeyCancelled: z.boolean().optional(),
  scheduledStartTime: ObInstant,
  type: z.string().min(1).max(40),
});

const ObRefs = z.array(ObTransportRef).max(20).optional();

const ObEntry = z.object({
  evaNumber: StopPlaceId,
  journeyId: z.string().min(1).max(100),
  journeyInfo: ObJourneyInfo,
  time: ObInstant,
  timeSchedule: ObInstant,
  timeType: z.enum(["SCHEDULE", "PREVIEW", "REAL"]),
  transport: ObTransport,
  platform: ObPlatform.optional(),
  platformSchedule: ObPlatform.optional(),
  cancelled: z.boolean().optional(),
  additional: z.boolean().optional(),
  noPassengerChange: z.boolean().optional(),
  messages: z.array(z.int()).max(200).optional(),
  replacedBy: ObRefs,
  replacementFor: ObRefs,
  reliefBy: ObRefs,
  reliefFor: ObRefs,
  travelsWith: ObRefs,
});

export const OpenBoardsDeparture = ObEntry.extend({
  departureId: z.string().min(1).max(12),
  continuationFor: ObRefs,
});

export const OpenBoardsArrival = ObEntry.extend({
  arrivalId: z.string().min(1).max(12),
  continuationBy: ObRefs,
});

const ObCodeMessage = z.object({ messageID: z.int(), code: z.string().min(1).max(20) });

/** A disruption's description in one language, read for the in-memory classification only. */
const ObDescription = z.object({
  language: z.string().max(8).optional(),
  text: Text.optional(),
  textShort: Text.optional(),
  links: z
    .array(z.object({ label: Text.optional() }))
    .max(50)
    .optional(),
});

export const OpenBoardsMessages = z.object({
  risCauseCodes: z.array(ObCodeMessage).max(5_000).optional(),
  risQualityDeviations: z.array(ObCodeMessage).max(5_000).optional(),
  disruptions: z
    .array(
      z.object({
        messageID: z.int(),
        cause: z.string().min(1).max(60).optional(),
        effect: z.string().min(1).max(60),
        displayPriority: z.int().optional(),
        descriptions: z.array(ObDescription).max(10).optional(),
      }),
    )
    .max(5_000)
    .optional(),
  notes: z
    .array(z.object({ messageID: z.int() }))
    .max(5_000)
    .optional(),
  attributes: z.array(ObCodeMessage).max(5_000).optional(),
});

const ObName = z.object({ language: z.string().min(2).max(8), name: Label });

const ObAnswer = z.object({
  messages: OpenBoardsMessages.optional(),
  meta: z.object({
    consideredStopPlaces: z.array(StopPlaceId).max(100),
    truncatedTransportTypes: z.array(TransportType).max(20).optional(),
  }),
  stopPlaces: z
    .array(z.object({ evaNumber: StopPlaceId, localizedNames: z.array(ObName).max(10) }))
    .max(5_000)
    .optional(),
  stations: z
    .array(z.object({ localizedNames: z.array(ObName).max(10) }))
    .max(50)
    .optional(),
});

/** At most 50 entries per transport type are asked; this bound leaves room for every type the API names. */
export const OPENBOARDS_MAX_LIST = 2_000;

/** The departure answer; an answer without any departure (Emmerich) leaves the list out, though the API says it is required. */
export const OpenBoardsDepartureAnswer = ObAnswer.extend({
  departures: z.array(OpenBoardsDeparture).max(OPENBOARDS_MAX_LIST).optional(),
});

/** The arrival answer, with the same tolerance of a missing list. */
export const OpenBoardsArrivalAnswer = ObAnswer.extend({
  arrivals: z.array(OpenBoardsArrival).max(OPENBOARDS_MAX_LIST).optional(),
});

export type OpenBoardsDeparture = z.infer<typeof OpenBoardsDeparture>;
export type OpenBoardsArrival = z.infer<typeof OpenBoardsArrival>;
export type OpenBoardsMessages = z.infer<typeof OpenBoardsMessages>;
export type OpenBoardsDepartureAnswer = z.infer<typeof OpenBoardsDepartureAnswer>;
export type OpenBoardsArrivalAnswer = z.infer<typeof OpenBoardsArrivalAnswer>;

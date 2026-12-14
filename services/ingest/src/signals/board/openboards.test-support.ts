import { parseOpenBoardsAnswer } from "../../db-apis/openboards/answer.ts";
import type { OpenBoardsList } from "../../db-apis/openboards/client.ts";
import type { OpenBoardsBoardInput, OpenBoardsListInput } from "./openboards.ts";

/**
 * Synthetic OpenBoards answers shaped like the real ones (stop places, via stops, messages by id): made-up train
 * numbers from 90000 and made-up message texts, around a made-up instant at Köln Hbf. No real answer is here.
 */
export const STATION = 8000207;
export const AT = Date.parse("2026-11-17T20:17:30Z");
export const FROM = Date.parse("2026-11-17T20:17:00Z");

export const STOP_PLACES = [
  ["8000207", "Köln Hbf"],
  ["8098207", "Köln Hbf (tief)"],
  ["8000044", "Bonn Hbf"],
  ["8000206", "Koblenz Hbf"],
  ["8000240", "Mainz Hbf"],
  ["8000085", "Düsseldorf Hbf"],
  ["8000086", "Duisburg Hbf"],
  ["8000098", "Essen Hbf"],
  ["8003368", "Köln Messe/Deutz"],
  ["151200", "Breslauer Platz"],
] as const;

let serial = 0;

export function journeyId(): string {
  serial += 1;
  return `20261117-0a1b2c3d-0000-4000-8000-${String(serial).padStart(12, "0")}`;
}

const local = (utc: string): string => {
  const at = new Date(Date.parse(utc) + 3_600_000).toISOString().slice(0, 19);
  return `${at}+01:00`;
};

export interface EntryOptions {
  readonly number: number;
  readonly category?: string;
  readonly line?: string;
  readonly scheduled: string;
  readonly time?: string;
  readonly timeType?: "SCHEDULE" | "PREVIEW" | "REAL";
  readonly platform?: string | null;
  readonly platformSchedule?: string | null;
  readonly via?: readonly { eva: string; cancelled?: boolean; additional?: boolean }[];
  readonly origin?: string;
  readonly destination?: string;
  readonly extra?: Record<string, unknown>;
  readonly journeyInfo?: Record<string, unknown>;
  readonly transport?: Record<string, unknown>;
  readonly messages?: readonly number[];
  readonly eva?: string;
}

function transportOf(options: EntryOptions): Record<string, unknown> {
  const category = options.category ?? "RE";
  return {
    administrationId: "800001",
    category,
    categoryInternal: "XRE",
    journeyDescription: `${category} ${options.number}`,
    journeyNumber: options.number,
    operationalJourneyNumber: String(options.number),
    type: "REGIONAL_TRAIN",
    ...(options.line ? { line: { name: options.line } } : {}),
    via: (options.via ?? []).map((stop, index) => ({
      evaNumber: stop.eva,
      displayPriority: index + 1,
      ...(stop.cancelled ? { cancelled: true } : {}),
      ...(stop.additional ? { additional: true } : {}),
    })),
    ...options.transport,
  };
}

const platformOf = (key: string, name: string | null | undefined) =>
  name === null ? {} : { [key]: { name: name ?? "7" } };

export function entry(list: OpenBoardsList, options: EntryOptions): Record<string, unknown> {
  const eva = options.eva ?? "8000207";
  const transport = transportOf(options);
  return {
    [list === "departures" ? "departureId" : "arrivalId"]:
      `${eva}_${list === "departures" ? "D" : "A"}_${options.number % 100}`,
    evaNumber: eva,
    journeyId: journeyId(),
    journeyInfo: {
      origin: { evaNumber: options.origin ?? "8000086" },
      destination: { evaNumber: options.destination ?? "8000206" },
      headerAdministrationId: "800001",
      headerJourneyNumber: options.number,
      scheduledStartTime: local("2026-11-17T19:30:00Z"),
      transportAtStart: transport,
      type: "REGULAR",
      ...options.journeyInfo,
    },
    time: local(options.time ?? options.scheduled),
    timeSchedule: local(options.scheduled),
    timeType: options.timeType ?? "PREVIEW",
    transport,
    ...platformOf("platform", options.platform),
    ...platformOf("platformSchedule", options.platformSchedule),
    messages: [...(options.messages ?? [])],
    ...options.extra,
  };
}

export const MESSAGES = {
  risCauseCodes: [
    {
      code: "43",
      messageID: 1,
      descriptions: [{ language: "deu", text: "Erfundener Grund eins" }],
    },
    { code: "7", messageID: 2, descriptions: [{ language: "deu", text: "Erfundener Grund zwei" }] },
    {
      code: "02",
      messageID: 3,
      descriptions: [{ language: "deu", text: "Erfundener Grund drei" }],
    },
    {
      code: "48",
      messageID: 4,
      descriptions: [{ language: "deu", text: "Erfundener Grund vier" }],
    },
  ],
  risQualityDeviations: [
    { code: "86", messageID: 5, descriptions: [{ language: "deu", text: "Erfundene Abweichung" }] },
  ],
  disruptions: [
    {
      messageID: 6,
      cause: "CONSTRUCTION",
      effect: "IMPAIRMENT",
      displayPriority: 20,
      disruptionID: "made-up-1",
      disruptionCommunicationID: "made-up-2",
      descriptions: [{ language: "deu", text: "Erfundene Baustelle", textShort: "Erfunden" }],
    },
    {
      messageID: 7,
      cause: "UNKNOWN_CAUSE",
      effect: "MASSIVE_IMPAIRMENT",
      displayPriority: 10,
      disruptionID: "made-up-3",
      disruptionCommunicationID: "made-up-4",
      descriptions: [{ language: "deu", text: "Erfundene Störung", textShort: "Erfunden" }],
    },
    {
      messageID: 8,
      effect: "OTHER_EFFECT",
      disruptionID: "made-up-5",
      disruptionCommunicationID: "made-up-6",
      descriptions: [
        { language: "deu", text: "Erfundene Störung ohne Ursache", textShort: "Erfunden" },
      ],
    },
  ],
  notes: [{ messageID: 9, descriptions: [{ language: "deu", text: "Erfundener Hinweis" }] }],
  attributes: [
    { code: "FK", messageID: 10, descriptions: [{ language: "deu", text: "Erfundenes Merkmal" }] },
  ],
};

export function answer(
  list: OpenBoardsList,
  entries: readonly Record<string, unknown>[],
  meta: Record<string, unknown> = {},
  messages: Record<string, unknown> = MESSAGES,
): Record<string, unknown> {
  return {
    administrations: [{ administrationId: "800001", operatorCode: "DB", operatorName: "Made-up" }],
    [list]: entries,
    messages,
    meta: { consideredStopPlaces: ["8000207", "8098207", "151200"], ...meta },
    stations: [{ localizedNames: [{ language: "deu", name: "Köln Hbf" }], stada: "1" }],
    stopPlaces: STOP_PLACES.map(([evaNumber, name]) => ({
      evaNumber,
      localizedNames: [{ language: "deu", name }],
    })),
  };
}

export function listInput(
  list: OpenBoardsList,
  body: Record<string, unknown> | null,
  fetchedAt = AT - 500,
): OpenBoardsListInput {
  return {
    list,
    status: body ? 200 : 503,
    fetchedAt: body ? fetchedAt : null,
    answer: body ? parseOpenBoardsAnswer(list, JSON.stringify(body)) : null,
    maxEntriesPerTransportType: 50,
    maxViaStops: 5,
  };
}

export function boardInput(
  departures: Record<string, unknown> | null,
  arrivals: Record<string, unknown> | null,
  minutes = 60,
): OpenBoardsBoardInput {
  return {
    eva: STATION,
    at: AT,
    from: FROM,
    minutes,
    departures: listInput("departures", departures),
    arrivals: listInput("arrivals", arrivals),
  };
}

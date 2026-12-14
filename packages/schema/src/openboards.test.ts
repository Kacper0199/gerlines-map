import { describe, expect, it } from "vitest";
import {
  OPENBOARDS_MAX_LIST,
  OpenBoardsArrivalAnswer,
  OpenBoardsDepartureAnswer,
} from "./openboards.ts";

const ENTRY = {
  departureId: "8000207_D_3",
  evaNumber: "8000207",
  journeyId: "20261117-0a1b2c3d-0000-4000-8000-00000000abcd",
  journeyInfo: {
    origin: { evaNumber: "8000001" },
    destination: { evaNumber: "8000206", cancelled: true },
    differingDestination: { evaNumber: "8000044" },
    headerJourneyNumber: 90001,
    scheduledStartTime: "2026-11-17T20:30:00+01:00",
    type: "REGULAR",
    transportAtStart: { category: "RE" },
  },
  time: "2026-11-17T21:20:00+01:00",
  timeSchedule: "2026-11-17T21:17:00+01:00",
  timeType: "PREVIEW",
  transport: {
    category: "RE",
    journeyNumber: 90001,
    line: { name: "RE90" },
    type: "REGIONAL_TRAIN",
    via: [{ evaNumber: "8000044", displayPriority: 1 }],
    dfid: "made-up",
  },
  platform: { name: "7" },
  platformSchedule: { name: "7" },
  messages: [1, 2, 3],
};

const ANSWER = {
  departures: [ENTRY],
  messages: {
    risCauseCodes: [
      {
        code: "43",
        messageID: 1,
        descriptions: [{ language: "deu", text: "Ein erfundener Text" }],
      },
    ],
    notes: [{ messageID: 2, descriptions: [{ language: "deu", text: "Ein erfundener Hinweis" }] }],
    disruptions: [
      {
        messageID: 3,
        cause: "CONSTRUCTION",
        effect: "IMPAIRMENT",
        disruptionID: "made-up-id",
        descriptions: [{ language: "deu", text: "Erfundene Baustelle", textShort: "Baustelle" }],
      },
    ],
  },
  meta: { consideredStopPlaces: ["8000207", "151200"] },
  stopPlaces: [{ evaNumber: "8000207", localizedNames: [{ language: "deu", name: "Köln Hbf" }] }],
};

describe("OpenBoards answer", () => {
  it("reads the fields the board maps, a disruption's text for classification, and drops every other text", () => {
    const parsed = OpenBoardsDepartureAnswer.parse(ANSWER);
    expect(parsed.departures?.[0]?.transport.journeyNumber).toBe(90001);
    expect(parsed.messages?.disruptions?.[0]?.descriptions?.[0]?.textShort).toBe("Baustelle");
    const text = JSON.stringify({ ...parsed, messages: { ...parsed.messages, disruptions: [] } });
    expect(text).not.toMatch(/erfunden|made-up/i);
  });

  it("takes an answer without its list, as Emmerich answers", () => {
    const empty = { messages: {}, meta: { consideredStopPlaces: ["8001774"] } };
    expect(OpenBoardsDepartureAnswer.parse(empty).departures).toBeUndefined();
    expect(OpenBoardsArrivalAnswer.parse(empty).arrivals).toBeUndefined();
  });

  it("refuses an unknown time type, a time without offset and a vehicle type the board cannot name", () => {
    const changes = [
      { timeType: "GUESS" },
      { time: "2026-11-17T21:20:00" },
      { transport: { ...ENTRY.transport, replacementTransport: { realType: "Bus, made up" } } },
    ];
    for (const change of changes) {
      const answer = { ...ANSWER, departures: [{ ...ENTRY, ...change }] };
      expect(OpenBoardsDepartureAnswer.safeParse(answer).success).toBe(false);
    }
  });

  it("bounds its lists", () => {
    const many = Array.from({ length: OPENBOARDS_MAX_LIST + 1 }, () => ENTRY);
    expect(OpenBoardsDepartureAnswer.safeParse({ ...ANSWER, departures: many }).success).toBe(
      false,
    );
    const via = Array.from({ length: 201 }, (_, i) => ({
      evaNumber: "8000044",
      displayPriority: i,
    }));
    const long = { ...ENTRY, transport: { ...ENTRY.transport, via } };
    expect(OpenBoardsDepartureAnswer.safeParse({ ...ANSWER, departures: [long] }).success).toBe(
      false,
    );
  });
});

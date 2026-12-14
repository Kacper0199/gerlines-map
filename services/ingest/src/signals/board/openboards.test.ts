import { Board, NO_LICENCE } from "@gerlines/schema";
import { describe, expect, it } from "vitest";
import { IRIS_EVA_ALIASES } from "../../realtime/iris.ts";
import { NEUTRAL_CAUSE } from "../causes.ts";
import { answer, boardInput, entry } from "./openboards.test-support.ts";
import { assembleOpenBoardsBoard } from "./openboards.ts";

const departures = (...entries: Record<string, unknown>[]) => answer("departures", entries);
const arrivals = (...entries: Record<string, unknown>[]) => answer("arrivals", entries);

function build(
  deps: Record<string, unknown> | null,
  arrs: Record<string, unknown> | null = arrivals(),
  minutes = 60,
): Board {
  return Board.parse(assembleOpenBoardsBoard(boardInput(deps, arrs, minutes)));
}

describe("board from OpenBoards", () => {
  it("maps a delayed departure: times in UTC, delay, platform, calls in running order, destination", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90001,
          line: "RE90",
          scheduled: "2026-11-17T20:20:00Z",
          time: "2026-11-17T20:24:00Z",
          via: [{ eva: "8000044" }, { eva: "8000206" }],
        }),
      ),
    );
    expect(board.departures).toHaveLength(1);
    expect(board.departures[0]).toMatchObject({
      eva: 8000207,
      train: { category: "RE", number: "90001", line: "RE90", filter: null },
      scheduledTime: "2026-11-17T20:20:00Z",
      predictedTime: "2026-11-17T20:24:00Z",
      delaySeconds: 240,
      platform: { scheduled: "7", actual: "7", changed: false },
      state: "scheduled",
      cancelledScope: null,
      cancelledAt: null,
      destinationOrOrigin: "Koblenz Hbf",
      calls: [
        { name: "Bonn Hbf", state: "scheduled" },
        { name: "Koblenz Hbf", state: "scheduled" },
      ],
      planMissing: false,
      repeatedHour: false,
      knownAt: "2026-11-17T20:17:29Z",
      timeSource: "preview",
      callsComplete: false,
      journeyType: "regular",
    });
    expect(board.station).toEqual({ eva: 8000207, name: "Köln Hbf", evas: [8000207] });
    expect(board.source.licence).toEqual(NO_LICENCE);
    expect(board.source.private).toBe(true);
    expect(board.planSlots).toEqual([]);
  });

  it("gives no predicted time for a timetable time or a cancelled call", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90002,
          scheduled: "2026-11-17T20:30:00Z",
          timeType: "SCHEDULE",
        }),
        entry("departures", {
          number: 90003,
          scheduled: "2026-11-17T20:31:00Z",
          time: "2026-11-17T20:31:00Z",
          extra: { cancelled: true },
        }),
      ),
    );
    const [plain, cancelled] = board.departures;
    expect(plain).toMatchObject({ predictedTime: null, delaySeconds: null, timeSource: null });
    expect(cancelled).toMatchObject({
      state: "cancelled",
      predictedTime: null,
      cancelledScope: "stop",
      timeSource: null,
    });
  });

  it("calls a cancelled whole journey a cancelled run", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90004,
          scheduled: "2026-11-17T20:40:00Z",
          extra: { cancelled: true },
          journeyInfo: { journeyCancelled: true },
        }),
      ),
    );
    expect(board.departures[0]?.cancelledScope).toBe("run");
  });

  it("puts an arrival's via stops in running order and names the origin that differs", () => {
    const board = build(
      null,
      arrivals(
        entry("arrivals", {
          number: 90005,
          scheduled: "2026-11-17T20:25:00Z",
          via: [{ eva: "8000085" }, { eva: "8000086", cancelled: true }, { eva: "8000098" }],
          origin: "8000098",
          journeyInfo: { differingOrigin: { evaNumber: "8000085" } },
        }),
      ),
    );
    expect(board.arrivals[0]?.calls).toEqual([
      { name: "Essen Hbf", state: "scheduled" },
      { name: "Duisburg Hbf", state: "cancelled" },
      { name: "Düsseldorf Hbf", state: "scheduled" },
    ]);
    expect(board.arrivals[0]?.destinationOrOrigin).toBe("Düsseldorf Hbf");
    expect(board.arrivals[0]?.state).toBe("changed");
  });

  it("marks an added call added without a plan, and an added stop taken back cancelled", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90006,
          scheduled: "2026-11-17T20:50:00Z",
          extra: { additional: true },
          via: [
            { eva: "8003368", additional: true, cancelled: true },
            { eva: "8000044", additional: true },
          ],
        }),
      ),
    );
    expect(board.departures[0]).toMatchObject({
      state: "added",
      planMissing: true,
      calls: [
        { name: "Köln Messe/Deutz", state: "cancelled" },
        { name: "Bonn Hbf", state: "added" },
      ],
    });
  });

  it("tells a changed track from another sector of the same track", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90007,
          scheduled: "2026-11-17T20:20:00Z",
          platformSchedule: "5 D-G",
          platform: "5 A-C",
        }),
        entry("departures", {
          number: 90008,
          scheduled: "2026-11-17T20:21:00Z",
          platformSchedule: "5",
          platform: "4",
        }),
        entry("departures", {
          number: 90009,
          scheduled: "2026-11-17T20:22:00Z",
          platformSchedule: null,
          platform: "4",
        }),
      ),
    );
    expect(board.departures.map((row) => [row.platform.changed, row.state])).toEqual([
      [false, "scheduled"],
      [true, "changed"],
      [null, "scheduled"],
    ]);
  });

  it("keeps causes as codes: a persons code gives the neutral code alone, texts are counted and dropped", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90010,
          scheduled: "2026-11-17T20:20:00Z",
          messages: [1, 4, 5, 6, 9, 10],
        }),
        entry("departures", { number: 90011, scheduled: "2026-11-17T20:21:00Z", messages: [2, 3] }),
        entry("departures", { number: 90012, scheduled: "2026-11-17T20:22:00Z", messages: [7, 8] }),
      ),
    );
    const [known, persons, unknown] = board.departures;
    expect(known).toMatchObject({
      reasons: ["construction", "operational.preceding_train", "operational.previous_trip"],
      notes: ["quality.reservation"],
      disruptions: [{ cause: "construction", effect: "impairment", priority: 20 }],
      withheldTexts: 2,
    });
    expect(persons).toMatchObject({
      reasons: [NEUTRAL_CAUSE],
      notes: [],
      disruptions: [],
      withheldTexts: 0,
    });
    expect(unknown).toMatchObject({ reasons: [NEUTRAL_CAUSE], disruptions: [], withheldTexts: 0 });
    const text = JSON.stringify(board);
    expect(text).not.toMatch(/Erfunden|made-up|FK|messageID|disruptionID/);
  });

  it("lists a row whose scheduled or predicted time lies in the window, the end left out", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90013,
          scheduled: "2026-11-17T20:10:00Z",
          time: "2026-11-17T20:18:00Z",
        }),
        entry("departures", {
          number: 90014,
          scheduled: "2026-11-17T21:10:00Z",
          time: "2026-11-17T21:20:00Z",
        }),
        entry("departures", { number: 90015, scheduled: "2026-11-17T21:17:00Z" }),
        entry("departures", {
          number: 90016,
          scheduled: "2026-11-17T20:10:00Z",
          time: "2026-11-17T20:18:00Z",
          extra: { cancelled: true },
        }),
      ),
    );
    expect(board.departures.map((row) => row.train.number)).toEqual(["90013", "90014"]);
    expect(board.window).toEqual({
      from: "2026-11-17T20:17:00Z",
      to: "2026-11-17T21:17:00Z",
      minutes: 60,
    });
  });

  it("counts calls without passenger change and entries at stop places without an EVA, and lists neither", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90017,
          scheduled: "2026-11-17T20:20:00Z",
          extra: { noPassengerChange: true },
        }),
        entry("departures", {
          number: 90018,
          scheduled: "2026-11-17T20:21:00Z",
          eva: "151200",
          category: "Bus",
        }),
        entry("departures", { number: 90019, scheduled: "2026-11-17T20:22:00Z" }),
      ),
    );
    expect(board.departures.map((row) => row.train.number)).toEqual(["90019"]);
    expect(board.hiddenCalls).toBe(1);
    expect(board.sourceAnswers?.[0]).toMatchObject({ entries: 3, nonEvaEntries: 1, held: "stops" });
  });

  it("names replacement runs, their links and the vehicle that runs them", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90020,
          category: "IC",
          scheduled: "2026-11-17T20:20:00Z",
          journeyInfo: { type: "REPLACEMENT" },
          transport: { replacementTransport: { realType: "INTERCITY_TRAIN" } },
          extra: {
            replacementFor: [
              {
                administrationId: "800001",
                category: "RE",
                categoryInternal: "XRE",
                destination: { evaNumber: "8000206" },
                journeyDescription: "RE 90021",
                journeyID: "x",
                journeyNumber: 90021,
                operationalJourneyNumber: "90021",
                type: "REGIONAL_TRAIN",
                line: { name: "RE90" },
              },
            ],
          },
        }),
        entry("departures", {
          number: 90022,
          scheduled: "2026-11-17T20:21:00Z",
          journeyInfo: { type: "SPECIAL" },
        }),
      ),
    );
    expect(board.departures[0]).toMatchObject({
      journeyType: "replacement",
      replacementVehicle: "INTERCITY_TRAIN",
      related: [{ relation: "replacement_for", category: "RE", number: "90021", line: "RE90" }],
    });
    expect(board.departures[1]?.journeyType).toBeNull();
  });

  it("lists a train once when its cancelled run has a running twin at the same time", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90023,
          scheduled: "2026-11-17T20:30:00Z",
          extra: { cancelled: true },
          journeyInfo: { journeyCancelled: true },
        }),
        entry("departures", { number: 90023, scheduled: "2026-11-17T20:30:00Z" }),
      ),
    );
    expect(board.departures).toHaveLength(1);
    expect(board.departures[0]?.state).toBe("scheduled");
    expect(board.replacedCalls).toBe(1);
  });
});

describe("coverage of a board from OpenBoards", () => {
  const one = () =>
    departures(entry("departures", { number: 90030, scheduled: "2026-11-17T20:20:00Z" }));

  it("keeps an empty answer as an empty board that says the source answered empty", () => {
    const empty = { messages: {}, meta: { consideredStopPlaces: ["8001774"] } };
    const board = build(empty, empty);
    expect(board.departures).toEqual([]);
    expect(board.coverage).toEqual({
      state: "none",
      reasons: ["source_empty"],
      evas: [{ eva: 8000207, state: "none", reasons: ["source_empty"] }],
    });
    expect(board.realtime).toMatchObject({ state: "current", ageSeconds: 0 });
    expect(board.realtime.answers).toEqual([
      { eva: 8000207, knownAt: "2026-11-17T20:17:29Z", held: "empty", stops: 0 },
    ]);
  });

  it("says a list stopped at the entry limit is truncated", () => {
    const truncated = answer(
      "departures",
      [entry("departures", { number: 90031, scheduled: "2026-11-17T20:20:00Z" })],
      { truncatedTransportTypes: ["CITY_TRAIN"] },
    );
    const board = build(truncated);
    expect(board.coverage.state).toBe("partial");
    expect(board.coverage.reasons).toEqual(["list_truncated"]);
    expect(board.sourceAnswers?.[0]?.truncatedTransportTypes).toEqual(["CITY_TRAIN"]);
  });

  it("says when a list's answer is missing, and has nothing when both are", () => {
    const half = build(one(), null);
    expect(half.coverage).toMatchObject({ state: "partial", reasons: ["answer_missing"] });
    expect(half.sourceAnswers?.[1]).toMatchObject({
      held: "not_recorded",
      entries: null,
      status: 503,
    });
    const none = build(null, null);
    expect(none.coverage).toMatchObject({ state: "none", reasons: ["answer_missing"] });
    expect(none.realtime).toMatchObject({ state: "none", knownAt: null, ageSeconds: null });
    expect(none.knownAt).toBeNull();
  });

  it("is complete when both answers arrived and none was cut", () => {
    expect(build(one()).coverage).toMatchObject({ state: "complete", reasons: [] });
  });
});

const disruption = (messageID: number, cause: string | undefined, text: string) => ({
  messageID,
  ...(cause === undefined ? {} : { cause }),
  effect: "IMPAIRMENT",
  displayPriority: 20,
  disruptionID: `made-up-${messageID}`,
  disruptionCommunicationID: `made-up-c${messageID}`,
  descriptions: [{ language: "deu", text, textShort: text }],
});

function withMessages(messages: Record<string, unknown>, ...numbers: [number, number[]][]) {
  const entries = numbers.map(([number, ids], index) =>
    entry("departures", {
      number,
      scheduled: `2026-11-17T20:${String(20 + index).padStart(2, "0")}:00Z`,
      messages: ids,
    }),
  );
  return build(answer("departures", entries, {}, messages)).departures;
}

describe("disruptions under the persons rule of gtfs.de alerts", () => {
  it("lets a text that names a person event win over a harmless cause", () => {
    const [row] = withMessages(
      {
        disruptions: [disruption(1, "CONSTRUCTION", "Erfundene Polizeimaßnahme an der Baustelle")],
      },
      [90050, [1]],
    );
    expect(row).toMatchObject({ reasons: [NEUTRAL_CAUSE], disruptions: [], withheldTexts: 0 });
  });

  it("reads a cause from a known harmless text when the enum names none, and stays neutral otherwise", () => {
    const [known, unknown, other, none] = withMessages(
      {
        disruptions: [
          disruption(1, "UNKNOWN_CAUSE", "Verzögerungen im Betriebsablauf"),
          disruption(2, "UNKNOWN_CAUSE", "Erfundene Störung zwischen zwei Orten"),
          disruption(3, "OTHER_CAUSE", "Tiere auf der Strecke"),
          disruption(4, undefined, "Erfundene Störung ohne Ursache"),
        ],
      },
      [90051, [1]],
      [90052, [2]],
      [90053, [3]],
      [90054, [4]],
    );
    expect(known).toMatchObject({
      reasons: ["operational.general"],
      disruptions: [{ cause: "operational.general", effect: "impairment", priority: 20 }],
      withheldTexts: 1,
    });
    expect(unknown).toMatchObject({ reasons: [NEUTRAL_CAUSE], disruptions: [], withheldTexts: 0 });
    expect(other).toMatchObject({ reasons: ["external.animal"], withheldTexts: 1 });
    expect(none).toMatchObject({ reasons: [NEUTRAL_CAUSE], withheldTexts: 0 });
  });

  it("keeps the neutral class when a persons code shares its message id with a harmless disruption", () => {
    const [row] = withMessages(
      {
        risCauseCodes: [
          { code: "2", messageID: 1, descriptions: [{ language: "deu", text: "x" }] },
        ],
        disruptions: [disruption(1, "CONSTRUCTION", "Erfundene Baustelle")],
      },
      [90055, [1]],
    );
    expect(row).toMatchObject({ reasons: [NEUTRAL_CAUSE], disruptions: [], withheldTexts: 0 });
  });

  it("counts no text on a row with the neutral reason, so the count cannot tell the kind of message", () => {
    const [byCode, byDisruption] = withMessages(
      {
        risCauseCodes: [
          { code: "7", messageID: 1, descriptions: [{ language: "deu", text: "x" }] },
        ],
        disruptions: [
          disruption(2, "POLICE_ACTIVITY", "Erfundener Einsatz"),
          disruption(3, "CONSTRUCTION", "Erfundene Baustelle"),
        ],
        notes: [{ messageID: 4, descriptions: [{ language: "deu", text: "Erfundener Hinweis" }] }],
      },
      [90056, [1, 3, 4]],
      [90057, [2, 3, 4]],
    );
    expect(byCode).toMatchObject({ reasons: ["construction", NEUTRAL_CAUSE], withheldTexts: 0 });
    expect(byDisruption).toMatchObject({
      reasons: ["construction", NEUTRAL_CAUSE],
      withheldTexts: 0,
    });
  });
});

describe("rows OpenBoards gives in other forms", () => {
  it("folds a call moved between two stop places of the station into one row", () => {
    const shared = "20261117-0a1b2c3d-0000-4000-8000-0000000000ff";
    const board = build(
      null,
      arrivals(
        entry("arrivals", {
          number: 90060,
          category: "S",
          scheduled: "2026-11-17T20:30:00Z",
          eva: "8098207",
          platformSchedule: "1",
          platform: "1",
          extra: { cancelled: true, journeyId: shared },
        }),
        entry("arrivals", {
          number: 90060,
          category: "S",
          scheduled: "2026-11-17T20:30:00Z",
          time: "2026-11-17T20:32:00Z",
          platformSchedule: "11",
          platform: "11",
          extra: { additional: true, journeyId: shared },
        }),
      ),
    );
    expect(board.arrivals).toHaveLength(1);
    expect(board.arrivals[0]).toMatchObject({
      eva: 8000207,
      state: "changed",
      platform: { scheduled: "1", actual: "11", changed: true },
      predictedTime: "2026-11-17T20:32:00Z",
      cancelledScope: null,
      planMissing: false,
    });
    expect(board.movedCalls).toBe(1);
  });

  it("keeps only via stops whose running position the answer shows", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90061,
          scheduled: "2026-11-17T20:20:00Z",
          via: [
            { eva: "8003368", cancelled: true },
            { eva: "8000044" },
            { eva: "8000206" },
            { eva: "8000240" },
            { eva: "8000085" },
            { eva: "8000086" },
            { eva: "8000098", additional: true },
          ],
        }),
        entry("departures", {
          number: 90062,
          scheduled: "2026-11-17T20:21:00Z",
          via: [{ eva: "8000044" }, { eva: "8000206", cancelled: true }, { eva: "8000240" }],
        }),
      ),
    );
    expect(board.departures[0]?.calls.map((call) => call.name)).toEqual([
      "Köln Messe/Deutz",
      "Bonn Hbf",
      "Koblenz Hbf",
      "Mainz Hbf",
      "Düsseldorf Hbf",
      "Duisburg Hbf",
    ]);
    expect(board.departures[1]?.calls).toHaveLength(3);
  });

  it("lists a replacement bus at the station's own numbers and counts any other vehicle that is not a train", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90063,
          category: "Bus",
          scheduled: "2026-11-17T20:20:00Z",
          transport: { type: "REGIONAL_TRAIN", replacementTransport: { realType: "BUS" } },
        }),
        entry("departures", {
          number: 90064,
          category: "Bus",
          scheduled: "2026-11-17T20:21:00Z",
          eva: "151200",
          transport: { type: "BUS" },
        }),
        entry("departures", {
          number: 90068,
          category: "Bus",
          scheduled: "2026-11-17T20:21:30Z",
          eva: "8089999",
          transport: { type: "BUS" },
        }),
        entry("departures", { number: 90065, scheduled: "2026-11-17T20:22:00Z" }),
      ),
    );
    expect(board.departures.map((row) => row.train.number)).toEqual(["90063", "90065"]);
    expect(board.departures[0]?.replacementVehicle).toBe("BUS");
    expect(board.sourceAnswers?.[0]).toMatchObject({ nonRailEntries: 2, nonEvaEntries: 0 });
  });

  it("lists a replacement bus at a platform area IRIS folds into the station", () => {
    const [meta, main] = [...IRIS_EVA_ALIASES].find(([, station]) => station === 8000261) ?? [];
    expect(main).toBe(8000261);
    const board = Board.parse(
      assembleOpenBoardsBoard({
        ...boardInput(
          departures(
            entry("departures", {
              number: 90069,
              category: "Bus",
              scheduled: "2026-11-17T20:20:00Z",
              eva: String(meta),
              transport: { type: "BUS" },
            }),
          ),
          arrivals(),
        ),
        eva: 8000261,
      }),
    );
    expect(board.departures.map((row) => row.eva)).toEqual([meta]);
  });

  it("keeps no text count or disruption on a folded call whose cancelled half carried the neutral reason", () => {
    const shared = "20261117-0a1b2c3d-0000-4000-8000-0000000000fe";
    const board = build(
      null,
      arrivals(
        entry("arrivals", {
          number: 90071,
          category: "S",
          scheduled: "2026-11-17T20:30:00Z",
          eva: "8098207",
          messages: [2],
          extra: { cancelled: true, journeyId: shared },
        }),
        entry("arrivals", {
          number: 90071,
          category: "S",
          scheduled: "2026-11-17T20:30:00Z",
          messages: [6, 9],
          extra: { additional: true, journeyId: shared },
        }),
      ),
    );
    expect(board.movedCalls).toBe(1);
    expect(board.arrivals[0]).toMatchObject({
      reasons: ["construction", NEUTRAL_CAUSE],
      withheldTexts: 0,
      disruptions: [],
    });
  });

  it("drops and counts a row the contract would refuse, and keeps the rest of the board", () => {
    const board = build(
      departures(
        entry("departures", {
          number: 90066,
          scheduled: "2026-11-17T20:20:00Z",
          extra: { journeyId: "not-a-journey" },
        }),
        entry("departures", { number: 90067, scheduled: "2026-11-17T20:21:00Z" }),
      ),
    );
    expect(board.departures.map((row) => row.train.number)).toEqual(["90067"]);
    expect(board.sourceAnswers?.[0]?.invalidEntries).toBe(1);
  });
});

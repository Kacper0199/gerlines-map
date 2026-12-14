import type { DB } from "@gerlines/db";
import type { Kysely } from "kysely";
import { describe, expect, it } from "vitest";
import { ReadLane, SOURCES_FINISH_MS, SourcesNotWaitedError, type SourcesWait } from "./lane.ts";
import {
  type DayReader,
  type DayRow,
  type DayScope,
  type MarkerReader,
  ObservationSources,
  type ObservedRows,
  type OneScope,
  type ScopeReader,
  SETTLED_MARKER_TTL_MS,
  type SourcesAsk,
  type TrainsReader,
} from "./sources.ts";

const NOW = Date.parse("2026-11-07T12:00:00Z");
const NO_DATABASE = {} as Kysely<DB>;
/** A database whose settled marker is not known: held entries count as not stale. */
const NO_MARKER: MarkerReader = async () => null;
const WAITING: SourcesWait = { remainingMs: () => 2_000 };
const ask = (wait: SourcesWait = WAITING): SourcesAsk => ({ wait });

/** A settled marker the test moves on, with a clock that passes the half minute the marker is held. */
function movingMarker(first: string) {
  let marker = first;
  let now = NOW;
  return {
    readMarker: (async () => marker) as MarkerReader,
    now: () => now,
    elapsed: () => now,
    move: (next: string) => {
      marker = next;
      now += SETTLED_MARKER_TTL_MS;
    },
  };
}

/** A day reader that answers one row per day and records every statement it was asked for. */
function recordingReader(answer: (scope: DayScope, day: string) => DayRow[] = defaultRows) {
  const statements: { scope: DayScope; days: string[]; timeoutMs: number }[] = [];
  let running = 0;
  let mostAtOnce = 0;
  const gates: (() => void)[] = [];
  let held = false;
  const read: DayReader = async (scope, days, timeoutMs) => {
    statements.push({ scope, days: [...days], timeoutMs });
    running += 1;
    mostAtOnce = Math.max(mostAtOnce, running);
    try {
      if (held) await new Promise<void>((resolve) => gates.push(resolve));
      else await new Promise((resolve) => setImmediate(resolve));
      return days.flatMap((day) => answer(scope, day));
    } finally {
      running -= 1;
    }
  };
  return {
    read,
    statements,
    mostAtOnce: () => mostAtOnce,
    hold: () => {
      held = true;
    },
    release: () => {
      held = false;
      for (const open of gates.splice(0)) open();
    },
  };
}

function defaultRows(_scope: DayScope, day: string): DayRow[] {
  return [{ day, categoryCode: "hsr", sourceId: "delfi-gtfs-rt", feedVersionId: 1, stops: 10 }];
}

const NETWORK = { kind: "network" } as const;
const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("the day reads of network and Land sources", () => {
  it("reads missing days in statements of at most two days, one statement at a time", async () => {
    const reader = recordingReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      readDays: reader.read,
    });
    const { rows } = await sources.rows(NETWORK, { from: "2026-10-01", to: "2026-10-07" }, ask());
    expect(reader.statements.map((statement) => statement.days.length)).toEqual([2, 2, 2, 1]);
    expect(reader.mostAtOnce()).toBe(1);
    expect(rows).toEqual([
      {
        sourceId: "delfi-gtfs-rt",
        feedVersionId: 1,
        firstDay: "2026-10-01",
        lastDay: "2026-10-07",
        stops: 70,
      },
    ]);
  });

  it("keeps each statement's days as they land, so an answer that gave up leaves the next one warmer", async () => {
    const reader = recordingReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      readDays: reader.read,
      chunkDays: 7,
    });
    reader.hold();
    const first = sources.rows(NETWORK, { from: "2026-10-01", to: "2026-10-14" }, ask());
    await tick();
    expect(sources.heldDays(NETWORK)).toBe(0);
    reader.release();
    await first;
    expect(sources.heldDays(NETWORK)).toBe(14);
    await sources.rows(NETWORK, { from: "2026-10-01", to: "2026-10-14" }, ask());
    expect(reader.statements).toHaveLength(2);
  });

  it("never starts the days of an answer that no longer waits, and starts them for the next one", async () => {
    const reader = recordingReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      readDays: reader.read,
    });
    let remaining = 2_000;
    reader.hold();
    const first = sources.rows(
      NETWORK,
      { from: "2026-10-01", to: "2026-10-04" },
      ask({ remainingMs: () => remaining }),
    );
    await tick();
    expect(reader.statements).toHaveLength(1);
    remaining = 0;
    reader.release();
    await expect(first).rejects.toBeInstanceOf(SourcesNotWaitedError);
    expect(reader.statements).toHaveLength(1);
    expect(sources.heldDays(NETWORK)).toBe(2);
    const { rows } = await sources.rows(NETWORK, { from: "2026-10-01", to: "2026-10-04" }, ask());
    expect(rows[0]?.stops).toBe(40);
    expect(reader.statements.map((statement) => statement.days)).toEqual([
      ["2026-10-01", "2026-10-02"],
      ["2026-10-03", "2026-10-04"],
    ]);
  });

  it("gives each statement the time its answer still waits, and its finish while nobody else waits, as its timeout", async () => {
    const reader = recordingReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      readDays: reader.read,
    });
    await sources.rows(
      NETWORK,
      { from: "2026-10-01", to: "2026-10-01" },
      ask({ remainingMs: () => 1_234.5 }),
    );
    expect(reader.statements.map((statement) => statement.timeoutMs)).toEqual([
      1_234 + SOURCES_FINISH_MS,
    ]);
  });

  it("keeps a settled day until the marker changes, then answers with it, stale, while it is read again", async () => {
    let calls = 0;
    const reader = recordingReader((_scope, day) => {
      calls += 1;
      return [
        {
          day,
          categoryCode: "reg",
          sourceId: calls > 1 ? "gtfsde-rt" : "delfi-gtfs-rt",
          feedVersionId: null,
          stops: 1,
        },
      ];
    });
    const marker = movingMarker("m1");
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: marker.readMarker,
      now: marker.now,
      elapsed: marker.now,
      readDays: reader.read,
    });
    const day = { from: "2026-10-01", to: "2026-10-01" };
    expect(await sources.rows(NETWORK, day, ask())).toMatchObject({
      rows: [{ sourceId: "delfi-gtfs-rt" }],
      stale: false,
    });
    expect((await sources.rows(NETWORK, day, ask())).rows[0]?.sourceId).toBe("delfi-gtfs-rt");
    expect(reader.statements).toHaveLength(1);
    marker.move("m2");
    expect(await sources.rows(NETWORK, day, ask())).toMatchObject({
      rows: [{ sourceId: "delfi-gtfs-rt" }],
      stale: true,
    });
    await tick();
    await tick();
    expect(reader.statements).toHaveLength(2);
    expect(await sources.rows(NETWORK, day, ask())).toMatchObject({
      rows: [{ sourceId: "gtfsde-rt" }],
      stale: false,
    });
  });

  it("reads a day that can still change again after a minute, whatever the marker", async () => {
    let now = NOW;
    const reader = recordingReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => now,
      elapsed: () => now,
      readDays: reader.read,
    });
    const today = { from: "2026-11-07", to: "2026-11-07" };
    await sources.rows(NETWORK, today, ask());
    await sources.rows(NETWORK, today, ask());
    expect(reader.statements).toHaveLength(1);
    now += 60_000;
    await sources.rows(NETWORK, today, ask());
    expect(reader.statements).toHaveLength(2);
  });

  it("reads and holds each Land on its own, the Land given to the statement", async () => {
    const reader = recordingReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      readDays: reader.read,
    });
    const day = { from: "2026-10-01", to: "2026-10-01" };
    await sources.rows({ kind: "land", landCode: "DE-BY" }, day, ask());
    await sources.rows({ kind: "land", landCode: "DE-BW" }, day, ask());
    await sources.rows({ kind: "land", landCode: "DE-BY" }, day, ask());
    expect(reader.statements.map((statement) => statement.scope)).toEqual([
      { kind: "land", landCode: "DE-BY" },
      { kind: "land", landCode: "DE-BW" },
    ]);
  });

  it("keeps nothing of a statement that failed, and reads its days again next time", async () => {
    let fail = true;
    const read: DayReader = async (_scope, days) => {
      if (fail) throw new Error("statement timeout");
      return days.flatMap((day) => defaultRows(NETWORK, day));
    };
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      readDays: read,
    });
    const day = { from: "2026-10-01", to: "2026-10-01" };
    await expect(sources.rows(NETWORK, day, ask())).rejects.toThrow("statement timeout");
    expect(sources.heldDays(NETWORK)).toBe(0);
    fail = false;
    expect((await sources.rows(NETWORK, day, ask())).rows).toHaveLength(1);
  });

  it("keeps to the asked categories, a stop without a category never counted for them", async () => {
    const reader = recordingReader((_scope, day) => [
      { day, categoryCode: "hsr", sourceId: "a", feedVersionId: null, stops: 1 },
      { day, categoryCode: null, sourceId: "b", feedVersionId: null, stops: 1 },
      { day, categoryCode: "reg", sourceId: "c", feedVersionId: null, stops: 1 },
    ]);
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      readDays: reader.read,
    });
    const { rows } = await sources.rows(
      NETWORK,
      { from: "2026-10-01", to: "2026-10-01", categories: ["hsr", "reg"] },
      ask(),
    );
    expect(rows.map((row) => row.sourceId).sort()).toEqual(["a", "c"]);
  });
});

const observed = (sourceId: string, stops = 1): ObservedRows => ({
  sourceId,
  feedVersionId: 7,
  firstDay: "2026-10-01",
  lastDay: "2026-10-02",
  stops,
});

function scopeReader() {
  const statements: { scope: OneScope; timeoutMs: number }[] = [];
  const gates: (() => void)[] = [];
  let held = false;
  const read: ScopeReader = async (scope, _range, timeoutMs) => {
    statements.push({ scope, timeoutMs });
    if (held) await new Promise<void>((resolve) => gates.push(resolve));
    return [observed(`source of ${scope.kind}`)];
  };
  return {
    read,
    statements,
    hold: () => {
      held = true;
    },
    release: () => {
      held = false;
      for (const open of gates.splice(0)) open();
    },
  };
}

const STATION = { kind: "station", stopPlaceId: "4eda9b92-2ddf-5610-b59b-ed665a8b2610" } as const;
const SETTLED = { from: "2026-10-01", to: "2026-10-02" };

describe("the scoped reads of a station, a train, a line or legs", () => {
  it("holds a scope's answer per period, read once for answers that ask while it is read", async () => {
    const reader = scopeReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      readScope: reader.read,
    });
    reader.hold();
    const both = Promise.all([
      sources.rows(STATION, SETTLED, ask()),
      sources.rows(STATION, SETTLED, ask()),
    ]);
    await tick();
    reader.release();
    const [first, second] = await both;
    expect(first.rows).toEqual([observed("source of station")]);
    expect(second).toEqual(first);
    await sources.rows(STATION, SETTLED, ask());
    await sources.rows(STATION, { ...SETTLED, categories: ["hsr"] }, ask());
    expect(reader.statements).toHaveLength(2);
    expect(sources.heldScopes()).toBe(2);
  });

  it("reads a settled period again only once the marker changes, answering stale meanwhile", async () => {
    const reader = scopeReader();
    const marker = movingMarker("m1");
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: marker.readMarker,
      now: marker.now,
      elapsed: marker.now,
      readScope: reader.read,
    });
    await sources.rows(STATION, SETTLED, ask());
    await sources.rows(STATION, SETTLED, ask());
    expect(reader.statements).toHaveLength(1);
    marker.move("m2");
    expect((await sources.rows(STATION, SETTLED, ask())).stale).toBe(true);
    await tick();
    expect(reader.statements).toHaveLength(2);
    expect((await sources.rows(STATION, SETTLED, ask())).stale).toBe(false);
  });

  it("reads a period that can still change again after a minute", async () => {
    let now = NOW;
    const reader = scopeReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => now,
      elapsed: () => now,
      readScope: reader.read,
    });
    const recent = { from: "2026-11-01", to: "2026-11-07" };
    await sources.rows(STATION, recent, ask());
    now += 59_999;
    await sources.rows(STATION, recent, ask());
    expect(reader.statements).toHaveLength(1);
    now += 1;
    expect((await sources.rows(STATION, recent, ask())).stale).toBe(false);
    expect(reader.statements).toHaveLength(2);
  });

  it("never starts the read of an answer that no longer waits", async () => {
    const reader = scopeReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      readScope: reader.read,
    });
    await expect(
      sources.rows(STATION, SETTLED, ask({ remainingMs: () => 0 })),
    ).rejects.toBeInstanceOf(SourcesNotWaitedError);
    expect(reader.statements).toHaveLength(0);
    expect(sources.heldScopes()).toBe(0);
  });

  it("answers the legs of no pair without a statement", async () => {
    const reader = scopeReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      readScope: reader.read,
    });
    expect(await sources.rows({ kind: "legs", pairs: [] }, SETTLED, ask())).toEqual({
      rows: [],
      stale: false,
    });
    expect(reader.statements).toHaveLength(0);
  });

  it("shares one lane with the day reads, one statement at a time", async () => {
    const lane = new ReadLane();
    const days = recordingReader();
    const scopes = scopeReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      lane,
      readDays: days.read,
      readScope: scopes.read,
    });
    days.hold();
    const network = sources.rows(NETWORK, SETTLED, ask());
    const station = sources.rows(STATION, SETTLED, ask());
    await tick();
    expect([lane.running, lane.queued, scopes.statements.length]).toEqual([1, 1, 0]);
    days.release();
    await Promise.all([network, station]);
    expect(scopes.statements).toHaveLength(1);
  });
});

function trainsReader() {
  const statements: string[][] = [];
  const read: TrainsReader = async (numbers) => {
    statements.push([...numbers]);
    return new Map(
      numbers.filter((number) => number !== "9999").map((number) => [number, [observed(number)]]),
    );
  };
  return { read, statements };
}

describe("the sources of several train numbers", () => {
  it("reads every number not held in one statement, each number held apart", async () => {
    const reader = trainsReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      readTrains: reader.read,
    });
    const first = await sources.rows(
      { kind: "trains", trainNumbers: ["597", "1234", "597", "9999"] },
      SETTLED,
      ask(),
    );
    expect(reader.statements).toEqual([["1234", "597", "9999"]]);
    expect(first.rows.map((row) => row.sourceId)).toEqual(["1234", "597"]);
    const second = await sources.rows(
      { kind: "trains", trainNumbers: ["597", "618"] },
      SETTLED,
      ask(),
    );
    expect(reader.statements).toEqual([["1234", "597", "9999"], ["618"]]);
    expect(second.rows.map((row) => row.sourceId)).toEqual(["597", "618"]);
  });

  it("holds a number under the key of its own train statistic of every operator and category", async () => {
    const trains = trainsReader();
    const scopes = scopeReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: NO_MARKER,
      now: () => NOW,
      readTrains: trains.read,
      readScope: scopes.read,
    });
    await sources.rows({ kind: "trains", trainNumbers: ["597"] }, SETTLED, ask());
    const train = await sources.rows({ kind: "train", trainNumber: "597" }, SETTLED, ask());
    expect(train.rows.map((row) => row.sourceId)).toEqual(["597"]);
    expect(scopes.statements).toHaveLength(0);
    await sources.rows(
      { kind: "train", trainNumber: "597", operatorId: "db-fernverkehr-ag" },
      SETTLED,
      ask(),
    );
    expect(scopes.statements).toHaveLength(1);
  });
});

describe("the marker settled days are held under", () => {
  const DAY = { from: "2026-10-01", to: "2026-10-01" };

  function marked(markers: (string | null)[]) {
    const asked: { settledBefore: string; timeoutMs: number }[] = [];
    const read: MarkerReader = async (settledBefore, timeoutMs) => {
      asked.push({ settledBefore, timeoutMs });
      return markers.shift() ?? null;
    };
    return { read, asked };
  }

  it("keeps settled days while the half-hourly refresh marker moves on and the settled marker stays", async () => {
    let now = NOW;
    const reader = recordingReader();
    const marker = marked(["loaded never pending a", "loaded never pending a"]);
    const sources = new ObservationSources(NO_DATABASE, {
      now: () => now,
      elapsed: () => now,
      readDays: reader.read,
      readMarker: marker.read,
    });
    await sources.rows(NETWORK, DAY, ask());
    now += 30_000;
    expect(await sources.rows(NETWORK, DAY, ask())).toMatchObject({
      stale: false,
    });
    expect(reader.statements).toHaveLength(1);
    expect(marker.asked).toEqual([
      { settledBefore: "2026-11-05", timeoutMs: 2_000 + SOURCES_FINISH_MS },
      { settledBefore: "2026-11-05", timeoutMs: 2_000 + SOURCES_FINISH_MS },
    ]);
  });

  it("reads settled days and periods again once a load or a refresh of past days changes it, stale meanwhile", async () => {
    let now = NOW;
    const days = recordingReader();
    const scopes = scopeReader();
    const marker = marked(["loaded never pending a", "loaded 2026-11-07 11:59 pending a"]);
    const sources = new ObservationSources(NO_DATABASE, {
      now: () => now,
      elapsed: () => now,
      readDays: days.read,
      readScope: scopes.read,
      readMarker: marker.read,
    });
    await sources.rows(NETWORK, DAY, ask());
    await sources.rows(STATION, SETTLED, ask());
    now += 30_000;
    expect((await sources.rows(NETWORK, DAY, ask())).stale).toBe(true);
    expect((await sources.rows(STATION, SETTLED, ask())).stale).toBe(true);
    await tick();
    await tick();
    expect([days.statements.length, scopes.statements.length]).toEqual([2, 2]);
    expect((await sources.rows(NETWORK, DAY, ask())).stale).toBe(false);
  });

  it("holds the marker half a minute, and reads it again for the next settling boundary", async () => {
    let now = NOW;
    const marker = marked([]);
    const sources = new ObservationSources(NO_DATABASE, {
      now: () => now,
      elapsed: () => now,
      readDays: recordingReader().read,
      readMarker: marker.read,
    });
    await sources.rows(NETWORK, DAY, ask());
    now += 29_999;
    await sources.rows(NETWORK, DAY, ask());
    expect(marker.asked).toHaveLength(1);
    now = Date.parse("2026-11-08T00:30:00Z");
    await sources.rows(NETWORK, DAY, ask());
    expect(marker.asked.map((read) => read.settledBefore)).toEqual(["2026-11-05", "2026-11-06"]);
  });

  it("reads a settled day again after a day whatever the marker, served as held and not stale", async () => {
    let now = NOW;
    const reader = recordingReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: async () => "loaded never pending a",
      now: () => now,
      elapsed: () => now,
      readDays: reader.read,
    });
    await sources.rows(NETWORK, DAY, ask());
    now += 86_400_000;
    expect(await sources.rows(NETWORK, DAY, ask())).toMatchObject({ stale: false, rows: [{}] });
    await tick();
    expect(reader.statements).toHaveLength(2);
  });
});

describe("a settled marker that is not known", () => {
  const DAY = { from: "2026-10-01", to: "2026-10-01" };

  it("serves held settled days as not stale, never as an error, and reads the marker again later", async () => {
    let now = NOW;
    const reader = recordingReader();
    const answers: (() => Promise<string | null>)[] = [
      async () => "loaded never pending a",
      async () => {
        throw new Error("statement timeout");
      },
      async () => "loaded never pending b",
    ];
    let reads = 0;
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: () => {
        reads += 1;
        return (answers.shift() ?? (async () => null))();
      },
      now: () => now,
      elapsed: () => now,
      readDays: reader.read,
    });
    await sources.rows(NETWORK, DAY, ask());
    now += SETTLED_MARKER_TTL_MS;
    expect(await sources.rows(NETWORK, DAY, ask())).toMatchObject({ stale: false, rows: [{}] });
    expect(reader.statements).toHaveLength(1);
    expect(await sources.rows(NETWORK, DAY, ask())).toMatchObject({ stale: true });
    expect(reads).toBe(3);
  });

  it("answers held days when the marker read is never started, its answer no longer waiting", async () => {
    let now = NOW;
    const reader = recordingReader();
    const sources = new ObservationSources(NO_DATABASE, {
      readMarker: async () => "loaded never pending a",
      now: () => now,
      elapsed: () => now,
      readDays: reader.read,
    });
    await sources.rows(NETWORK, DAY, ask());
    now += SETTLED_MARKER_TTL_MS;
    expect(await sources.rows(NETWORK, DAY, ask({ remainingMs: () => 0 }))).toMatchObject({
      stale: false,
      rows: [{ stops: 10 }],
    });
    expect(reader.statements).toHaveLength(1);
  });
});

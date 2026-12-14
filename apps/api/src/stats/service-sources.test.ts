import { describe, expect, it } from "vitest";
import { keptBriefly, SourcesLateError } from "./cache.ts";
import { StatsService } from "./service.ts";
import { GoldenReader, STATION_A } from "./test-data.ts";

const NOW = Date.parse("2026-11-07T14:30:00Z");
const range = { from: "2026-11-06", to: "2026-11-07" };
const withCategory = { ...range, categories: ["hsr" as const] };

describe("the sources block of every statistic", () => {
  it.each([
    ["network", (stats: StatsService) => stats.network(withCategory), { kind: "network" }],
    [
      "land",
      (stats: StatsService) => stats.land("DE-BY", withCategory),
      { kind: "land", landCode: "DE-BY" },
    ],
    [
      "station",
      (stats: StatsService) => stats.station(STATION_A, withCategory),
      { kind: "station", stopPlaceId: STATION_A },
    ],
    [
      "train",
      (stats: StatsService) => stats.train("596", "db-fernverkehr-ag", withCategory),
      { kind: "train", trainNumber: "596", operatorId: "db-fernverkehr-ag" },
    ],
    [
      "line",
      (stats: StatsService) => stats.line("RE 5", null, withCategory),
      { kind: "line", lineName: "RE 5", operatorId: undefined },
    ],
    [
      "segments",
      (stats: StatsService) => stats.trainSegments("596", null, withCategory),
      { kind: "legs", pairs: [] },
    ],
  ] as const)("%s names the sources of the rows in its scope", async (_kind, read, scope) => {
    const reader = new GoldenReader({});
    const answer = await read(new StatsService(reader, () => NOW));
    expect(reader.sourceCalls).toEqual([{ scope, range: withCategory }]);
    expect(answer?.sources?.map((source) => [source.role, source.id])).toEqual([
      ["timetable", "delfi-gtfs"],
      ["observations", "delfi-gtfs-rt"],
    ]);
  });

  it("asks the segment profile's sources over the legs it shows", async () => {
    const reader = new GoldenReader({});
    const leg = (from: string, to: string) => ({
      from_stop_place_id: from,
      to_stop_place_id: to,
      from_name: null,
      to_name: null,
      route_index: 0,
      train: {
        n_runs: 1,
        n_legs: 1,
        sum_gain_s: 0,
        gain_hist: null,
        n_speed: 0,
        sum_distance_m: null,
        sum_run_act_s: null,
        speed_hist: null,
      },
      all: null,
    });
    reader.segments = {
      runs: 1,
      patternRuns: 1,
      pairs: 2,
      groups: [],
      rows: [leg("a", "b"), leg("b", "c")],
    };
    await new StatsService(reader, () => NOW).trainSegments("596", null, range);
    expect(reader.sourceCalls[0]?.scope).toEqual({
      kind: "legs",
      pairs: [
        ["a", "b"],
        ["b", "c"],
      ],
    });
  });

  it("answers without the block from a reader that cannot tell its sources", async () => {
    const reader = new GoldenReader({});
    Object.defineProperty(reader, "sources", { value: undefined });
    const answer = await new StatsService(reader, () => NOW).network(range);
    expect(answer).not.toHaveProperty("sources");
  });

  it("answers with its figures and without the block when the sources cannot be read, and notes it", async () => {
    const reader = new GoldenReader({});
    Object.defineProperty(reader, "sources", {
      value: async () => {
        throw new Error("source table away");
      },
    });
    const lines: string[] = [];
    const answer = await new StatsService(reader, () => NOW, {
      logger: { error: (line) => void lines.push(line) },
    }).network(range);
    expect(answer).not.toHaveProperty("sources");
    expect(answer.summary).toEqual(
      (await new StatsService(new GoldenReader({}), () => NOW).network(range)).summary,
    );
    expect(lines).toEqual([
      "stats sources of network 2026-11-06 to 2026-11-07 failed: source table away: answered without them",
    ]);
  });

  it("does not hold up the figures for a slow block: it waits only its grace after them", async () => {
    const reader = new GoldenReader({});
    Object.defineProperty(reader, "sources", { value: () => new Promise<never>(() => undefined) });
    const lines: string[] = [];
    const service = new StatsService(reader, () => NOW, {
      logger: { error: (line) => void lines.push(line) },
      sourcesGraceMs: 20,
      sourcesDeadlineMs: 60_000,
    });
    const started = performance.now();
    const answer = await service.land("DE-BY", range);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(answer).not.toHaveProperty("sources");
    expect(lines).toEqual([
      "stats sources of land 2026-11-06 to 2026-11-07 not ready in time: answered without them",
    ]);
  });

  it("gives up on a block at its deadline even while the figures are still being read", async () => {
    const reader = new GoldenReader({});
    const figuresDone = new Promise<void>((resolve) => setTimeout(resolve, 300));
    const rollup = reader.rollup.bind(reader);
    Object.defineProperty(reader, "rollup", {
      value: async (...args: Parameters<typeof rollup>) => {
        await figuresDone;
        return rollup(...args);
      },
    });
    let asked = 0;
    Object.defineProperty(reader, "sources", {
      value: () => {
        asked = performance.now();
        return new Promise<never>(() => undefined);
      },
    });
    const service = new StatsService(reader, () => NOW, {
      sourcesGraceMs: 60_000,
      sourcesDeadlineMs: 50,
    });
    const answer = await service.network(range);
    expect(asked).toBeGreaterThan(0);
    expect(answer).not.toHaveProperty("sources");
    expect(answer.summary.stops).toBeGreaterThanOrEqual(0);
  });

  it("tells the reader how long the answer still waits, and nothing once it has answered", async () => {
    const reader = new GoldenReader({});
    let at = 1_000;
    const service = new StatsService(reader, () => NOW, {
      clock: () => at,
      sourcesDeadlineMs: 2_000,
    });
    await service.train("596", null, range);
    const [ask] = reader.sourceAsks;
    expect(ask?.wait.remainingMs()).toBe(0);
    at = 1_500;
    expect(ask?.wait.remainingMs()).toBe(0);
  });

  it("counts the wait from the answer's start until its deadline while it waits", async () => {
    const reader = new GoldenReader({});
    let at = 1_000;
    const remaining: number[] = [];
    const own = reader.sources.bind(reader);
    Object.defineProperty(reader, "sources", {
      value: async (...args: Parameters<typeof own>) => {
        remaining.push(args[2].wait.remainingMs());
        at = 1_750;
        remaining.push(args[2].wait.remainingMs());
        return own(...args);
      },
    });
    await new StatsService(reader, () => NOW, {
      clock: () => at,
      sourcesDeadlineMs: 2_000,
    }).station(STATION_A, range);
    expect(remaining).toEqual([2_000, 1_250]);
  });

  it("reads no block for the policy none", async () => {
    const reader = new GoldenReader({});
    const answer = await new StatsService(reader, () => NOW).train("596", null, range, {
      policy: "none",
    });
    expect(reader.sourceCalls).toEqual([]);
    expect(answer).not.toHaveProperty("sources");
    expect(answer.groups).toEqual(
      (await new StatsService(new GoldenReader({}), () => NOW).train("596", null, range)).groups,
    );
  });

  it("waits the whole deadline for the policy deadline, however soon the figures are ready", async () => {
    const reader = new GoldenReader({});
    const own = reader.sources.bind(reader);
    Object.defineProperty(reader, "sources", {
      value: async (...args: Parameters<typeof own>) => {
        await new Promise((resolve) => setTimeout(resolve, 120));
        return own(...args);
      },
    });
    const service = new StatsService(reader, () => NOW, {
      sourcesGraceMs: 10,
      sourcesDeadlineMs: 5_000,
    });
    expect(await service.land("DE-BY", range)).not.toHaveProperty("sources");
    expect((await service.land("DE-BY", range, { policy: "deadline" })).sources).toHaveLength(2);
  });

  it("marks a block built from days known to have changed, so its answer is kept briefly", async () => {
    const reader = new GoldenReader({});
    const fresh = await new StatsService(reader, () => NOW).station(STATION_A, range);
    reader.staleSources = true;
    const stale = await new StatsService(reader, () => NOW).station(STATION_A, range);
    expect(stale?.sources).toEqual(fresh?.sources);
    expect([keptBriefly(fresh ?? {}), keptBriefly(stale ?? {})]).toEqual([false, true]);
    expect(keptBriefly({ kind: "station" })).toBe(true);
  });

  it("fails an answer of the policy deadline whose block was late or failed, and not one whose reader names none", async () => {
    const late = new GoldenReader({});
    Object.defineProperty(late, "sources", { value: () => new Promise<never>(() => undefined) });
    const failing = new GoldenReader({});
    Object.defineProperty(failing, "sources", {
      value: async () => {
        throw new Error("statement timeout");
      },
    });
    const none = new GoldenReader({});
    Object.defineProperty(none, "sources", { value: undefined });
    const options = { sourcesDeadlineMs: 30 };
    await expect(
      new StatsService(late, () => NOW, options).land("DE-BY", range, { policy: "deadline" }),
    ).rejects.toBeInstanceOf(SourcesLateError);
    await expect(
      new StatsService(failing, () => NOW, options).network(range, { policy: "deadline" }),
    ).rejects.toBeInstanceOf(SourcesLateError);
    expect(
      await new StatsService(none, () => NOW, options).network(range, { policy: "deadline" }),
    ).not.toHaveProperty("sources");
  });

  it("reads the block of several train numbers in one read", async () => {
    const reader = new GoldenReader({});
    const outcome = await new StatsService(reader, () => NOW).trainsSources(
      ["597", "1234"],
      range,
      Promise.resolve(),
    );
    expect(reader.sourceCalls).toEqual([
      { scope: { kind: "trains", trainNumbers: ["597", "1234"] }, range },
    ]);
    expect(outcome.sources?.map((source) => source.id)).toEqual(["delfi-gtfs", "delfi-gtfs-rt"]);
  });
});

import { describe, expect, it } from "vitest";
import { hazardSources } from "../hazards/sources.ts";
import type { SourceDefinition } from "../sources.ts";
import { REVIEW_SCENARIOS, simulateLanes } from "../testing/lane-simulation.ts";

const MINUTE = 60_000;

/**
 * The 95th percentile of each train feed's fetch time on 2026-11-12, 816 fetches a feed, from the
 * recordings' sidecars (`durationMs`); a feed not listed (or not recorded that day) takes the largest.
 */
const FEED_P95_MS: Readonly<Record<string, number>> = {
  "delfi-mobilithek-rt": 2_384,
  "delfi-gtfs-rt": 1_586,
  "gtfsde-rt": 674,
  "vbb-gtfs-rt": 851,
  "vbn-gtfs-rt": 491,
  "ovapi-train-updates": 896,
  "cz-czptt-gtfs-rt": 253,
  "pl-trains-gtfs-rt": 451,
  "pl-pkpic-gtfs-rt": 379,
  "be-sncb-gtfs-rt": 1_857,
  "fr-sncf-gtfs-rt": 207,
  "ch-otd-gtfs-rt": 205,
  "delfi-gtfs-sa": 134,
};
const LARGEST_P95 = Math.max(...Object.values(FEED_P95_MS));
const measuredFeeds = (source: SourceDefinition) => FEED_P95_MS[source.id] ?? LARGEST_P95;
const pessimisticFeeds = () => LARGEST_P95;

const ON_OTHER_HOSTS = [
  "nina-mowas-map",
  "nina-police-map",
  "lhp-flood-gauges",
  "lhp-flood-alerts",
  "pegelonline-water-levels",
];
const worst = (waits: ReadonlyMap<string, number>, ids: readonly string[]) =>
  Math.max(0, ...ids.map((id) => waits.get(id) ?? Number.POSITIVE_INFINITY));
const polledIds = hazardSources()
  .filter((source) => !source.sweep && source.periodMs <= 30 * MINUTE)
  .map((source) => source.id);
const scenario = (name: string) => {
  const found = REVIEW_SCENARIOS[name];
  if (!found) throw new Error(`no scenario ${name}`);
  return found;
};

describe("the hazard lane keeps the train feeds' in-flight slots free", () => {
  it("holds GTFS-RT and IRIS slot waits under a second while DWD and NINA answer after 25 s", async () => {
    const outcome = await simulateLanes({
      scenario: { dwdMs: () => 25_000, ninaDetailsBusy: true },
      feedMs: measuredFeeds,
      runMs: 45 * MINUTE,
    });
    expect(outcome.maxHazardSlots).toBe(1);
    expect(outcome.feedSlotWaitMs).toBeLessThan(1_000);
    expect(outcome.irisSlotWaitMs).toBeLessThan(1_000);
  }, 120_000);

  it("holds them under a second while DWD hangs until each request's timeout", async () => {
    const outcome = await simulateLanes({
      scenario: { dwdMs: (source) => source.totalTimeoutMs, ninaDetailsBusy: true },
      feedMs: measuredFeeds,
      runMs: 45 * MINUTE,
    });
    expect(outcome.maxHazardSlots).toBe(1);
    expect(outcome.feedSlotWaitMs).toBeLessThan(1_000);
    expect(outcome.irisSlotWaitMs).toBeLessThan(1_000);
  }, 120_000);

  it("would let the hazard sources take every slot without the lane", async () => {
    const unlaned = hazardSources().map(({ lane: _, ...source }) => source);
    const outcome = await simulateLanes({
      scenario: { dwdMs: (source) => 2 * MINUTE + source.totalTimeoutMs, ninaDetailsBusy: true },
      feedMs: measuredFeeds,
      hazards: unlaned,
      runMs: 45 * MINUTE,
    });
    expect(outcome.maxHazardSlots).toBe(3);
    expect(outcome.feedSlotWaitMs).toBeGreaterThan(30_000);
  }, 120_000);
});

describe("five scenarios: the lane does not starve the hazard feeds", () => {
  it("serves every polled hazard fetch within seconds when DWD is healthy, with or without a NINA detail backlog", async () => {
    for (const name of ["healthy", "healthy, NINA detail backlog"]) {
      const outcome = await simulateLanes({ scenario: scenario(name), feedMs: pessimisticFeeds });
      expect(worst(outcome.hazardWaitMs, polledIds), name).toBeLessThan(5_000);
      expect(outcome.feedSlotWaitMs, name).toBeLessThan(1_000);
      expect(outcome.maxHazardSlots, name).toBe(1);
    }
  }, 120_000);

  it("keeps fetches of other hosts under 60 s while DWD answers after 25 s or hangs", async () => {
    for (const name of ["DWD 25 s", "DWD hangs"]) {
      const outcome = await simulateLanes({ scenario: scenario(name), feedMs: pessimisticFeeds });
      expect(worst(outcome.hazardWaitMs, ON_OTHER_HOSTS), name).toBeLessThanOrEqual(60_000);
      expect(outcome.feedSlotWaitMs, name).toBeLessThan(1_000);
      expect(outcome.irisSlotWaitMs, name).toBeLessThan(2_000);
      expect(outcome.maxHazardSlots, name).toBe(1);
    }
  }, 120_000);

  it("fetches the NINA maps and the flood feeds on their cadence while DWD is paused for 15 minutes", async () => {
    const outcome = await simulateLanes({
      scenario: scenario("DWD 503, Retry-After 900"),
      feedMs: pessimisticFeeds,
    });
    expect(worst(outcome.hazardWaitMs, ON_OTHER_HOSTS)).toBeLessThan(5_000);
    expect(outcome.hazardRequests.get("nina-mowas-map")).toBe(12);
    expect(outcome.hazardRequests.get("lhp-flood-alerts")).toBe(6);
    expect(outcome.hazardRequests.get("lhp-flood-gauges")).toBe(6);
    expect(outcome.hazardWaitMs.get("dwd-cap-warnings-de")).toBeGreaterThan(10 * MINUTE);
  }, 120_000);

  it("gives every polled hazard request a deadline of 45 s, so a hanging host frees the lane fast", () => {
    for (const source of hazardSources().filter((candidate) => !candidate.sweep)) {
      expect(source.totalTimeoutMs, source.id).toBe(45_000);
    }
    for (const source of hazardSources().filter((candidate) => candidate.sweep)) {
      expect(source.totalTimeoutMs, source.id).toBeLessThanOrEqual(30_000);
    }
  });
});

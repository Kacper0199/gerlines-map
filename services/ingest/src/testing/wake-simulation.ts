import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { irisTimeToIso } from "../db-apis/berlin-time.ts";
import { CatchUpPacer, owedPlanHours } from "../db-apis/plan-catch-up.ts";
import { hazardSources } from "../hazards/sources.ts";
import { silentLogger } from "../log.ts";
import { IndexSink } from "../recorder/index-sink.ts";
import { ProviderGate } from "../recorder/provider-gate.ts";
import { Semaphore } from "../recorder/semaphore.ts";
import { type RunnerContext, SourceRunner } from "../recorder/source-runner.ts";
import {
  dbApiSources,
  PROVIDER_LIMITS,
  recorderSources,
  type SourceDefinition,
} from "../sources.ts";
import type { FetchRecord } from "../storage/sidecar.ts";
import { SleepingClock } from "./sleeping-clock.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const AHEAD = 3 * HOUR;
/** DB drops a plan hour in the first minutes of the hour that begins 14 hours after it (probed on 2026-11-13). */
const PLAN_SERVED_MS = 14 * HOUR;
const PLAN_PATH = /\/plan\/\d{7}\/(\d{6})\/(\d{2})$/;

/**
 * Answer times in ms: the 95th percentile of each source's `durationMs` over 72 hours of recording in November 2026;
 * IRIS sources by kind.
 */
export const MEASURED_P95_MS: Readonly<Record<string, number>> = {
  "delfi-mobilithek-rt": 3_890,
  "delfi-gtfs-rt": 20_816,
  "delfi-gtfs-rt-deincr": 31_702,
  "delfi-gtfs-sa": 1_590,
  "delfi-gtfs": 295,
  "gtfsde-rt": 827,
  "gtfsde-static-rv": 77,
  "gtfsde-static-fv": 71,
  "vbb-gtfs-rt": 1_012,
  "vbn-gtfs-rt": 569,
  "ovapi-train-updates": 496,
  "cz-czptt-gtfs-rt": 260,
  "pl-trains-gtfs-rt": 554,
  "pl-pkpic-gtfs-rt": 358,
  "be-sncb-gtfs-rt": 1_209,
  "be-sncb-gtfs-sa": 1_568,
  "fr-sncf-gtfs-rt": 217,
  "ch-otd-gtfs-rt": 233,
  "dwd-cap-warnings-de": 785,
  "dwd-cap-warnings-en": 781,
  "nina-mowas-map": 83,
  "nina-police-map": 70,
  "lhp-flood-gauges": 140,
  "lhp-flood-alerts": 84,
  "pegelonline-water-levels": 1_361,
  "dwd-heat-index": 60,
  "dwd-cap-diff-listing": 620,
  "db-stada-stations": 12_581,
  "db-fasta-facilities": 266,
  "db-iris-fchg": 53,
  "db-iris-plan": 39,
};

const SWEEP_ANSWER_MS = 300;
const INVENTED_KEY = "0123456789abcdef0123456789abcdef";

function answerMs(source: SourceDefinition): number {
  const kind = source.id.replace(/-\d{7}$/, "");
  return MEASURED_P95_MS[source.id] ?? MEASURED_P95_MS[kind] ?? 300;
}

export interface WakeScenario {
  /** When the host goes to sleep (wall clock); it sleeps for `sleepMs`. */
  readonly sleepFrom: number;
  readonly sleepMs: number;
  /** How long the recorder runs before the sleep, and after the wake. */
  readonly beforeMs: number;
  readonly afterMs: number;
  /** The waits of the code before they followed the wall clock: one timer each, standing still during the sleep. */
  readonly singleTimer?: boolean;
  /** Leave out the hazard sources, to compare a train feed's waits with and without them. */
  readonly withoutHazards?: boolean;
  readonly seed?: number;
  /** Moments inside the sleep when the machine ran for a few seconds (`darkWakesFrom`). */
  readonly darkWakes?: readonly { readonly at: number; readonly ms: number }[];
}

export type SourceClass =
  | "minute feed"
  | "5-minute feed"
  | "IRIS full changes"
  | "IRIS plan"
  | "polled hazard"
  | "sweep"
  | "hourly or longer";

export interface SimulatedRequest {
  readonly source: string;
  readonly sourceClass: SourceClass;
  readonly provider: string;
  /** From asking the gate to the request starting. */
  readonly waitedMs: number;
  /** When the request asked the gate: for a regular poll, when its runner's wait ended. */
  readonly askedAt: number;
  /** For a regular poll, the instant its runner's wait aimed at (`nextDue`); null otherwise. */
  readonly due: number | null;
  readonly startedAt: number;
  readonly catchUp: boolean;
  /** For a plan: the plan hour asked (epoch ms) and whether DB still served it. */
  readonly planHour: number | null;
  readonly served: boolean;
  /** When its answer ended (or its deadline, the same wall-clock wait), null while it is in flight. */
  endedAt: number | null;
}

/**
 * The short wakes of a sleeping macOS host, as measured once: sixteen, 2 to 11 s each, about every 17 minutes, as
 * seconds after the sleep began and how long the host ran. During each the Docker VM runs and its timers move.
 */
export const DARK_WAKE_PATTERN: readonly { readonly afterS: number; readonly runS: number }[] = [
  [593, 11],
  [1_637, 2],
  [2_673, 2],
  [3_593, 8],
  [4_646, 2],
  [5_677, 2],
  [6_628, 2],
  [7_255, 6],
  [8_308, 2],
  [9_300, 2],
  [10_260, 2],
  [10_915, 6],
  [11_949, 2],
  [13_000, 2],
  [14_028, 2],
  [14_575, 6],
].map(([afterS, runS]) => ({ afterS: afterS ?? 0, runS: runS ?? 0 }));

/** The length of the sleep the pattern covers. */
export const PATTERN_SLEEP_MS = 15_547_000;

/** The dark wakes of `DARK_WAKE_PATTERN` for a sleep that begins at `sleepFrom`. */
export function darkWakesFrom(sleepFrom: number): { readonly at: number; readonly ms: number }[] {
  return DARK_WAKE_PATTERN.map(({ afterS, runS }) => ({
    at: sleepFrom + afterS * 1_000,
    ms: runS * 1_000,
  }));
}

export interface WakeOutcome {
  readonly wake: number;
  readonly requests: readonly SimulatedRequest[];
  /** The most in-flight slots the hazard lane held at once. */
  readonly maxHazardSlots: number;
  /** Plan hours owed at the wake, and of those, the ones never stored by the end. */
  readonly planOwedAtWake: number;
  readonly planLost: number;
  readonly sources: readonly SourceDefinition[];
}

export function sourceClass(source: SourceDefinition): SourceClass {
  if (source.sweep) return "sweep";
  if (source.id.startsWith("db-iris-fchg-")) return "IRIS full changes";
  if (source.id.startsWith("db-iris-plan-")) return "IRIS plan";
  if (source.lane === "hazards") return "polled hazard";
  if (source.periodMs <= MINUTE) return "minute feed";
  if (source.periodMs <= 5 * MINUTE) return "5-minute feed";
  return "hourly or longer";
}

/** Every source of the running recorder: the 236 of `recorderSources`, `hazardSources` and `dbApiSources`. */
export function fullSourceList(): SourceDefinition[] {
  return [
    ...recorderSources({ otdChApiKey: INVENTED_KEY, sncbApiKey: INVENTED_KEY }),
    ...hazardSources(),
    ...dbApiSources({ dbCredentials: { clientId: INVENTED_KEY, apiKey: INVENTED_KEY } }),
  ];
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function planHourOf(url: string): number | null {
  const match = PLAN_PATH.exec(url);
  const iso = match ? irisTimeToIso(`${match[1]}${match[2]}00`) : null;
  return iso ? Date.parse(iso) : null;
}

function record(source: string, url: string, at: number, served: boolean, provenance?: string) {
  const iso = new Date(at).toISOString();
  const fetched: FetchRecord = {
    v: 1,
    type: "fetch",
    source,
    run: "0199f000-0000-7000-8000-000000000000",
    writer: "live",
    url,
    method: "GET",
    startedAt: iso,
    observedAt: iso,
    durationMs: 39,
    outcome: served ? "stored" : "http-error",
    status: served ? 200 : 404,
    headers: {},
    ...(provenance ? { provenance } : {}),
  };
  return fetched;
}

interface Shared {
  readonly clock: SleepingClock;
  readonly records: Map<string, FetchRecord[]>;
  readonly requests: SimulatedRequest[];
  readonly started: AsyncLocalStorage<{ asked: number; startedAt: number | null }>;
}

/**
 * `SourceRunner` with its loop, schedule, back-off and plan catch-up as in production; only the request itself is
 * simulated: it takes the source's measured answer time on the virtual clock, and a plan hour DB no longer serves
 * answers 404. A plan source's records stay in memory, where its catch-up reads what it owes.
 */
class SimulatedRunner extends SourceRunner {
  private readonly shared: Shared;
  private readonly signal: AbortSignal;
  private due: number | null = null;

  constructor(source: SourceDefinition, context: RunnerContext, shared: Shared) {
    super(source, context, "0199f000-0000-7000-8000-000000000000");
    this.shared = shared;
    this.signal = context.signal;
  }

  override firstDue(now: number): number {
    this.due = super.firstDue(now);
    return this.due;
  }

  override nextDue(now: number): number {
    this.due = super.nextDue(now);
    return this.due;
  }

  override async attempt(url?: string, provenance?: string): Promise<void> {
    const { clock, records, requests, started } = this.shared;
    const target = url ?? this.source.urlAt?.(clock.now()) ?? this.source.url ?? "";
    const startedAt = clock.now();
    const asking = started.getStore();
    if (asking) asking.startedAt = startedAt;
    const planHour = this.source.urlAt ? planHourOf(target) : null;
    const served = planHour === null || startedAt < planHour + PLAN_SERVED_MS;
    const sent: SimulatedRequest = {
      source: this.source.id,
      sourceClass: sourceClass(this.source),
      provider: this.source.provider,
      waitedMs: asking ? startedAt - asking.asked : 0,
      askedAt: asking?.asked ?? startedAt,
      due: provenance === undefined ? this.due : null,
      startedAt,
      endedAt: null,
      catchUp: provenance !== undefined,
      planHour,
      served,
    };
    requests.push(sent);
    await clock.sleep(answerMs(this.source), this.signal);
    sent.endedAt = clock.now();
    const done = record(this.source.id, target, startedAt, served, provenance);
    (this as unknown as { lastRecord: FetchRecord | null }).lastRecord = done;
    if (this.source.urlAt)
      records.set(this.source.id, [...(records.get(this.source.id) ?? []), done]);
  }
}

/**
 * The recorder through a sleep of the machine on the virtual clock: the real `ProviderGate` with the production
 * limits, lanes and three in-flight slots, the real `SourceRunner` loop for every polled source of the full list
 * (with the plan catch-up and its pacer), every sweep source asking back to back in the hazard lane's sweep class
 * (the pessimistic case of `lane-simulation.ts`). Before the run every plan source holds a stored answer for each
 * hour its polls asked in the 18 hours before.
 */
export async function simulateWake(scenario: WakeScenario): Promise<WakeOutcome> {
  const start = scenario.sleepFrom - scenario.beforeMs;
  const wake = scenario.sleepFrom + scenario.sleepMs;
  const end = wake + scenario.afterMs;
  const clock = new SleepingClock(start, { singleTimer: scenario.singleTimer ?? false });
  const random = seeded(scenario.seed ?? 7);
  const laneOf = new AsyncLocalStorage<string>();
  const started = new AsyncLocalStorage<{ asked: number; startedAt: number | null }>();
  let hazardSlots = 0;
  let maxHazardSlots = 0;
  class Measured extends Semaphore {
    override run<T>(task: () => Promise<T>): Promise<T> {
      const lane = laneOf.getStore();
      return super.run(async () => {
        if (lane !== "hazards") return task();
        hazardSlots += 1;
        maxHazardSlots = Math.max(maxHazardSlots, hazardSlots);
        try {
          return await task();
        } finally {
          hazardSlots -= 1;
        }
      });
    }
  }
  const gate = new ProviderGate({ clock, limits: PROVIDER_LIMITS, inFlight: new Measured(3) });
  const controller = new AbortController();
  const signal = controller.signal;
  const shared: Shared = { clock, records: new Map(), requests: [], started };
  const root = await mkdtemp(join(tmpdir(), "gerlines-wake-simulation-"));
  const sources = fullSourceList().filter(
    (source) => !(scenario.withoutHazards && source.lane === "hazards"),
  );
  const pacer = new CatchUpPacer();
  const planUrl = (source: SourceDefinition) => (hour: number) =>
    source.urlAt?.(hour - AHEAD) ?? "";
  const simulated = sources.map((source) => {
    if (!source.catchUp) return source;
    return {
      ...source,
      catchUp: {
        pacer,
        owed: async (_root: string, id: string, now: number) =>
          owedPlanHours({
            records: shared.records.get(id) ?? [],
            now,
            offsetMs: source.offsetMs,
            planUrl: planUrl(source),
          }),
      },
    };
  });
  for (const source of simulated.filter((candidate) => candidate.urlAt)) {
    const before: FetchRecord[] = [];
    for (let slot = start - 18 * HOUR; slot < start; slot += HOUR) {
      const at = Math.floor(slot / HOUR) * HOUR + source.offsetMs;
      if (at < start) before.push(record(source.id, source.urlAt?.(at) ?? "", at, true));
    }
    shared.records.set(source.id, before);
  }
  const context: RunnerContext = {
    root,
    userAgent: "gerlines/0.1.0 (+simulation@example.org)",
    clock,
    random,
    logger: silentLogger,
    index: new IndexSink(null, silentLogger),
    gate: {
      run: (provider, runSignal, task, lane, laneClass) =>
        laneOf.run(lane ?? "", () =>
          started.run({ asked: clock.now(), startedAt: null }, () =>
            gate.run(provider, runSignal, task, lane, laneClass),
          ),
        ),
      pause: (provider, ms) => gate.pause(provider, ms),
    },
    isPaused: () => false,
    seedDir: null,
    signal,
  };
  const runners = simulated
    .filter((source) => !source.sweep)
    .map((source) => new SimulatedRunner(source, context, shared));
  for (const runner of runners) await runner.init();
  const sweeping = simulated
    .filter((source) => source.sweep)
    .map((source) =>
      laneOf.run(source.lane ?? "", async () => {
        while (!signal.aborted) {
          const asked = clock.now();
          await gate.run(
            source.provider,
            signal,
            async () => {
              const sent: SimulatedRequest = {
                source: source.id,
                sourceClass: "sweep",
                provider: source.provider,
                waitedMs: clock.now() - asked,
                askedAt: asked,
                due: null,
                startedAt: clock.now(),
                endedAt: null,
                catchUp: false,
                planHour: null,
                served: true,
              };
              shared.requests.push(sent);
              await clock.sleep(SWEEP_ANSWER_MS, signal);
              sent.endedAt = clock.now();
            },
            source.lane,
            "sweep",
          );
        }
      }),
    );
  const looping = runners.map((runner) => runner.loop());
  await clock.runUntil(scenario.sleepFrom);
  for (const dark of scenario.darkWakes ?? []) {
    clock.suspend(dark.at - clock.now());
    await clock.runUntil(dark.at + dark.ms);
  }
  clock.suspend(wake - clock.now());
  const owedAt = (now: number) =>
    simulated
      .filter((source) => source.catchUp)
      .flatMap((source) =>
        owedPlanHours({
          records: shared.records.get(source.id) ?? [],
          now,
          offsetMs: source.offsetMs,
          planUrl: planUrl(source),
        }).map((owed) => `${source.id} ${owed.hour}`),
      );
  const owedAtWake = owedAt(wake);
  await clock.runUntil(end);
  const storedLater = new Set(
    shared.requests
      .filter((request) => request.planHour !== null && request.served && request.startedAt >= wake)
      .map((request) => `${request.source} ${request.planHour}`),
  );
  controller.abort();
  await clock.runUntil(end + MINUTE);
  await Promise.all([...looping, ...sweeping]);
  await rm(root, { recursive: true, force: true });
  return {
    wake,
    requests: shared.requests,
    maxHazardSlots,
    planOwedAtWake: owedAtWake.length,
    planLost: owedAtWake.filter((key) => !storedLater.has(key)).length,
    sources: simulated,
  };
}

import { AsyncLocalStorage } from "node:async_hooks";
import { hazardSources } from "../hazards/sources.ts";
import { slotAfter } from "../policy/schedule.ts";
import { ProviderGate } from "../recorder/provider-gate.ts";
import { Semaphore } from "../recorder/semaphore.ts";
import {
  dbApiSources,
  PROVIDER_LIMITS,
  recorderSources,
  type SourceDefinition,
} from "../sources.ts";
import { VirtualClock } from "./virtual-clock.ts";

const START = Date.parse("2026-11-13T00:00:00Z");
const MINUTE = 60_000;

export interface LaneScenario {
  /** How long a DWD request takes to answer (or to time out). */
  readonly dwdMs: (source: SourceDefinition) => number;
  /** Whether the NINA detail sources ask back to back (a backlog), or stay idle. */
  readonly ninaDetailsBusy: boolean;
  /** A 429 or 503 from DWD: the pause (`ProviderGate.pause`) starts at `atMs` into the run, for `forMs`. */
  readonly dwdPause?: { readonly atMs: number; readonly forMs: number };
}

export interface LaneOutcome {
  /** The longest wait of a GTFS-RT request for an in-flight slot, and of an IRIS request. */
  readonly feedSlotWaitMs: number;
  readonly irisSlotWaitMs: number;
  /** Per polled hazard source: the longest wait from asking the gate to its request starting. */
  readonly hazardWaitMs: ReadonlyMap<string, number>;
  /** Per polled hazard source: requests that started. */
  readonly hazardRequests: ReadonlyMap<string, number>;
  readonly maxHazardSlots: number;
}

export interface LaneSimulationOptions {
  readonly scenario: LaneScenario;
  readonly runMs?: number;
  /** Answer time of each GTFS-RT feed; IRIS answers in 53 ms, other hazard hosts in 300 ms. */
  readonly feedMs: (source: SourceDefinition) => number;
  readonly hazards?: readonly SourceDefinition[];
}

type Kind = "feed" | "iris" | "hazard";

const onDwd = (source: SourceDefinition) => source.provider.startsWith("opendata.dwd.de");
const onNina = (source: SourceDefinition) => source.provider.startsWith("warnung.bund.de");

/**
 * The recorder's gate on a virtual clock: the real `ProviderGate`, its buckets and lanes, three in-flight
 * slots; every GTFS-RT feed and IRIS source at its cadence, every polled hazard source at its cadence, every
 * sweep source asking back to back (the NINA details only in a backlog). Measured: each train request's wait
 * for an in-flight slot, and each polled hazard request's wait from asking the gate to starting, which
 * includes its own provider's pause and token.
 */
export async function simulateLanes(options: LaneSimulationOptions): Promise<LaneOutcome> {
  const { scenario } = options;
  const runMs = options.runMs ?? 60 * MINUTE;
  const clock = new VirtualClock(START);
  const caller = new AsyncLocalStorage<Kind>();
  const slotWait: Record<Kind, number> = { feed: 0, iris: 0, hazard: 0 };
  let hazardSlots = 0;
  let maxHazardSlots = 0;
  class Measured extends Semaphore {
    override async run<T>(task: () => Promise<T>): Promise<T> {
      const kind = caller.getStore();
      const asked = clock.now();
      return super.run(async () => {
        if (!kind) return task();
        slotWait[kind] = Math.max(slotWait[kind], clock.now() - asked);
        if (kind !== "hazard") return task();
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
  const stop = new AbortController();
  const signal = stop.signal;
  void clock.sleep(runMs).then(() => stop.abort());
  const pause = scenario.dwdPause;
  if (pause) void clock.sleep(pause.atMs).then(() => gate.pause("opendata.dwd.de", pause.forMs));
  const hazardWaitMs = new Map<string, number>();
  const hazardRequests = new Map<string, number>();
  const answerMs = (source: SourceDefinition) => (onDwd(source) ? scenario.dwdMs(source) : 300);
  const polled = (source: SourceDefinition, kind: Kind, ms: number) =>
    caller.run(kind, async () => {
      const offset = source.offsetMs % source.periodMs;
      let due = slotAfter(START, source.periodMs, offset);
      while (!signal.aborted) {
        await clock.sleep(due - clock.now(), signal);
        if (signal.aborted) break;
        const asked = clock.now();
        await gate.run(
          source.provider,
          signal,
          async () => {
            if (kind === "hazard") {
              const waited = clock.now() - asked;
              hazardWaitMs.set(source.id, Math.max(hazardWaitMs.get(source.id) ?? 0, waited));
              hazardRequests.set(source.id, (hazardRequests.get(source.id) ?? 0) + 1);
            }
            await clock.sleep(ms, signal);
          },
          source.lane,
        );
        due = slotAfter(clock.now(), source.periodMs, offset);
      }
    });
  const sweeping = (source: SourceDefinition) =>
    caller.run("hazard", async () => {
      if (onNina(source) && !scenario.ninaDetailsBusy) return;
      while (!signal.aborted) {
        const ms = answerMs(source);
        await gate.run(
          source.provider,
          signal,
          () => clock.sleep(ms, signal),
          source.lane,
          "sweep",
        );
      }
    });
  const feeds = recorderSources({ otdChApiKey: "k", sncbApiKey: "k" }).filter(
    (source) => source.kind === "gtfs-rt",
  );
  const iris = dbApiSources({ dbCredentials: { clientId: "id", apiKey: "key" } }).filter(
    (source) => source.provider === "db-timetables",
  );
  const running = [
    ...feeds.map((source) => polled(source, "feed", options.feedMs(source))),
    ...iris.map((source) => polled(source, "iris", 53)),
    ...(options.hazards ?? hazardSources()).map((source) =>
      source.sweep ? sweeping(source) : polled(source, "hazard", answerMs(source)),
    ),
  ];
  await clock.runUntil(START + runMs + 5 * MINUTE);
  await Promise.all(running);
  return {
    feedSlotWaitMs: slotWait.feed,
    irisSlotWaitMs: slotWait.iris,
    hazardWaitMs,
    hazardRequests,
    maxHazardSlots,
  };
}

/** Five scenarios of WP-12.1c. */
export const REVIEW_SCENARIOS: Readonly<Record<string, LaneScenario>> = {
  healthy: { dwdMs: () => 150, ninaDetailsBusy: false },
  "healthy, NINA detail backlog": { dwdMs: () => 150, ninaDetailsBusy: true },
  "DWD 25 s": { dwdMs: () => 25_000, ninaDetailsBusy: false },
  "DWD hangs": { dwdMs: (source) => source.totalTimeoutMs, ninaDetailsBusy: false },
  "DWD 503, Retry-After 900": {
    dwdMs: () => 150,
    ninaDetailsBusy: false,
    dwdPause: { atMs: 10 * MINUTE, forMs: 15 * MINUTE },
  },
};

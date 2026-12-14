import { type DataStatus, type SignalTableStatus, STATUS_CACHE_S } from "@gerlines/schema/status";
import { monotonicNow } from "../monotonic.ts";
import { throttledLog } from "../throttled-log.ts";
import { iso } from "./serialise.ts";
import { FASTA_SOURCE, filledFrom, IRIS_PAYLOADS, WARNING_PAYLOAD_SOURCES } from "./service.ts";
import { displayOf } from "./sources.ts";
import type { SignalStore } from "./store.ts";

interface StatusReader {
  status(): Promise<{ readonly status: DataStatus; readonly maxAgeS: number }>;
}

/** Per signal table: when its newest row became known and whether it is filled live, by replays or from files. */
export async function signalTables(store: SignalStore, now: number): Promise<SignalTableStatus[]> {
  const at = new Date(now);
  const [warnings, warningPayloads, notices, facilities, weather] = await Promise.all([
    store.warningSpan(at),
    store.payloadSpan(WARNING_PAYLOAD_SOURCES, at),
    store.payloadSpan([IRIS_PAYLOADS], at),
    store.payloadSpan([FASTA_SOURCE], at),
    store.weatherSpan(at),
  ]);
  const newestWarning = warnings
    .filter((span) => displayOf(span.source_id) !== "model_only")
    .map((span) => iso(span.last_at))
    .filter((value): value is string => value !== null)
    .sort()
    .at(-1);
  return [
    {
      table: "warning_version",
      newestKnownAt: newestWarning ?? null,
      ...filledFrom(warningPayloads, now),
    },
    { table: "train_notice", newestKnownAt: iso(notices.last_at), ...filledFrom(notices, now) },
    {
      table: "facility_state",
      newestKnownAt: iso(facilities.last_at),
      ...filledFrom(facilities, now),
    },
    {
      table: "weather_obs_hour",
      newestKnownAt: iso(weather.known_at),
      filledBy: "files",
      live: false,
    },
  ];
}

/**
 * The data status with the signal tables added (`signals`), read at most once per 30 s like the status itself; a
 * failing signal read gives `signals: null` and never fails the status.
 */
export function withSignalFreshness(
  status: StatusReader | undefined,
  store: SignalStore | undefined,
  logger: { error(line: string): void },
  now: () => number = Date.now,
  elapsed: () => number = monotonicNow,
): StatusReader | undefined {
  if (!status || !store) return status;
  const log = throttledLog((line) => logger.error(line), elapsed);
  let held: { at: number; value: Promise<SignalTableStatus[] | null> } | null = null;
  const tables = () => {
    const at = elapsed();
    if (!held || at - held.at >= STATUS_CACHE_S * 1000) {
      held = {
        at,
        value: signalTables(store, now()).catch((error: unknown) => {
          log(
            `status: signal tables unreadable (${error instanceof Error ? error.name : "Error"})`,
          );
          return null;
        }),
      };
    }
    return held.value;
  };
  return {
    async status() {
      const [answer, signals] = await Promise.all([status.status(), tables()]);
      return { status: { ...answer.status, signals }, maxAgeS: answer.maxAgeS };
    },
  };
}

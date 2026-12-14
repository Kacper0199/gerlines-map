import { useEffect, useState } from "react";
import { apiFetch } from "../../api-fetch.ts";
import { berlinDay } from "../../stats/periods.ts";
import { fetchStats } from "../../stats/stats-client.ts";
import { lastDays, type PunctualityDay, punctualityDay } from "./signals-model.ts";

export interface PunctualityWeek {
  readonly phase: "loading" | "ready" | "error";
  readonly days: readonly PunctualityDay[];
}

const browserFetch = (input: string, init?: RequestInit) => apiFetch(input, init);

/** The day as a list: empty when it was recorded only in part, null when it could not be read. */
async function readDay(
  station: { readonly id: string; readonly name: string },
  day: string,
  signal: AbortSignal,
): Promise<readonly PunctualityDay[] | null> {
  const answer = await fetchStats({ kind: "station", ...station }, { from: day, to: day }, false, {
    fetch: browserFetch,
    signal,
  });
  if (answer.kind !== "ok" || answer.data.kind !== "station") return null;
  const held = punctualityDay(answer.data);
  return held === null ? [] : [held];
}

/** The seven finished service days before the shown one, read one after the other so other panels are not held up. */
export function usePunctuality(id: string, name: string, at: number | null): PunctualityWeek {
  const [week, setWeek] = useState<PunctualityWeek>({ phase: "loading", days: [] });
  const today = at === null ? null : berlinDay(at);
  useEffect(() => {
    if (today === null) return;
    const abort = new AbortController();
    const read = async () => {
      const days: PunctualityDay[] = [];
      let failed = 0;
      for (const day of lastDays(today)) {
        const held = await readDay({ id, name }, day, abort.signal);
        if (held === null) failed += 1;
        else days.push(...held);
      }
      const phase = days.length === 0 && failed > 0 ? "error" : "ready";
      if (!abort.signal.aborted) setWeek({ phase, days });
    };
    setWeek({ phase: "loading", days: [] });
    void read().catch(() => undefined);
    return () => abort.abort();
  }, [id, name, today]);
  return week;
}

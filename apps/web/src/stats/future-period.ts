import { useEffect } from "react";
import { create } from "zustand";
import { berlinDay, type PeriodChoice, startsAfter } from "./periods.ts";
import { useStatsStore } from "./store.ts";

const useAddressedPeriod = create<{ readonly period: PeriodChoice | null }>(() => ({
  period: null,
}));

/** Notes the period a link or Back put into the panel; a period picked in the panel is never judged by the rule below. */
export function markAddressedPeriod(period: PeriodChoice): void {
  useAddressedPeriod.setState({ period });
}

/**
 * A period from the address that begins after the day the map shows falls back to today, in the panel and the
 * address. A period picked in the panel stays, also when a playback then shows an earlier day.
 */
export function useNoFuturePeriod(shownMs: number | null): void {
  const period = useStatsStore((state) => state.period);
  const addressed = useAddressedPeriod((state) => state.period);
  const future =
    shownMs !== null && period === addressed && startsAfter(period, berlinDay(shownMs));
  useEffect(() => {
    if (future) useStatsStore.getState().setPeriod({ kind: "today" });
  }, [future]);
}

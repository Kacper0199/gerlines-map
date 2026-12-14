import type { Journey, TransitLeg } from "@gerlines/schema/journeys";
import { useEffect, useState } from "react";
import { apiFetch } from "../api-fetch.ts";
import { type FetchLike, fetchTrainDetail } from "../hooks/use-train-detail.ts";
import { useShownTime } from "../layers/shown-time.ts";
import { usePlaybackStore } from "../playback/store.ts";
import { liveRunOf, transitLegs } from "./journey-view.ts";

const STEP_MS = 60_000;
const NONE: readonly number[] = [];
const browserFetch: FetchLike = (input, init) => apiFetch(input, init);

/** Without its run a leg's train is known to be under way only between the leg's own times. */
function underWay(leg: TransitLeg, atMs: number): boolean {
  if (leg.cancelled) return false;
  if (leg.run) return liveRunOf(leg, atMs) !== null;
  return atMs >= Date.parse(leg.departure) && atMs <= Date.parse(leg.arrival);
}

/**
 * The trip instances of a journey's trains that run at `atMs`, as the realtime joined them or else the timetable's run.
 * The API holds no detail of a train that has not started.
 */
export function trainsOf(journey: Journey, atMs: number): string[] {
  const ids = transitLegs(journey)
    .filter((leg) => underWay(leg, atMs))
    .map(({ live, run }) => live?.tripInstanceId ?? run?.tripInstanceId);
  return [...new Set(ids.filter((id): id is string => id !== undefined))];
}

/** The frame keys of the trains on the map now; a train that is not under way has none. */
export async function frameKeysOf(
  ids: readonly string[],
  fetch: FetchLike,
  signal?: AbortSignal,
): Promise<readonly number[]> {
  const answers = await Promise.all(
    ids.map((id) => fetchTrainDetail(id, { fetch, ...(signal ? { signal } : {}) })),
  );
  return answers.flatMap((answer) =>
    answer.kind === "ok" && answer.detail.frameKey !== null ? [answer.detail.frameKey] : [],
  );
}

/**
 * The frame keys of the shown journey's own trains that run at the instant the map shows (none in a playback),
 * asked again whenever the journey is renewed or one of its trains starts or ends.
 */
export function useJourneyTrains(journey: Journey | null): readonly number[] {
  const [held, setHeld] = useState<{ id: string; keys: readonly number[] } | null>(null);
  const at = useShownTime(STEP_MS);
  const playback = usePlaybackStore((store) => store.state !== null);
  const running =
    journey === null || at === null || playback ? "" : trainsOf(journey, at).join(" ");
  useEffect(() => {
    if (journey === null) return;
    const controller = new AbortController();
    frameKeysOf(running === "" ? [] : running.split(" "), browserFetch, controller.signal).then(
      (keys) => {
        if (!controller.signal.aborted) setHeld({ id: journey.id, keys });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [journey, running]);
  return held !== null && held.id === journey?.id ? held.keys : NONE;
}

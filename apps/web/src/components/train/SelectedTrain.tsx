import type { TrainDetail } from "@gerlines/schema";
import { lazy, Suspense, useCallback, useState } from "react";
import { returnToMap } from "../../a11y/focus.ts";
import { useEscape, useEscapeFirst } from "../../hooks/use-escape.ts";
import { seedTripOfKey, useTripOfKey } from "../../hooks/use-frame-trip.ts";
import { liveKeyOf, liveTrainId } from "../../live/train-ids.ts";
import { atOf } from "../../playback/playback-url.ts";
import { usePlaybackStore } from "../../playback/store.ts";
import { useAppStore } from "../../state/store.ts";
import { CardFallback } from "./card/CardFallback.tsx";
import { FrameTrainCard } from "./FrameTrainCard.tsx";

const PlaybackSelection = lazy(() =>
  import("./PlaybackSelection.tsx").then((module) => ({ default: module.PlaybackSelection })),
);

const LiveTrainCard = lazy(() =>
  import("./card/LiveTrainCard.tsx").then((module) => ({ default: module.LiveTrainCard })),
);

/** Follow is the layer above every card and panel, so the first Escape ends it and the focus stays. */
function endFollowOnEscape(event: KeyboardEvent): boolean {
  const store = useAppStore.getState();
  if (!store.following) return false;
  event.preventDefault();
  store.setFollowing(false);
  return true;
}

function closeOnEscape(): void {
  useAppStore.getState().select(null);
  returnToMap();
}

/** The card counts minutes with the engine's clock, in steps of 15 s like the device clock it replaces. */
const ENGINE_CLOCK_STEP_MS = 15_000;

/** A train read from the recorded history is read as of the map's minute. */
const RECORDED_STEP_MS = 60_000;

const TRIP_INSTANCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isTripInstanceId(id: string | null): id is string {
  return id !== null && TRIP_INSTANCE_ID.test(id);
}

/** The shell remounts the card when this changes: a shared link turning into its frame key keeps one detail card. */
export function selectedCardKey(id: string): string {
  return isTripInstanceId(id) || liveKeyOf(id) !== null ? "detail" : id;
}

/**
 * A trip instance the live data does not hold, one that has finished or not yet started, is read from the recorded
 * history as of the map's minute; only when that does not know it either is it not found. `recordedAtMs` is that
 * minute while the selected train is read so, else null; `waiting` while the map has no instant yet to read it at.
 */
function useRecordedFallback(selectedId: string | null) {
  const markTrainMissing = useAppStore((state) => state.markTrainMissing);
  const [recordedId, setRecordedId] = useState<string | null>(null);
  const minute = useAppStore((state) =>
    recordedId === null || state.status.dataTimeMs === undefined
      ? null
      : Math.floor(state.status.dataTimeMs / RECORDED_STEP_MS),
  );
  const onNotFound = useCallback(() => {
    if (!isTripInstanceId(selectedId)) return;
    if (recordedId !== selectedId) setRecordedId(selectedId);
    else markTrainMissing(selectedId);
  }, [selectedId, recordedId, markTrainMissing]);
  const recorded = recordedId !== null && recordedId === selectedId;
  const recordedAtMs = recorded && minute !== null ? minute * RECORDED_STEP_MS : null;
  return { recordedAtMs, waiting: recorded && minute === null, onNotFound };
}

/**
 * The card of a train of our own frames or of a shared link. Both read the train detail by its trip
 * instance: a frame key is looked up first (a loading card meanwhile; when the lookup fails the
 * card shows what the frame knows and says the stops are missing, and tries again), a link names
 * the instance itself and selects the train on the map by the frame key its detail carries. Follow
 * and Route go to the map through the store.
 */
function DetailSelection({ phone }: { phone: boolean }) {
  const selectedId = useAppStore((state) => state.selectedId);
  const following = useAppStore((state) => state.following);
  const select = useAppStore((state) => state.select);
  const carry = useAppStore((state) => state.carry);
  const setFollowing = useAppStore((state) => state.setFollowing);
  const requestRoute = useAppStore((state) => state.requestRoute);
  const engineQuarter = useAppStore((state) =>
    state.status.dataTimeMs === undefined
      ? undefined
      : Math.floor(state.status.dataTimeMs / ENGINE_CLOCK_STEP_MS),
  );
  const drawn = useAppStore((state) => state.selectedDrawn);
  const key = liveKeyOf(selectedId);
  const onMap = key !== null && drawn === true;
  const lookup = useTripOfKey(key);
  const close = useCallback(() => {
    select(null);
    returnToMap();
  }, [select]);
  const setSelectedKeyless = useAppStore((state) => state.setSelectedKeyless);
  const markTrainFound = useAppStore((state) => state.markTrainFound);
  const { recordedAtMs, waiting, onNotFound } = useRecordedFallback(selectedId);
  const onDetail = useCallback(
    (detail: TrainDetail) => {
      if (!isTripInstanceId(selectedId)) return;
      markTrainFound(selectedId);
      if (detail.frameKey === null) return setSelectedKeyless(selectedId);
      seedTripOfKey(detail.frameKey, detail.tripInstanceId);
      carry(liveTrainId(detail.frameKey));
    },
    [selectedId, carry, setSelectedKeyless, markTrainFound],
  );
  const tripInstanceId = isTripInstanceId(selectedId)
    ? selectedId
    : lookup.status === "ready"
      ? lookup.tripInstanceId
      : null;
  if (tripInstanceId === null || waiting) {
    return lookup.status === "missing" ? (
      <FrameTrainCard phone={phone} detailUnavailable />
    ) : (
      <CardFallback phone={phone} onClose={close} />
    );
  }
  return (
    <Suspense fallback={<CardFallback phone={phone} onClose={close} />}>
      <LiveTrainCard
        key={recordedAtMs === null ? tripInstanceId : `${tripInstanceId}@recorded`}
        {...(recordedAtMs === null ? {} : { recordedAtMs })}
        tripInstanceId={tripInstanceId}
        phone={phone}
        onClose={close}
        following={following}
        {...(engineQuarter === undefined
          ? {}
          : { engineNowMs: engineQuarter * ENGINE_CLOCK_STEP_MS })}
        {...(key !== null && drawn === false ? { notDrawn: true } : {})}
        {...(onMap ? { onFollowChange: setFollowing, onRoute: requestRoute } : {})}
        onDetail={onDetail}
        onNotFound={onNotFound}
        {...(onMap ? { unavailable: <FrameTrainCard phone={phone} detailUnavailable /> } : {})}
      />
    </Suspense>
  );
}

type Clock = "live" | "playback" | "pending";

/** A moment in the address with no playback state yet is a playback that is starting: no detail of today meanwhile. */
function clockOf(playing: boolean): Clock {
  if (playing) return "playback";
  return atOf(window.location.search) === null ? "live" : "pending";
}

function CardFor({ phone, selectedId }: { phone: boolean; selectedId: string }) {
  const clock = usePlaybackStore((store) => clockOf(store.state !== null));
  const select = useAppStore((state) => state.select);
  const close = useCallback(() => {
    select(null);
    returnToMap();
  }, [select]);
  if (clock === "live") return <DetailSelection phone={phone} />;
  const fallback = <CardFallback phone={phone} onClose={close} />;
  if (clock === "pending") return fallback;
  return (
    <Suspense fallback={fallback}>
      <PlaybackSelection
        phone={phone}
        frameKey={liveKeyOf(selectedId)}
        tripInstanceId={isTripInstanceId(selectedId) ? selectedId : null}
      />
    </Suspense>
  );
}

export function SelectedTrain({ phone }: { phone: boolean }) {
  const selectedId = useAppStore((state) => state.selectedId);
  useEscapeFirst(endFollowOnEscape);
  useEscape(closeOnEscape);
  if (selectedId !== null && (isTripInstanceId(selectedId) || liveKeyOf(selectedId) !== null)) {
    return <CardFor phone={phone} selectedId={selectedId} />;
  }
  return null;
}

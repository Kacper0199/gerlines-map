import { lazy, type ReactNode, Suspense, useCallback, useEffect } from "react";
import { returnToMap } from "../../a11y/focus.ts";
import {
  usePlaybackKeyOfTrip,
  usePlaybackTripOfKey,
  usePlaybackWindow,
  useRecordedInstant,
} from "../../hooks/use-playback-trip.ts";
import type { PlaybackWindowRef } from "../../live/playback/trip-keys.ts";
import { liveTrainId } from "../../live/train-ids.ts";
import { usePlaybackStore } from "../../playback/store.ts";
import { useAppStore } from "../../state/store.ts";
import { CardFallback } from "./card/CardFallback.tsx";
import { FrameTrainCard } from "./FrameTrainCard.tsx";
import { PickedTrainCard } from "./PickedTrainCard.tsx";
import { pickedTrainOf } from "./picked-trains.ts";

const LiveTrainCard = lazy(() =>
  import("./card/LiveTrainCard.tsx").then((module) => ({ default: module.LiveTrainCard })),
);

const ENGINE_CLOCK_STEP_MS = 15_000;

function useClose(): () => void {
  const select = useAppStore((state) => state.select);
  return useCallback(() => {
    select(null);
    returnToMap();
  }, [select]);
}

/**
 * The full card of a train in a playback: its detail as the recorded history knew it at the instant the map shows,
 * read again as the playback moves. Follow and Route only while the map draws it under `frameKey`.
 */
function RecordedCard({
  phone,
  tripInstanceId,
  frameKey,
  absent = false,
  unavailable,
}: {
  phone: boolean;
  tripInstanceId: string;
  frameKey: number | null;
  /** The hour's keys say the map does not draw this train then. */
  absent?: boolean;
  unavailable: ReactNode;
}) {
  const close = useClose();
  const following = useAppStore((state) => state.following);
  const setFollowing = useAppStore((state) => state.setFollowing);
  const requestRoute = useAppStore((state) => state.requestRoute);
  const drawn = useAppStore((state) => state.selectedDrawn);
  const engineQuarter = useAppStore((state) =>
    state.status.dataTimeMs === undefined
      ? undefined
      : Math.floor(state.status.dataTimeMs / ENGINE_CLOCK_STEP_MS),
  );
  const position = usePlaybackStore((store) => store.state?.position ?? null);
  const recordedAtMs = useRecordedInstant(position);
  const onMap = frameKey !== null && drawn === true;
  return (
    <Suspense fallback={<CardFallback phone={phone} onClose={close} />}>
      <LiveTrainCard
        key={tripInstanceId}
        tripInstanceId={tripInstanceId}
        phone={phone}
        onClose={close}
        following={following}
        recordedAtMs={recordedAtMs}
        {...(engineQuarter === undefined
          ? {}
          : { engineNowMs: engineQuarter * ENGINE_CLOCK_STEP_MS })}
        {...(absent || (frameKey !== null && drawn === false) ? { notDrawn: true } : {})}
        {...(onMap ? { onFollowChange: setFollowing, onRoute: requestRoute } : {})}
        unavailable={unavailable}
      />
    </Suspense>
  );
}

function FrameSelection({
  phone,
  frameKey,
  window,
}: {
  phone: boolean;
  frameKey: number;
  window: PlaybackWindowRef | null;
}) {
  const close = useClose();
  const lookup = usePlaybackTripOfKey(frameKey, window);
  const frameCard = <FrameTrainCard phone={phone} playback />;
  if (window === null || lookup.status === "missing") return frameCard;
  if (lookup.status !== "ready") return <CardFallback phone={phone} onClose={close} />;
  return (
    <RecordedCard
      phone={phone}
      tripInstanceId={lookup.tripInstanceId}
      frameKey={frameKey}
      unavailable={frameCard}
    />
  );
}

function TripSelection({
  phone,
  tripInstanceId,
  window,
}: {
  phone: boolean;
  tripInstanceId: string;
  window: PlaybackWindowRef | null;
}) {
  const close = useClose();
  const carry = useAppStore((state) => state.carry);
  const lookup = usePlaybackKeyOfTrip(tripInstanceId, window);
  const key = lookup.status === "ready" ? lookup.key : null;
  useEffect(() => {
    if (key !== null) carry(liveTrainId(key));
  }, [key, carry]);
  if (window === null || lookup.status === "loading" || lookup.status === "ready") {
    return <CardFallback phone={phone} onClose={close} />;
  }
  return (
    <RecordedCard
      phone={phone}
      tripInstanceId={tripInstanceId}
      frameKey={null}
      absent={lookup.status === "missing"}
      unavailable={<PickedTrainCard phone={phone} picked={pickedTrainOf(tripInstanceId)} />}
    />
  );
}

/**
 * A train selected in a playback. A train of the frames is named by its trip through the keys of the hour's render
 * and gets the full card as recorded then; a train picked from the list of running trains moves to its key in that
 * hour, so the list, the map and the card show one train. In an hour rendered without keys a train of the frames keeps
 * what the frames knew and a train of the list gets its recorded card without Follow; a train the history cannot build
 * keeps the list's row.
 */
export function PlaybackSelection({
  phone,
  frameKey,
  tripInstanceId,
}: {
  phone: boolean;
  frameKey: number | null;
  tripInstanceId: string | null;
}) {
  const window = usePlaybackWindow();
  if (frameKey !== null)
    return <FrameSelection phone={phone} frameKey={frameKey} window={window} />;
  if (tripInstanceId === null) return null;
  return <TripSelection phone={phone} tripInstanceId={tripInstanceId} window={window} />;
}

import { type RefObject, useEffect, useMemo, useState } from "react";
import { PHONE_QUERY } from "../hooks/use-media-query.ts";
import { pollFor } from "../map/poll-for.ts";
import type { TrainMap } from "../map/train-map.ts";
import { viewPadding } from "../map/view-padding.ts";
import { usePanelStore } from "../state/panel-store.ts";
import { useAppStore } from "../state/store.ts";
import { type BandSet, bandsOf } from "./bands.ts";
import { frameBounds, LINE_MAX_ZOOM, lineCamera, lineFrame, type Padding } from "./camera.ts";
import { NO_LINE_DATA, PROFILE_DAYS, useLineData } from "./line-data.ts";
import { fetchLine, fetchLineProfile, fetchLineTrips } from "./lines-client.ts";
import { bandRoomPx, wallPxFor } from "./map/line-layers.ts";
import { guestCameraOf, LineMapController } from "./map/line-map-controller.ts";
import { lineScene } from "./map/line-scene.ts";
import { useLinesStore } from "./store.ts";
import { trackOf } from "./track.ts";
import { dataOf, useAnswer } from "./use-answer.ts";
import { berlinDayOf, useThrottled, useWorldMinute } from "./use-world.ts";
import { worldClock } from "./world-clock.ts";

const MAP_WAIT_MS = 60_000;
/** Room at both sides for the names of the line's two ends, which stand centred under their stops. */
const NAME_ROOM_PX = 44;

/** On the phone the strip of free map is low, so less of it is kept clear above the line than a full wall needs. */
const PHONE_BAND_ROOM_PX = 64;
/** The phone's sheet settles on its detent this long after a view opens; the line is framed for where it then stands. */
const SHEET_SETTLE_MS = 320;
/** A playback at high speed passes many minutes a second; the runs of the line are read at most this often. */
const TRIPS_PAUSE_MS = 2_500;
const FLAT_FIT_MS = 900;
/** A line that was not found is asked again after this much of the map's time, and on a new service day. */
const NOT_FOUND_RECHECK_MS = 12 * 60_000;

function recheckOf(at: string | undefined, day: string): string {
  const ms = at === undefined ? Number.NaN : Date.parse(at);
  return `${day}|${Number.isFinite(ms) ? Math.floor(ms / NOT_FOUND_RECHECK_MS) : "now"}`;
}

function withNameRoom(padding: Padding): Padding {
  return {
    ...padding,
    left: padding.left + NAME_ROOM_PX,
    right: padding.right + NAME_ROOM_PX,
    bottom: padding.bottom + 28,
  };
}

/** The free map of the phone as it is now: under what floats at the top, above the time dock wherever the sheet stands. */
/** The box of a shell part on screen; none for a part that has stepped aside and keeps no size. */
function shownBox(slot: string): DOMRect | undefined {
  const box = document.querySelector(`[data-slot=${slot}]`)?.getBoundingClientRect();
  return box === undefined || box.height === 0 ? undefined : box;
}

function phonePadding(base: Padding): Padding {
  const top = shownBox("phone-top")?.bottom;
  const dock = shownBox("time-dock")?.top;
  return {
    ...base,
    top: top === undefined ? base.top : top + 8,
    bottom: dock === undefined ? base.bottom : Math.max(0, window.innerHeight - dock) + 8,
  };
}

function useTrainMap(handle: RefObject<TrainMap | null>): TrainMap | null {
  const [map, setMap] = useState<TrainMap | null>(null);
  useEffect(
    () =>
      pollFor(() => handle.current ?? null, setMap, {
        frame: (callback) => requestAnimationFrame(callback),
        cancel: (frame) => cancelAnimationFrame(frame),
        now: () => performance.now(),
        timeoutMs: MAP_WAIT_MS,
      }),
    [handle],
  );
  return map;
}

function useController(map: TrainMap | null): LineMapController | null {
  const [controller, setController] = useState<LineMapController | null>(null);
  useEffect(() => {
    if (!map) return;
    const created = new LineMapController(map, {
      clock: worldClock,
      onHover: (hover) => useLinesStore.getState().setHover(hover),
      onPickRun: (id) => useAppStore.getState().select(id),
      reducedMotion: () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      wallPx: () => wallPxFor(window.innerHeight),
      freeSpan: () => {
        const viewport = { width: window.innerWidth, height: window.innerHeight };
        const padding = viewPadding(window.matchMedia(PHONE_QUERY).matches, true, viewport);
        return { left: padding.left, right: viewport.width - padding.right };
      },
    });
    setController(created);
    return () => {
      created.dispose();
      setController(null);
    };
  }, [map]);
  return controller;
}

/**
 * The open line: reads its answers at the instant the map shows, keeps them for the panel, draws the line on the map
 * and flies the camera to its side. Mounted while a line is open, also while a train or station card covers its view.
 */
export default function LineRuntime({
  handle,
  lineId,
}: {
  handle: RefObject<TrainMap | null>;
  lineId: string;
}) {
  const theme = useAppStore((state) => state.theme);
  const direction = useLinesStore((state) => state.direction);
  const metric = useLinesStore((state) => state.metric);
  const flipped = useLinesStore((state) => state.flipped);
  const frames = useLinesStore((state) => state.frames);
  const hover = useLinesStore((state) => state.hover);
  const active = usePanelStore((state) => state.active === "line");
  const world = useWorldMinute();
  const day = berlinDayOf(world.at) ?? "now";
  const tripsAt = useThrottled(world.at, TRIPS_PAUSE_MS) ?? world.at;
  const asked = world.ready ? lineId : null;
  const recheck = recheckOf(world.at, day);
  const detail = useAnswer(
    asked,
    `${lineId}|${day}`,
    (signal) => fetchLine(lineId, world.at, { signal }),
    recheck,
  );
  const profile = useAnswer(
    asked,
    `${lineId}|${day}`,
    (signal) => fetchLineProfile(lineId, world.at, PROFILE_DAYS, { signal }),
    recheck,
  );
  const trips = useAnswer(
    asked,
    `${lineId}|${tripsAt ?? "now"}`,
    (signal) => fetchLineTrips(lineId, tripsAt, { signal }),
    recheck,
  );
  const detailData = dataOf(detail);
  const profileData = dataOf(profile);
  const tripsData = dataOf(trips);
  const profileLoading = profileData === undefined && profile.status !== "failed";

  const scene = useMemo(() => {
    const shown =
      detailData?.directions.find((entry) => entry.direction === direction) ??
      detailData?.directions[0];
    if (!shown) return null;
    const figures = profileData?.directions.find((entry) => entry.direction === shown.direction);
    const bands: BandSet = figures
      ? bandsOf(figures, metric)
      : { metric, ceiling: 1, bands: [], known: 0 };
    return lineScene(shown, bands);
  }, [detailData, profileData, direction, metric]);

  const axis = useMemo(() => {
    const first = detailData?.directions.find((entry) => entry.direction === 0);
    if (first?.geometry.kind !== "measured" || tripsData?.axisKind !== "measured") {
      return null;
    }
    const track = trackOf(first.geometry.coordinates);
    const lengthM = tripsData.axis.at(-1)?.distanceM ?? 0;
    return track && lengthM > 0 ? { track, lengthM } : null;
  }, [detailData, tripsData]);

  useEffect(() => {
    useLineData.setState({
      detail,
      profile,
      trips,
      onMap: detailData === undefined ? null : scene !== null,
    });
  }, [detail, profile, trips, detailData, scene]);
  useEffect(() => () => useLineData.setState(NO_LINE_DATA), []);

  const ownId = detailData?.line.id;
  useEffect(() => {
    if (ownId !== undefined && ownId !== lineId && useLinesStore.getState().lineId === lineId) {
      useLinesStore.setState({ lineId: ownId });
    }
  }, [ownId, lineId]);

  const map = useTrainMap(handle);
  const controller = useController(map);
  useEffect(() => {
    controller?.set({
      scene,
      axis,
      trips: tripsData ?? null,
      theme,
      hover,
      loading: profileLoading,
    });
  }, [controller, scene, axis, tripsData, theme, hover, profileLoading]);

  const frame = useMemo(() => lineFrame(detailData, direction), [detailData, direction]);
  const measured = scene !== null;
  useEffect(() => {
    if (!controller || !frame || !active) return;
    void frames;
    const phone = window.matchMedia(PHONE_QUERY).matches;
    const fly = () => {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const base = viewPadding(phone, true, viewport);
      const padding = withNameRoom(phone ? phonePadding(base) : base);
      if (!measured) {
        const bounds = frameBounds(frame);
        if (bounds) {
          controller.fit(bounds, { padding, maxZoom: LINE_MAX_ZOOM, durationMs: FLAT_FIT_MS });
        }
        return;
      }
      controller.fly(
        guestCameraOf(
          lineCamera({
            coordinates: frame,
            viewport,
            padding,
            bandPx: phone ? PHONE_BAND_ROOM_PX : bandRoomPx(viewport.height),
            flipped,
          }),
        ),
      );
    };
    if (!phone) {
      fly();
      return;
    }
    const timer = setTimeout(fly, SHEET_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [controller, frame, measured, flipped, frames, active]);

  return null;
}

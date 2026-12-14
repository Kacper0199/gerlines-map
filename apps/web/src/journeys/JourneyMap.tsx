import { type RefObject, useEffect, useRef, useState } from "react";
import { NARROW_DESKTOP_QUERY, PHONE_QUERY } from "../hooks/use-media-query.ts";
import type { GuestBounds } from "../map/guest-camera.ts";
import { pollFor } from "../map/poll-for.ts";
import { GERMANY_BOX } from "../map/soft-bounds.ts";
import type { TrainMap } from "../map/train-map.ts";
import { planningPadding, type ViewPadding, viewPadding } from "../map/view-padding.ts";
import { usePanelOpen } from "../state/panel-store.ts";
import { usePlaceStore } from "../state/place-store.ts";
import { useAppStore } from "../state/store.ts";
import { JourneyLayer, linePointsOf } from "./journey-layer.ts";
import { journeyBounds } from "./journey-view.ts";
import { measurePhoneEdges, phoneRouteRoom } from "./phone-room.ts";
import { selectedJourney, usePlannerStore } from "./planner-store.ts";
import { useJourneyRenewal } from "./use-journey-renewal.ts";
import { useJourneyTrains } from "./use-journey-trains.ts";

const MAP_WAIT_MS = 60_000;
const FIT_MS = 900;
const FIT_MAX_ZOOM = 12;
const DETAILS_CARD = 412;
const SIDE_AIR = 32;
const PHONE_SHEET = "[data-slot=phone-sheet]";
/** The strength of the other trains while the planner shows a journey, so its route reads through them. */
const TRAINS_DIM = 0.25;
const PHONE_FLOAT = "[data-slot=phone-float]";
const FLOAT_ROW = 24;
const SHEET_SETTLE_MS = 320;
const COUNTRY_ZOOM = 6.5;
const GERMANY: GuestBounds = [
  [GERMANY_BOX.west, GERMANY_BOX.south],
  [GERMANY_BOX.east, GERMANY_BOX.north],
];

const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

function useMap(handle: RefObject<TrainMap | null>): TrainMap | null {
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

/**
 * The free map area: right of the details card where the screen is wide enough for it; on the phone above the dock
 * over the sheet, as it stands when the camera moves.
 */
function fitPadding(phone: boolean) {
  const padding = viewPadding(phone, true, viewport());
  if (phone) {
    const edges = measurePhoneEdges();
    return edges ? phoneRouteRoom(edges) : padding;
  }
  const beside = !window.matchMedia(NARROW_DESKTOP_QUERY).matches;
  return {
    top: padding.top + SIDE_AIR,
    bottom: padding.bottom + SIDE_AIR / 2,
    left: padding.left + SIDE_AIR + (beside ? DETAILS_CARD : 0),
    right: padding.right + SIDE_AIR,
  };
}

/**
 * Counts the moves of the phone sheet between its detents and of the dock into another row beside the map buttons,
 * once each has settled; the map then has other room.
 */
function useSheetMoves(): number {
  const [moves, setMoves] = useState(0);
  useEffect(() => {
    const sheet = document.querySelector(PHONE_SHEET);
    if (!sheet) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      if (sheet.getAttribute("data-detent") === "full") return;
      timer = setTimeout(() => setMoves((count) => count + 1), SHEET_SETTLE_MS);
    });
    observer.observe(sheet, { attributeFilter: ["data-detent"] });
    const float = document.querySelector(PHONE_FLOAT);
    let height = float?.clientHeight ?? 0;
    const wraps = new ResizeObserver(() => {
      const next = float?.clientHeight ?? 0;
      if (Math.abs(next - height) < FLOAT_ROW) return;
      height = next;
      clearTimeout(timer);
      timer = setTimeout(() => setMoves((count) => count + 1), SHEET_SETTLE_MS);
    });
    if (float) wraps.observe(float);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      wraps.disconnect();
    };
  }, []);
  return moves;
}

/** Fits the country into `padding` unless the reader has zoomed in or a train or station has the view. */
function fitCountry(map: TrainMap, padding: ViewPadding): boolean {
  const carded =
    useAppStore.getState().selectedId !== null || usePlaceStore.getState().station !== null;
  if (carded || map.maplibre.getZoom() > COUNTRY_ZOOM) return false;
  map.fitGuestBounds(GERMANY, { padding, maxZoom: COUNTRY_ZOOM, durationMs: FIT_MS });
  return true;
}

/**
 * On the phone the empty planner raises the sheet over the lower half of the country. A view of the whole country is
 * fitted again into the room above the sheet, and back when the planner closes; a closer view is the reader's own.
 */
function useCountryOverSheet(map: TrainMap | null, waiting: boolean, sheetMoves: number): void {
  const framed = useRef(false);
  useEffect(() => {
    if (!(map && waiting && window.matchMedia(PHONE_QUERY).matches)) return;
    const timer = setTimeout(() => {
      framed.current = fitCountry(map, planningPadding(viewport())) || framed.current;
    }, SHEET_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [map, waiting, sheetMoves]);
  useEffect(() => {
    if (!map) return;
    return () => {
      if (!framed.current) return;
      framed.current = false;
      setTimeout(() => {
        fitCountry(map, viewPadding(true, false, viewport()));
        map.leaveGuestFit();
      }, SHEET_SETTLE_MS);
    };
  }, [map]);
}

/**
 * Draws the shown journey's legs as route lines on the map and fits the camera to the journey whenever another
 * journey is shown or the phone sheet rests at another height. It fits only while the planner holds the panel: under
 * a train or station card the journey stays drawn, the other trains are no longer faded and the camera is that card's.
 */
export function JourneyMap({ handle }: { handle: RefObject<TrainMap | null> }) {
  const map = useMap(handle);
  const theme = useAppStore((state) => state.theme);
  const journey = usePlannerStore((state) => (state.open ? selectedJourney(state) : null));
  const [layer, setLayer] = useState<JourneyLayer | null>(null);

  useEffect(() => {
    if (!map) return;
    const created = new JourneyLayer(map.maplibre, useAppStore.getState().theme);
    setLayer(created);
    return () => created.dispose();
  }, [map]);

  useEffect(() => {
    layer?.show(journey, theme);
  }, [layer, journey, theme]);

  const drawn = journey !== null;
  useJourneyRenewal(drawn);
  const ownTrains = useJourneyTrains(journey);
  const planning = usePanelOpen("journeys");
  const dimmed = drawn && planning;
  useEffect(() => {
    if (map && dimmed) map.setTrainDim(TRAINS_DIM, ownTrains);
  }, [map, dimmed, ownTrains]);
  useEffect(() => {
    if (!(map && dimmed)) return;
    return () => map.setTrainDim(1);
  }, [map, dimmed]);

  const hoveredLeg = usePlannerStore((state) => state.hoveredLeg);
  useEffect(() => {
    layer?.emphasise(hoveredLeg);
  }, [layer, hoveredLeg]);

  const sheetMoves = useSheetMoves();
  const journeyId = journey?.id ?? null;
  useEffect(() => {
    if (!map || journeyId === null) return;
    return () => map.leaveGuestFit();
  }, [map, journeyId]);
  useEffect(() => {
    if (!(map && journey && planning)) return;
    const [west, south, east, north] = journeyBounds(journey, (leg) => linePointsOf(leg) ?? []);
    const phone = window.matchMedia(PHONE_QUERY).matches;
    const fit = () =>
      map.fitGuestBounds(
        [
          [west, south],
          [east, north],
        ],
        { padding: fitPadding(phone), maxZoom: FIT_MAX_ZOOM, durationMs: FIT_MS },
      );
    fit();
    const drawn = map.maplibre;
    if (drawn.loaded()) return;
    drawn.once("load", fit);
    return () => {
      drawn.off("load", fit);
    };
  }, [map, journeyId, sheetMoves, planning]);
  useCountryOverSheet(map, planning && journeyId === null, sheetMoves);

  return null;
}

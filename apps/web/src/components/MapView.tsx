import "maplibre-gl/dist/maplibre-gl.css";
import { currentLocale } from "@gerlines/i18n";
import { useA11yCopy } from "@gerlines/i18n/a11y";
import { useCopy, useLocale } from "@gerlines/i18n/react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { describeCanvas, MAP_KEYS_ID } from "../a11y/map-canvas.ts";
import { useShortcutsStore } from "../a11y/shortcuts.ts";
import { STEPPING_HOOKS } from "../e2e-hooks.ts";
import { useInViewStore } from "../inview/store.ts";
import { MapLayers } from "../layers/MapLayers.tsx";
import { abandonEarlyWorker } from "../live/early-start.ts";
import { startClockCarry } from "../live/playback/clock-carry.ts";
import { showTrain } from "../map/check-hook.ts";
import type { FollowStart, FollowView } from "../map/follow-controller.ts";
import { pageFollowKey } from "../map/follow-keys.ts";
import { installSteppedFrames } from "../map/stepped-frames.ts";
import { TrainMap } from "../map/train-map.ts";
import { watchGrownDock, watchPanelRoom } from "../map/view-padding.ts";
import { browserPlaybackSync } from "../playback/browser-sync.ts";
import { usePlaybackStore } from "../playback/store.ts";
import { useReachStore } from "../reach/store.ts";
import { chooseFollowView } from "../state/follow-choice.ts";
import { leftSlotOpen, watchLeftSlot } from "../state/panel-cards.ts";
import { useAppStore } from "../state/store.ts";
import { playIntro } from "./map-intro.ts";
import { LEGEND_CATEGORIES } from "./shell/home/legend-model.ts";

function viewOf(start: FollowStart): { view?: FollowView } {
  return start.view === undefined ? {} : { view: start.view };
}

function probesEnabled(): boolean {
  return import.meta.env.DEV || new URLSearchParams(window.location.search).has("probe");
}

export default function MapView({ handle }: { handle: RefObject<TrainMap | null> }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<TrainMap | null>(null);
  const copy = useCopy();
  const { mapKeys } = useA11yCopy();
  const selectedId = useAppStore((state) => state.selectedId);
  const mapStyle = useAppStore((state) => state.mapStyle);
  const terrain3d = useAppStore((state) => state.terrain3d);
  const buildings = useAppStore((state) => state.buildings);
  const selectionTilt = useAppStore((state) => state.selectionTilt);
  const autoFollow = useAppStore((state) => state.autoFollow);
  const focusLand = useAppStore((state) => state.focusLand);
  const locale = useLocale();
  const hiddenCategories = useAppStore((state) => state.hiddenCategories);
  const reaching = useReachStore((state) => state.answer !== null);
  const hiddenOperatorGroups = useAppStore((state) => state.hiddenOperatorGroups);
  const colourMode = useAppStore((state) => state.colourMode);
  const labelMode = useAppStore((state) => state.labelMode);
  const following = useAppStore((state) => state.following);
  const shortcuts = useShortcutsStore((state) => state.enabled);
  const followView = useAppStore((state) => state.followView);
  const routeRequests = useAppStore((state) => state.routeRequests);
  const profile = useAppStore((state) => state.profile);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    const {
      mapStyle,
      select,
      setStatus,
      setLiveSelection,
      setZoom,
      markMapInteracted,
      setFollowing,
      setSelectedDrawn,
      setRouteStops,
      setProfileHover,
    } = useAppStore.getState();
    let map: TrainMap;
    try {
      map = new TrainMap({
        container,
        style: mapStyle,
        labelLanguage: currentLocale(),
        buildings: useAppStore.getState().buildings,
        selectionTilt: useAppStore.getState().selectionTilt,
        autoFollow: useAppStore.getState().autoFollow,
        terrain3d: useAppStore.getState().terrain3d,
        onSelect: select,
        onStatus: setStatus,
        onLiveSelectionInfo: setLiveSelection,
        onZoom: setZoom,
        onInteract: markMapInteracted,
        onUserMove: () => {
          useInViewStore.getState().userMoved();
          useAppStore.getState().dropFollowResume();
        },
        onFollowEnd: () => setFollowing(false),
        onFollowRequest: (on, start) => {
          if (on && start?.view && !start.quiet) chooseFollowView(start.view);
          setFollowing(on, start ? { ...viewOf(start), auto: start.quiet ?? false } : undefined);
        },
        onFollowView: (view, byHand) => {
          if (byHand) chooseFollowView(view);
          else useAppStore.getState().setFollowView(view, false);
        },
        leftSlotOpen,
        onSelectionDrawn: setSelectedDrawn,
        onPlayback: usePlaybackStore.getState().setState,
        onRouteStops: setRouteStops,
        onProfileHover: setProfileHover,
      });
    } catch (error) {
      abandonEarlyWorker();
      throw error;
    }
    handle.current = map;
    setDrawn(map);
    const stopIntro = playIntro(map);
    const stopLeftSlot = watchLeftSlot((open, panelOnly) => map.setLeftSlot(open, panelOnly));
    const stopDock = watchGrownDock((before, after) => map.setGrownDock(before, after));
    const stopRoom = watchPanelRoom(() => map.setPanelRoom());
    usePlaybackStore.getState().attach((command) => map.playback(command));
    const playbackSync = browserPlaybackSync();
    const stopCarry = startClockCarry();
    if (probesEnabled()) {
      Object.assign(window, {
        gerlinesMap: map.maplibre,
        gerlinesLive: {
          continuity: (action: "start" | "report" | "stop", sample?: number) =>
            map.continuity(action, sample),
          diagnostics: () => map.diagnostics(),
          reliefSettled: () => map.reliefSettled,
          trainsNear: (near: [number, number], limit: number) => map.trainsNear(near, limit),
          badges: () => map.badgesDrawn(),
          drawnRoute: () => map.drawnRoute(),
          hideLayer: (id: string | null) => map.hideLayerForProbe(id),
          cameraOwner: () => map.cameraOwner,
          follow: () => map.followAim,
          pickedLayerAt: (x: number, y: number) => map.pickedLayerAt(x, y),
        },
      });
    }
    const stepping = STEPPING_HOOKS && probesEnabled() ? map.steppedLoop() : null;
    const stopStepping = stepping ? installSteppedFrames(stepping) : null;
    if (import.meta.env.DEV) {
      const target = {
        snapshot: () => map.checkSnapshot(),
        isMoving: () => map.maplibre.isMoving(),
        jumpTo: (camera: Parameters<typeof map.maplibre.jumpTo>[0]) => map.maplibre.jumpTo(camera),
      };
      Object.assign(window, {
        gerlinesStore: useAppStore,
        gerlinesCheck: {
          showTrain: (trip: number | string, view?: Parameters<typeof showTrain>[3]) =>
            showTrain(useAppStore.getState(), target, trip, view),
        },
      });
    }
    return () => {
      stopStepping?.();
      stopIntro();
      playbackSync.stop();
      stopCarry();
      stopLeftSlot();
      stopDock();
      stopRoom();
      usePlaybackStore.getState().attach(null);
      map.dispose();
      handle.current = null;
      setDrawn(null);
    };
  }, [handle]);

  useEffect(() => {
    const canvas = handle.current?.maplibre.getCanvas();
    if (canvas) describeCanvas(canvas, copy.map.label);
  }, [handle, copy.map.label]);

  useEffect(() => {
    handle.current?.setSelected(selectedId);
  }, [handle, selectedId]);

  useEffect(() => {
    const { followView: view, followAuto: quiet } = useAppStore.getState();
    handle.current?.setFollowing(following, { view, quiet });
  }, [handle, following]);

  useEffect(() => {
    handle.current?.setFollowView(followView);
  }, [handle, followView]);

  useEffect(() => {
    if (!shortcuts) return;
    const onKey = (event: KeyboardEvent) => {
      const key = pageFollowKey(event);
      if (key !== null && handle.current?.followKey(key)) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handle, shortcuts]);

  useEffect(() => {
    if (routeRequests > 0) {
      handle.current?.showRoute();
    }
  }, [handle, routeRequests]);

  useEffect(() => {
    handle.current?.setProfile(profile);
  }, [handle, profile]);

  useEffect(() => {
    handle.current?.setMapStyle(mapStyle);
  }, [handle, mapStyle]);

  useEffect(() => {
    handle.current?.setTerrain3d(terrain3d);
  }, [handle, terrain3d]);

  useEffect(() => {
    handle.current?.setBuildings(buildings);
  }, [handle, buildings]);

  useEffect(() => {
    handle.current?.setSelectionTilt(selectionTilt);
  }, [handle, selectionTilt]);

  useEffect(() => {
    handle.current?.setAutoFollow(autoFollow);
  }, [handle, autoFollow]);

  useEffect(() => {
    void handle.current?.focusLand(focusLand);
  }, [handle, focusLand]);

  useEffect(() => {
    handle.current?.setLabelLanguage(locale);
  }, [handle, locale]);

  useEffect(() => {
    handle.current?.setHiddenCategories(reaching ? LEGEND_CATEGORIES : hiddenCategories);
  }, [handle, hiddenCategories, reaching]);

  useEffect(() => {
    handle.current?.setHiddenOperatorGroups(hiddenOperatorGroups);
  }, [handle, hiddenOperatorGroups]);

  useEffect(() => {
    handle.current?.setColourMode(colourMode);
  }, [handle, colourMode]);

  useEffect(() => {
    handle.current?.setLabelMode(labelMode);
  }, [handle, labelMode]);

  return (
    <div className="fixed inset-0">
      <div ref={containerRef} className="size-full" />
      {drawn ? <MapLayers map={drawn} /> : null}
      <p id={MAP_KEYS_ID} className="sr-only">
        {mapKeys}
      </p>
    </div>
  );
}

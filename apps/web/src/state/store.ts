import { create } from "zustand";
import { clearTripCache } from "../hooks/use-frame-trip.ts";
import { liveKeyOf } from "../live/train-ids.ts";
import type { FollowView } from "../map/follow-controller.ts";
import type { LandCode, MapStyleKind } from "../map/style/map-styles.ts";
import { isLandCode, themeForStyle } from "../map/style/map-styles.ts";
import type { GpuTier } from "../map/terrain/gpu-tier.ts";
import { type ColourMode, readColourMode, writeColourMode } from "../modes/colour-mode.ts";
import { type LabelMode, readLabelMode, writeLabelMode } from "../modes/label-mode.ts";
import type { OperatorGroup } from "../modes/operator-groups.ts";
import type { CategoryKey } from "../motion/categories.ts";
import type { DataStatus, LiveSelectionInfo, SelectionStops } from "../motion/protocol.ts";
import type { ProfileHover, ProfileOverlay, Quantile } from "../profile/model.ts";
import type { ProfileView } from "../profile/use-profile.ts";
import type { ThemeName } from "../theme/tokens.ts";

export interface FollowStartState {
  readonly view?: FollowView;
  /** Follow starts by itself, without a dive. */
  readonly auto?: boolean;
}

export interface AppState {
  readonly theme: ThemeName;
  readonly mapStyle: MapStyleKind;
  readonly terrain3d: boolean;
  /** What the user or the GPU tier wants of the relief whenever the Terrain style is shown. */
  readonly terrainWanted: boolean;
  readonly buildings: boolean;
  /** A selection tilts the map into 3D (the user's switch). */
  readonly selectionTilt: boolean;
  readonly gpuTier: GpuTier;
  readonly focusLand: LandCode | null;
  readonly selectedId: string | null;
  readonly liveSelection: LiveSelectionInfo | null;
  readonly selectionEnded: boolean;
  /** The selected train a link named and the API does not know; the address lets go of it, the card stays. */
  readonly missingTrain: string | null;
  readonly following: boolean;
  /** The view Follow shows the train in while it is on, and the one it starts in while it is off. */
  readonly followView: FollowView;
  /** The view the reader chose by hand and Follow starts in: `followView` goes back to it when Follow ends. */
  readonly followViewChoice: FollowView;
  /** Follow started without a press of its button: by a turn of the view, or because the map stayed with the train. */
  readonly followAuto: boolean;
  /**
   * The view of a Follow the reader started and the map ended because the train was no longer drawn (a seek to an
   * hour without it): Follow starts in it again when the train is drawn again. Null once the reader took the map.
   */
  readonly followResume: FollowView | null;
  /** The map stays with a selected train the reader zoomed in on (the user's switch). */
  readonly autoFollow: boolean;
  /** Whether the map draws the selected train: null until the worker says. */
  readonly selectedDrawn: boolean | null;
  /** The selected train is known by its trip only: its detail names no key of the frames, so the map cannot draw it. */
  readonly selectedKeyless: boolean;
  readonly routeRequests: number;
  /** Where each stop of the selected train lies on its drawn route, as fractional vertex indices; null until the route arrives. */
  readonly routeStops: SelectionStops | null;
  /** The segment profile the map draws over the selected train's route. */
  readonly profile: ProfileOverlay | null;
  readonly profileHover: ProfileHover | null;
  /** The profile switch and measure of the card, kept here so the map keeps the profile while the phone sheet is folded. */
  readonly profileOn: boolean;
  readonly profileQuantile: Quantile;
  readonly profileView: ProfileView;
  /** Counts the reader's retries after a failed profile; the controller asks again when it grows. */
  readonly profileRetries: number;
  readonly status: DataStatus;
  readonly zoom: number;
  readonly hiddenCategories: readonly CategoryKey[];
  readonly hiddenOperatorGroups: readonly OperatorGroup[];
  readonly colourMode: ColourMode;
  readonly labelMode: LabelMode;
  readonly mapInteracted: boolean;
  setTheme(theme: ThemeName): void;
  setMapStyle(style: MapStyleKind): void;
  setTerrain3d(on: boolean): void;
  setBuildings(on: boolean): void;
  setSelectionTilt(on: boolean): void;
  setFocusLand(code: LandCode | null): void;
  select(id: string | null): void;
  /**
   * The selected train under another name on a new clock (its trip instance, or its key there): Follow, its view and a
   * route asked for stay; what the map reported of the old name goes. Null ends the selection as `select` does.
   */
  carry(id: string | null): void;
  setLiveSelection(info: LiveSelectionInfo | null): void;
  /** The API does not know the selected train a link named: the address lets go of it. */
  markTrainMissing(id: string): void;
  /** The detail of that train arrived after all: the address names it again. */
  markTrainFound(id: string): void;
  /** Starts or ends Follow; `start` names the view of a Follow that does not begin in the reader's own choice. */
  setFollowing(following: boolean, start?: FollowStartState): void;
  /** Shows the followed train in another view; `chosen` says the reader picked it, so Follow starts in it from now on. */
  setFollowView(view: FollowView, chosen: boolean): void;
  setAutoFollow(on: boolean): void;
  setSelectedDrawn(drawn: boolean, key: number): void;
  /** The reader moved the map: a Follow that waits for its train to be drawn again is given up. */
  dropFollowResume(): void;
  /** The detail of the selected trip `id` names no key of the frames. */
  setSelectedKeyless(id: string): void;
  requestRoute(): void;
  setRouteStops(stops: SelectionStops | null): void;
  setProfile(profile: ProfileOverlay | null): void;
  setProfileHover(hover: ProfileHover | null): void;
  setProfileOn(on: boolean): void;
  setProfileQuantile(quantile: Quantile): void;
  setProfileView(view: ProfileView): void;
  retryProfile(): void;
  setStatus(status: DataStatus): void;
  setZoom(zoom: number): void;
  setCategoryVisible(category: CategoryKey, visible: boolean): void;
  setOperatorGroupVisible(group: OperatorGroup, visible: boolean): void;
  setColourMode(mode: ColourMode): void;
  setLabelMode(mode: LabelMode): void;
  markMapInteracted(): void;
}

type StateFields = Omit<
  AppState,
  | "setTheme"
  | "setMapStyle"
  | "setTerrain3d"
  | "setBuildings"
  | "setSelectionTilt"
  | "carry"
  | "setFocusLand"
  | "select"
  | "setLiveSelection"
  | "setFollowing"
  | "setFollowView"
  | "setAutoFollow"
  | "setSelectedDrawn"
  | "dropFollowResume"
  | "setSelectedKeyless"
  | "requestRoute"
  | "setRouteStops"
  | "setProfile"
  | "setProfileHover"
  | "setProfileOn"
  | "setProfileQuantile"
  | "setProfileView"
  | "retryProfile"
  | "setStatus"
  | "setZoom"
  | "setCategoryVisible"
  | "setOperatorGroupVisible"
  | "setColourMode"
  | "setLabelMode"
  | "markMapInteracted"
  | "markTrainMissing"
  | "markTrainFound"
>;

const LOADING: DataStatus = {
  state: "loading",
  dataTimeMs: undefined,
  trips: 0,
  realtime: 0,
  untracked: 0,
  counts: { hsr: 0, ld: 0, night: 0, rfast: 0, reg: 0, sbahn: 0, foreign: 0 },
  error: undefined,
};

export function initialState(): StateFields {
  return {
    theme: "dark",
    mapStyle: "dark",
    terrain3d: false,
    terrainWanted: false,
    buildings: false,
    selectionTilt: true,
    gpuTier: "mid",
    focusLand: null,
    selectedId: null,
    liveSelection: null,
    selectionEnded: false,
    missingTrain: null,
    following: false,
    followView: "behind",
    followViewChoice: "behind",
    followAuto: false,
    followResume: null,
    autoFollow: true,
    selectedDrawn: null,
    selectedKeyless: false,
    routeRequests: 0,
    routeStops: null,
    profile: null,
    profileHover: null,
    profileOn: false,
    profileQuantile: "shares",
    profileView: { state: "idle" },
    profileRetries: 0,
    status: LOADING,
    zoom: 5,
    hiddenCategories: [],
    hiddenOperatorGroups: [],
    colourMode: "category",
    labelMode: "off",
    mapInteracted: false,
  };
}

export const useAppStore = create<AppState>()((set, get) => ({
  ...initialState(),
  colourMode: readColourMode(),
  labelMode: readLabelMode(),
  setTheme: (theme) => set({ theme, mapStyle: theme }),
  setMapStyle: (mapStyle) =>
    set({
      mapStyle,
      theme: themeForStyle(mapStyle),
      terrain3d: mapStyle === "terrain" && get().terrainWanted,
    }),
  setTerrain3d: (terrainWanted) =>
    set({ terrainWanted, terrain3d: terrainWanted && get().mapStyle === "terrain" }),
  setBuildings: (buildings) => set({ buildings }),
  setSelectionTilt: (selectionTilt) => set({ selectionTilt }),
  setFocusLand: (focusLand) => {
    if (focusLand === null || isLandCode(focusLand)) {
      set({ focusLand });
    }
  },
  select: (id) => {
    if (id !== null && id === get().selectedId && !get().selectionEnded) return;
    set({
      selectedId: id,
      liveSelection: null,
      selectionEnded: false,
      missingTrain: null,
      following: false,
      followView: get().followViewChoice,
      followAuto: false,
      followResume: null,
      selectedDrawn: null,
      selectedKeyless: false,
      routeRequests: 0,
      routeStops: null,
      profile: null,
      profileHover: null,
      profileOn: false,
      profileQuantile: "shares",
      profileView: { state: "idle" },
      profileRetries: 0,
    });
  },
  carry: (id) => {
    if (id === null) {
      get().select(null);
      return;
    }
    if (id === get().selectedId) return;
    set({
      selectedId: id,
      liveSelection: null,
      selectionEnded: false,
      missingTrain: null,
      selectedDrawn: null,
      selectedKeyless: false,
    });
  },
  markTrainMissing: (id) => {
    if (get().selectedId === id) set({ missingTrain: id });
  },
  markTrainFound: (id) => {
    if (get().missingTrain === id) set({ missingTrain: null });
  },
  setLiveSelection: (info) => {
    if (get().selectedId === null) {
      return;
    }
    set(
      info
        ? { liveSelection: info, selectionEnded: false }
        : { liveSelection: null, selectionEnded: true },
    );
  },
  setFollowing: (following, start = {}) => {
    if (get().selectedId === null || get().following === following) {
      return;
    }
    const choice = get().followViewChoice;
    set(
      following
        ? {
            following,
            followView: start.view ?? choice,
            followAuto: start.auto ?? false,
            followResume: null,
          }
        : { following, followView: choice, followAuto: false, followResume: null },
    );
  },
  setFollowView: (followView, chosen) => {
    if (chosen) set({ followView, followViewChoice: followView, followAuto: false });
    else if (get().following) set({ followView });
  },
  setAutoFollow: (autoFollow) => set({ autoFollow }),
  setSelectedKeyless: (id) => {
    if (get().selectedId === id && !get().selectedKeyless) set({ selectedKeyless: true });
  },
  setSelectedDrawn: (selectedDrawn, key) => {
    if (liveKeyOf(get().selectedId) !== key) {
      return;
    }
    const { following, followAuto, followView, followResume, followViewChoice } = get();
    if (selectedDrawn) {
      set(
        followResume === null
          ? { selectedDrawn }
          : {
              selectedDrawn,
              following: true,
              followView: followResume,
              followAuto: false,
              followResume: null,
            },
      );
      return;
    }
    set({
      selectedDrawn,
      following: false,
      followView: followViewChoice,
      followAuto: false,
      followResume: following && !followAuto ? followView : followResume,
    });
  },
  dropFollowResume: () => {
    if (get().followResume !== null) set({ followResume: null });
  },
  requestRoute: () => {
    if (get().selectedId !== null) {
      set({ routeRequests: get().routeRequests + 1 });
    }
  },
  setRouteStops: (routeStops) => {
    if (get().selectedId !== null || routeStops === null) {
      set({ routeStops });
    }
  },
  setProfile: (profile) => {
    if (get().selectedId !== null || profile === null) {
      set({ profile, ...(profile === null ? { profileHover: null } : {}) });
    }
  },
  setProfileHover: (profileHover) => {
    if (get().profile !== null || profileHover === null) {
      set({ profileHover });
    }
  },
  setProfileOn: (profileOn) => {
    if (get().selectedId !== null || !profileOn) {
      set({ profileOn, ...(profileOn ? {} : { profileView: { state: "idle" } }) });
    }
  },
  setProfileQuantile: (profileQuantile) => set({ profileQuantile }),
  setProfileView: (profileView) => set({ profileView }),
  retryProfile: () => set({ profileRetries: get().profileRetries + 1 }),
  setStatus: (status) => {
    const previous = get().status.timelineEpoch;
    if (
      previous !== undefined &&
      status.timelineEpoch !== undefined &&
      status.timelineEpoch !== previous
    ) {
      clearTripCache();
    }
    set({ status });
  },
  setZoom: (zoom) => set({ zoom }),
  setCategoryVisible: (category, visible) => {
    const hidden = get().hiddenCategories.filter((entry) => entry !== category);
    set({ hiddenCategories: visible ? hidden : [...hidden, category] });
  },
  setOperatorGroupVisible: (group, visible) => {
    const hidden = get().hiddenOperatorGroups.filter((entry) => entry !== group);
    set({ hiddenOperatorGroups: visible ? hidden : [...hidden, group] });
  },
  setColourMode: (colourMode) => {
    if (get().colourMode === colourMode) {
      return;
    }
    writeColourMode(colourMode);
    set({ colourMode });
  },
  setLabelMode: (labelMode) => {
    if (get().labelMode === labelMode) {
      return;
    }
    writeLabelMode(labelMode);
    set({ labelMode });
  },
  markMapInteracted: () => {
    if (!get().mapInteracted) {
      set({ mapInteracted: true });
    }
  },
}));

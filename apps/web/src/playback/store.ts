import { create } from "zustand";
import { apiFetch } from "../api-fetch.ts";
import { playbackBaseOf } from "../live/playback/base.ts";
import type { PlaybackErrorCode, PlaybackState } from "../live/playback/driver.ts";
import { parseWindowList, type WindowList } from "../live/playback/window-index.ts";
import { liveConfigOf, overrideModeOf } from "../live/source.ts";
import type { PlaybackCommand } from "../motion/protocol.ts";

export type ListStatus = "idle" | "loading" | "ready" | "error";

export const SPEEDS = [1, 2, 5, 10, 30, 60] as const;

export interface PlaybackStore {
  readonly panelOpen: boolean;
  /** The worker's state of the playback; null while the live source runs. */
  readonly state: PlaybackState | null;
  readonly listStatus: ListStatus;
  readonly list: WindowList | null;
  /** The speed asked for, kept between playbacks. */
  readonly speed: number;
  /** The last picked seek and how many were picked: the address makes each one a step of the browser history. */
  readonly lastPick: { readonly count: number; readonly at: number } | null;
  /**
   * Why the last playback could not open (an address older than the week, an hour not ready): the map went back to
   * live and the open dock says this instead of waiting for trains. Cleared by the next start or by closing the dock.
   */
  readonly refused: PlaybackErrorCode | null;
  /** Sends a command to the worker; null while no live map is mounted. */
  readonly send: ((command: PlaybackCommand) => void) | null;
  attach(send: ((command: PlaybackCommand) => void) | null): void;
  setState(state: PlaybackState | null): void;
  openPanel(): void;
  closePanel(): void;
  loadList(fetcher?: typeof apiFetch): Promise<void>;
  start(at: number, playing?: boolean): void;
  /** `picked`: a time chosen on the ruler, the ribbon or the day, which the address makes a step of the history. */
  seek(at: number, picked?: boolean): void;
  play(): void;
  pause(): void;
  setSpeed(speed: number): void;
  stop(): void;
  /** Says why a moment cannot be played without starting it: the open dock shows the reason. */
  refuse(code: PlaybackErrorCode): void;
}

export function playbackListUrl(search: string, development: boolean): string {
  const base = liveConfigOf(search, overrideModeOf(search, development)).baseUrl;
  return `${playbackBaseOf(base)}/windows`;
}

export const usePlaybackStore = create<PlaybackStore>()((set, get) => ({
  panelOpen: false,
  state: null,
  listStatus: "idle",
  list: null,
  speed: 1,
  lastPick: null,
  refused: null,
  send: null,
  attach: (send) => set({ send, ...(send === null ? { state: null } : {}) }),
  setState: (state) => {
    if (
      state !== null &&
      state.windowStart === null &&
      state.error !== null &&
      state.error !== "offline"
    ) {
      set({ state, refused: state.error, panelOpen: true });
      get().send?.({ action: "stop" });
      return;
    }
    set({ state });
  },
  openPanel: () => {
    set({ panelOpen: true });
    if (get().listStatus !== "loading") void get().loadList();
  },
  closePanel: () => set({ panelOpen: false, refused: null }),
  loadList: async (fetcher = apiFetch) => {
    set({ listStatus: "loading" });
    try {
      const response = await fetcher(playbackListUrl(window.location.search, import.meta.env.DEV), {
        headers: { accept: "application/json" },
      });
      const list = response.ok ? parseWindowList(await response.json()) : null;
      set(list ? { list, listStatus: "ready" } : { listStatus: "error" });
    } catch {
      set({ listStatus: "error" });
    }
  },
  start: (at, playing = true) => {
    set({ refused: null });
    get().send?.({ action: "start", at, speed: get().speed, playing });
  },
  seek: (at, picked = false) => {
    if (picked) set({ lastPick: { count: (get().lastPick?.count ?? 0) + 1, at } });
    get().send?.({ action: "seek", at });
  },
  play: () => get().send?.({ action: "play" }),
  pause: () => get().send?.({ action: "pause" }),
  setSpeed: (speed) => {
    set({ speed });
    if (get().state !== null) get().send?.({ action: "speed", speed });
  },
  stop: () => get().send?.({ action: "stop" }),
  refuse: (code) => set({ refused: code, panelOpen: true }),
}));

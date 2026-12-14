import type { PlaybackState } from "../live/playback/driver.ts";
import { atOf, type MomentRefusal, refusalOf, withoutAt, writeAt } from "./playback-url.ts";

export const POSITION_WRITE_MS = 3000;
/** How long a moment only the map's instant can judge waits for it before the service is asked. */
export const INSTANT_WAIT_MS = 20_000;
/** A moment in the address this close to the playing one is the same moment. */
const SAME_MOMENT_S = 5;

export interface PlaybackSyncEnvironment {
  readonly location: Pick<Location, "pathname" | "search" | "hash">;
  readonly history: Pick<History, "pushState" | "replaceState">;
  addPopListener(listener: () => void): () => void;
  now(): number;
  /** Calls back once after `ms`; returns the cancel. */
  later(callback: () => void, ms: number): () => void;
}

export interface PlaybackPick {
  readonly count: number;
  readonly at: number;
}

export interface PlaybackSyncTarget {
  state(): PlaybackState | null;
  /** Whether a command can reach the worker yet. */
  ready(): boolean;
  subscribe(listener: () => void): () => void;
  start(at: number): void;
  seek(at: number): void;
  /** The last seek asked for, by the visitor or by Back and Forward: its count and its instant. */
  lastPick(): PlaybackPick | null;
  stop(): void;
  /** The instant the map shows in Unix seconds, null until the first data time is known. */
  mapInstant(): number | null;
  /** Says why a moment of the address cannot be played, without asking the service. */
  refuse(code: MomentRefusal): void;
}

/**
 * Keeps the address and the playback in step (D-057): `?at=` names the moment. Entering a
 * playback, leaving it and each moment the visitor picks are new history entries, so Back goes to the moment before;
 * the position replaces the current entry at most every three seconds while it plays. A link that
 * carries a moment starts the playback once the worker can take the command; Back and Forward
 * start, seek or stop it. What the address already says is not written again, so an answer to
 * Back never adds an entry.
 */
export function startPlaybackUrlSync(
  environment: PlaybackSyncEnvironment,
  target: PlaybackSyncTarget,
): { stop(): void } {
  const { location, history } = environment;
  let active = target.state() !== null;
  let lastWrite = Number.NEGATIVE_INFINITY;
  let writtenAt: number | null = null;
  let started = false;
  let pickSeen = target.lastPick()?.count ?? 0;

  const write = (at: number | null, mode: "pushState" | "replaceState") => {
    const search = writeAt(location.search, at);
    lastWrite = environment.now();
    writtenAt = at;
    if (search === location.search) return;
    history[mode](null, "", `${location.pathname}${search}${location.hash}`);
  };

  const refuse = (refusal: MomentRefusal, playing: boolean) => {
    if (playing) target.stop();
    target.refuse(refusal);
    history.replaceState(
      null,
      "",
      `${location.pathname}${withoutAt(location.search)}${location.hash}`,
    );
  };

  const play = (at: number, state: PlaybackState | null) => {
    if (state === null) target.start(at);
    else if (Math.abs(at - state.position) > SAME_MOMENT_S) target.seek(at);
    pickSeen = target.lastPick()?.count ?? 0;
  };

  /** Judges the moment of the address; false while only the map's instant, not known yet, can tell. */
  const fromAddress = (askService = false): boolean => {
    const at = atOf(location.search);
    const state = target.state();
    if (at === null) {
      if (state !== null) target.stop();
      return true;
    }
    const refusal = refusalOf(at, target.mapInstant());
    if (refusal === undefined && !askService) return false;
    if (refusal !== null && refusal !== undefined) {
      refuse(refusal, state !== null);
      return true;
    }
    play(at, state);
    return true;
  };

  const onPosition = (state: PlaybackState) => {
    if (state.phase === "seeking" || state.phase === "opening" || state.error !== null) return;
    const position = Math.floor(state.position);
    const moved = writtenAt === null || Math.abs(position - writtenAt) > SAME_MOMENT_S;
    const waited = environment.now() - lastWrite >= POSITION_WRITE_MS;
    const pick = target.lastPick();
    if (pick !== null && pick.count !== pickSeen && Math.abs(position - pick.at) <= SAME_MOMENT_S) {
      pickSeen = pick.count;
      if (moved) write(position, "pushState");
      return;
    }
    if (moved && (state.phase !== "playing" || waited)) write(position, "replaceState");
  };

  const onState = () => {
    const state = target.state();
    if (state === null) {
      if (active && atOf(location.search) !== null) write(null, "pushState");
      active = false;
      return;
    }
    if (active) {
      onPosition(state);
      return;
    }
    active = true;
    const known = atOf(location.search);
    write(Math.floor(state.position), known === null ? "pushState" : "replaceState");
  };

  let cancelWait: (() => void) | null = null;

  /**
   * Judges the address now; a moment that waits for the map's instant asks the service if the instant does not come.
   * A wait already armed for the same address keeps its start; a new address waits from the start.
   */
  const judge = (newAddress: boolean) => {
    started = true;
    if (fromAddress()) {
      cancelWait?.();
      cancelWait = null;
      return;
    }
    started = false;
    if (cancelWait !== null && !newAddress) return;
    cancelWait?.();
    cancelWait = environment.later(() => {
      cancelWait = null;
      started = true;
      fromAddress(true);
    }, INSTANT_WAIT_MS);
  };

  const begin = () => {
    if (started || !target.ready()) return;
    judge(false);
  };

  const unsubscribe = target.subscribe(() => {
    begin();
    onState();
  });
  const removePop = environment.addPopListener(() => judge(true));
  begin();

  return {
    stop() {
      cancelWait?.();
      unsubscribe();
      removePop();
    },
  };
}

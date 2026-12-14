import type { BoardDirection, StationBoard } from "@gerlines/schema/station-board";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "../api-fetch.ts";
import { type BoardFailure, fetchBoard } from "./board-client.ts";
import type { BoardSpan } from "./store.ts";

/** A playback at high speed passes many steps a second; the board is read at most this often. */
export const BOARD_PAUSE_MS = 2_500;
export const BOARD_RETRY_MS = 15_000;

export interface BoardQueryInput {
  readonly stationId: string;
  readonly direction: BoardDirection;
  readonly at: number | null;
  readonly span: BoardSpan;
}

export interface BoardView {
  readonly board: StationBoard | null;
  /** The span the rows of `board` cover, which lags behind the wanted one while it loads. */
  readonly span: BoardSpan | null;
  readonly loading: boolean;
  /** The last read failed; `board` then still holds the answer before, if there was one. */
  readonly failure: BoardFailure | null;
  readonly retry: () => void;
}

interface Held {
  readonly key: string;
  readonly board: StationBoard | null;
  readonly span: BoardSpan | null;
  readonly failure: BoardFailure | null;
}

interface LastRead {
  readonly at: number;
  readonly want: string;
  /** The instant the read asked for. */
  readonly shown: number | null;
  readonly abort: AbortController | null;
  readonly running: boolean;
}

const browserFetch = (input: string, init?: RequestInit) => apiFetch(input, init);

/** Reads the board whenever the clock, the span or the direction moves on, keeping the last answer meanwhile. */
export function useBoard({ stationId, direction, at, span }: BoardQueryInput): BoardView {
  const key = `${stationId}:${direction}`;
  const [held, setHeld] = useState<Held>({ key, board: null, span: null, failure: null });
  const [loading, setLoading] = useState(true);
  const [tries, setTries] = useState(0);
  /** Grows with every read that ended, so a clock that moved on meanwhile is asked for then. */
  const [ended, setEnded] = useState(0);
  const lastRead = useRef<LastRead>({ at: 0, want: "", shown: null, abort: null, running: false });
  const { back, ahead } = span;
  useEffect(() => {
    if (at === null) return;
    void ended;
    const want = `${key}:${back}:${ahead}:${tries}`;
    const last = lastRead.current;
    if (last.want === want && (last.running || last.shown === at)) return;
    const read = async () => {
      lastRead.current.abort?.abort();
      const abort = new AbortController();
      lastRead.current = { at: performance.now(), want, shown: at, abort, running: true };
      setLoading(true);
      const answer = await fetchBoard(
        { stationId, direction, at, back: back * 60, minutes: (back + ahead) * 60 },
        { fetch: browserFetch, signal: abort.signal },
      );
      if (abort.signal.aborted) return;
      lastRead.current = { ...lastRead.current, running: false };
      setEnded((count) => count + 1);
      setLoading(false);
      setHeld((last) =>
        answer.kind === "ok"
          ? { key, board: answer.board, span: { back, ahead }, failure: null }
          : {
              ...(last.key === key ? last : { board: null, span: null }),
              key,
              failure: answer.kind,
            },
      );
    };
    const asked = lastRead.current.want === want;
    const since = performance.now() - lastRead.current.at;
    const wait = asked ? Math.max(0, BOARD_PAUSE_MS - since) : 0;
    const timer = setTimeout(() => void read().catch(() => undefined), wait);
    return () => clearTimeout(timer);
  }, [stationId, direction, key, at, back, ahead, tries, ended]);
  useEffect(() => () => lastRead.current.abort?.abort(), []);
  const { failure } = held;
  useEffect(() => {
    if (failure === null || failure === "not-found" || failure === "not-configured") return;
    void ended;
    const timer = setTimeout(() => {
      if (!lastRead.current.running) setTries((count) => count + 1);
    }, BOARD_RETRY_MS);
    return () => clearTimeout(timer);
  }, [failure, ended]);
  const retry = useCallback(() => setTries((count) => count + 1), []);
  const mine = held.key === key;
  return {
    board: mine ? held.board : null,
    span: mine ? held.span : null,
    loading,
    failure: mine ? failure : null,
    retry,
  };
}

import { MAX_REACH_CALLS_IN_FLIGHT, REACH_TIMEOUT_MS } from "../router/motis.ts";

/** Clients that may wait for a reach call at once: as many as there are calls, so each is reached within one call. */
export const REACH_TURNS_WAITING_MAX = MAX_REACH_CALLS_IN_FLIGHT;
/** How long a client waits in line for a reach call: longer than the router may take for the reach it waits behind, all its calls together. */
export const REACH_TURN_WAIT_MS = REACH_TIMEOUT_MS + 1_000;

/** A turn: the function that ends it; `busy` when the line is full or the wait ran out; `client_busy` for a client that holds one. */
export type ReachTurn = (() => void) | "busy" | "client_busy";

interface Waiter {
  readonly client: string;
  readonly admit: () => void;
}

export interface ReachTurnsOptions {
  readonly calls?: number;
  readonly waitingMax?: number;
  readonly waitMs?: number;
}

/**
 * The router's reach calls, shared by every client, one per client at a time, running or waiting. A client that finds
 * every call taken waits in a short first come first served line, so a client that just had a call asks again behind
 * the ones that wait: clients that keep asking again cannot hold the calls against a client that waits. The line
 * holds as many as there are calls and waits longer than the router may take, so every client let in is reached; past
 * the line, or once its wait runs out or its request is given up, the client leaves it and the router is not asked.
 */
export class ReachTurns {
  readonly #calls: number;
  readonly #waitingMax: number;
  readonly #waitMs: number;
  readonly #line: Waiter[] = [];
  readonly #holding = new Set<string>();
  #running = 0;

  constructor({
    calls = MAX_REACH_CALLS_IN_FLIGHT,
    waitingMax = REACH_TURNS_WAITING_MAX,
    waitMs = REACH_TURN_WAIT_MS,
  }: ReachTurnsOptions = {}) {
    this.#calls = calls;
    this.#waitingMax = waitingMax;
    this.#waitMs = waitMs;
  }

  /** The turn at once when a call is free or the client is refused; a promise of it while the client waits in line. */
  enter(client: string, signal?: AbortSignal): ReachTurn | Promise<ReachTurn> {
    if (this.#holding.has(client)) return "client_busy";
    if (signal?.aborted) return "busy";
    if (this.#line.length === 0 && this.#running < this.#calls) return this.#take(client);
    if (this.#line.length >= this.#waitingMax) return "busy";
    this.#holding.add(client);
    return new Promise<ReachTurn>((resolve) => {
      const giveUp = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", giveUp);
        const at = this.#line.indexOf(waiter);
        if (at >= 0) this.#line.splice(at, 1);
        this.#holding.delete(client);
        resolve("busy");
      };
      const timer = setTimeout(giveUp, this.#waitMs);
      const waiter: Waiter = {
        client,
        admit: () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", giveUp);
          this.#holding.delete(client);
          resolve(this.#take(client));
        },
      };
      signal?.addEventListener("abort", giveUp, { once: true });
      this.#line.push(waiter);
    });
  }

  running(): number {
    return this.#running;
  }

  waiting(): number {
    return this.#line.length;
  }

  #take(client: string): () => void {
    this.#running += 1;
    this.#holding.add(client);
    let left = false;
    return () => {
      if (left) return;
      left = true;
      this.#running -= 1;
      this.#holding.delete(client);
      this.#admitNext();
    };
  }

  #admitNext(): void {
    while (this.#running < this.#calls) {
      const next = this.#line.shift();
      if (!next) return;
      next.admit();
    }
  }
}

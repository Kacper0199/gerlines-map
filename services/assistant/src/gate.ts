import type { ErrorCode } from "@gerlines/assistant-contract";
import type { AssistantConfig } from "./config.ts";
import { costUsd, estimatedCall, type SpendLedger } from "./usage.ts";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SESSION_MS = 12 * 60 * MINUTE_MS;
/** The least USD kept free under a cap for each running turn; a stopped call of a dear model reserves its own cost. */
export const TURN_RESERVE_USD = 0.1;
/** Recorded answers cost nothing and stream for about two seconds: this many run at once for everyone. */
export const RECORDED_CONCURRENT = 64;
/** Recorded answers one client may have running at once. */
export const RECORDED_PER_CLIENT_AT_ONCE = 2;

/**
 * The line to log at start when recorded answers are counted per client but no proxy is trusted: behind a proxy every
 * visitor then has the proxy's address and shares its two answers at once. Null when there is nothing to warn of.
 */
export function recordedClientsWarning(
  mode: string,
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  if (mode !== "recorded" || (env.ASSISTANT_TRUSTED_PROXIES ?? "").trim() !== "") return null;
  return `ASSISTANT_TRUSTED_PROXIES is not set: recorded answers are counted per peer address, ${RECORDED_PER_CLIENT_AT_ONCE} at once each; behind a proxy every visitor shares the proxy's`;
}

export type Admission =
  | { readonly ok: true; release(): void }
  | { readonly ok: false; readonly code: ErrorCode; readonly retryAfterSeconds: number | null };

export interface Asker {
  /** The client's address as the proxy gives it, or a fixed word when there is none. */
  readonly client: string;
  readonly session: string;
}

function refused(code: ErrorCode, retryAfterMs: number | null): Admission {
  return {
    ok: false,
    code,
    retryAfterSeconds: retryAfterMs === null ? null : Math.max(1, Math.ceil(retryAfterMs / 1000)),
  };
}

/**
 * The code gate in front of every model call: the kill switch, the budget, the limits per client,
 * per session and for everyone, and the turns that may run at once. It holds times and counts in
 * memory, keyed by the client and the session, and nothing of a question.
 */
export class Gate {
  private readonly config: AssistantConfig;
  private readonly spend: SpendLedger;
  private readonly now: () => number;
  private readonly clients = new Map<string, number[]>();
  private readonly sessions = new Map<string, { first: number; count: number }>();
  private everyone: number[] = [];
  private running = 0;
  private readonly runningOf = new Map<string, number>();
  private readonly turnReserve: number;

  constructor(config: AssistantConfig, spend: SpendLedger, now: () => number = Date.now) {
    this.config = config;
    this.spend = spend;
    this.now = now;
    this.everyone = spend.liveTurnsSince(now() - DAY_MS);
    const { models, prices } = config;
    const stopped =
      costUsd(estimatedCall("router", models.router), prices) +
      costUsd(estimatedCall("answerer", models.answerer), prices);
    this.turnReserve = Math.max(TURN_RESERVE_USD, stopped);
  }

  /** Why no model may be called now, or null. */
  off(): "disabled" | "budget_spent" | null {
    if (!this.config.enabled) return "disabled";
    if (this.config.mode !== "live") return null;
    const reserved = (this.running + 1) * this.turnReserve;
    const cap = this.config.hardCapUsd;
    if (cap !== null && this.spend.totalUsd() + reserved > cap) return "budget_spent";
    const month = this.spend.monthUsd(new Date(this.now()));
    return month + reserved > this.config.budgetMonthUsd ? "budget_spent" : null;
  }

  admit(asker: Asker): Admission {
    const now = this.now();
    const off = this.off();
    if (off !== null) return refused(off, off === "disabled" ? null : DAY_MS);
    this.prune(now);
    return this.config.mode === "recorded"
      ? this.admitRecorded(asker, now)
      : this.admitLive(asker, now);
  }

  private admitLive(asker: Asker, now: number): Admission {
    const limits = this.config.limits;
    const session = this.sessions.get(asker.session);
    if (session && session.count >= limits.perSession) {
      return refused("session_limit", session.first + SESSION_MS - now);
    }
    const asked = this.clients.get(asker.client) ?? [];
    const lastMinute = asked.filter((time) => time > now - MINUTE_MS);
    if (lastMinute.length >= limits.perClientMinute) {
      return refused("rate_limited", (lastMinute[0] ?? now) + MINUTE_MS - now);
    }
    if (asked.length >= limits.perClientDay) {
      return refused("rate_limited", (asked[0] ?? now) + DAY_MS - now);
    }
    if (this.everyone.length >= limits.perDay) {
      return refused("budget_spent", (this.everyone[0] ?? now) + DAY_MS - now);
    }
    if (this.running >= limits.concurrent) return refused("busy", 5_000);
    this.clients.set(asker.client, [...asked, now]);
    this.sessions.set(asker.session, {
      first: session?.first ?? now,
      count: (session?.count ?? 0) + 1,
    });
    this.everyone.push(now);
    return this.started();
  }

  /**
   * Recorded answers cost nothing, so they have limits of their own: so many a minute and two at
   * once for a client, and `RECORDED_CONCURRENT` at once for everyone. The limits for everyone in a
   * day, for a session and the model's turns at once guard the model budget and do not apply.
   */
  private admitRecorded(asker: Asker, now: number): Admission {
    const limits = this.config.limits;
    const asked = (this.clients.get(asker.client) ?? []).filter((time) => time > now - MINUTE_MS);
    if (asked.length >= limits.recordedPerClientMinute) {
      return refused("rate_limited", (asked[0] ?? now) + MINUTE_MS - now);
    }
    if (
      this.running >= RECORDED_CONCURRENT ||
      (this.runningOf.get(asker.client) ?? 0) >= RECORDED_PER_CLIENT_AT_ONCE
    ) {
      return refused("busy", 5_000);
    }
    this.clients.set(asker.client, [...asked, now]);
    return this.started(asker.client);
  }

  private started(client?: string): Admission {
    this.running += 1;
    if (client !== undefined) this.runningOf.set(client, (this.runningOf.get(client) ?? 0) + 1);
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        this.running -= 1;
        if (client === undefined) return;
        const left = (this.runningOf.get(client) ?? 1) - 1;
        if (left > 0) this.runningOf.set(client, left);
        else this.runningOf.delete(client);
      },
    };
  }

  private prune(now: number): void {
    this.everyone = this.everyone.filter((time) => time > now - DAY_MS);
    for (const [client, asked] of this.clients) {
      const kept = asked.filter((time) => time > now - DAY_MS);
      if (kept.length === 0) this.clients.delete(client);
      else this.clients.set(client, kept);
    }
    for (const [id, session] of this.sessions) {
      if (session.first <= now - SESSION_MS) this.sessions.delete(id);
    }
  }
}

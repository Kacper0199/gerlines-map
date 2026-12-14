import { createHash, timingSafeEqual } from "node:crypto";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import { ConfigurationError } from "./config.ts";
import { ASSISTANT_BUDGETS, JOURNEY_CLIENT_IN_FLIGHT_MAX } from "./limits.ts";
import { clientAddress, limiterKey, type TrustedProxies } from "./search/client-address.ts";
import { fixedWindowLimiter, type RateLimiter } from "./search/rate-limit.ts";

export const TRUST_NOBODY: TrustedProxies = { has: () => false };

/** The named client class of the assistant service (docs/assistant.md section 5.3). */
export const ASSISTANT_CLASS = "assistant";
export const CLIENT_KEY_MIN_LENGTH = 32;
const CLIENT_KEY = /^[A-Za-z0-9_-]{32,256}$/;
const BEARER = /^Bearer ([A-Za-z0-9_-]{32,256})$/;
const BUDGET_MAX = 100_000;

export type BudgetName = keyof typeof ASSISTANT_BUDGETS;
export type ClassBudgets = Readonly<Record<BudgetName, number>>;

/**
 * A client the API knows by a shared key in the server environment, with budgets of its own. Its requests are
 * counted under `key`, which starts with NUL: no socket address and no header value holds one, so no visitor can
 * be counted as the class without its key.
 */
export interface ClientClass {
  readonly name: string;
  readonly key: string;
  readonly budgets: ClassBudgets;
  readonly digest: Buffer;
}

export interface ClientClasses {
  readonly classes: readonly ClientClass[];
}

const BUDGET_NAMES = Object.keys(ASSISTANT_BUDGETS) as BudgetName[];

function digestOf(text: string): Buffer {
  return createHash("sha256").update(text, "utf8").digest();
}

function budgetsOf(text: string | undefined): ClassBudgets {
  const budgets: Record<BudgetName, number> = { ...ASSISTANT_BUDGETS };
  const named = new Set<string>();
  const entries = (text ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  for (const entry of entries) {
    const [name = "", value = ""] = entry.split("=").map((part) => part.trim());
    if (!(BUDGET_NAMES as string[]).includes(name)) {
      throw new ConfigurationError(
        `API_ASSISTANT_LIMITS names ${name}, not one of ${BUDGET_NAMES.join(", ")}`,
      );
    }
    if (named.has(name)) {
      throw new ConfigurationError(`API_ASSISTANT_LIMITS names ${name} twice`);
    }
    named.add(name);
    const budget = /^\d{1,6}$/.test(value) ? Number(value) : Number.NaN;
    const max = name === "journeysInFlight" ? JOURNEY_CLIENT_IN_FLIGHT_MAX : BUDGET_MAX;
    if (!Number.isInteger(budget) || budget < 1 || budget > max) {
      throw new ConfigurationError(
        `API_ASSISTANT_LIMITS ${name} must be a whole number from 1 to ${max}`,
      );
    }
    budgets[name as BudgetName] = budget;
  }
  return budgets;
}

/**
 * The assistant's client class from `API_ASSISTANT_KEY` (32 to 256 letters, digits, hyphens or underscores, such
 * as the output of `openssl rand -hex 32`) and `API_ASSISTANT_LIMITS` (`route=n` pairs over the names of
 * `ASSISTANT_BUDGETS`, each a minute's budget except `journeysInFlight`); null, every client public, while no key is
 * set. Only the key's SHA-256 is kept, and no message names the key.
 */
export function clientClassesFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): ClientClasses | null {
  const key = env.API_ASSISTANT_KEY?.trim() ?? "";
  if (key === "") {
    if (env.API_ASSISTANT_LIMITS?.trim()) {
      throw new ConfigurationError("API_ASSISTANT_LIMITS is set without API_ASSISTANT_KEY");
    }
    return null;
  }
  if (!CLIENT_KEY.test(key)) {
    throw new ConfigurationError(
      `API_ASSISTANT_KEY must be ${CLIENT_KEY_MIN_LENGTH} to 256 letters, digits, hyphens or underscores (openssl rand -hex 32)`,
    );
  }
  return {
    classes: [
      {
        name: ASSISTANT_CLASS,
        key: `\u0000class:${ASSISTANT_CLASS}`,
        budgets: budgetsOf(env.API_ASSISTANT_LIMITS),
        digest: digestOf(key),
      },
    ],
  };
}

/**
 * The class whose key the request carries as `Authorization: Bearer <key>`, compared by SHA-256 in constant time;
 * null for any other request, which stays public. A wrong or unknown key is not refused: it is counted as the
 * address it came from, like a browser.
 */
export function classOf(
  context: Context,
  classes: ClientClasses | null | undefined,
): ClientClass | null {
  if (!classes || classes.classes.length === 0) return null;
  const match = BEARER.exec(context.req.header("authorization") ?? "");
  if (!match?.[1]) return null;
  const presented = digestOf(match[1]);
  return classes.classes.find((entry) => timingSafeEqual(entry.digest, presented)) ?? null;
}

/** The socket peer of the request: the visitor, or the proxy in front of the API. */
export function remoteAddress(context: Context): string {
  try {
    return getConnInfo(context).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}

export interface ClientSource {
  readonly trustedProxies?: TrustedProxies | undefined;
  readonly peerAddress?: ((context: Context) => string) | undefined;
  /** Named client classes with budgets of their own; every client is public without them. */
  readonly classes?: ClientClasses | null | undefined;
}

/** The limiter key of the client a request came from: its class's key, else `clientAddress`, then `limiterKey`. */
export function clientKeyOf({
  trustedProxies = TRUST_NOBODY,
  peerAddress = remoteAddress,
  classes,
}: ClientSource): (context: Context) => string {
  return (context) =>
    classOf(context, classes)?.key ??
    limiterKey(
      clientAddress(
        peerAddress(context),
        {
          cfConnectingIp: context.req.header("cf-connecting-ip"),
          forwardedFor: context.req.header("x-forwarded-for"),
        },
        trustedProxies,
      ),
    );
}

/**
 * The route's limiter with each client class counted apart under its own budget `budget`; public keys keep
 * `publicLimiter`, so a browser and the assistant never spend each other's budget.
 */
export function classedLimiter(
  publicLimiter: RateLimiter,
  classes: ClientClasses | null | undefined,
  budget: Exclude<BudgetName, "journeysInFlight">,
  windowMs: number,
  now: () => number,
): RateLimiter {
  if (!classes || classes.classes.length === 0) return publicLimiter;
  const own = new Map(
    classes.classes.map((entry) => [
      entry.key,
      fixedWindowLimiter({ limit: entry.budgets[budget], windowMs, now, maxKeys: 1 }),
    ]),
  );
  return { hit: (key) => (own.get(key) ?? publicLimiter).hit(key) };
}

/** Journeys a key may have running at once: its class's `journeysInFlight`, else a browser key's three. */
export function journeysInFlightOf(key: string, classes: ClientClasses | null | undefined): number {
  return (
    classes?.classes.find((entry) => entry.key === key)?.budgets.journeysInFlight ??
    JOURNEY_CLIENT_IN_FLIGHT_MAX
  );
}

/** Counts the request against the client's budget: null when allowed, else a 429 with Retry-After. */
export function refuseOverLimit(
  context: Context,
  limiter: RateLimiter,
  key: string,
): Response | null {
  const decision = limiter.hit(key);
  if (decision.allowed) return null;
  context.header("Retry-After", String(decision.retryAfterS));
  context.header("Cache-Control", "no-store");
  return context.json({ error: "rate_limited" }, 429);
}

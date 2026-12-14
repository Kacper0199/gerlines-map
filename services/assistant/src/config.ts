import { userAgent } from "@gerlines/schema";

export const SERVICE_VERSION = "0.1.0";
export const DEFAULT_PORT = 8921;
export const DEFAULT_API_URL = "http://127.0.0.1:8787";

/** The hosted provider as `ASSISTANT_PROVIDER` names it, and the variable that holds its key. */
export const HOSTED_PROVIDER = "anthropic";
export const PROVIDER_KEY_ENV = "ANTHROPIC_API_KEY";

/** The model ids of the two roles when the environment names none. */
export const DEFAULT_MODELS = {
  router: "claude-haiku-5-5",
  answerer: "claude-sonnet-5-5",
} as const;

/** USD per million tokens. */
export interface Price {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export const DEFAULT_PRICES: Readonly<Record<string, Price>> = {
  [DEFAULT_MODELS.router]: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  [DEFAULT_MODELS.answerer]: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
};

/** The price a model without an entry is counted at, so an unknown model never looks free. */
export const UNKNOWN_MODEL_PRICE: Price = {
  input: 5,
  output: 25,
  cacheRead: 0.5,
  cacheWrite: 6.25,
};

export type ProviderConfig =
  | { readonly kind: "hosted"; readonly apiKey: string }
  | {
      readonly kind: "openai-compatible";
      readonly baseUrl: string;
      readonly apiKey: string | undefined;
    };

export interface Limits {
  /** Questions of one client in a minute and in a day. */
  readonly perClientMinute: number;
  readonly perClientDay: number;
  /** Questions of one session of a tab. */
  readonly perSession: number;
  /** Questions of everyone in a day, in live mode. */
  readonly perDay: number;
  /** Recorded answers of one client in a minute. */
  readonly recordedPerClientMinute: number;
  /** Turns that call a model at the same time. */
  readonly concurrent: number;
  /** Model steps, tool calls and journey searches of one question, and its whole time. */
  readonly steps: number;
  readonly toolCalls: number;
  readonly journeyCalls: number;
  readonly turnMs: number;
}

export interface AssistantConfig {
  readonly host: string;
  readonly port: number;
  readonly apiUrl: string;
  /** The key of the assistant's client class at the API (`API_ASSISTANT_KEY` there too); none: a public client. */
  readonly apiKey: string | undefined;
  readonly userAgent: string | undefined;
  /** The kill switch: false answers every chat request with `disabled`. */
  readonly enabled: boolean;
  /** `live` needs a provider; without one the service answers from recorded streams. */
  readonly mode: "live" | "recorded";
  readonly provider: ProviderConfig | null;
  readonly models: { readonly router: string; readonly answerer: string };
  readonly prices: Readonly<Record<string, Price>>;
  readonly limits: Limits;
  /** USD a calendar month may cost; spent means `budget_spent` until the next month. */
  readonly budgetMonthUsd: number;
  /** USD the usage file may ever hold, for a fixed credit; null for none. */
  readonly hardCapUsd: number | null;
  /** Origins beside the service's own host that may post a question from a browser. */
  readonly allowedOrigins: readonly string[];
  /** Where usage rows are appended, one JSON line per turn, without any text of a conversation. */
  readonly usageFile: string | null;
  readonly recordedDir: string;
  /** `live` gives settled text out at once and withdraws on a refusal; `held` waits for the whole draft. */
  readonly stream: "live" | "held";
  /** Milliseconds between the pieces of a live answer, each up to three words. */
  readonly wordDelayMs: number;
  /** Milliseconds between the events of a recorded answer. */
  readonly replayDelayMs: number;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

type Environment = Readonly<Record<string, string | undefined>>;

function value(env: Environment, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw ? raw : undefined;
}

function originOf(env: Environment, name: string, fallback: string): string {
  const raw = value(env, name) ?? fallback;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`${name} is not a URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError(`${name} must be an http or https URL`);
  }
  if (url.username || url.password) throw new ConfigError(`${name} must not carry a password`);
  return url.toString();
}

function integerOf(
  env: Environment,
  name: string,
  fallback: number,
  range: { min: number; max: number },
): number {
  const raw = value(env, name);
  if (raw === undefined) return fallback;
  if (!/^\d{1,9}$/.test(raw)) throw new ConfigError(`${name} must be a whole number`);
  const number = Number(raw);
  if (number < range.min || number > range.max) {
    throw new ConfigError(`${name} must be between ${range.min} and ${range.max}`);
  }
  return number;
}

function amountOf(env: Environment, name: string, fallback: number | null): number | null {
  const raw = value(env, name);
  if (raw === undefined) return fallback;
  if (!/^\d{1,6}(\.\d{1,4})?$/.test(raw)) throw new ConfigError(`${name} must be an amount in USD`);
  return Number(raw);
}

function choiceOf<T extends string>(
  env: Environment,
  name: string,
  choices: readonly T[],
  fallback: T,
): T {
  const raw = value(env, name)?.toLowerCase();
  if (raw === undefined) return fallback;
  const choice = choices.find((candidate) => candidate === raw);
  if (choice === undefined) throw new ConfigError(`${name} must be one of: ${choices.join(", ")}`);
  return choice;
}

function switchOf(env: Environment, name: string, fallback: boolean): boolean {
  const choices = ["on", "off", "1", "0", "true", "false"] as const;
  const raw = choiceOf(env, name, choices, fallback ? "on" : "off");
  return raw === "on" || raw === "1" || raw === "true";
}

function pricesOf(env: Environment): Readonly<Record<string, Price>> {
  const raw = value(env, "ASSISTANT_PRICES");
  if (raw === undefined) return DEFAULT_PRICES;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError("ASSISTANT_PRICES is not JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ConfigError("ASSISTANT_PRICES must be an object of model ids");
  }
  const prices: Record<string, Price> = { ...DEFAULT_PRICES };
  for (const [model, price] of Object.entries(parsed)) {
    const fields = price as Partial<Record<keyof Price, unknown>> | null;
    const numbers = (["input", "output", "cacheRead", "cacheWrite"] as const).map(
      (field) => fields?.[field],
    );
    if (!numbers.every((number) => typeof number === "number" && number >= 0)) {
      throw new ConfigError(`ASSISTANT_PRICES.${model} needs input, output, cacheRead, cacheWrite`);
    }
    const [input, output, cacheRead, cacheWrite] = numbers as number[];
    prices[model] = {
      input: input ?? 0,
      output: output ?? 0,
      cacheRead: cacheRead ?? 0,
      cacheWrite: cacheWrite ?? 0,
    };
  }
  return prices;
}

function providerOf(env: Environment): ProviderConfig | null {
  const kind = choiceOf(
    env,
    "ASSISTANT_PROVIDER",
    [HOSTED_PROVIDER, "openai-compatible", "none"],
    HOSTED_PROVIDER,
  );
  if (kind === "none") return null;
  if (kind === "openai-compatible") {
    const baseUrl = value(env, "ASSISTANT_OPENAI_BASE_URL");
    if (baseUrl === undefined) return null;
    return {
      kind,
      baseUrl: originOf(env, "ASSISTANT_OPENAI_BASE_URL", baseUrl).replace(/\/$/, ""),
      apiKey: value(env, "ASSISTANT_OPENAI_API_KEY"),
    };
  }
  const apiKey = value(env, PROVIDER_KEY_ENV);
  return apiKey === undefined ? null : { kind: "hosted", apiKey };
}

function userAgentOf(env: Environment): string | undefined {
  const appName = value(env, "APP_NAME");
  const contact = value(env, "APP_CONTACT");
  if (appName === undefined || contact === undefined) return undefined;
  try {
    return userAgent({ appName, version: SERVICE_VERSION, contact });
  } catch (error) {
    throw new ConfigError(`APP_NAME or APP_CONTACT cannot form a User-Agent: ${String(error)}`);
  }
}

/** The configuration from the environment. The provider key is its only secret and is never logged. */
export function configOf(env: Environment, recordedDir: string): AssistantConfig {
  const provider = providerOf(env);
  const asked = choiceOf(env, "ASSISTANT_MODE", ["auto", "live", "recorded"], "auto");
  if (asked === "live" && provider === null) {
    throw new ConfigError("ASSISTANT_MODE=live needs a model provider and its key");
  }
  const apiUrl = new URL(originOf(env, "GERLINES_API_URL", DEFAULT_API_URL)).origin;
  const mode = asked === "recorded" || provider === null ? "recorded" : "live";
  const usageFile = value(env, "ASSISTANT_USAGE_FILE") ?? null;
  if (mode === "live" && usageFile === null) {
    throw new ConfigError(
      "ASSISTANT_USAGE_FILE must be set in live mode: the budget and the day's count are kept in it across restarts",
    );
  }
  return {
    host: value(env, "ASSISTANT_HOST") ?? "127.0.0.1",
    port: integerOf(env, "ASSISTANT_PORT", DEFAULT_PORT, { min: 1, max: 65_535 }),
    apiUrl,
    apiKey: value(env, "API_ASSISTANT_KEY"),
    userAgent: userAgentOf(env),
    enabled: switchOf(env, "ASSISTANT_ENABLED", true),
    mode,
    provider: asked === "recorded" ? null : provider,
    models: {
      router: value(env, "ASSISTANT_ROUTER_MODEL") ?? DEFAULT_MODELS.router,
      answerer: value(env, "ASSISTANT_MODEL") ?? DEFAULT_MODELS.answerer,
    },
    prices: pricesOf(env),
    limits: {
      perClientMinute: integerOf(env, "ASSISTANT_PER_CLIENT_MINUTE", 6, { min: 1, max: 600 }),
      perClientDay: integerOf(env, "ASSISTANT_PER_CLIENT_DAY", 40, { min: 1, max: 100_000 }),
      perSession: integerOf(env, "ASSISTANT_PER_SESSION", 30, { min: 1, max: 10_000 }),
      perDay: integerOf(env, "ASSISTANT_PER_DAY", 80, { min: 1, max: 1_000_000 }),
      recordedPerClientMinute: integerOf(env, "ASSISTANT_RECORDED_PER_CLIENT_MINUTE", 30, {
        min: 1,
        max: 600,
      }),
      concurrent: integerOf(env, "ASSISTANT_CONCURRENT", 4, { min: 1, max: 64 }),
      steps: integerOf(env, "ASSISTANT_STEPS", 6, { min: 2, max: 12 }),
      toolCalls: integerOf(env, "ASSISTANT_TOOL_CALLS", 8, { min: 1, max: 20 }),
      journeyCalls: 1,
      turnMs: integerOf(env, "ASSISTANT_TURN_MS", 60_000, { min: 5_000, max: 300_000 }),
    },
    budgetMonthUsd: amountOf(env, "ASSISTANT_BUDGET_MONTH_USD", 30) ?? 30,
    hardCapUsd: amountOf(env, "ASSISTANT_HARD_CAP_USD", null),
    usageFile,
    allowedOrigins: (value(env, "ASSISTANT_ALLOWED_ORIGINS") ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter((origin) => origin !== ""),
    recordedDir: value(env, "ASSISTANT_RECORDED_DIR") ?? recordedDir,
    stream: choiceOf(env, "ASSISTANT_STREAM", ["live", "held"], "live"),
    wordDelayMs: integerOf(env, "ASSISTANT_WORD_DELAY_MS", 14, { min: 0, max: 200 }),
    replayDelayMs: integerOf(env, "ASSISTANT_REPLAY_DELAY_MS", 22, { min: 0, max: 2_000 }),
  };
}

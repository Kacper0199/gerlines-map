import {
  createAnthropic as createHosted,
  type AnthropicLanguageModelOptions as HostedOptions,
} from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { generateText, LanguageModel } from "ai";
import { type AssistantConfig, HOSTED_PROVIDER } from "./config.ts";

type ProviderOptions = NonNullable<Parameters<typeof generateText>[0]["providerOptions"]>;

const ROUTER_OPTIONS = {
  effort: "low",
  thinking: { type: "disabled" },
} satisfies HostedOptions;
const ANSWERER_OPTIONS = {
  effort: "low",
  fallbacks: "default",
} satisfies HostedOptions;

/** The two models of the service and what each call sends its provider beside the prompt. */
export interface Models {
  readonly router: LanguageModel;
  readonly answerer: LanguageModel;
  readonly routerOptions: ProviderOptions;
  readonly answererOptions: ProviderOptions;
  /** Options of a message after which the provider may cache the prompt; empty where none exists. */
  readonly cacheBreakpoint: ProviderOptions;
}

/**
 * The models from the configuration. The hosted provider gets low effort for both roles, no
 * thinking for the router, the server-side fallback for the answerer and cache breakpoints; an
 * OpenAI compatible base URL (a local model server, another hosted API) gets the portable calls
 * only.
 */
export function modelsOf(config: AssistantConfig): Models | null {
  const provider = config.provider;
  if (provider === null) return null;
  if (provider.kind === "openai-compatible") {
    const compatible = createOpenAICompatible({
      name: "compatible",
      baseURL: provider.baseUrl,
      ...(provider.apiKey === undefined ? {} : { apiKey: provider.apiKey }),
    });
    return {
      router: compatible(config.models.router),
      answerer: compatible(config.models.answerer),
      routerOptions: {},
      answererOptions: {},
      cacheBreakpoint: {},
    };
  }
  const hosted = createHosted({ apiKey: provider.apiKey });
  return {
    router: hosted(config.models.router),
    answerer: hosted(config.models.answerer),
    routerOptions: { [HOSTED_PROVIDER]: ROUTER_OPTIONS },
    answererOptions: { [HOSTED_PROVIDER]: ANSWERER_OPTIONS },
    cacheBreakpoint: { [HOSTED_PROVIDER]: { cacheControl: { type: "ephemeral" } } },
  };
}

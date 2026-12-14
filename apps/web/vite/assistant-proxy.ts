import type { Plugin } from "vite";

export const ASSISTANT_PROXY_PREFIX = "/assistant";
/** The assistant service of the local world (`pnpm world:up`), in recorded mode without a key. */
export const ASSISTANT_DEFAULT_TARGET = "http://127.0.0.1:8921";
const PROBE_PATH = "/assistant/v1/capabilities?locale=en";
const PROBE_TIMEOUT_MS = 1500;

/** Where `/assistant` goes: the variable when set, else the local world's service, so no dev page lacks the chat. */
export function assistantTarget(variable: string | undefined): string {
  return variable?.trim() ? variable.trim() : ASSISTANT_DEFAULT_TARGET;
}

export function assistantProxy(target: string) {
  return { [ASSISTANT_PROXY_PREFIX]: { target, changeOrigin: true } };
}

/** Says once at dev start when the assistant does not answer, so a page without suggestions has a named cause. */
export function assistantProbe(
  target: string,
  fetcher: typeof fetch = fetch,
  warnWith?: (line: string) => void,
): Plugin {
  return {
    name: "gerlines-assistant-probe",
    apply: "serve",
    configureServer(server) {
      const warn = warnWith ?? ((line: string) => server.config.logger.warn(line));
      void fetcher(`${target}${PROBE_PATH}`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
        .then((response) => {
          if (!response.ok) warn(assistantDown(target, `HTTP ${response.status}`));
        })
        .catch(() => warn(assistantDown(target, "no answer")));
    },
  };
}

export function assistantDown(target: string, reason: string): string {
  return `[gerlines] the assistant at ${target} is not reachable (${reason}): the chat shows its offline line. Start the world or set ASSISTANT_PROXY_TARGET.`;
}

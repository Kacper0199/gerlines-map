import { ASSISTANT_PATHS, assistantLocaleFor, Capabilities } from "@gerlines/assistant-contract";
import { create } from "zustand";
import type { FetchLike } from "../../search/search-client.ts";
import { assistantFetch } from "./fetch.ts";

export type CapabilityState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly data: Capabilities };

interface CapabilityStore {
  readonly state: CapabilityState;
  load(locale: string, fetcher?: FetchLike): Promise<void>;
}

export async function fetchCapabilities(
  locale: string,
  fetcher: FetchLike,
): Promise<CapabilityState> {
  try {
    const response = await fetcher(
      `${ASSISTANT_PATHS.capabilities}?locale=${assistantLocaleFor(locale)}`,
      {
        headers: { accept: "application/json" },
      },
    );
    if (!response.ok) return { status: "error" };
    const parsed = Capabilities.safeParse(await response.json());
    return parsed.success ? { status: "ready", data: parsed.data } : { status: "error" };
  } catch {
    return { status: "error" };
  }
}

let newest = 0;

export const useCapabilities = create<CapabilityStore>()((set, get) => ({
  state: { status: "loading" },
  load: async (locale, fetcher = assistantFetch) => {
    newest += 1;
    const mine = newest;
    if (get().state.status === "error") set({ state: { status: "loading" } });
    const state = await fetchCapabilities(locale, fetcher);
    if (mine === newest) set({ state });
  },
}));

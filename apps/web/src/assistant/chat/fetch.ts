import type { FetchLike } from "../../search/search-client.ts";

/** In development `?assistant=examples` plays the example streams of the contract package instead of the service. */
export const assistantFetch: FetchLike = async (input, init) => {
  if (import.meta.env.DEV) {
    const search = new URLSearchParams(globalThis.location?.search);
    if (search.get("assistant") === "examples") {
      const { exampleFetch } = await import("./example-fetch.ts");
      return exampleFetch(input, init);
    }
  }
  return globalThis.fetch(input, init);
};

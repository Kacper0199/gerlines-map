import type { SearchLine } from "@gerlines/schema/search";
import type { FetchLike } from "../../search/search-client.ts";

export type LineBoxFetch =
  | { readonly kind: "ok"; readonly bbox: SearchLine["bbox"] }
  | { readonly kind: "not-found" }
  | { readonly kind: "error" };

/** The box of a line, all an assistant's line action needs to show it on the map. */
export async function fetchLineBox(lineId: string, fetch: FetchLike): Promise<LineBoxFetch> {
  const { LineDetail, linePath } = await import("@gerlines/schema/lines");
  const response = await fetch(linePath(lineId), { headers: { accept: "application/json" } });
  if (response.status === 404) return { kind: "not-found" };
  if (!response.ok) return { kind: "error" };
  const parsed = LineDetail.safeParse(await response.json());
  return parsed.success ? { kind: "ok", bbox: parsed.data.line.bbox } : { kind: "error" };
}

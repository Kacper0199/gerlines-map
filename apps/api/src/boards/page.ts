import { createHash } from "node:crypto";
import { RefusedRequestError } from "./http.ts";

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

/** What the cursor belongs to: another filter or sort order makes it a cursor of another list. */
function listKey(list: object): string {
  return createHash("sha256").update(JSON.stringify(list)).digest("base64url").slice(0, 10);
}

/**
 * One page of an ordered list, after the item the cursor names. The list is built again for each page, so the cursor
 * holds the last item's id with its place: when the item is gone (a train arrived meanwhile) the page starts at its
 * place.
 */
export function pageOf<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  list: object,
  cursor: string | undefined,
  limit: number,
): Page<T> {
  const key = listKey(list);
  let start = 0;
  if (cursor !== undefined) {
    const match = /^([A-Za-z0-9_-]{10})\|(\d{1,7})\|(.+)$/su.exec(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (!match || match[1] !== key) {
      throw new RefusedRequestError("cursor", "a nextCursor of the same filters and sort");
    }
    const place = Number(match[2]);
    const found = items.findIndex((item) => idOf(item) === match[3]);
    start = found === -1 ? place : found + 1;
  }
  const page = items.slice(start, start + limit);
  const last = page.at(-1);
  const end = start + page.length;
  return {
    items: page,
    nextCursor:
      last !== undefined && end < items.length
        ? Buffer.from(`${key}|${end}|${idOf(last)}`).toString("base64url")
        : null,
  };
}

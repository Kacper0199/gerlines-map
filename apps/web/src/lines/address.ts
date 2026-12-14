/** `line=<id>` opens the view of a line, `lines=1` the explorer; a link carries one of the two. */
export const LINE_PARAM = "line";
export const LINES_PARAM = "lines";

const LINE_ID = /^[a-z0-9][a-z0-9-]*\.[a-z0-9-]+(\.[a-z0-9-]+)?$/;
const MAX_ID = 160;

export interface LinesAddress {
  readonly lineId: string | null;
  readonly explorer: boolean;
}

export function parseLinesAddress(search: string): LinesAddress {
  const params = new URLSearchParams(search);
  const raw = params.get(LINE_PARAM)?.trim().toLowerCase() ?? "";
  const lineId = raw.length <= MAX_ID && LINE_ID.test(raw) ? raw : null;
  return { lineId, explorer: lineId === null && params.get(LINES_PARAM) === "1" };
}

/** The address search with the lines view written in; every other parameter stays as it was. */
export function writeLinesAddress(search: string, address: LinesAddress): string {
  const own = new Set([LINE_PARAM, LINES_PARAM]);
  const parts = search
    .replace(/^\?/, "")
    .split("&")
    .filter((part) => part !== "" && !own.has(part.split("=")[0] ?? ""));
  if (address.lineId !== null) parts.push(`${LINE_PARAM}=${encodeURIComponent(address.lineId)}`);
  else if (address.explorer) parts.push(`${LINES_PARAM}=1`);
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

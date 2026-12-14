import type { BoardDirection, StationBoard } from "@gerlines/schema/station-board";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const loadBoardSchema = () => import("@gerlines/schema/station-board");

/** Rows of one request; a longer window is read page by page. */
const PAGE = 200;
const PAGES_MAX = 8;

export interface BoardRequest {
  readonly stationId: string;
  readonly direction: BoardDirection;
  /** The instant the board is known at, from the map's clock; null asks for the server's present. */
  readonly at: number | null;
  /** Minutes before `at` the window starts. */
  readonly back: number;
  readonly minutes: number;
}

export type BoardFailure =
  | "not-configured"
  | "not-found"
  | "no-timetable"
  | "unavailable"
  | "unreachable"
  | "unreadable";

export type BoardFetch =
  | { readonly kind: "ok"; readonly board: StationBoard }
  | { readonly kind: BoardFailure };

export function boardUrl(request: BoardRequest, cursor: string | null): string {
  const query = new URLSearchParams();
  if (request.at !== null) query.set("at", new Date(request.at).toISOString());
  if (request.at !== null && request.back > 0) {
    query.set("from", new Date(request.at - request.back * 60_000).toISOString());
  }
  query.set("direction", request.direction);
  query.set("minutes", String(request.minutes));
  query.set("limit", String(PAGE));
  if (cursor !== null) query.set("cursor", cursor);
  return `/api/v1/stations/${encodeURIComponent(request.stationId)}/board?${query}`;
}

async function failureOf(response: Response): Promise<BoardFailure> {
  const body: unknown = await response.json().catch(() => null);
  const code =
    typeof body === "object" && body !== null && "error" in body
      ? (body as { error: unknown }).error
      : null;
  if (code === "not_configured") return "not-configured";
  if (code === "no_timetable") return "no-timetable";
  return response.status === 404 ? "not-found" : "unavailable";
}

/** The whole window of a board, its pages joined; an aborted read throws. */
export async function fetchBoard(
  request: BoardRequest,
  { fetch, signal }: { fetch: FetchLike; signal?: AbortSignal },
): Promise<BoardFetch> {
  const schema = loadBoardSchema();
  schema.catch(() => undefined);
  let first: StationBoard | null = null;
  const rows: StationBoard["rows"] = [];
  let cursor: string | null = null;
  for (let page = 0; page < PAGES_MAX; page += 1) {
    let response: Response;
    let body: unknown;
    try {
      response = await fetch(boardUrl(request, cursor), {
        headers: { accept: "application/json" },
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) return { kind: await failureOf(response) };
      body = await response.json();
    } catch (error) {
      if (signal?.aborted) throw error;
      return { kind: "unreachable" };
    }
    const parsed = await schema.then(
      ({ StationBoard }) => StationBoard.safeParse(body),
      () => null,
    );
    if (!parsed?.success) return { kind: "unreadable" };
    first ??= parsed.data;
    rows.push(...parsed.data.rows);
    cursor = parsed.data.nextCursor;
    if (cursor === null) break;
  }
  return first === null
    ? { kind: "unreadable" }
    : { kind: "ok", board: { ...first, rows, nextCursor: cursor } };
}

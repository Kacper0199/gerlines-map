import WebSocket from "ws";
import type { Clock } from "../clock.ts";
import { type FetchRequest, type FetchResult, fetchPayload } from "../fetch/http-fetch.ts";

const HANDSHAKE = JSON.stringify({ type: "HANDSHAKE", revision: null });
/** What the site may send before the revision, over all its messages. */
export const HANDSHAKE_MAX_BYTES = 1024 * 1024;
const REGIONS = ["MITTE", "NORD", "OST", "SUED", "SUEDOST", "SUEDWEST", "WEST"] as const;

/** The filter the public map sends when nothing is narrowed: every region and kind, what is in force now. */
export function mapFilter() {
  return {
    baustellenAktiv: true,
    baustellenNurTotalsperrung: false,
    betriebsstellen: [],
    regionalbereiche: REGIONS,
    stoerungenAktiv: true,
    streckennummern: [],
    streckenruhenAktiv: true,
    wirkungsdauer: 0,
    zeitraum: { type: "ROLLIEREND", stunden: 2 },
  };
}

export function revisionOf(message: string): number | null {
  if (!message.startsWith("{")) return null;
  let parsed: { revision?: unknown };
  try {
    parsed = JSON.parse(message);
  } catch {
    return null;
  }
  const { revision } = parsed;
  return typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0
    ? revision
    : null;
}

/**
 * The revision the map asks for first, over its WebSocket, with the project's User-Agent on the handshake. A frame
 * that declares more than `HANDSHAKE_MAX_BYTES` ends the connection before its payload is read, and compression is off,
 * so a small frame cannot grow.
 */
export function currentRevision(
  origin: string,
  userAgent: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = new URL("/api/websocket", origin);
    url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
    const socket = new WebSocket(url, {
      headers: { "user-agent": userAgent },
      maxPayload: HANDSHAKE_MAX_BYTES,
      perMessageDeflate: false,
      followRedirects: false,
    });
    let received = 0;
    const settle = (act: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", aborted);
      socket.terminate();
      act();
    };
    const refuse = (message: string) => settle(() => reject(new Error(message)));
    const aborted = () => refuse("aborted");
    const timer = setTimeout(() => refuse("no revision before the deadline"), timeoutMs);
    signal?.addEventListener("abort", aborted, { once: true });
    if (signal?.aborted) aborted();
    socket.on("open", () => socket.send(HANDSHAKE));
    socket.on("message", (data: Buffer, binary) => {
      received += data.length;
      if (received > HANDSHAKE_MAX_BYTES) return refuse("the handshake is too large");
      const revision = binary ? null : revisionOf(data.toString("utf8"));
      if (revision !== null) settle(() => resolve(revision));
    });
    socket.on("error", (error: NodeJS.ErrnoException) =>
      refuse(
        error.code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
          ? "the handshake is too large"
          : "the WebSocket was refused",
      ),
    );
    socket.on("close", () => refuse("the WebSocket closed without a revision"));
  });
}

/**
 * One answer as the map of strecken.info loads it: the revision over the WebSocket, then the POST with the map's
 * own filter. A refused handshake is a failure and sends no POST; nothing is tried a second time.
 */
export async function exchangeStreckenInfo(
  request: FetchRequest,
  clock: Clock,
  signal?: AbortSignal,
): Promise<FetchResult> {
  const startedAt = clock.now();
  let revision: number;
  try {
    revision = await currentRevision(
      new URL(request.url).origin,
      request.headers["user-agent"] ?? "",
      request.headersTimeoutMs,
      signal,
    );
  } catch (error) {
    return {
      kind: "failure",
      reason: signal?.aborted ? "aborted" : "network",
      message: `strecken.info handshake: ${error instanceof Error ? error.message : "refused"}`,
      startedAt,
      durationMs: clock.now() - startedAt,
    };
  }
  const result = await fetchPayload(
    {
      ...request,
      method: "POST",
      headers: { ...request.headers, "content-type": "application/json" },
      body: JSON.stringify({ filter: mapFilter(), revision }),
    },
    clock,
    signal,
  );
  return { ...result, startedAt, durationMs: clock.now() - startedAt };
}

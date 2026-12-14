/** The window a playback plays: the playback base, the hour's start and the revision its frames come from. */
export interface PlaybackWindowRef {
  readonly base: string;
  readonly start: number;
  readonly revision: string;
}

export type PlaybackKeyFetch<T> =
  | ({ readonly kind: "ok" } & T)
  | { readonly kind: "not-found" }
  /** The hour was rendered without its frame keys: whether it draws the train is not known. */
  | { readonly kind: "no-keys" }
  | { readonly kind: "error" };

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface Held {
  readonly window: PlaybackWindowRef;
  readonly key: number;
  readonly tripInstanceId: string;
}

const TRIP_INSTANCE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HELD_MAX = 500;
/** Answers by window and key, and by window and trip: key numbers of neighbouring hours overlap. */
const byKey = new Map<string, Held>();
const byTrip = new Map<string, Held>();

const windowId = (window: PlaybackWindowRef) => `${window.start}/${window.revision}`;
const tripId = (window: PlaybackWindowRef, trip: string) => `${windowId(window)}/${trip}`;
const keyId = (window: PlaybackWindowRef, key: number) => `${windowId(window)}/${key}`;

function hold(entry: Held): void {
  const id = keyId(entry.window, entry.key);
  byKey.delete(id);
  byKey.set(id, entry);
  byTrip.set(tripId(entry.window, entry.tripInstanceId), entry);
  while (byKey.size > HELD_MAX) {
    const oldest = byKey.keys().next().value;
    if (oldest === undefined) break;
    const gone = byKey.get(oldest);
    byKey.delete(oldest);
    if (gone) byTrip.delete(tripId(gone.window, gone.tripInstanceId));
  }
}

/** The trip a frame key of this window was found to stand for, null when not asked yet. */
export function heldTripInWindow(window: PlaybackWindowRef, key: number): string | null {
  return byKey.get(keyId(window, key))?.tripInstanceId ?? null;
}

/** Forgets every answer. */
export function clearPlaybackKeys(): void {
  byKey.clear();
  byTrip.clear();
}

function answerOf(body: unknown): { key: number; tripInstanceId: string } | null {
  const data = (body as { data?: { key?: unknown; tripInstanceId?: unknown } } | null)?.data;
  const key = data?.key;
  const trip = data?.tripInstanceId;
  if (!(Number.isInteger(key) && typeof trip === "string" && TRIP_INSTANCE.test(trip))) return null;
  return { key: key as number, tripInstanceId: trip };
}

async function ask(
  url: string,
  fetch: FetchLike,
  signal?: AbortSignal,
): Promise<PlaybackKeyFetch<{ key: number; tripInstanceId: string }>> {
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      ...(signal ? { signal } : {}),
    });
    if (response.status === 404) {
      const body = (await response.json().catch(() => null)) as {
        error?: { code?: unknown };
      } | null;
      return body?.error?.code === "NO_KEYS" ? { kind: "no-keys" } : { kind: "not-found" };
    }
    if (!response.ok) return { kind: "error" };
    const answer = answerOf(await response.json());
    return answer ? { kind: "ok", ...answer } : { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

export interface PlaybackKeyOptions {
  readonly fetch: FetchLike;
  readonly signal?: AbortSignal;
}

/** `keys/<key>` of the window's revision: the trip instance a frame key of that hour stands for. */
export async function fetchTripOfKey(
  window: PlaybackWindowRef,
  key: number,
  { fetch, signal }: PlaybackKeyOptions,
): Promise<PlaybackKeyFetch<{ tripInstanceId: string }>> {
  const held = byKey.get(keyId(window, key));
  if (held) return { kind: "ok", tripInstanceId: held.tripInstanceId };
  const result = await ask(`${window.base}/w/${windowId(window)}/keys/${key}`, fetch, signal);
  if (result.kind !== "ok") return result;
  if (result.key !== key) return { kind: "error" };
  hold({ window, key, tripInstanceId: result.tripInstanceId });
  return { kind: "ok", tripInstanceId: result.tripInstanceId };
}

/** `trips/<id>` of the window's revision: the frame key a trip instance has in that hour. */
export async function fetchKeyOfTrip(
  window: PlaybackWindowRef,
  tripInstanceId: string,
  { fetch, signal }: PlaybackKeyOptions,
): Promise<PlaybackKeyFetch<{ key: number }>> {
  const trip = tripInstanceId.toLowerCase();
  const held = byTrip.get(tripId(window, trip));
  if (held) return { kind: "ok", key: held.key };
  const result = await ask(`${window.base}/w/${windowId(window)}/trips/${trip}`, fetch, signal);
  if (result.kind !== "ok") return result;
  if (result.tripInstanceId !== trip) return { kind: "error" };
  hold({ window, key: result.key, tripInstanceId: trip });
  return { kind: "ok", key: result.key };
}

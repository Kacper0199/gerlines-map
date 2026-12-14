import {
  REACH_MAX_MINUTES,
  type ReachResponse,
  type ReachStation,
  reachDeparture,
} from "@gerlines/schema/reach";
import { localDate } from "@gerlines/schema/service-day";
import type { AnswerSource } from "@gerlines/schema/sources";
import { type IndexSources, ROUTER_TIMETABLE_SOURCE } from "../journeys/sources.ts";
import { TRAIN_CATEGORY_CODES, transitModesFor } from "../router/categories.ts";
import {
  type MotisReachable,
  REACH_TIMEOUT_MS,
  type ReachRequest,
  RouterRejectedError,
  RouterUnavailableError,
} from "../router/motis.ts";
import { foldText } from "../search/fold.ts";
import { metresApart, SAME_PLACE_M, samePlace } from "../search/same-place.ts";
import { displayNameUses } from "../search/sources.ts";
import { sourcesBlock } from "../stats/source-catalog.ts";

export const REACH_CACHE_ENTRIES = 40;
export const REACH_CACHE_MS = 30 * 60_000;
const MINUTE_MS = 60_000;
const TOO_FAR = /maxTravelTime too large \(\d+ > (\d+)\)/;

export interface ReachPlace {
  readonly id: string;
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
}

/** The search index, which names the stations, is not loaded yet. */
export class IndexLoadingError extends Error {
  override readonly name = "IndexLoadingError";
}

export interface ReachContext {
  readonly ask: (request: ReachRequest) => Promise<MotisReachable>;
  readonly datasetTag: string;
  readonly elapsed: () => number;
  /** The station a DELFI stop id belongs to; null when it is none of the timetable's rail stations. */
  readonly placeOfStop: (stopId: string) => ReachPlace | null;
  readonly indexLoaded: () => boolean;
  readonly routableStop: (stopId: string) => string | null;
  readonly indexSources: () => IndexSources | null;
}

const QUALIFIER = / \([^()]*\)$/;

/** The name without a qualifier at its end, such as the (FlixTrain) of a second record of one station. */
function plainName(name: string): string {
  return name.replace(QUALIFIER, "");
}

function nearby(a: Pick<ReachPlace, "lon" | "lat">, b: Pick<ReachPlace, "lon" | "lat">): boolean {
  return metresApart(a, b) <= SAME_PLACE_M;
}

function plainSamePlace(a: ReachPlace, b: ReachPlace): boolean {
  return samePlace({ ...a, name: plainName(a.name) }, { ...b, name: plainName(b.name) });
}

const placeOf = ([id, name, lon, lat]: ReachStation): ReachPlace => ({ id, name, lon, lat });

const arrivesFirst = (a: ReachStation, b: ReachStation) =>
  a[4] < b[4] || (a[4] === b[4] && a[5] < b[5]);

/** Two records of one station as one, under the plainer name and with the earliest arrival. */
function joined(a: ReachStation, b: ReachStation): ReachStation {
  const first = arrivesFirst(b, a) ? b : a;
  const plain = b[1].length < a[1].length ? b : a;
  return [plain[0], plain[1], plain[2], plain[3], first[4], first[5]];
}

/** Every station once; further records of the origin go. */
function foldPlaces(stations: Iterable<ReachStation>, origin: ReachPlace | null): ReachStation[] {
  const byName = new Map<string, ReachStation[]>();
  for (const station of stations) {
    const place = placeOf(station);
    if (origin && plainSamePlace(place, origin)) continue;
    const key = foldText(plainName(place.name));
    const group = byName.get(key) ?? [];
    const at = group.findIndex((held) => nearby(placeOf(held), place));
    const held = group[at];
    if (held) group[at] = joined(held, station);
    else group.push(station);
    byName.set(key, group);
  }
  return [...byName.values()].flat();
}

/** The stations behind the router's stops, each once at its earliest, without the origin and walks alone. */
export function reachStations(
  answer: MotisReachable,
  tagPrefix: string,
  origin: ReachPlace | null,
  placeOfStop: ReachContext["placeOfStop"],
): ReachStation[] {
  const best = new Map<string, ReachStation>();
  for (const { place, duration, k } of answer.all) {
    if (k < 1 || !place.stopId?.startsWith(tagPrefix)) continue;
    const station = placeOfStop(place.stopId.slice(tagPrefix.length));
    if (station === null || station.id === origin?.id) continue;
    const held = best.get(station.id);
    const changes = k - 1;
    if (held && (held[4] < duration || (held[4] === duration && held[5] <= changes))) continue;
    best.set(station.id, [station.id, station.name, station.lon, station.lat, duration, changes]);
  }
  const order = new Intl.Collator("de");
  return foldPlaces(best.values(), origin).sort((a, b) => a[4] - b[4] || order.compare(a[1], b[1]));
}

/**
 * The reach of a station at a quarter hour. The router is asked once for the whole six hours and the answer is kept, so
 * a shorter time is cut from it; requests for the same station and quarter hour share one call. A router that allows
 * less is asked again for what it allows, and the answer says how far it goes.
 */
export class ReachService {
  readonly #context: ReachContext;
  readonly #held = new Map<string, { at: number; answer: Promise<ReachResponse> }>();
  #allowed = REACH_MAX_MINUTES;

  constructor(context: ReachContext) {
    this.#context = context;
  }

  async reach(from: string, atMs: number, maxMinutes: number): Promise<ReachResponse> {
    if (!this.#context.indexLoaded()) throw new IndexLoadingError("search index not loaded");
    const whole = await this.#whole(from, reachDeparture(atMs));
    const covered = Math.min(maxMinutes, whole.maxMinutes);
    return {
      ...whole,
      from: { ...whole.from, stopId: from },
      maxMinutes: covered,
      stations: whole.stations.filter((station) => station[4] <= covered),
    };
  }

  /** Whether `reach` would start a router call of its own, rather than answer from memory or share a running call. */
  asksRouter(from: string, atMs: number): boolean {
    if (!this.#context.indexLoaded()) return false;
    const held = this.#held.get(this.#keyOf(from, reachDeparture(atMs)));
    return !held || this.#context.elapsed() - held.at >= REACH_CACHE_MS;
  }

  #keyOf(from: string, departAt: number): string {
    return `${this.#context.placeOfStop(from)?.id ?? from} ${departAt}`;
  }

  #whole(from: string, departAt: number): Promise<ReachResponse> {
    const key = this.#keyOf(from, departAt);
    const now = this.#context.elapsed();
    const held = this.#held.get(key);
    this.#held.delete(key);
    if (held && now - held.at < REACH_CACHE_MS) {
      this.#held.set(key, held);
      return held.answer;
    }
    const entry = { at: now, answer: this.#read(from, departAt) };
    this.#held.set(key, entry);
    entry.answer.catch(() => {
      if (this.#held.get(key) === entry) this.#held.delete(key);
    });
    if (this.#held.size > REACH_CACHE_ENTRIES) {
      const oldest = this.#held.keys().next().value;
      if (oldest !== undefined) this.#held.delete(oldest);
    }
    return entry.answer;
  }

  async #read(from: string, departAt: number): Promise<ReachResponse> {
    const { datasetTag, placeOfStop, routableStop } = this.#context;
    const prefix = `${datasetTag}_`;
    const time = new Date(departAt).toISOString();
    const origin = placeOfStop(from);
    const id = origin?.id ?? null;
    const until = this.#context.elapsed() + REACH_TIMEOUT_MS;
    const found = await this.#ask(`${prefix}${from}`, time, until).catch((error: unknown) => {
      const missing = error instanceof RouterRejectedError && error.status === 404;
      const row = missing ? routableStop(from) : null;
      if (row === null) throw error;
      return this.#ask(`${prefix}${row}`, time, until);
    });
    const stations = reachStations(found.answer, prefix, origin, placeOfStop);
    const sources = this.#sources(departAt, stations);
    return {
      from: { stopId: from, id },
      departAt: time,
      maxMinutes: found.maxMinutes,
      stations,
      ...(sources ? { sources } : {}),
    };
  }

  /** One router call within what is left of the reach's one router timeout; none once it has run out. */
  async #ask(
    place: string,
    time: string,
    until: number,
    maxMinutes = this.#allowed,
  ): Promise<{ answer: MotisReachable; maxMinutes: number }> {
    const transitModes = transitModesFor(TRAIN_CATEGORY_CODES) ?? [];
    const timeoutMs = Math.floor(until - this.#context.elapsed());
    if (timeoutMs <= 0) throw new RouterUnavailableError("the reach ran out of time");
    try {
      const answer = await this.#context.ask({ place, time, maxMinutes, transitModes, timeoutMs });
      return { answer, maxMinutes };
    } catch (error) {
      const allowed =
        error instanceof RouterRejectedError ? Number(TOO_FAR.exec(error.message)?.[1]) : 0;
      if (!(allowed > 0 && allowed < maxMinutes)) throw error;
      this.#allowed = allowed;
      return this.#ask(place, time, until, allowed);
    }
  }

  #sources(departAt: number, stations: readonly ReachStation[]): AnswerSource[] | undefined {
    const index = this.#context.indexSources();
    const timetable = index?.data.timetable;
    const ids = stations.map(([id]) => id);
    try {
      return sourcesBlock(
        [
          {
            id: ROUTER_TIMETABLE_SOURCE,
            role: "router",
            version: this.#context.datasetTag,
            from: localDate(departAt),
            to: localDate(departAt + REACH_MAX_MINUTES * MINUTE_MS),
          },
          ...(timetable
            ? [{ id: timetable.sourceId, role: "timetable" as const, version: timetable.version }]
            : []),
          ...(index ? displayNameUses(ids, index.data) : []),
        ],
        index?.data.rows ?? new Map(),
      );
    } catch {
      return undefined;
    }
  }
}

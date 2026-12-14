import type { StopTimeObservation, TripObservation } from "@gerlines/schema";
import type { IrisStop } from "../db-apis/iris.ts";
import { IRIS_SOURCE, IrisPlans, ownString, parseIrisStopId } from "../realtime/iris.ts";
import type { IrisDecision, Matcher, MatchOutcome } from "../realtime/matcher.ts";

/** The link pass and its rules; raise the number when a rule or the matcher's IRIS rules change. */
export const LINK_PRODUCER = "signals-link@1";

export type LinkOutcome = "linked" | "contested" | "unplaced" | "unmatched";
export type LinkMethod = "train_number" | "stops_and_times";

/** Choices of the matcher the pass accepts as a link; a run chosen only by the kind IRIS names is contested. */
const ACCEPTED: ReadonlySet<IrisDecision> = new Set(["only_candidate", "more_stops"]);

/** Reasons of the matcher that mean competing trains it could not tell apart. */
const AMBIGUOUS: ReadonlySet<string> = new Set(["ambiguous_train_number", "ambiguous_candidates"]);

/** One IRIS stop as the pass links it (a row of `notice_link`). */
export interface LinkRow {
  /** The IRIS start date of the stop key, as `train_notice.service_date`. */
  readonly serviceDate: string;
  readonly stopKey: string;
  readonly outcome: LinkOutcome;
  readonly tripInstanceId: string | null;
  readonly stopIndex: number | null;
  readonly method: LinkMethod | null;
  readonly decidedBy: IrisDecision | null;
  readonly competitors: number;
  readonly reason: string | null;
  /** Epoch ms from which the match no longer changed, and not before the stop was first named. */
  readonly knownAt: number;
}

/** What a match decided: the outcome, the run and method, the reason or how the run was chosen. */
function outcomeKey(outcome: MatchOutcome, decidedBy: IrisDecision | null): string {
  if (outcome.kind === "matched") {
    return `matched|${outcome.run.instanceId}|${outcome.method}|${decidedBy ?? ""}`;
  }
  return `${outcome.kind}|${outcome.reason}`;
}

interface SeenStop {
  readonly eva: number;
  readonly firstAt: number;
}

/** A stop's planned times as the planned book held them after one answer. */
interface PlanState {
  readonly at: number;
  readonly arrival: number | null;
  readonly departure: number | null;
}

/** A trip's label as the planned book held it after one answer: what the matcher reads of it. */
interface LabelState {
  readonly at: number;
  readonly number: string | null;
  readonly category: string | null;
  readonly filter: string | null;
}

/** The last state at or before `at`, in a list ordered by time. */
function stateAt<T extends { readonly at: number }>(
  states: readonly T[] | undefined,
  at: number,
): T | null {
  let found: T | null = null;
  for (const state of states ?? []) {
    if (state.at > at) break;
    found = state;
  }
  return found;
}

/**
 * The IRIS answers of a window as the link pass reads them: the realtime processor's planned book (the planned side
 * of every stop, from plan answers and what change answers repeat), and, for every stop any answer named, its EVA and
 * the first answer that named it. Answers are added in observation order. The book merges what later answers say
 * into its first sighting, so after each answer the pass keeps every planned time and the label that changed, with
 * the answer's time: a match read as known at an instant then sees only what the answers fetched by then said.
 */
export class LinkBook {
  private readonly plans = new IrisPlans();
  private readonly stops = new Map<string, SeenStop>();
  private readonly trips = new Map<string, string[]>();
  private readonly planned = new Map<string, PlanState[]>();
  private readonly labels = new Map<string, LabelState[]>();

  add(stops: readonly IrisStop[], observedAt: number): void {
    for (const tripId of this.plans.add(stops, observedAt)) {
      const label = this.plans.labelOf(tripId);
      if (label === null) continue;
      const history = this.labels.get(tripId) ?? [];
      const last = history.at(-1);
      if (
        last?.number === label.number &&
        last.category === label.category &&
        last.filter === label.filter
      ) {
        continue;
      }
      history.push({
        at: observedAt,
        number: label.number,
        category: label.category,
        filter: label.filter,
      });
      this.labels.set(tripId, history);
    }
    for (const stop of stops) {
      if (stop.eva === null) continue;
      const key = parseIrisStopId(stop.id);
      if (!key) continue;
      if (!this.stops.has(stop.id)) {
        const id = ownString(stop.id);
        this.stops.set(id, { eva: stop.eva, firstAt: observedAt });
        const list = this.trips.get(key.tripId) ?? [];
        list.push(id);
        this.trips.set(ownString(key.tripId), list);
      }
      this.notePlan(stop.id, observedAt);
    }
  }

  /** Keeps the stop's planned times when this answer changed them. */
  private notePlan(id: string, observedAt: number): void {
    const plan = this.plans.get(id);
    if (!plan) return;
    const arrival = plan.arrival?.time ?? null;
    const departure = plan.departure?.time ?? null;
    const history = this.planned.get(id) ?? [];
    const last = history.at(-1);
    if (last?.arrival === arrival && last.departure === departure) return;
    history.push({ at: observedAt, arrival, departure });
    if (history.length === 1) this.planned.set(ownString(id), history);
  }

  /** Trips whose IRIS start date is one of `days`, in id order. */
  tripsStartingOn(days: ReadonlySet<string>): string[] {
    return [...this.trips.keys()]
      .filter((tripId) => {
        const first = this.trips.get(tripId)?.[0];
        const key = first === undefined ? null : parseIrisStopId(first);
        return key !== null && days.has(key.startDate);
      })
      .sort();
  }

  /**
   * Links every stop of one trip: the matcher's IRIS match for every category over all planned stops, each stop placed
   * on the run. A stop is linked only when the matcher chose its run as the only train or by more stops, and the run
   * calls at the stop's station; otherwise the row says why. A row is known from the first answer after which the
   * match, read as the answers known then allowed, no longer changed, and not before its own stop was first named.
   */
  link(matcher: Matcher, tripId: string): LinkRow[] {
    const ids = [...(this.trips.get(tripId) ?? [])].sort(
      (a, b) =>
        (parseIrisStopId(a)?.index ?? 0) - (parseIrisStopId(b)?.index ?? 0) || a.localeCompare(b),
    );
    const first = ids[0] === undefined ? null : parseIrisStopId(ids[0]);
    if (!first) return [];
    const final = this.observation(tripId, ids, Number.POSITIVE_INFINITY);
    const { outcome, competitors, decidedBy } = matcher.matchIrisEveryCategory(final);
    const settledAt = this.settledAt(matcher, tripId, ids, outcomeKey(outcome, decidedBy));
    const placed = new Map<StopTimeObservation, number>();
    if (outcome.kind === "matched") {
      for (const placement of outcome.placements) placed.set(placement.observed, placement.index);
    }
    return ids.map((stopKey, position): LinkRow => {
      const knownAt = Math.max(settledAt, this.stops.get(stopKey)?.firstAt ?? 0);
      const base = { serviceDate: first.startDate, stopKey, competitors, knownAt };
      if (outcome.kind !== "matched") {
        const reason = outcome.reason;
        return {
          ...base,
          outcome: AMBIGUOUS.has(reason) ? "contested" : "unmatched",
          tripInstanceId: null,
          stopIndex: null,
          method: null,
          decidedBy: null,
          reason,
        };
      }
      const method = outcome.method as LinkMethod;
      const index = placed.get(final.stops[position] as StopTimeObservation);
      const unlinked = { ...base, tripInstanceId: null, stopIndex: null, method, decidedBy };
      if (decidedBy === null || !ACCEPTED.has(decidedBy)) {
        return { ...unlinked, outcome: "contested", reason: "chosen_by_kind" };
      }
      if (index === undefined) {
        return { ...unlinked, outcome: "unplaced", reason: "stop_not_on_run" };
      }
      return {
        ...base,
        outcome: "linked",
        tripInstanceId: outcome.run.instanceId,
        stopIndex: index,
        method,
        decidedBy,
        reason: null,
      };
    });
  }

  /**
   * The first instant from which the match no longer changed: the trip's inputs change only when an answer plans one
   * of its stops or names its label, so the match is read again as known at each such instant, latest first, and the
   * earliest of the instants that end in the same outcome is the answer.
   */
  private settledAt(matcher: Matcher, tripId: string, ids: readonly string[], key: string): number {
    const instants = [
      ...new Set([
        ...ids.flatMap((id) => (this.planned.get(id) ?? []).map((state) => state.at)),
        ...(this.labels.get(tripId) ?? []).map((state) => state.at),
      ]),
    ].sort((a, b) => a - b);
    let settled = instants.at(-1) ?? 0;
    for (let at = instants.length - 2; at >= 0; at -= 1) {
      const instant = instants[at] as number;
      const known = ids.filter((id) => (this.stops.get(id)?.firstAt ?? 0) <= instant);
      const match = matcher.matchIrisEveryCategory(this.observation(tripId, known, instant));
      if (outcomeKey(match.outcome, match.decidedBy) !== key) break;
      settled = instant;
    }
    return settled;
  }

  /** The trip as known at `at`: the given stops in IRIS order with the planned times known then, and the label. */
  private observation(tripId: string, ids: readonly string[], at: number): TripObservation {
    const first = parseIrisStopId(ids[0] ?? "");
    const label = stateAt(this.labels.get(tripId), at);
    return {
      kind: "trip",
      source: IRIS_SOURCE,
      entityId: tripId,
      observedAt: Math.min(at, Math.max(...ids.map((id) => this.stops.get(id)?.firstAt ?? 0))),
      feedTimestamp: null,
      updateTimestamp: null,
      sourceTripId: tripId,
      routeId: null,
      directionId: null,
      startDate: first?.startDate ?? null,
      startTime: first?.startTime ?? null,
      trainNumber: label?.number ?? null,
      categoryLabel: label?.category ?? null,
      longDistance: label?.filter ? label.filter === "F" : null,
      relationship: "scheduled",
      vehicleId: null,
      vehicleLabel: null,
      delaySeconds: null,
      stops: ids.map((id) => this.stopObservation(id, at)),
    };
  }

  /** One stop with its planned times known at `at`, at its station: the matcher reads the plan, never a change. */
  private stopObservation(id: string, at: number): StopTimeObservation {
    const planned = stateAt(this.planned.get(id), at);
    return {
      stopSequence: null,
      stop: { kind: "uic", code: this.stops.get(id)?.eva ?? 0 },
      arrival: null,
      departure: null,
      relationship: "no_data",
      assignedStop: null,
      scheduled: {
        arrival: planned?.arrival ?? null,
        departure: planned?.departure ?? null,
      },
    };
  }
}

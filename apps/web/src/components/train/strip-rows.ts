import type { Position, StopRow, TrainCardModel } from "./model.ts";

export type StripMode = "focus" | "all";
export type Tone = "passed" | "ahead" | "plain" | "none";
export type HeadlineLabel = "next" | "at" | "before" | "arrived";
/** Where a run of hidden stops lies: before the first shown stop, or after one. */
export type GapSide = "earlier" | "later";

interface Rails {
  readonly upper: Tone;
  readonly lower: Tone;
}

export type StopItem =
  | { readonly kind: "passed" | "upcoming" | "plain"; readonly stop: StopRow }
  | { readonly kind: "headline"; readonly stop: StopRow; readonly label: HeadlineLabel };

export type StripItem =
  | StopItem
  | { readonly kind: "now"; readonly progress: number; readonly arrivalMs: number }
  | { readonly kind: "gap"; readonly side: GapSide; readonly count: number };

export type StripRow = StripItem & Rails;

function headlineOf(position: Position): { stop: StopRow; label: HeadlineLabel } | null {
  switch (position.kind) {
    case "between":
      return { stop: position.to, label: "next" };
    case "at":
    case "before":
    case "arrived":
      return { stop: position.stop, label: position.kind };
    default:
      return null;
  }
}

function cancelledBetween(
  stops: readonly StopRow[],
  from: StopRow,
  to: StopRow | null,
  passed: readonly number[] = [],
): StopRow[] {
  if (to === null) {
    return [];
  }
  return stops.filter(
    (stop) =>
      stop.cancelled &&
      stop.index > from.index &&
      stop.index < to.index &&
      !passed.includes(stop.index),
  );
}

function servedAfter(stops: readonly StopRow[], stop: StopRow | null): StopRow | null {
  if (stop === null) {
    return null;
  }
  return stops.find((candidate) => !candidate.cancelled && candidate.index > stop.index) ?? null;
}

function lastServed(stops: readonly StopRow[]): StopRow | null {
  return [...stops].reverse().find((stop) => !stop.cancelled) ?? null;
}

/**
 * The stops of the collapsed strip. The phone peek keeps to the stop that matters now; the card adds the stop after
 * the next one and the last served stop, so where the train ends and when it gets there is on the first screen.
 */
function focusIndexes(
  position: Position,
  stops: readonly StopRow[],
  compact: boolean,
): Set<number> {
  const pick = (...rows: (StopRow | null | undefined)[]) =>
    new Set(rows.filter((row): row is StopRow => row != null).map((row) => row.index));
  const end = compact ? null : lastServed(stops);
  switch (position.kind) {
    case "between":
      return pick(
        compact ? null : position.from,
        ...cancelledBetween(
          stops,
          position.from,
          position.to,
          compact ? position.passedCancelled : [],
        ),
        position.to,
        compact ? null : servedAfter(stops, position.to),
        end,
      );
    case "at":
    case "before":
      return compact
        ? pick(position.stop)
        : pick(
            position.stop,
            ...cancelledBetween(stops, position.stop, position.next),
            position.next,
            end,
          );
    case "arrived":
      return pick(compact ? null : position.from, position.stop);
    default:
      return pick(stops[0], stops[stops.length - 1]);
  }
}

function itemFor(
  stop: StopRow,
  position: Position,
  headline: ReturnType<typeof headlineOf>,
): StopItem {
  if (position.kind === "cancelled") {
    return { kind: "plain", stop };
  }
  if (position.kind === "between" && position.passedCancelled.includes(stop.index)) {
    return { kind: "passed", stop };
  }
  if (headline && stop.index === headline.stop.index) {
    return { kind: "headline", stop, label: headline.label };
  }
  return { kind: stop.role === "passed" ? "passed" : "upcoming", stop };
}

/** The shown stops with a gap wherever stops between two of them, before the first or after the last are hidden. */
function withGaps(shown: readonly StopItem[], stops: readonly StopRow[]): StripItem[] {
  const list: StripItem[] = [];
  let previous: number | null = null;
  for (const item of shown) {
    const from = previous;
    const hidden = stops.filter(
      (stop) => stop.index < item.stop.index && (from === null || stop.index > from),
    ).length;
    if (hidden > 0) {
      list.push({ kind: "gap", side: from === null ? "earlier" : "later", count: hidden });
    }
    list.push(item);
    previous = item.stop.index;
  }
  const last = previous;
  const after = last === null ? 0 : stops.filter((stop) => stop.index > last).length;
  if (after > 0) {
    list.push({ kind: "gap", side: "later", count: after });
  }
  return list;
}

function items(model: TrainCardModel, mode: StripMode, compact: boolean): StripItem[] {
  const { position, stops } = model;
  const headline = headlineOf(position);
  const shown = mode === "all" ? null : focusIndexes(position, stops, compact);
  const visible = stops.filter((stop) => !shown || shown.has(stop.index));
  const stopItems = visible.map((stop) => itemFor(stop, position, headline));
  const list: StripItem[] = mode === "all" || compact ? stopItems : withGaps(stopItems, stops);
  if (position.kind === "between") {
    const at = list.findIndex(
      (item) =>
        item.kind !== "now" &&
        item.kind !== "gap" &&
        item.stop.index > position.from.index &&
        !position.passedCancelled.includes(item.stop.index),
    );
    list.splice(at, 0, { kind: "now", progress: position.progress, arrivalMs: position.arrivalMs });
  }
  return list;
}

function leadsAhead(item: StripItem): boolean {
  return (
    item.kind === "upcoming" ||
    (item.kind === "gap" && item.side === "later") ||
    (item.kind === "headline" && item.label === "next")
  );
}

function beyondService(item: StripItem | undefined, lastServedIndex: number | null): boolean {
  return (
    lastServedIndex !== null &&
    item !== undefined &&
    item.kind !== "now" &&
    item.kind !== "gap" &&
    item.stop.index > lastServedIndex
  );
}

function tone(
  above: StripItem | undefined,
  below: StripItem | undefined,
  after: StripItem | undefined,
  lastServedIndex: number | null,
): Tone {
  if (!above || !below) {
    return "none";
  }
  if (above.kind === "plain" || below.kind === "plain") {
    return "plain";
  }
  const trailingGap = below.kind === "gap" && after === undefined;
  if (trailingGap || beyondService(below, lastServedIndex)) {
    return "passed";
  }
  if (above.kind === "now") {
    return "ahead";
  }
  return leadsAhead(below) ? "ahead" : "passed";
}

export function stripRows(model: TrainCardModel, mode: StripMode, compact: boolean): StripRow[] {
  const list = items(model, mode, compact);
  const last = model.lastServedIndex;
  return list.map((item, i) => ({
    ...item,
    upper: tone(list[i - 1], item, list[i + 1], last),
    lower: tone(item, list[i + 1], list[i + 2], last),
  }));
}

/**
 * A key of each row that is unique in the strip and the same while the train moves on. A strip can hold two later
 * gaps (one before the last served stop, one for a cancelled tail after it), so a gap is named by the stop below it.
 */
export function stripKeys(rows: readonly StripRow[]): string[] {
  return rows.map((row, place) => {
    if (row.kind === "now") return "now";
    if (row.kind !== "gap") return `stop-${row.stop.index}`;
    if (row.side === "earlier") return "gap-earlier";
    const below = rows.slice(place + 1).find((next) => next.kind !== "now" && next.kind !== "gap");
    return below && "stop" in below ? `gap-before-${below.stop.index}` : "gap-end";
  });
}

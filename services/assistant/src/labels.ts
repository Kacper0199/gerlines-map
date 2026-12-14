import { dataText, type HandleKind } from "@gerlines/assistant-tools";
import { TEXTS } from "./texts.ts";
import type { TurnState } from "./turn-state.ts";

const LABEL_MAX = 60;

type Words = (typeof TEXTS)["en"]["tool"];

/** What a tool call is about, as names a person can read: from the id ledger, or the text asked for. */
interface Subjects {
  readonly query: string | null;
  readonly station: string | null;
  readonly train: string | null;
  readonly line: string | null;
  readonly place: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly network: boolean;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? dataText(value, LABEL_MAX) : null;
}

function subjectsOf(raw: unknown, state: TurnState): Subjects {
  const input = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const named = (handle: unknown, kind: HandleKind): string | null => {
    if (typeof handle !== "string") return null;
    const resolved = state.ledger.resolve(handle, kind);
    return resolved.ok ? dataText(resolved.entry.label, LABEL_MAX) : null;
  };
  return {
    query: text(input.query),
    station: named(input.station, "station"),
    train: named(input.train, "train") ?? text(input.number),
    line: named(input.line, "line") ?? text(input.lineName),
    place: named(input.place, "place") ?? text(input.land),
    from: named(input.from, "station"),
    to: named(input.to, "station"),
    network: input.scope === "network",
  };
}

const LABELS: Readonly<Record<string, (subjects: Subjects, words: Words) => string | null>> = {
  find: (subjects, words) => subjects.query && words.find(subjects.query),
  station: (subjects, words) => subjects.station && words.station(subjects.station),
  train_status: (subjects, words) => subjects.train && words.trainStatus(subjects.train),
  stats: (subjects, words) => {
    if (subjects.network) return words.statsNetwork;
    const subject = subjects.station ?? subjects.train ?? subjects.line ?? subjects.place;
    return subject && words.statsOf(subject);
  },
  segment_profile: (subjects, words) => subjects.train && words.segments(subjects.train),
  journeys: (subjects, words) =>
    subjects.from && subjects.to && words.journeys(subjects.from, subjects.to),
  journey_reliability: (_subjects, words) => words.reliability,
  station_board: (subjects, words) => subjects.station && words.board(subjects.station),
  running_trains: (_subjects, words) => words.running,
  lines: (subjects, words) => words.lines(subjects.query),
  line_profile: (subjects, words) => subjects.line && words.segments(subjects.line),
  warnings: (subjects, words) => {
    const subject = subjects.station ?? subjects.place;
    return subject && words.warnings(subject);
  },
  outlook: (_subjects, words) => words.outlook,
  disruption_durations: (_subjects, words) => words.durations,
  data_status: (_subjects, words) => words.dataStatus,
};

/** The line a person reads while a tool runs, with names from the id ledger and never an id. */
export function stepLabel(toolName: string, input: unknown, state: TurnState): string {
  const words = TEXTS[state.language].tool;
  return LABELS[toolName]?.(subjectsOf(input, state), words) || words.other;
}

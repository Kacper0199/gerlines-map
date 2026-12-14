import type { ForecastModel } from "@gerlines/schema/forecasts";

export type GateResult = ForecastModel["gates"][number]["result"];
export type ModelState = ForecastModel["state"];

/** The checks a reader can follow; each stands for one or more gates of the method documents. */
export const CHECKS = [
  "enough",
  "reference",
  "calibration",
  "range",
  "chance",
  "placebo",
  "seasons",
  "untouched",
  "live",
  "other",
] as const;

export type Check = (typeof CHECKS)[number];

const PATTERNS: readonly (readonly [RegExp, Check])[] = [
  [/^(minimum_sample|effective_|resolved_states)/, "enough"],
  [/^(untouched|same_sign)/, "untouched"],
  [/^placebo/, "placebo"],
  [/^(newey_west|blocks|holm)/, "chance"],
  [/^(robustness|stable_between)/, "seasons"],
  [/^shadow/, "live"],
  [/^(range|fan_coverage|day_range)/, "range"],
  [/^(calibration|reliability|within_)/, "calibration"],
  [/^(beats_|fan_beats)/, "reference"],
];

/** The same check run again on another data set (`archive_`) or on the reading at the third train keeps its words. */
const AGAIN = /^(archive|third_train)_/;

export function checkOf(gate: string): Check {
  const name = gate.replace(AGAIN, "");
  return PATTERNS.find(([pattern]) => pattern.test(name))?.[1] ?? "other";
}

const WORST_FIRST: readonly GateResult[] = ["failed", "not_enough_data", "not_run", "passed"];

export interface CheckLine {
  readonly check: Check;
  readonly result: GateResult;
  readonly passed: number;
  readonly total: number;
}

/** One line per check with the worst result of its gates, so one miss is never hidden behind several passes. */
export function checkLines(gates: ForecastModel["gates"]): CheckLine[] {
  return CHECKS.flatMap((check) => {
    const own = gates.filter((gate) => checkOf(gate.id) === check);
    const result = WORST_FIRST.find((worst) => own.some((gate) => gate.result === worst));
    if (result === undefined) return [];
    const passed = own.filter((gate) => gate.result === "passed").length;
    return [{ check, result, passed, total: own.length }];
  });
}

export const STATES: readonly ModelState[] = ["may_be_shown", "collecting", "not_shown"];

export function byState(models: readonly ForecastModel[]): {
  state: ModelState;
  models: ForecastModel[];
}[] {
  return STATES.flatMap((state) => {
    const own = models.filter((model) => model.state === state);
    return own.length === 0 ? [] : [{ state, models: own }];
  });
}

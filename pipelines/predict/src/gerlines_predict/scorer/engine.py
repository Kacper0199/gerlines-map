"""Tables of scores by slice, with minimum samples, intervals across days and paired
differences to references.

A **block** is a set of pairs on which models are compared: a row enters when every required
model answers it, so differences between required models are paired by construction. Other
models of the block are scored on the rows where they answer, without differences. Per slice
cell the engine sums the integer statistics of :mod:`scores` per cluster (service day by default),
then reports each score with its interval, each paired difference and skill (``1 - score /
reference`` for losses) with theirs, the calibration table of every chance, and the medians.
With service days as clusters the deciding interval is the Newey-West t interval across days and
the second view a 7-day block bootstrap (:mod:`intervals`); with trips (the one-morning shadow
replay) it is a bootstrap of independent trips, as the shadow check had it.

Minimum samples, per cell: point and interval scores need ``min_pairs`` pairs with a truth, a
chance needs ``min_pairs`` resolved pairs, else the cell holds counts only and says so; intervals
need ``min_clusters`` clusters (20 days); a calibration bin needs ``min_bin`` pairs.
"""

import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from statistics import NormalDist

import numpy as np
import polars as pl

from gerlines_predict.scorer import bootstrap, intervals, slices
from gerlines_predict.scorer.questions import tick_of
from gerlines_predict.scorer.scores import (
    BINS,
    Model,
    calibration_bins,
    is_loss,
    present,
    scores,
    statistics,
    wilson,
)

BELOW = "below_minimum"
MEDIAN_CLUSTERS = 400
DAY = "service_date"
CLUSTER_BOOTSTRAP = "cluster_bootstrap_trips"
MIN_DAYS = 20


@dataclass(frozen=True)
class Block:
    name: str
    models: tuple[Model, ...]
    required: tuple[str, ...]
    references: tuple[str, ...] = ()
    slices: tuple[tuple[str, ...], ...] = slices.DEFAULT_SLICES
    interval_slices: tuple[tuple[str, ...], ...] | None = None
    point_only: bool = False
    hard_events: tuple[str, ...] = ()
    presence: tuple[str, ...] | None = None
    example_set: str = ""
    answer_counts: tuple[tuple[str, str], ...] = ()
    details: bool = True

    def thresholds(self) -> list[int]:
        return sorted({t for model in self.models for t in model.thresholds})

    def dimensions(self) -> list[str]:
        return sorted({name for slice_ in self.slices for name in slice_})


@dataclass(frozen=True)
class Options:
    unit: str = "minutes"
    cluster: str = DAY
    replicates: int = bootstrap.REPLICATES
    seed: int = bootstrap.SEED
    level: float = 0.95
    min_pairs: int = 400
    min_clusters: int = MIN_DAYS
    min_bin: int = 100
    family: float = 0.05
    tolerance: float = 0.03
    median_clip_minutes: int = 120


@dataclass
class Partial:
    """Summed statistics of a block over some rows (one or more service days): per slice, the
    sums per cell label and cluster, the error counts for the medians and the trips."""

    sums: dict[str, pl.DataFrame]
    medians: dict[str, pl.DataFrame] = field(default_factory=dict)
    trips: dict[str, pl.DataFrame] = field(default_factory=dict)


def block_rows(frame: pl.DataFrame, block: Block) -> pl.DataFrame:
    """Rows where every required model answers; with ``point_only`` only rows with a truth, so
    the clusters of the bootstrap are those holding a scored point pair."""
    names = block.presence if block.presence is not None else block.required
    if block.point_only:
        names = (*names, "truth")
    return frame.filter(present(*names)) if names else frame


def count_columns(block: Block) -> dict[str, pl.Expr]:
    out = {
        "rows": pl.col("trip_id").is_not_null().cast(pl.Int64),
        "point_pairs": pl.col("truth").is_not_null().cast(pl.Int64),
    }
    for threshold in block.thresholds():
        out[f"late_{threshold}_pairs"] = pl.col(f"late_{threshold}").is_not_null().cast(pl.Int64)
    for column, outcome in block.answer_counts:
        out[f"answers.{column}"] = present(column, outcome).cast(pl.Int64)
    return out


LABEL_SOURCES = (
    "ahead",
    "scheduled_arrival",
    "as_of",
    "current_delay_s",
    "feed_delay_s",
    "category",
    "service_date",
    "land",
    "source",
    "prediction",
    "basis",
    "b1_level",
    "final_known_at",
    "feed_known_at",
    "crawl_gap",
    "trip_id",
    "truth",
)
CHUNK = 32


def needed(frame: pl.DataFrame, block: Block, options: Options) -> list[str]:
    prefixes = tuple(f"{model.name}_" for model in block.models)
    names = {model.name for model in block.models} | {c for c, _ in block.answer_counts}
    return [
        column
        for column in frame.columns
        if column in LABEL_SOURCES
        or column == options.cluster
        or column in names
        or column.startswith(prefixes)
        or column.startswith("late_")
    ]


def summed(rows: pl.DataFrame, keys: list[str], stats: dict[str, pl.Expr]) -> pl.DataFrame:
    """Sums of every statistic per key, a few statistics per pass so the per-row values of only
    ``CHUNK`` of them exist at a time."""
    names = list(stats)
    out = None
    for start in range(0, len(names), CHUNK):
        part = (
            rows.group_by(keys)
            .agg(stats[name].sum().alias(name) for name in names[start : start + CHUNK])
            .sort(keys, nulls_last=True)
        )
        out = part if out is None else out.hstack(part.drop(keys))
    return out if out is not None else rows.select(keys).unique()


def partial(frame: pl.DataFrame, block: Block, options: Options) -> Partial:
    """The block's sums over ``frame`` per slice label and cluster. With day clusters the rows
    are first summed over the union of the slice dimensions (a small cube per day); with trip
    clusters each slice is summed from the rows, and the errors for the medians are counted per
    cell only (their intervals need day clusters). A block without ``details`` has no trip
    counts and no medians."""
    tick = tick_of(options.unit)
    rows = slices.labelled(
        block_rows(frame.select(needed(frame, block, options)), block), block.dimensions()
    )
    labels = [slices.label_column(name) for name in block.dimensions()]
    stats = count_columns(block)
    for model in block.models:
        stats |= statistics(model, tick)
    by_day = options.cluster == "service_date"
    source = summed(rows, [*labels, options.cluster], stats) if by_day else rows
    clip = options.median_clip_minutes * 60 // tick
    sums = {}
    medians = {}
    trips = {}
    observed = rows.filter(pl.col("truth").is_not_null())
    for slice_ in block.slices:
        keys = [slices.label_column(name) for name in slice_]
        name = slices.slice_name(slice_)
        inside = source
        if keys:
            inside = source.filter(pl.all_horizontal(pl.col(k).is_not_null() for k in keys))
        if by_day:
            sums[name] = summed(inside, [*keys, options.cluster], {s: pl.col(s) for s in stats})
        else:
            sums[name] = summed(inside, [*keys, options.cluster], stats)
        if not block.details:
            continue
        trips[name] = observed.group_by(keys or pl.lit(0).alias("_all")).agg(
            pl.col("trip_id").n_unique().cast(pl.Int64).alias("trips")
        )
        cluster = pl.col(options.cluster) if by_day else pl.lit("all").alias(options.cluster)
        parts = [
            observed.filter(pl.col(model.name).is_not_null())
            .group_by(
                [
                    *keys,
                    cluster,
                    (pl.col(model.name) - pl.col("truth")).clip(-clip, clip).alias("error"),
                ]
            )
            .agg(pl.len().cast(pl.Int64).alias("count"))
            .with_columns(pl.lit(model.name).alias("model"))
            for model in block.models
            if model.point
        ]
        if parts:
            medians[name] = pl.concat(parts)
    return Partial(sums, medians, trips)


def combine(parts: Sequence[Partial]) -> Partial:
    """The sum of partials over disjoint rows (trips counted per part)."""
    sums = {}
    for name in parts[0].sums:
        frame = pl.concat([part.sums[name] for part in parts])
        keys = [column for column in frame.columns if not is_stat(column)]
        sums[name] = frame.group_by(keys).agg(
            pl.col(column).sum() for column in frame.columns if column not in keys
        )
    medians = {name: pl.concat([part.medians[name] for part in parts]) for name in parts[0].medians}
    trips = {}
    for name in parts[0].trips:
        frame = pl.concat([part.trips[name] for part in parts])
        keys = [c for c in frame.columns if c != "trips"]
        trips[name] = frame.group_by(keys).agg(pl.col("trips").sum())
    return Partial(sums, medians, trips)


def is_stat(name: str) -> bool:
    return name in {"rows", "point_pairs"} or "." in name or name.endswith("_pairs")


def triple(estimate: float, low: float | None = None, high: float | None = None) -> list:
    def clean(value: float | None) -> float | None:
        return None if value is None or math.isnan(value) else float(value)

    return [clean(estimate), clean(low), clean(high)]


def lower_median(values: np.ndarray, counts: np.ndarray) -> float:
    total = counts.sum()
    if total <= 0:
        return math.nan
    running = np.cumsum(counts)
    return float(values[int(np.searchsorted(running, 0.5 * total, side="left"))])


@dataclass(frozen=True)
class Cell:
    labels: dict[str, str]
    sums: np.ndarray
    names: list[str]
    cluster: str = DAY

    def column(self, name: str) -> np.ndarray:
        return self.sums[:, self.names.index(name)]


def cells(partial_: Partial, slice_: Sequence[str], options: Options) -> Iterable[Cell]:
    keys = [slices.label_column(name) for name in slice_]
    grouped = partial_.sums[slices.slice_name(slice_)].sort([*keys, options.cluster])
    stats = [name for name in grouped.columns if is_stat(name)]
    if not keys:
        yield Cell({}, grouped.select(stats).to_numpy().astype(np.int64), stats, options.cluster)
        return
    labelled = [(tuple(label), part) for label, part in grouped.group_by(keys, maintain_order=True)]
    labelled.sort(
        key=lambda item: [slices.sort_key(n, v) for n, v in zip(slice_, item[0], strict=True)]
    )
    for label, part in labelled:
        yield Cell(
            dict(zip(slice_, label, strict=True)),
            part.select(stats).to_numpy().astype(np.int64),
            stats,
            options.cluster,
        )


def as_dict(names: Sequence[str], matrix: np.ndarray) -> dict[str, np.ndarray]:
    return {name: matrix[:, i] for i, name in enumerate(names)}


@dataclass(frozen=True)
class Spread:
    """What a cell's intervals are made of. Day clusters: delete-one-day values for the
    Newey-West t interval that decides, and 7-day block bootstrap draws as the second view. Trip
    clusters (the one-morning shadow replay): bootstrap draws of independent trips. Below the
    minimum of clusters: nothing."""

    method: str
    without_day: dict[str, dict[str, np.ndarray]] | None
    draws: dict[str, dict[str, np.ndarray]] | None
    level: float

    def get(self, model: str, score: str) -> tuple[np.ndarray | None, np.ndarray | None]:
        loo = None if self.without_day is None else self.without_day[model].get(score)
        drawn = None if self.draws is None else self.draws[model].get(score)
        return loo, drawn

    def decision(self, estimate: float, loo: np.ndarray | None, drawn: np.ndarray | None) -> tuple:
        if self.method == intervals.DECISION:
            return intervals.newey_west(estimate, loo, self.level)
        if self.method == CLUSTER_BOOTSTRAP and drawn is not None:
            return bootstrap.interval(drawn, self.level)
        return ()

    def second(self, drawn: np.ndarray | None) -> list | None:
        if self.method != intervals.DECISION or drawn is None:
            return None
        return list(bootstrap.interval(drawn, self.level))

    def p_value(self, estimate: float, loo: np.ndarray | None, drawn: np.ndarray | None):
        """Two-sided p-value of a difference being zero, by the deciding method."""
        if self.method == intervals.DECISION:
            return intervals.newey_west_p(estimate, loo)
        if self.method == CLUSTER_BOOTSTRAP and drawn is not None and not np.isnan(drawn).any():
            share = min(float((drawn <= 0).mean()), float((drawn >= 0).mean()))
            return min(1.0, 2 * share)
        return None


@dataclass(frozen=True)
class Scored:
    """Scores of a cell's models as estimates, with what their intervals are made of."""

    values: dict[str, dict[str, np.ndarray]]
    status: dict[str, str]
    spread: Spread

    def allowed(self, score: str) -> bool:
        for key, state in self.status.items():
            if key.startswith("p") and score.endswith(f"_{key}"):
                return state == "ok"
        return self.status["point"] == "ok"


def cell_status(counts: dict[str, int], block: Block, options: Options, intervals_: str) -> dict:
    status = {
        "point": "ok" if counts["point_pairs"] >= options.min_pairs else BELOW,
        "intervals": intervals_,
    }
    for t in block.thresholds():
        status[f"p{t}"] = "ok" if counts[f"late_{t}_pairs"] >= options.min_pairs else BELOW
    return status


def model_scores(scored: Scored) -> tuple[dict, dict]:
    """Every allowed score with its deciding interval, and the second view's interval."""
    out: dict = {}
    second: dict = {}
    for model, values in scored.values.items():
        out[model] = {}
        for score, value in values.items():
            if not scored.allowed(score):
                continue
            loo, drawn = scored.spread.get(model, score)
            out[model][score] = triple(value[0], *scored.spread.decision(value[0], loo, drawn))
            view = scored.spread.second(drawn)
            if view is not None:
                second.setdefault(model, {})[score] = view
    return out, second


SKILL_UNDEFINED = (
    "the reference scores 0 in this cell, so skill (1 - model / reference) is undefined"
)
SKILL_NO_INTERVAL = (
    "the reference scores 0 without one of the days or in a redrawn sample, so the skill has no "
    "interval there"
)


def positive(values: np.ndarray | None) -> bool:
    return values is None or bool((values > 0).all())


def combined(a: np.ndarray | None, b: np.ndarray | None, how: str) -> np.ndarray | None:
    """Differences, or skills where the reference's score is positive in every value (else
    none: a skill against a score of 0 is undefined, not infinite)."""
    if a is None or b is None:
        return None
    if how == "difference":
        return a - b
    if not positive(b):
        return None
    return 1 - a / b


def skill_estimate(a: float, b: float) -> float | None:
    return 1 - a / b if b > 0 else None


def skill_reason(b: float, loo_b: np.ndarray | None, draw_b: np.ndarray | None) -> str | None:
    if not b > 0:
        return SKILL_UNDEFINED
    if not (positive(loo_b) and positive(draw_b)):
        return SKILL_NO_INTERVAL
    return None


def paired(scored: Scored, block: Block) -> dict:
    """Differences ``model minus reference`` of every shared score and the skill
    ``1 - model / reference`` of every loss, between required models (paired rows), each with its
    deciding interval and the second view's. A skill against a reference that scores 0 (in the
    cell, or in a value its interval is made of) is null, with the reason in ``skill_missing``."""
    out: dict = {
        "differences": {},
        "skill": {},
        "differences_second": {},
        "skill_second": {},
        "differences_p": {},
        "differences_lrv": {},
        "skill_missing": {},
    }
    spread = scored.spread
    for name in block.required:
        for reference in (r for r in block.references if r != name):
            mine, theirs = scored.values[name], scored.values[reference]
            hard = name in block.hard_events or reference in block.hard_events
            for score in (s for s in mine if s in theirs and scored.allowed(s)):
                if hard and score.startswith("logloss"):
                    continue
                (loo_a, draw_a), (loo_b, draw_b) = (
                    spread.get(name, score),
                    spread.get(reference, score),
                )
                a, b = mine[score][0], theirs[score][0]
                kinds = [("difference", a - b)]
                if is_loss(score):
                    kinds.append(("skill", skill_estimate(a, b)))
                    reason = skill_reason(b, loo_b, draw_b)
                    if reason:
                        out["skill_missing"].setdefault(name, {}).setdefault(reference, {})[
                            score
                        ] = reason
                for kind, estimate in kinds:
                    key = "differences" if kind == "difference" else "skill"
                    if estimate is None:
                        out[key].setdefault(name, {}).setdefault(reference, {})[score] = [None] * 3
                        continue
                    loo = combined(loo_a, loo_b, kind)
                    drawn = combined(draw_a, draw_b, kind)
                    out[key].setdefault(name, {}).setdefault(reference, {})[score] = triple(
                        estimate, *spread.decision(estimate, loo, drawn)
                    )
                    view = spread.second(drawn)
                    if view is not None:
                        out[f"{key}_second"].setdefault(name, {}).setdefault(reference, {})[
                            score
                        ] = view
                    if kind == "difference":
                        p = spread.p_value(estimate, loo, drawn)
                        out["differences_p"].setdefault(name, {}).setdefault(reference, {})[
                            score
                        ] = p
                        if spread.method == intervals.DECISION:
                            out["differences_lrv"].setdefault(name, {}).setdefault(reference, {})[
                                score
                            ] = intervals.long_run_daily_variance(estimate, loo)
    return out


def spread_of(
    cell: Cell, block: Block, options: Options, method: str, tick: int
) -> tuple[Spread, dict[str, np.ndarray] | None]:
    """The cell's intervals material, and the totals without each cluster (for calibration)."""
    if method == "none":
        return Spread(method, None, None, options.level), None
    sums = cell.sums.astype(np.float64)
    loo = as_dict(cell.names, intervals.without_each_day(sums))
    if method == intervals.DECISION:
        weights = intervals.block_weights(sums.shape[0], options.replicates, options.seed)
        drawn = as_dict(cell.names, weights @ sums)
        without = {model.name: scores(model, loo, tick) for model in block.models}
    else:
        drawn = as_dict(cell.names, bootstrap.draws(cell.sums, options.replicates, options.seed))
        without = None
    draws = {model.name: scores(model, drawn, tick) for model in block.models}
    return Spread(method, without, draws, options.level), loo


def evaluate_cell(cell: Cell, block: Block, options: Options, with_intervals: bool) -> dict:
    tick = tick_of(options.unit)
    estimate = as_dict(cell.names, cell.sums.sum(axis=0, keepdims=True).astype(np.float64))
    clusters = int(np.count_nonzero(cell.column("rows")))
    counts = {
        "rows": int(estimate["rows"][0]),
        "point_pairs": int(estimate["point_pairs"][0]),
        "clusters": clusters,
        **{f"late_{t}_pairs": int(estimate[f"late_{t}_pairs"][0]) for t in block.thresholds()},
    }
    method = "none"
    if with_intervals and clusters >= options.min_clusters:
        method = intervals.DECISION if options.cluster == DAY else CLUSTER_BOOTSTRAP
    state = method if method != "none" else ("off" if not with_intervals else BELOW)
    status = cell_status(counts, block, options, state)
    spread, loo = spread_of(cell, block, options, method, tick)
    scored = Scored({m.name: scores(m, estimate, tick) for m in block.models}, status, spread)
    point, second = model_scores(scored)
    calibration: dict = {}
    for model in block.models:
        for t in (t for t in model.thresholds if status[f"p{t}"] == "ok"):
            calibration.setdefault(model.name, {})[f"p{t}"] = calibration_table(
                f"{model.name}.p{t}", cell, estimate, loo, options
            )
    return {
        "cell": cell.labels,
        **counts,
        "answered": {
            model.name: int(estimate[f"{model.name}.n"][0]) for model in block.models if model.point
        },
        "answers": {
            column: int(estimate[f"answers.{column}"][0]) for column, _ in block.answer_counts
        },
        "answered_chances": {
            model.name: {
                f"p{t}": int(estimate[f"{model.name}.p{t}.n"][0]) for t in model.thresholds
            }
            for model in block.models
            if model.thresholds
        },
        "status": status,
        "scores": point,
        "scores_second": second,
        **paired(scored, block),
        "calibration": calibration,
    }


t_quantile = intervals.t_quantile


def gap_interval(
    estimate: float, gaps: np.ndarray | None, lag: int, level: float
) -> tuple[float | None, float | None]:
    """The interval of a bin's gap (observed minus mean forecast) from its values without each
    cluster that holds the bin: Newey-West across days (lag 3, fixed-b critical values) for day
    clusters, no lags and a t quantile for trips."""
    if gaps is None or gaps.size < 3 or np.isnan(gaps).any():
        return (None, None)
    pseudo = intervals.pseudo_values(estimate, gaps)
    error = math.sqrt(intervals.long_run_variance(pseudo, lag) / pseudo.size)
    half = intervals.critical_value(level, pseudo.size, lag) * error
    return (estimate - half, estimate + half)


def cell_is_days(cell: Cell) -> bool:
    return cell.cluster == DAY


def calibration_table(
    key: str,
    cell: Cell,
    estimate: dict[str, np.ndarray],
    loo: dict[str, np.ndarray] | None,
    options: Options,
) -> dict:
    """Fixed bins with counts, the days they span, mean forecast, observed share (Wilson 95 %),
    the gap with its 95 % interval clustered by day (for the gates) and its interval at the
    family level split over the shown bins (Bonferroni), and a verdict that is reported, never
    gated on: ``miscalibrated`` when a shown bin's family-level interval excludes zero. Below
    the minimum of clusters the intervals are Wilson's, which treat pairs as independent."""
    rows = calibration_bins(key, estimate)
    loo_bins = None if loo is None else calibration_bins(key, loo)
    lag = intervals.LAG if cell_is_days(cell) else 0
    shown = [b for b, row in enumerate(rows) if row["n"][0] >= options.min_bin]
    level = 1 - options.family / max(len(shown), 1)
    z = NormalDist().inv_cdf(1 - (1 - level) / 2)
    table = []
    flagged = []
    for b, row in enumerate(rows):
        n = int(row["n"][0])
        days = int(np.count_nonzero(cell.column(f"{key}.b{b}.n")))
        entry: dict = {"bin": f"{b / BINS:.1f}_{(b + 1) / BINS:.1f}", "n": n, "clusters": days}
        if b not in shown:
            entry["status"] = BELOW
            table.append(entry)
            continue
        observed = float(row["observed"][0])
        forecast = float(row["forecast"][0])
        gap = observed - forecast
        low95, high95 = wilson(observed * n, n)
        robust = days >= options.min_clusters and loo_bins is not None
        if robust:
            used = cell.column(f"{key}.b{b}.n") > 0
            gaps = loo_bins[b]["gap"][used]
            gap_low, gap_high = gap_interval(gap, gaps, lag, level)
            gate_low, gate_high = gap_interval(gap, gaps, lag, options.level)
            basis = "newey_west" if cell_is_days(cell) else "cluster_t"
        if not robust or gap_low is None:
            low, high = wilson(observed * n, n, z)
            gap_low, gap_high = low - forecast, high - forecast
            gate_low, gate_high = low95 - forecast, high95 - forecast
            basis = "wilson"
        excluded = gap_low > 0 or gap_high < 0
        if excluded:
            flagged.append(entry["bin"])
        entry |= {
            "status": "ok",
            "forecast": forecast,
            "observed": observed,
            "observed_low": low95,
            "observed_high": high95,
            "gap": gap,
            "gap_low": gap_low,
            "gap_high": gap_high,
            "gap_low95": gate_low,
            "gap_high95": gate_high,
            "gap_basis": basis,
            "excludes_zero": excluded,
        }
        table.append(entry)
    gaps = [abs(entry["gap"]) for entry in table if entry.get("status") == "ok"]
    if not shown:
        verdict = "not_judged"
    elif flagged:
        verdict = "miscalibrated"
    else:
        verdict = "calibrated"
    return {
        "bins": table,
        "shown_bins": len(shown),
        "gap_level": level,
        "verdict": verdict,
        "verdict_use": "reported, never gated on",
        "flagged_bins": flagged,
        "max_gap": max(gaps) if gaps else None,
        "within_tolerance": all(g <= options.tolerance for g in gaps) if gaps else None,
    }


def median_pair(errors: np.ndarray, counts: np.ndarray, tick: int) -> tuple[float, float]:
    folded_values, folded_index = np.unique(np.abs(errors), return_inverse=True)
    folded = np.bincount(folded_index, weights=counts, minlength=folded_values.size)
    return (
        lower_median(errors, counts) * tick / 60,
        lower_median(folded_values, folded) * tick / 60,
    )


def medians_of(
    partial_: Partial, slice_: Sequence[str], block: Block, options: Options, drawn: bool
) -> dict[tuple, dict[str, dict[str, list]]]:
    """Median error and median absolute error per cell and model; with day clusters their
    Newey-West interval (delete-one-day medians) and the block bootstrap's second view."""
    name = slices.slice_name(slice_)
    if name not in partial_.medians:
        return {}
    tick = tick_of(options.unit)
    keys = [slices.label_column(n) for n in slice_]
    frame = partial_.medians[name]
    frame = frame.group_by([*keys, "model", options.cluster, "error"]).agg(pl.col("count").sum())
    out: dict[tuple, dict[str, dict[str, list]]] = {}
    for label, part in frame.sort([*keys, "model", options.cluster, "error"]).group_by(
        [*keys, "model"], maintain_order=True
    ):
        *cell, model = label
        errors = np.sort(part["error"].unique().to_numpy())
        matrix = (
            part.pivot(on="error", index=options.cluster, values="count", sort_columns=False)
            .sort(options.cluster)
            .fill_null(0)
        )
        dense = matrix.select([pl.col(str(e)) for e in errors]).to_numpy().astype(np.float64)
        signed, absolute = median_pair(errors, dense.sum(axis=0), tick)
        result = {"median_error": [signed, None, None], "median_abs_error": [absolute, None, None]}
        days = dense.shape[0]
        if drawn and options.cluster == DAY and options.min_clusters <= days <= MEDIAN_CLUSTERS:
            loo = np.array([median_pair(errors, row, tick) for row in dense.sum(0) - dense])
            weights = intervals.block_weights(days, options.replicates, options.seed)
            redrawn = np.array([median_pair(errors, row, tick) for row in weights @ dense])
            for column, (score, estimate) in enumerate(
                (("median_error", signed), ("median_abs_error", absolute))
            ):
                result[score] = triple(
                    estimate, *intervals.newey_west(estimate, loo[:, column], options.level)
                )
                result[f"{score}_second"] = list(
                    bootstrap.interval(redrawn[:, column], options.level)
                )
        out.setdefault(tuple(cell), {})[model] = result
    return out


def tables(partial_: Partial, block: Block, options: Options) -> dict:
    """Every slice of the block, cell by cell in display order."""
    out: dict = {
        "required": list(block.required),
        "models": [model.name for model in block.models],
        "references": list(block.references),
        "example_set": block.example_set,
        "slices": {},
    }
    for slice_ in block.slices:
        name = slices.slice_name(slice_)
        with_intervals = block.interval_slices is None or tuple(slice_) in block.interval_slices
        trips = partial_.trips.get(name)
        medians = medians_of(partial_, slice_, block, options, with_intervals)
        rows = []
        for cell in cells(partial_, slice_, options):
            evaluated = evaluate_cell(cell, block, options, with_intervals)
            key = tuple(cell.labels[n] for n in slice_)
            if block.details:
                evaluated["trips"] = trip_count(trips, slice_, key)
            if evaluated["status"]["point"] == "ok":
                for model, values in medians.get(key, {}).items():
                    for score, value in values.items():
                        if score.endswith("_second"):
                            evaluated["scores_second"].setdefault(model, {})[
                                score.removesuffix("_second")
                            ] = value
                        else:
                            evaluated["scores"][model][score] = value
            rows.append(evaluated)
        out["slices"][name] = rows
        if not rows:
            out.setdefault("empty_slices", []).append(name)
    return out


def trip_count(trips: pl.DataFrame | None, slice_: Sequence[str], key: tuple) -> int:
    if trips is None:
        return 0
    frame = trips
    for name, value in zip(slice_, key, strict=True):
        frame = frame.filter(pl.col(slices.label_column(name)) == value)
    return int(frame["trips"].sum())


def evaluate(frame: pl.DataFrame, block: Block, options: Options) -> dict:
    """The tables of one block over one frame."""
    return tables(partial(frame, block, options), block, options)

"""Curve tables: one row per scope, category group, variable and bin.

Each row holds the counts (planned and observed arrivals, days, Kish's effective days, separate
spells of consecutive days, 7-day weeks touched), the real estimates with 7-day block intervals,
Newey-West intervals for the adjusted differences, the same differences under the placebo (the
weather 28 days earlier) and the paired real-minus-placebo difference. A bin is shown only with
enough rows, days and valid draws; the primary set (Germany, the harsh bins, late by 6 minutes)
is tested with Holm's correction, and ``allowed`` marks the bins that clear every gate.
"""

import math
import warnings
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np
import polars as pl

from gerlines_weather.cells import GROUPS
from gerlines_weather.model import (
    GERMANY,
    LINEAR,
    METRICS,
    MIN_DAYS,
    MIN_EFFECTIVE_EPISODES,
    MIN_OBSERVED,
    MIN_VALID,
    NW_METRICS,
    OUTCOMES,
    SCOPES,
    CurveRows,
    day_influence,
    draw_weights,
    episodes,
    holm,
    interval,
    kish,
    newey_west_se,
    scope_metrics,
    spells,
    to_slice,
)
from gerlines_weather.sources import CODE, PRIMARY_BINS, VARIABLES
from gerlines_weather.strata import STRATA

PLACEBO_SHIFT = 28
TIMETABLE_CHANGE = date(2025, 12, 14)
TIMETABLE_WINDOW = 3
HOLM_ALPHA = 0.05
LOW, HIGH = 2.5, 97.5
ROW_COUNTS = ("planned", "observed", "cancelled", "ge6", "ge16", "school")
GATE = "diff_late6_adjusted"

Loader = Callable[[int, int, int], pl.DataFrame]


@dataclass(frozen=True, slots=True)
class Subset:
    """The variable codes a run fits, and the p-values of the primary rows of the variables it
    leaves out (from a stored run), which join the Holm family."""

    codes: tuple[int, ...]
    others: tuple[float, ...] = ()


def timetable_change_days() -> list[date]:
    """The timetable change of 2025-12-14 and the 3 days on either side."""
    return [
        TIMETABLE_CHANGE + timedelta(days=offset)
        for offset in range(-TIMETABLE_WINDOW, TIMETABLE_WINDOW + 1)
    ]


def _arrays(frame: pl.DataFrame, days: set) -> dict[str, np.ndarray]:
    part = frame.filter((pl.col("bin") >= 0) & pl.col("service_date").is_in(list(days)))
    out = {
        "date": part["service_date"].to_numpy(),
        "land": part["land"].to_numpy().astype(np.int64),
        "stratum": part["stratum"].to_numpy().astype(np.int64),
        "bin": part["bin"].to_numpy().astype(np.int64),
    }
    for name in ROW_COUNTS:
        out[name] = part[name].to_numpy().astype(np.float64)
    return out


def _influences(
    rows: dict[str, np.ndarray],
    day_of: np.ndarray,
    shape: tuple[int, int, int],
    *,
    germany_only: bool = False,
) -> dict[tuple[int, str], object]:
    found = {}
    for scope in [GERMANY] if germany_only else range(len(SCOPES)):
        if scope == GERMANY:
            mask = np.ones(len(rows["bin"]), dtype=bool)
            strata = rows["land"] * STRATA + rows["stratum"]
        else:
            mask = rows["land"] == scope
            strata = rows["stratum"]
        for name in LINEAR:
            outcome_names, weight_names = OUTCOMES[name]
            weight = np.sum([rows[c] for c in weight_names], axis=0)
            outcome = np.sum([rows[c] for c in outcome_names], axis=0)
            curve = CurveRows(
                day_of[mask], strata[mask], rows["bin"][mask], weight[mask], outcome[mask]
            )
            found[(scope, name)] = day_influence(curve, shape)
    return found


def _percentiles(values: np.ndarray) -> tuple[float, float]:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        low, high = np.nanpercentile(values, [LOW, HIGH])
    return float(low), float(high)


def _finite(value: float) -> float | None:
    return float(value) if value is not None and math.isfinite(value) else None


def _counts(rows: dict[str, np.ndarray], scope: int, bin_index: int, first: date) -> dict:
    mask = rows["bin"] == bin_index
    if scope != GERMANY:
        mask &= rows["land"] == scope
    dates = rows["date"][mask]
    observed = rows["observed"][mask]
    per_day: dict = {}
    for day, count in zip(dates.tolist(), observed.tolist(), strict=True):
        per_day[day] = per_day.get(day, 0.0) + count
    with_rows = sorted(day for day, count in per_day.items() if count > 0)
    runs = episodes({day: per_day[day] for day in with_rows})
    planned = float(rows["planned"][mask].sum())
    return {
        "planned": int(planned),
        "observed": int(observed.sum()),
        "days": len(with_rows),
        "kish_days": round(kish(np.array([per_day[d] for d in with_rows])), 1),
        "spells": spells(with_rows),
        "episodes": len(runs),
        "effective_episodes": round(kish(np.array(runs)), 2),
        "weeks": len({(day - first).days // 7 for day in with_rows}),
        "school_holiday_share": (float(rows["school"][mask].sum() / planned) if planned else None),
    }


COLD_SEASON_VARIABLES = ("snow", "snow_next")
COLD_TEMPERATURE_BINS = (0, 1, 2)
ROBUST_BELOW = 2.5
ROBUST_GAP_DAYS = 14
SEASON_SHARE = 0.10


def season_of(day: date, variable: str, bin_index: int) -> str:
    """The season a day belongs to for a bin: the winter from July to June for snow and for
    temperatures below 0 °C, the calendar year otherwise."""
    cold = variable in COLD_SEASON_VARIABLES or (
        variable == "temperature" and bin_index in COLD_TEMPERATURE_BINS
    )
    if not cold:
        return str(day.year)
    start = day.year if day.month >= 7 else day.year - 1
    return f"{start}/{(start + 1) % 100:02d}"


def robustness(
    rows: dict[str, np.ndarray],
    day_of: np.ndarray,
    shape: tuple[int, int, int],
    curve: tuple[str, int],
) -> dict:
    """The robustness columns of a Germany bin: effective episodes with gaps of up to 14 days,
    effective seasons (Kish over the arrivals per season) and the difference to the reference bin
    within each season that holds at least 10 % of the bin's arrivals."""
    variable, bin_index = curve
    mask = rows["bin"] == bin_index
    per_day: dict = {}
    for day, count in zip(
        rows["date"][mask].tolist(), rows["observed"][mask].tolist(), strict=True
    ):
        per_day[day] = per_day.get(day, 0.0) + count
    per_day = {day: count for day, count in per_day.items() if count > 0}
    per_season: dict[str, float] = {}
    for day, count in per_day.items():
        key = season_of(day, variable, bin_index)
        per_season[key] = per_season.get(key, 0.0) + count
    total = sum(per_season.values())
    seasons_of_rows = np.array(
        [season_of(day, variable, bin_index) for day in rows["date"].tolist()], dtype=object
    )
    outcome_names, weight_names = OUTCOMES["late6"]
    weight = np.sum([rows[c] for c in weight_names], axis=0)
    outcome = np.sum([rows[c] for c in outcome_names], axis=0)
    strata = rows["land"] * STRATA + rows["stratum"]
    differences = {}
    for key, count in sorted(per_season.items()):
        if total and count / total >= SEASON_SHARE:
            keep = seasons_of_rows == key
            part = CurveRows(
                day_of[keep], strata[keep], rows["bin"][keep], weight[keep], outcome[keep]
            )
            differences[key] = float(day_influence(part, shape).difference[bin_index])
    signs = {np.sign(value) for value in differences.values() if math.isfinite(value)}
    return {
        "effective_episodes_gap14": round(kish(np.array(episodes(per_day, ROBUST_GAP_DAYS))), 2),
        "effective_seasons": round(kish(np.array(list(per_season.values()))), 2),
        "season_differences": "; ".join(
            f"{key} {100 * value:.1f} ({100 * per_season[key] / total:.0f} %)"
            for key, value in differences.items()
        ),
        "seasons_same_sign": len(signs) == 1
        and len(differences) == sum(math.isfinite(v) for v in differences.values()),
    }


def curve_rows(
    loader: Loader,
    days: list[date],
    weights: list[np.ndarray],
    curve: tuple[int, int],
    *,
    germany_only: bool = False,
) -> list[dict]:
    """Rows of one category group and variable, ``curve`` (group, variable code), for every
    scope (or Germany only) and bin."""
    group, code = curve
    variable = VARIABLES[code]
    bins, reference = len(variable.bin_labels), variable.reference_bin
    day_index = {day: index for index, day in enumerate(days)}
    shape = (len(days), bins, reference)
    point, draws, influence, arrays = {}, {}, {}, {}
    for shift in (0, PLACEBO_SHIFT):
        frame = loader(shift, group, code)
        part = to_slice(frame, day_index, group, code)
        point[shift] = scope_metrics(
            part, np.ones(len(days)), (bins, reference), germany_only=germany_only
        )
        draws[shift] = np.stack(
            [
                scope_metrics(part, w, (bins, reference), germany_only=germany_only, median=False)
                for w in weights
            ]
        )
        arrays[shift] = _arrays(frame, set(day_index))
        day_of = np.array([day_index[d] for d in arrays[shift]["date"].tolist()], dtype=np.int64)
        influence[shift] = _influences(arrays[shift], day_of, shape, germany_only=germany_only)
        if shift == 0:
            day_of_real = day_of
        del frame, part
    gate = METRICS.index(GATE)
    out = []
    for scope, scope_name in enumerate(SCOPES):
        if germany_only and scope != GERMANY:
            continue
        reference_counts = _counts(arrays[0], scope, reference, days[0])
        valid = np.isfinite(draws[0][:, scope, :, gate]).mean(axis=0)
        reference_shown = (
            reference_counts["observed"] >= MIN_OBSERVED
            and reference_counts["days"] >= MIN_DAYS
            and valid[reference] >= MIN_VALID
        )
        for bin_index, bin_label in enumerate(variable.bin_labels):
            counts = _counts(arrays[0], scope, bin_index, days[0])
            shown = (
                reference_shown
                and counts["observed"] >= MIN_OBSERVED
                and counts["days"] >= MIN_DAYS
                and valid[bin_index] >= MIN_VALID
            )
            row = {
                "scope": scope_name,
                "group": GROUPS[group],
                "variable": variable.name,
                "unit": variable.unit,
                "bin": bin_index,
                "bin_label": bin_label,
                "reference_bin": variable.bin_labels[reference],
                "primary": scope == GERMANY and bin_index in PRIMARY_BINS.get(variable.name, ()),
                **counts,
                "valid_draws": float(valid[bin_index]),
                "shown": bool(shown),
            }
            if row["primary"]:
                row.update(
                    robustness(
                        arrays[0],
                        day_of_real,
                        shape,
                        (variable.name, bin_index),
                    )
                )
            for index, metric in enumerate(METRICS):
                low, high = _percentiles(draws[0][:, scope, bin_index, index])
                value = point[0][scope, bin_index, index]
                row[metric] = _finite(value) if shown else None
                row[f"{metric}_block_low"] = _finite(low) if shown else None
                row[f"{metric}_block_high"] = _finite(high) if shown else None
            for name, metric in zip(LINEAR, NW_METRICS, strict=True):
                index = METRICS.index(metric)
                real = influence[0][(scope, name)]
                placebo = influence[PLACEBO_SHIFT][(scope, name)]
                estimates = {
                    "": (real.difference[bin_index], real.per_day[:, bin_index]),
                    "placebo_": (placebo.difference[bin_index], placebo.per_day[:, bin_index]),
                    "paired_": (
                        real.difference[bin_index] - placebo.difference[bin_index],
                        real.per_day[:, bin_index] - placebo.per_day[:, bin_index],
                    ),
                }
                paired_draws = (
                    draws[0][:, scope, bin_index, index]
                    - draws[PLACEBO_SHIFT][:, scope, bin_index, index]
                )
                block = {
                    "placebo_": _percentiles(draws[PLACEBO_SHIFT][:, scope, bin_index, index]),
                    "paired_": _percentiles(paired_draws),
                }
                for prefix, (estimate, per_day) in estimates.items():
                    low, high, p = interval(estimate, newey_west_se(per_day), len(days))
                    if prefix:
                        row[f"{prefix}{metric}"] = _finite(estimate) if shown else None
                        low_b, high_b = block[prefix]
                        row[f"{prefix}{metric}_block_low"] = _finite(low_b) if shown else None
                        row[f"{prefix}{metric}_block_high"] = _finite(high_b) if shown else None
                    row[f"{prefix}{metric}_nw_low"] = _finite(low) if shown else None
                    row[f"{prefix}{metric}_nw_high"] = _finite(high) if shown else None
                    row[f"{prefix}{metric}_nw_p"] = _finite(p) if shown else None
            out.append(row)
    return out


ROBUSTNESS_COLUMNS = {
    "effective_episodes_gap14": pl.Float64,
    "effective_seasons": pl.Float64,
    "season_differences": pl.String,
    "seasons_same_sign": pl.Boolean,
}
GATES: dict[str, pl.Expr] = {
    "shown": pl.col("shown"),
    "effective_days": pl.col("kish_days") >= MIN_DAYS,
    "effective_episodes": pl.col("effective_episodes") >= MIN_EFFECTIVE_EPISODES,
    "newey_west": pl.col(f"{GATE}_nw_low") > 0,
    "blocks": pl.col(f"{GATE}_block_low") > 0,
    "holm": pl.col("holm_p") < HOLM_ALPHA,
    "placebo_newey_west": pl.col(f"paired_{GATE}_nw_low") > 0,
    "placebo_blocks": pl.col(f"paired_{GATE}_block_low") > 0,
    "robustness": (pl.col("effective_episodes") < MIN_EFFECTIVE_EPISODES)
    | (pl.col("effective_episodes") >= ROBUST_BELOW)
    | (
        (pl.col("effective_episodes_gap14") >= MIN_EFFECTIVE_EPISODES)
        & (pl.col("effective_seasons") >= MIN_EFFECTIVE_EPISODES)
        & pl.col("seasons_same_sign")
    ),
}


def decide(frame: pl.DataFrame, others: list[float] | tuple[float, ...] = ()) -> pl.DataFrame:
    """Holm over the primary set and the gates that allow a statement on screen.

    Holm runs over every primary row; a row that is not shown enters with p = 1. ``others`` are
    the p-values of primary rows from a stored run of the variables this run leaves out, so the
    family stays the whole primary set.
    ``gates_failed`` names, for each primary row, the gates it does not clear: shown (rows, days
    and valid draws), at least 20 effective days (Kish), at least 2 effective episodes (Kish
    over the rows per episode, an episode being a run of days at most 7 days apart), the
    Newey-West and the 7-day block interval above zero, Holm under 0.05, the paired
    difference to the placebo above zero in both views, and the robustness rule for a row with 2
    to 2.5 effective episodes: also 2 effective episodes with gaps of up to 14 days, 2 effective
    seasons, and the same sign in every season with 10 % or more of its arrivals.
    """
    for name, dtype in ROBUSTNESS_COLUMNS.items():
        if name not in frame.columns:
            frame = frame.with_columns(pl.lit(None, dtype=dtype).alias(name))
    candidates = frame.with_row_index("row").filter(pl.col("primary"))
    p_values = candidates.select(
        pl.when(pl.col("shown") & pl.col(f"{GATE}_nw_p").is_not_null())
        .then(pl.col(f"{GATE}_nw_p"))
        .otherwise(1.0)
    ).to_series()
    adjusted = holm([*p_values.to_list(), *others])[: candidates.height]
    holm_frame = pl.DataFrame(
        {"row": candidates["row"], "holm_p": adjusted},
        schema={"row": pl.UInt32, "holm_p": pl.Float64},
    )
    joined = frame.with_row_index("row").join(holm_frame, on="row", how="left").drop("row")
    failed = [
        pl.when(expression.fill_null(value=False)).then(None).otherwise(pl.lit(name))
        for name, expression in GATES.items()
    ]
    return joined.with_columns(
        pl.when(pl.col("primary"))
        .then(pl.concat_str(failed, separator=" ", ignore_nulls=True))
        .alias("gates_failed")
    ).with_columns(
        (pl.col("primary") & (pl.col("gates_failed") == "")).fill_null(value=False).alias("allowed")
    )


def estimate(
    loader: Loader,
    days: list[date],
    draws: tuple[int, int, int],
    *,
    germany_only: bool = False,
    subset: Subset | None = None,
) -> pl.DataFrame:
    """Every curve (or those of ``subset``), scanned one group and variable at a time, with the
    decision columns; ``draws`` is (replicates, seed, block days)."""
    replicates, seed, block = draws
    weights = draw_weights(len(days), replicates, seed, block)
    codes = range(len(VARIABLES)) if subset is None else subset.codes
    rows = []
    for group in range(len(GROUPS)):
        for code in codes:
            rows.extend(curve_rows(loader, days, weights, (group, code), germany_only=germany_only))
    others = () if subset is None else subset.others
    return decide(pl.DataFrame(rows, infer_schema_length=None), others)


HARSH: dict[str, tuple[str, tuple[int, ...]]] = {
    "below_minus_5": ("temperature", (0, 1)),
    "30_degrees_or_more": ("temperature", (9,)),
    "gust_18_or_more": ("gust", (3, 4, 5)),
    "rain_5mm_or_more": ("precipitation", (3, 4)),
    "snow_5cm_or_more": ("snow", (2, 3, 4)),
}


def daily(cells: pl.LazyFrame) -> pl.DataFrame:
    """Per service day: rows, shares late and cancelled, the share of rows in harsh bins, and
    whether the day lies within 3 days of the timetable change."""
    totals = (
        cells.filter(pl.col("variable") == 0)
        .group_by("service_date")
        .agg(pl.col(["planned", "cancelled", "observed", "ge6", "ge16"]).sum())
        .with_columns(
            (pl.col("cancelled") / pl.col("planned")).alias("cancelled_share"),
            (pl.col("ge6") / pl.col("observed")).alias("late6_share"),
            (pl.col("ge16") / pl.col("observed")).alias("late16_share"),
            pl.col("service_date").is_in(timetable_change_days()).alias("timetable_change"),
        )
        .collect()
    )
    for name, (variable, harsh_bins) in HARSH.items():
        share = (
            cells.filter(pl.col("variable") == CODE[variable])
            .group_by("service_date")
            .agg(
                (
                    pl.col("planned").filter(pl.col("bin").is_in(list(harsh_bins))).sum()
                    / pl.col("planned").sum()
                ).alias(name)
            )
            .collect()
        )
        totals = totals.join(share, on="service_date", how="left")
    return totals.sort("service_date")

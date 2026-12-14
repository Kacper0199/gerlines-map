"""Calendar-adjusted weather curves from cell sums, Newey-West intervals across days and a block
bootstrap.

For one Land (or all of Germany) and one category group, a curve gives per weather bin the share
of observed arrivals at least ``t`` minutes late, the share of planned arrivals cancelled and the
share of resolved arrivals (observed or cancelled) that were 6 or more minutes late or cancelled.
The adjusted value comes from a linear probability model with one fixed effect per calendar stratum
(local hour x weekday type x season period; for Germany also x Land) and one effect per weather
bin, fitted by weighted least squares on the cell sums, which are sufficient for it. Profiling out
the strata leaves a small system per curve:

    (diag(n_b) - N' diag(1/n_s) N) beta = k_b - N' (k_s / n_s)

with ``N`` the stratum by bin counts. What a reader sees is ``beta_b - beta_ref``: the difference to
the reference bin within the same strata. Bins that share no stratum with the reference component
are not identified and stay missing. The median is the grouped median of whole minutes read from
the shares at least 0 to 30 minutes late (a level, exploratory only, without intervals).

Intervals for a decision are Newey-West intervals across days (Bartlett weights, lag 3, a t
quantile with days - 1 degrees of freedom) on the per-day influence of ``beta_b - beta_ref``; a
bootstrap of 7-day blocks is the second view. The placebo shares the draws, so real and placebo
pair day by day.
"""

import math
from dataclasses import dataclass

import numpy as np
import polars as pl

from gerlines_weather.cells import COUNTS, GROUPS, THRESHOLDS
from gerlines_weather.sources import VARIABLES
from gerlines_weather.stations import LAND_CODES
from gerlines_weather.strata import STRATA

MIN_OBSERVED = 1000
MIN_DAYS = 20
MIN_VALID = 0.99
MIN_EFFECTIVE_EPISODES = 2.0
EPISODE_GAP_DAYS = 7
NW_LAG = 3
Z975 = 1.959963984540054
LANDS = len(LAND_CODES)
GERMANY = LANDS
SCOPES: tuple[str, ...] = (*LAND_CODES, "DE")
COLUMN = {name: index for index, name in enumerate(COUNTS)}
OUTCOMES: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    "late6": (("ge6",), ("observed",)),
    "late16": (("ge16",), ("observed",)),
    "cancelled": (("cancelled",), ("planned",)),
    "late6_or_cancelled": (("ge6", "cancelled"), ("observed", "cancelled")),
}
LINEAR: tuple[str, ...] = tuple(OUTCOMES)
METRICS: tuple[str, ...] = tuple(
    f"{prefix}{name}_{kind}"
    for prefix in ("", "diff_")
    for kind in ("unadjusted", "adjusted")
    for name in ("median_min", *LINEAR)
)
NW_METRICS: tuple[str, ...] = tuple(f"diff_{name}_adjusted" for name in LINEAR)
MAX_BINS = max(len(variable.bin_labels) for variable in VARIABLES)


def grouped_median(survival: np.ndarray, thresholds: tuple[int, ...] = THRESHOLDS) -> np.ndarray:
    """Median from ``survival[..., k] = P(delay >= thresholds[k])``; NaN outside the thresholds.

    A whole minute ``m`` stands for the interval from ``m - 0.5`` to ``m + 0.5``, and the mass
    between two thresholds is spread evenly over the minutes between them.
    """
    steps = np.diff(np.asarray(thresholds, dtype=np.float64))
    starts = np.asarray(thresholds[:-1], dtype=np.float64)
    upper = survival[..., 1:]
    lower = survival[..., :-1]
    crossing = (lower >= 0.5) & (upper < 0.5)
    has = crossing.any(axis=-1)
    index = np.where(has, crossing.argmax(axis=-1), 0)
    s_t = np.take_along_axis(lower, index[..., None], axis=-1)[..., 0]
    s_next = np.take_along_axis(upper, index[..., None], axis=-1)[..., 0]
    with np.errstate(divide="ignore", invalid="ignore"):
        median = starts[index] - 0.5 + steps[index] * (s_t - 0.5) / (s_t - s_next)
    return np.where(has, median, np.nan)


def _components(present: np.ndarray, reference: int) -> np.ndarray:
    """Bins linked to the reference bin (else to the largest bin) through shared strata."""
    bins = present.shape[1]
    occupied = present.any(axis=0)
    if not occupied.any():
        return occupied
    as_float = present.astype(np.float64)
    linked = (as_float.T @ as_float) > 0
    start = reference if occupied[reference] else int(np.argmax(present.sum(axis=0)))
    seen = np.zeros(bins, dtype=bool)
    seen[start] = True
    frontier = [start]
    while frontier:
        current = frontier.pop()
        for other in np.flatnonzero(linked[current] & ~seen):
            seen[other] = True
            frontier.append(other)
    return seen


def _adjusted(weights: np.ndarray, outcomes: np.ndarray, reference: int) -> np.ndarray:
    """Adjusted share per bin and outcome; ``weights`` (S, B), ``outcomes`` (T, S, B); (B, T)."""
    bins = weights.shape[1]
    result = np.full((bins, outcomes.shape[0]), np.nan)
    keep_bins = _components(weights > 0, reference)
    if not keep_bins.any():
        return result
    n = weights[:, keep_bins]
    n_s = n.sum(axis=1)
    rows = n_s > 0
    n, n_s = n[rows], n_s[rows]
    k = outcomes[:, rows][:, :, keep_bins]
    k_s = k.sum(axis=2)
    n_b = n.sum(axis=0)
    k_b = k.sum(axis=1)
    system = np.diag(n_b) - (n / n_s[:, None]).T @ n
    right = k_b - (k_s / n_s) @ n
    beta = right @ np.linalg.pinv(system).T
    total = n_b.sum()
    level = k_b.sum(axis=1) / total
    centred = beta - (beta @ n_b)[:, None] / total
    result[keep_bins] = (level[:, None] + centred).T
    return result


THRESHOLD_ROWS = [COLUMN[f"ge{t}"] for t in THRESHOLDS]
LATE_ROWS = [COLUMN["ge6"], COLUMN["ge16"]]


def curve_metrics(sums: np.ndarray, reference: int, *, median: bool = True) -> np.ndarray:
    """Metrics per bin from cell sums ``sums`` (counts, strata, bins); shape (bins, metrics).

    Without ``median`` only the shares at 6 and 16 minutes are fitted and the medians are NaN:
    the bootstrap draws skip the 20-threshold fit the medians need.
    """
    observed = sums[COLUMN["observed"]]
    planned = sums[COLUMN["planned"]]
    cancelled = sums[COLUMN["cancelled"]]
    rows = THRESHOLD_ROWS if median else LATE_ROWS
    shares = sums[rows]
    with np.errstate(divide="ignore", invalid="ignore"):
        raw_survival = (shares.sum(axis=1) / observed.sum(axis=0)).T
    adj_survival = _adjusted(observed, shares, reference)
    late6, late16 = rows.index(COLUMN["ge6"]), rows.index(COLUMN["ge16"])
    if median:
        monotone = np.minimum.accumulate(np.clip(adj_survival, 0.0, 1.0), axis=1)
        medians = grouped_median(raw_survival), grouped_median(monotone)
    else:
        medians = np.full(observed.shape[1], np.nan), np.full(observed.shape[1], np.nan)
    resolved = observed + cancelled
    either = (sums[COLUMN["ge6"]] + cancelled)[None]
    with np.errstate(divide="ignore", invalid="ignore"):
        raw = [
            medians[0],
            raw_survival[:, late6],
            raw_survival[:, late16],
            cancelled.sum(axis=0) / planned.sum(axis=0),
            either[0].sum(axis=0) / resolved.sum(axis=0),
        ]
    adjusted = [
        medians[1],
        adj_survival[:, late6],
        adj_survival[:, late16],
        _adjusted(planned, cancelled[None], reference)[:, 0],
        _adjusted(resolved, either, reference)[:, 0],
    ]
    level = np.concatenate([np.stack(raw, axis=-1), np.stack(adjusted, axis=-1)], axis=-1)
    return np.concatenate([level, level - level[reference]], axis=-1)


@dataclass(frozen=True, slots=True)
class Slice:
    """Rows of one category group and variable: day index, flat cell key per row and count
    (count column, row of a stratum present, bin), counts, and the Land of each stratum present."""

    group: int
    variable: int
    day: np.ndarray
    key: np.ndarray
    counts: np.ndarray
    strata_land: np.ndarray


def to_slice(frame: pl.DataFrame, day_index: dict, group: int, variable: int) -> Slice:
    """Rows with a weather bin keyed for ``np.bincount``; days not in ``day_index`` are dropped.

    Only the (Land, stratum) pairs present get a row, so the sums stay small.
    """
    part = frame.filter((pl.col("bin") >= 0) & pl.col("service_date").is_in(list(day_index)))
    day = np.array([day_index[d] for d in part["service_date"].to_list()], dtype=np.int32)
    land = part["land"].to_numpy().astype(np.int64)
    pair = land * STRATA + part["stratum"].to_numpy().astype(np.int64)
    present, row = np.unique(pair, return_inverse=True)
    cell = row.astype(np.int64) * MAX_BINS + part["bin"].to_numpy().astype(np.int64)
    width = len(present) * MAX_BINS
    key = cell[:, None] + width * np.arange(len(COUNTS), dtype=np.int64)[None, :]
    counts = part.select(list(COUNTS)).to_numpy().astype(np.float64)
    return Slice(group, variable, day, key, counts, (present // STRATA).astype(np.int64))


def slice_sums(part: Slice, day_weights: np.ndarray) -> np.ndarray:
    """Weighted sums shaped (counts, stratum present, bin)."""
    strata = len(part.strata_land)
    weights = (day_weights[part.day][:, None] * part.counts).ravel()
    sums = np.bincount(part.key.ravel(), weights=weights, minlength=len(COUNTS) * strata * MAX_BINS)
    return sums.reshape(len(COUNTS), strata, MAX_BINS)


def scope_metrics(
    part: Slice,
    day_weights: np.ndarray,
    curve: tuple[int, int],
    *,
    germany_only: bool = False,
    median: bool = True,
) -> np.ndarray:
    """Metrics shaped (scope, bin, metric) for one set of day weights; ``curve`` is (bins,
    reference bin)."""
    bins, reference = curve
    out = np.full((len(SCOPES), MAX_BINS, len(METRICS)), np.nan)
    if not len(part.strata_land):
        return out
    sums = slice_sums(part, day_weights)[..., :bins]
    if not germany_only:
        for land in np.unique(part.strata_land):
            out[land, :bins] = curve_metrics(
                sums[:, part.strata_land == land], reference, median=median
            )
    out[GERMANY, :bins] = curve_metrics(sums, reference, median=median)
    return out


def all_metrics(parts: list[Slice], day_weights: np.ndarray) -> np.ndarray:
    """Metrics shaped (group, variable, scope, bin, metric) for one set of day weights."""
    out = np.full((len(GROUPS), len(VARIABLES), len(SCOPES), MAX_BINS, len(METRICS)), np.nan)
    for part in parts:
        variable = VARIABLES[part.variable]
        out[part.group, part.variable] = scope_metrics(
            part, day_weights, (len(variable.bin_labels), variable.reference_bin)
        )
    return out


def day_weights(days: int, rng: np.random.Generator, block: int = 1) -> np.ndarray:
    """Bootstrap weight per day: how often its block of ``block`` consecutive days was drawn."""
    blocks = -(-days // block)
    drawn = rng.multinomial(blocks, np.full(blocks, 1.0 / blocks))
    return np.repeat(drawn, block)[:days].astype(np.float64)


def draw_weights(days: int, replicates: int, seed: int, block: int) -> list[np.ndarray]:
    """The bootstrap draws, the same for every curve and for real and placebo weather."""
    rng = np.random.default_rng(seed)
    return [day_weights(days, rng, block) for _ in range(replicates)]


def bootstrap(
    parts: list[Slice], days: int, replicates: int, seed: int, block: int = 1
) -> np.ndarray:
    """Replicates of ``all_metrics`` under day-block resampling; shape (replicates, ...)."""
    return np.stack([all_metrics(parts, w) for w in draw_weights(days, replicates, seed, block)])


@dataclass(frozen=True, slots=True)
class Influence:
    """``beta_b - beta_ref`` per bin and its per-day influence (days, bins); NaN where unknown."""

    difference: np.ndarray
    per_day: np.ndarray


@dataclass(frozen=True, slots=True)
class CurveRows:
    """Cell rows of one curve: day index, stratum id, bin, weight and outcome sums."""

    day: np.ndarray
    strata: np.ndarray
    bins: np.ndarray
    weight: np.ndarray
    outcome: np.ndarray


def day_influence(rows: CurveRows, shape: tuple[int, int, int]) -> Influence:
    """Linearised per-day influence of the bin effects of one curve (Frisch-Waugh-Lovell).

    ``shape`` is (days, bins, reference bin). The influence of day ``d`` on ``beta`` is
    ``A^-1 u_d`` with ``u_d`` the day's residuals times the regressors left after the strata.
    """
    days, bins, reference = shape
    strata, bins_of_rows, weight = rows.strata, rows.bins, rows.weight
    difference = np.full(bins, np.nan)
    per_day = np.full((days, bins), np.nan)
    _, s = np.unique(strata, return_inverse=True)
    count = int(s.max()) + 1 if len(s) else 0
    cell = s * bins + bins_of_rows
    n_full = np.bincount(cell, weights=weight, minlength=count * bins).reshape(count, bins)
    identified = _components(n_full > 0, reference)
    if not len(s) or not identified[reference]:
        return Influence(difference, per_day)
    use = identified[bins_of_rows]
    day, s, b, n, k = rows.day[use], s[use], bins_of_rows[use], weight[use], rows.outcome[use]
    big_n = np.bincount(s * bins + b, weights=n, minlength=count * bins).reshape(count, bins)
    big_k = np.bincount(s * bins + b, weights=k, minlength=count * bins).reshape(count, bins)
    n_s = big_n.sum(axis=1)
    keep = n_s > 0
    share = np.zeros((count, bins))
    share[keep] = big_n[keep] / n_s[keep, None]
    n_b = big_n.sum(axis=0)
    system = np.diag(n_b) - share[keep].T @ big_n[keep]
    right = big_k.sum(axis=0) - big_n[keep].T @ (big_k[keep].sum(axis=1) / n_s[keep])
    free = np.flatnonzero(identified & (np.arange(bins) != reference) & (n_b > 0))
    beta = np.zeros(bins)
    if len(free):
        beta[free] = np.linalg.solve(system[np.ix_(free, free)], right[free])
    alpha = np.zeros(count)
    alpha[keep] = (big_k[keep].sum(axis=1) - big_n[keep] @ beta) / n_s[keep]
    residual = k - n * (alpha[s] + beta[b])
    score = np.bincount(day * bins + b, weights=residual, minlength=days * bins).reshape(days, bins)
    for column in free:
        score[:, column] -= np.bincount(day, weights=residual * share[s, column], minlength=days)
    difference[identified] = beta[identified]
    per_day[:, reference] = 0.0
    if len(free):
        per_day[:, free] = np.linalg.solve(system[np.ix_(free, free)], score[:, free].T).T
    return Influence(difference, per_day)


def newey_west_se(per_day: np.ndarray, lag: int = NW_LAG) -> float:
    """Standard error of a sum of per-day terms with Bartlett weights up to ``lag`` days."""
    centred = per_day - per_day.mean()
    variance = float(centred @ centred)
    for step in range(1, lag + 1):
        variance += 2 * (1 - step / (lag + 1)) * float(centred[step:] @ centred[:-step])
    return math.sqrt(max(variance, 0.0))


def t975(degrees: int) -> float:
    """The 97.5 % quantile of Student's t (Cornish-Fisher expansion, exact to 1e-4 above 30)."""
    z = Z975
    return z + (z**3 + z) / (4 * degrees) + (5 * z**5 + 16 * z**3 + 3 * z) / (96 * degrees**2)


def interval(estimate: float, se: float, days: int) -> tuple[float, float, float]:
    """95 % interval and two-sided p-value; the p-value maps |t| onto the normal through the
    ratio of the 97.5 % quantiles, so p is 0.05 exactly at the interval's end."""
    if not (math.isfinite(estimate) and math.isfinite(se)) or se == 0:
        return math.nan, math.nan, math.nan
    quantile = t975(days - 1)
    z = abs(estimate / se) * Z975 / quantile
    return estimate - quantile * se, estimate + quantile * se, math.erfc(z / math.sqrt(2))


def holm(p_values: list[float]) -> list[float]:
    """Holm's step-down adjusted p-values, in the input order."""
    order = sorted(range(len(p_values)), key=lambda index: p_values[index])
    adjusted = [math.nan] * len(p_values)
    running = 0.0
    total = len(p_values)
    for rank, index in enumerate(order):
        running = max(running, min(1.0, (total - rank) * p_values[index]))
        adjusted[index] = running
    return adjusted


def spells(days: list) -> int:
    """Runs of consecutive calendar days in a sorted list of dates."""
    return sum(1 for i, day in enumerate(days) if i == 0 or (day - days[i - 1]).days != 1)


def kish(per_day: np.ndarray) -> float:
    """Kish's effective number of units (days, episodes) from the rows per unit."""
    total = per_day.sum()
    return float(total**2 / (per_day**2).sum()) if total > 0 else 0.0


def episodes(per_day: dict, gap: int = EPISODE_GAP_DAYS) -> list[float]:
    """Rows per episode: a run of days with rows in which consecutive days are at most ``gap``
    calendar days apart (a gap of up to 7 days keeps the episode going)."""
    totals: list[float] = []
    previous = None
    for day in sorted(per_day):
        if previous is None or (day - previous).days > gap:
            totals.append(0.0)
        totals[-1] += per_day[day]
        previous = day
    return totals

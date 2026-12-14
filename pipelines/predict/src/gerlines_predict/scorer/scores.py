"""Proper scores as sums: per-row statistics in exact integers, scores as functions of their sums.

Every score is a function of sums over pairs, so days add up, a day-block bootstrap redraws whole
days by weighting their sums, and a rerun gives the same bits: point errors, pinball losses and
interval counts are integers in ticks (pinball times 100), chances enter as fixed point (``FIXED``
units of one).

- **Point** (Q1m): mean absolute error, mean error (bias), shares within 2 and 5 minutes
  (reported, never decisive).
- **Quantiles and intervals** (Q1m): pinball loss per level, the share at or under each quantile,
  the width from the point forecast, the share inside each central interval and the weighted
  interval score over the symmetric levels around the median (Bracher et al. 2021).
- **Chances** (Q1): Brier score, log loss with forecasts clipped to ``LOG_FLOOR`` and its
  complement, the Murphy decomposition over ``BINS`` fixed bins (reliability, resolution,
  uncertainty, and the within-bin rest so the four add up to the Brier score) and the bins of the
  calibration table.
"""

import math
from collections.abc import Mapping
from dataclasses import dataclass

import numpy as np
import polars as pl

FIXED = 10**9
LOG_FLOOR = 0.005
BINS = 10
LOSSES = ("mae", "pinball", "wis", "brier", "logloss")


@dataclass(frozen=True)
class Model:
    """A scored forecast: a point column ``name``, quantile columns ``name_q<pct>`` and chance
    columns ``name_p<T>``."""

    name: str
    point: bool = True
    quantiles: tuple[int, ...] = ()
    thresholds: tuple[int, ...] = ()

    def pairs(self) -> list[int]:
        return [q for q in self.quantiles if q < 50 and 100 - q in self.quantiles]


def present(*names: str) -> pl.Expr:
    return pl.all_horizontal([pl.col(name).is_not_null() for name in names])


def counted(condition: pl.Expr, value: pl.Expr) -> pl.Expr:
    return pl.when(condition).then(value.cast(pl.Int64)).otherwise(pl.lit(0, dtype=pl.Int64))


def statistics(model: Model, tick: int) -> dict[str, pl.Expr]:
    """Per-row integer statistics of a model; zero where the model or the outcome is missing."""
    m = model.name
    stats: dict[str, pl.Expr] = {}
    truth = pl.col("truth")
    near = {2: 2 * 60 // tick, 5: 5 * 60 // tick}
    if model.point:
        ok = present(m, "truth")
        error = pl.col(m) - truth
        stats |= {
            f"{m}.n": counted(ok, pl.lit(1)),
            f"{m}.abs": counted(ok, error.abs()),
            f"{m}.err": counted(ok, error),
            f"{m}.w2": counted(ok, error.abs() <= near[2]),
            f"{m}.w5": counted(ok, error.abs() <= near[5]),
        }
    for level in model.quantiles:
        q = f"{m}_q{level}"
        ok = present(q, "truth")
        diff = truth - pl.col(q)
        loss = pl.max_horizontal(level * diff, (level - 100) * diff)
        stats |= {
            f"{m}.q{level}.n": counted(ok, pl.lit(1)),
            f"{m}.q{level}.pin": counted(ok, loss),
            f"{m}.q{level}.cov": counted(ok, truth <= pl.col(q)),
        }
        if model.point:
            both = present(q, m, "truth")
            stats |= {
                f"{m}.q{level}.wn": counted(both, pl.lit(1)),
                f"{m}.q{level}.wid": counted(both, pl.col(q) - pl.col(m)),
            }
    for low in model.pairs():
        lo, hi = f"{m}_q{low}", f"{m}_q{100 - low}"
        ok = present(lo, hi, "truth")
        stats |= {
            f"{m}.c{low}.n": counted(ok, pl.lit(1)),
            f"{m}.c{low}.cov": counted(ok, (truth >= pl.col(lo)) & (truth <= pl.col(hi))),
        }
    for threshold in model.thresholds:
        p, o = pl.col(f"{m}_p{threshold}"), pl.col(f"late_{threshold}").cast(pl.Float64)
        ok = present(f"{m}_p{threshold}", f"late_{threshold}")
        clipped = p.clip(LOG_FLOOR, 1 - LOG_FLOOR)
        log = -(o * clipped.log() + (1 - o) * (1 - clipped).log())
        k = (p * BINS).floor().clip(0, BINS - 1)
        key = f"{m}.p{threshold}"
        stats |= {
            f"{key}.n": counted(ok, pl.lit(1)),
            f"{key}.bs": counted(ok, ((p - o) ** 2 * FIXED).round()),
            f"{key}.ls": counted(ok, (log * FIXED).round()),
            f"{key}.o": counted(ok, o),
            f"{key}.f": counted(ok, (p * FIXED).round()),
        }
        for b in range(BINS):
            inside = ok & (k == b)
            stats |= {
                f"{key}.b{b}.n": counted(inside, pl.lit(1)),
                f"{key}.b{b}.o": counted(inside, o),
                f"{key}.b{b}.f": counted(inside, (p * FIXED).round()),
            }
    return stats


def ratio(top: np.ndarray, bottom: np.ndarray) -> np.ndarray:
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(bottom > 0, top / np.where(bottom > 0, bottom, 1), np.nan)


def scores(model: Model, sums: Mapping[str, np.ndarray], tick: int) -> dict[str, np.ndarray]:
    """Scores from summed statistics; ``sums`` values are arrays (one entry per bootstrap draw,
    or one for the estimate). Point and quantile scores are in minutes."""
    m = model.name
    to_minutes = tick / 60
    out: dict[str, np.ndarray] = {}
    if model.point:
        n = sums[f"{m}.n"]
        out |= {
            "mae": ratio(sums[f"{m}.abs"], n) * to_minutes,
            "mean_error": ratio(sums[f"{m}.err"], n) * to_minutes,
            "within2": ratio(sums[f"{m}.w2"], n),
            "within5": ratio(sums[f"{m}.w5"], n),
        }
    pinballs = {}
    for level in model.quantiles:
        n = sums[f"{m}.q{level}.n"]
        pinballs[level] = ratio(sums[f"{m}.q{level}.pin"], 100 * n) * to_minutes
        out[f"pinball_q{level}"] = pinballs[level]
        out[f"cover_q{level}"] = ratio(sums[f"{m}.q{level}.cov"], n)
        if model.point:
            out[f"width_q{level}"] = (
                ratio(sums[f"{m}.q{level}.wid"], sums[f"{m}.q{level}.wn"]) * to_minutes
            )
    for low in model.pairs():
        out[f"cover_c{low}"] = ratio(sums[f"{m}.c{low}.cov"], sums[f"{m}.c{low}.n"])
    if 50 in model.quantiles and model.pairs():
        levels = [50, *model.pairs(), *(100 - low for low in model.pairs())]
        out["wis"] = sum(pinballs[level] for level in levels) / (len(model.pairs()) + 0.5)
    for threshold in model.thresholds:
        out |= chance_scores(f"{m}.p{threshold}", threshold, sums)
    return out


def chance_scores(key: str, threshold: int, sums: Mapping[str, np.ndarray]) -> dict:
    n = sums[f"{key}.n"]
    brier = ratio(sums[f"{key}.bs"], n) / FIXED
    base = ratio(sums[f"{key}.o"], n)
    rel = np.zeros_like(brier)
    res = np.zeros_like(brier)
    for b in range(BINS):
        nb = sums[f"{key}.b{b}.n"]
        forecast = ratio(sums[f"{key}.b{b}.f"], nb) / FIXED
        observed = ratio(sums[f"{key}.b{b}.o"], nb)
        rel += np.where(nb > 0, nb * (forecast - observed) ** 2, 0.0)
        res += np.where(nb > 0, nb * (observed - base) ** 2, 0.0)
    rel = ratio(rel, n)
    res = ratio(res, n)
    unc = base * (1 - base)
    suffix = f"p{threshold}"
    return {
        f"brier_{suffix}": brier,
        f"logloss_{suffix}": ratio(sums[f"{key}.ls"], n) / FIXED,
        f"base_rate_{suffix}": base,
        f"mean_forecast_{suffix}": ratio(sums[f"{key}.f"], n) / FIXED,
        f"reliability_{suffix}": rel,
        f"resolution_{suffix}": res,
        f"uncertainty_{suffix}": unc,
        f"within_bin_{suffix}": brier - rel + res - unc,
    }


def calibration_bins(key: str, sums: Mapping[str, np.ndarray]) -> list[dict[str, np.ndarray]]:
    """Per fixed bin: count, mean forecast, observed share and their gap."""
    rows = []
    for b in range(BINS):
        nb = sums[f"{key}.b{b}.n"]
        forecast = ratio(sums[f"{key}.b{b}.f"], nb) / FIXED
        observed = ratio(sums[f"{key}.b{b}.o"], nb)
        rows.append(
            {"n": nb, "forecast": forecast, "observed": observed, "gap": observed - forecast}
        )
    return rows


def wilson(successes: float, n: float, z: float = 1.959963984540054) -> tuple[float, float]:
    """The Wilson score interval of a share (independent pairs)."""
    if n <= 0:
        return (math.nan, math.nan)
    share = successes / n
    centre = (share + z * z / (2 * n)) / (1 + z * z / n)
    half = z * math.sqrt(share * (1 - share) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return (centre - half, centre + half)


def is_loss(score: str) -> bool:
    return score.split("_", maxsplit=1)[0] in LOSSES

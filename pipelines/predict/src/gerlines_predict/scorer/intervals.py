"""Intervals across service days that are not independent.

The daily late share is autocorrelated (lag 1: 0.40 inside a 30-day window, 0.78 from June to
October, measured), so resampling days as if independent gives intervals that
are too narrow. Two methods, both over the days of a cell in date order:

- **Newey-West with fixed-b critical values** (decides): every score is a smooth function of
  sums, so each day's influence is its delete-one-day pseudo-value
  ``C * estimate - (C - 1) * estimate_without_day``; their long-run variance with Bartlett weights
  ``1 - j / 4`` up to lag 3 (bandwidth ``M = 4``), each autocovariance divided by ``C`` and no
  small-sample factor, divided by ``C`` gives the standard error. Intervals and p-values use the
  fixed-b distribution of Kiefer and Vogelsang (2005) at ``b = M / C``, which carries
  the small-sample correction the t quantile on ``C - 1`` degrees of freedom missed (89.8 %
  coverage at 20 independent days). Its quantiles were simulated (``scripts/fixed_b_table.py``,
  1,000,000 paths, seed 20261113, within 0.017 of the published Table I for ``b <= 0.2``) and are
  held as quartics in ``b`` per level (``FIXED_B``). For a mean of equal days the pseudo-values are
  the daily values themselves.
- **Block bootstrap** (second view): circular blocks of 7 consecutive days are drawn until the
  window is filled, their sums re-added, and the percentile interval taken.

Even these cover less than the nominal level when days are strongly correlated and windows are
short; the measured coverage is in docs/forecasting.md section 10.
"""

import math
from functools import lru_cache
from statistics import NormalDist

import numpy as np

LAG = 3
BANDWIDTH = LAG + 1
BLOCK_DAYS = 7
DECISION = "newey_west_fixed_b_lag3"
SECOND = "block_bootstrap_7_days"
FIXED_B: dict[float, tuple[float, ...]] = {
    0.5: (0.67449, 0.50095, 0.25974, -0.12653, 0.00674),
    0.6: (0.84162, 0.65008, 0.45131, -0.37181, 0.10454),
    0.7: (1.03643, 0.86183, 0.642, -0.58868, 0.17431),
    0.8: (1.28155, 1.17467, 1.01175, -1.10979, 0.37962),
    0.85: (1.43953, 1.41428, 1.29721, -1.53634, 0.54854),
    0.9: (1.64485, 1.80291, 1.66071, -2.171, 0.82067),
    0.925: (1.78046, 2.10335, 1.91928, -2.67558, 1.04986),
    0.95: (1.95996, 2.51915, 2.47321, -3.72665, 1.53735),
    0.96: (2.05375, 2.77546, 2.6745, -4.13915, 1.72016),
    0.97: (2.17009, 3.07895, 3.20179, -5.19337, 2.24817),
    0.975: (2.2414, 3.27823, 3.52617, -5.83064, 2.55072),
    0.98: (2.32635, 3.51731, 4.02826, -6.8486, 3.06376),
    0.985: (2.43238, 3.89391, 4.3256, -7.61623, 3.46289),
    0.99: (2.57583, 4.44966, 4.58682, -8.34806, 3.80204),
    0.995: (2.80703, 5.45032, 5.24359, -10.43485, 4.9535),
    0.999: (3.29053, 8.37461, 5.053, -13.05537, 6.66819),
}
LEVELS = tuple(sorted(FIXED_B))


def fixed_b(days: int, lag: int = LAG) -> float:
    """``b = M / C``: the Bartlett bandwidth ``M = lag + 1`` over the number of days, at most 1."""
    return min((lag + 1) / days, 1.0)


def fixed_b_quantiles(b: float) -> list[float]:
    """The quantiles of ``|t|`` at ``LEVELS`` for this ``b``."""
    return [sum(c * b**power for power, c in enumerate(FIXED_B[level])) for level in LEVELS]


def fixed_b_quantile(level: float, b: float) -> float:
    """The ``level`` quantile of ``|t|`` (a two-sided interval at ``level``): from the table,
    interpolated on the logarithm of the tail between its levels, beyond 0.999 scaled like the
    normal quantile."""
    quantiles = fixed_b_quantiles(b)
    if level >= LEVELS[-1]:
        normal = NormalDist().inv_cdf(0.5 + level / 2)
        return quantiles[-1] * normal / NormalDist().inv_cdf(0.5 + LEVELS[-1] / 2)
    if level <= LEVELS[0]:
        return quantiles[0] * level / LEVELS[0]
    for (low, c_low), (high, c_high) in zip(
        zip(LEVELS, quantiles, strict=True),
        zip(LEVELS[1:], quantiles[1:], strict=True),
        strict=False,
    ):
        if low <= level <= high:
            share = (math.log(1 - level) - math.log(1 - low)) / (
                math.log(1 - high) - math.log(1 - low)
            )
            return c_low + share * (c_high - c_low)
    raise AssertionError(level)


def fixed_b_p(t: float, b: float) -> float:
    """The two-sided p-value ``P(|t*| > t)`` of the fixed-b distribution, the inverse of
    :func:`fixed_b_quantile`."""
    t = abs(t)
    quantiles = fixed_b_quantiles(b)
    if t <= quantiles[0]:
        return 1 - LEVELS[0] * t / quantiles[0]
    if t >= quantiles[-1]:
        normal = NormalDist().inv_cdf(0.5 + LEVELS[-1] / 2)
        return 2 * (1 - NormalDist().cdf(t * normal / quantiles[-1]))
    for index in range(len(LEVELS) - 1):
        c_low, c_high = quantiles[index], quantiles[index + 1]
        if c_low <= t <= c_high:
            share = (t - c_low) / (c_high - c_low)
            tail_low, tail_high = 1 - LEVELS[index], 1 - LEVELS[index + 1]
            return math.exp(math.log(tail_low) + share * (math.log(tail_high) - math.log(tail_low)))
    raise AssertionError(t)


def critical_value(level: float, size: int, lag: int = LAG) -> float:
    """The multiplier of the standard error for a two-sided interval at ``level`` over ``size``
    clusters: fixed-b for day clusters (``lag > 0``), Student t on ``size - 1`` degrees of freedom
    for independent clusters."""
    if lag > 0:
        return fixed_b_quantile(level, fixed_b(size, lag))
    return t_quantile(1 - (1 - level) / 2, size - 1)


EXACT_T_BELOW = 4


def exact_t_quantile(p: float, df: int) -> float:
    """The exact Student t quantile for 1, 2 or 3 degrees of freedom: closed forms for 1 and 2,
    the exact distribution function (:func:`t_sf`) inverted by bisection for 3."""
    if p < 0.5:
        return -exact_t_quantile(1 - p, df)
    if df == 1:
        return math.tan(math.pi * (p - 0.5))
    if df == 2:
        return (2 * p - 1) / math.sqrt(2 * p * (1 - p))
    low, high = 0.0, 1.0
    while t_sf(high, df) > 1 - p:
        high *= 2
    for _ in range(200):
        middle = (low + high) / 2
        if t_sf(middle, df) > 1 - p:
            low = middle
        else:
            high = middle
    return (low + high) / 2


def t_quantile(p: float, df: int) -> float:
    """The Student t quantile: exact below 4 degrees of freedom (:func:`exact_t_quantile`; the
    expansion is 11 % short at 1), else from the normal one (Cornish-Fisher expansion, Hill
    1970), within 0.03 of the exact value at 4 degrees of freedom and 0.001 from 20 on, at p up
    to 0.9975."""
    if df < EXACT_T_BELOW:
        return exact_t_quantile(p, df)
    z = NormalDist().inv_cdf(p)
    terms = (
        (z**3 + z) / 4,
        (5 * z**5 + 16 * z**3 + 3 * z) / 96,
        (3 * z**7 + 19 * z**5 + 17 * z**3 - 15 * z) / 384,
        (79 * z**9 + 776 * z**7 + 1482 * z**5 - 1920 * z**3 - 945 * z) / 92160,
    )
    return z + sum(term / df ** (power + 1) for power, term in enumerate(terms))


def t_sf(t: float, df: int) -> float:
    """The upper tail ``P(T > t)`` of Student's t, by the regularised incomplete beta function
    (continued fraction, Numerical Recipes 6.4)."""
    x = df / (df + t * t)
    tail = 0.5 * incomplete_beta(df / 2, 0.5, x)
    return tail if t > 0 else 1 - tail


def incomplete_beta(a: float, b: float, x: float) -> float:
    if x <= 0:
        return 0.0
    if x >= 1:
        return 1.0
    front = math.exp(
        math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log1p(-x)
    )
    if x < (a + 1) / (a + b + 2):
        return front * continued_fraction(a, b, x) / a
    return 1 - front * continued_fraction(b, a, 1 - x) / b


def continued_fraction(a: float, b: float, x: float) -> float:
    tiny = 1e-300
    c, d = 1.0, 1 - (a + b) * x / (a + 1)
    d = 1 / (d if abs(d) > tiny else tiny)
    out = d
    for m in range(1, 300):
        for numerator in (
            m * (b - m) * x / ((a + 2 * m - 1) * (a + 2 * m)),
            -(a + m) * (a + b + m) * x / ((a + 2 * m) * (a + 2 * m + 1)),
        ):
            d = 1 + numerator * d
            d = 1 / (d if abs(d) > tiny else tiny)
            c = 1 + numerator / c
            c = c if abs(c) > tiny else tiny
            out *= d * c
        if abs(d * c - 1) < 1e-14:
            break
    return out


def long_run_variance(values: np.ndarray, lag: int = LAG) -> float:
    """Bartlett-weighted long-run variance of a series (per observation)."""
    count = values.size
    centred = values - values.mean()
    total = float(centred @ centred) / count
    for k in range(1, min(lag, count - 1) + 1):
        total += 2 * (1 - k / (lag + 1)) * float(centred[k:] @ centred[:-k]) / count
    return max(total, 0.0)


def pseudo_values(estimate: float, without_day: np.ndarray) -> np.ndarray:
    count = without_day.size
    return count * estimate - (count - 1) * without_day


def newey_west(
    estimate: float, without_day: np.ndarray | None, level: float
) -> tuple[float | None, float | None]:
    """The Newey-West t interval from the estimate and its delete-one-day values (date order)."""
    if without_day is None or without_day.size < 3:
        return (None, None)
    if math.isnan(estimate) or np.isnan(without_day).any():
        return (None, None)
    pseudo = pseudo_values(estimate, without_day)
    error = math.sqrt(long_run_variance(pseudo) / pseudo.size)
    half = critical_value(level, pseudo.size) * error
    return (estimate - half, estimate + half)


def newey_west_p(estimate: float, without_day: np.ndarray | None) -> float | None:
    """Two-sided p-value of ``estimate = 0`` with the same standard error, from the fixed-b
    distribution."""
    if without_day is None or without_day.size < 3 or np.isnan(without_day).any():
        return None
    pseudo = pseudo_values(estimate, without_day)
    error = math.sqrt(long_run_variance(pseudo) / pseudo.size)
    if error == 0:
        return 0.0 if estimate != 0 else 1.0
    return min(1.0, fixed_b_p(abs(estimate) / error, fixed_b(pseudo.size)))


def long_run_daily_variance(estimate: float, without_day: np.ndarray | None) -> float | None:
    """The long-run variance per day of the pseudo-values: with ``C`` planned days the standard
    error is its root over ``C``, which sizes the smallest detectable effect of a later window."""
    if without_day is None or without_day.size < 3 or np.isnan(without_day).any():
        return None
    return long_run_variance(pseudo_values(estimate, without_day))


@lru_cache(maxsize=16)
def block_weights(days: int, replicates: int, seed: int, block: int = BLOCK_DAYS) -> np.ndarray:
    """How often each day is drawn in each replicate of the circular block bootstrap."""
    rng = np.random.default_rng(seed)
    blocks = math.ceil(days / block)
    starts = rng.integers(0, days, size=(replicates, blocks))
    chosen = ((starts[:, :, None] + np.arange(block)) % days).reshape(replicates, -1)[:, :days]
    weights = np.zeros((replicates, days), dtype=np.float64)
    np.add.at(weights, (np.repeat(np.arange(replicates), days), chosen.ravel()), 1.0)
    weights.flags.writeable = False
    return weights


def without_each_day(sums: np.ndarray) -> np.ndarray:
    """The totals with each day left out once (days by statistics)."""
    return sums.sum(axis=0, keepdims=True) - sums

"""Shared statistics of the outlook producers: intervals across days with the scorer's
Newey-West estimator and fixed-b critical values, three-outcome gate helpers and small estimators.
"""

import math
from collections.abc import Sequence

import numpy as np

from gerlines_predict.outlook import protocol
from gerlines_predict.scorer import intervals

PASSED = "passed"
FAILED = "failed"
NOT_ENOUGH = "not_enough_data"


def worst(results: Sequence[str]) -> str:
    if FAILED in results:
        return FAILED
    if NOT_ENOUGH in results or not results:
        return NOT_ENOUGH
    return PASSED


def horizon_lag(horizon: int) -> int:
    """Errors of forecasts ``horizon`` days ahead overlap up to lag ``horizon - 1``."""
    return max(intervals.LAG, horizon + 2)


def interval_of(estimate: float, pseudo: np.ndarray, lag: int = intervals.LAG) -> dict:
    """The estimate with its 95 % interval and two-sided p-value from day pseudo-values."""
    size = int(pseudo.size)
    if size < 3 or not math.isfinite(estimate) or not np.isfinite(pseudo).all():
        return {"value": estimate, "low": None, "high": None, "p": None, "days": size}
    error = math.sqrt(intervals.long_run_variance(pseudo, lag) / size)
    half = intervals.critical_value(protocol.LEVEL, size, lag) * error
    if error == 0:
        p = 0.0 if estimate != 0 else 1.0
    else:
        p = min(1.0, intervals.fixed_b_p(abs(estimate) / error, intervals.fixed_b(size, lag)))
    return {
        "value": estimate,
        "low": estimate - half,
        "high": estimate + half,
        "p": p,
        "days": size,
    }


def mean_interval(values: Sequence[float], lag: int = intervals.LAG) -> dict:
    """The mean of one value per day (date order) with its interval across days."""
    series = np.asarray(values, dtype=np.float64)
    if series.size == 0:
        return {"value": None, "low": None, "high": None, "p": None, "days": 0}
    return interval_of(float(series.mean()), series, lag)


def ratio_interval(top: Sequence[float], bottom: Sequence[float], lag: int = intervals.LAG) -> dict:
    """``sum(top) / sum(bottom)`` over days (date order) with its interval from delete-one-day
    pseudo-values."""
    tops = np.asarray(top, dtype=np.float64)
    bottoms = np.asarray(bottom, dtype=np.float64)
    total = float(bottoms.sum())
    if tops.size == 0 or total <= 0:
        return {"value": None, "low": None, "high": None, "p": None, "days": int(tops.size)}
    estimate = float(tops.sum()) / total
    rest = total - bottoms
    if (rest <= 0).any():
        return {"value": estimate, "low": None, "high": None, "p": None, "days": int(tops.size)}
    without = (tops.sum() - tops) / rest
    return interval_of(estimate, intervals.pseudo_values(estimate, without), lag)


def below_zero(interval: dict, min_days: int = protocol.MIN_CLUSTERS) -> str:
    """Passed when the whole 95 % interval lies below zero on enough days; failed when the
    estimate is not negative or the interval reaches zero."""
    if interval["days"] < min_days or interval["high"] is None:
        return NOT_ENOUGH
    return PASSED if interval["high"] < 0 else FAILED


def inside(
    interval: dict, band: tuple[float, float], outer: tuple[float, float], min_days: int
) -> str:
    """Passed when the value lies in ``band`` and its interval in ``outer``; failed when the whole
    interval lies outside ``band``; otherwise not enough data."""
    if interval["days"] < min_days or interval["low"] is None:
        return NOT_ENOUGH
    if interval["low"] > band[1] or interval["high"] < band[0]:
        return FAILED
    value_in = band[0] <= interval["value"] <= band[1]
    interval_in = outer[0] <= interval["low"] and interval["high"] <= outer[1]
    return PASSED if value_in and interval_in else NOT_ENOUGH


def order_statistic_range(
    sorted_values: np.ndarray, share: tuple[float, float]
) -> tuple[float, float] | None:
    """The order-statistic prediction interval of ``n`` exchangeable values: the
    ``floor(low (n + 1))``-th and the ``ceil(high (n + 1))``-th smallest; none when either rank
    falls outside the sample."""
    count = int(sorted_values.size)
    low = math.floor(share[0] * (count + 1))
    high = math.ceil(share[1] * (count + 1))
    if low < 1 or high > count:
        return None
    return float(sorted_values[low - 1]), float(sorted_values[high - 1])


def logit(share: float) -> float:
    return math.log(share / (1 - share))


def expit(value: float) -> float:
    return 1 / (1 + math.exp(-value))


def rounded(value: float | None, digits: int = 4) -> float | None:
    return None if value is None else round(float(value), digits)

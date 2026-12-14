"""Method O, walk-forward: the day-ahead share on time of one series, 1 to 14 days ahead, with a
fan from its own earlier errors, beside the seasonal naive forecast and its fan.

Everything a forecast uses is known at its origin day: the usual value (the median of the 8
previous known days of the target's weekday type), the slope fitted on forecast pairs whose target
has passed, and the errors of forecasts whose target has passed (docs/forecasting.md, section 15).
"""

import math
from bisect import bisect_left, insort
from dataclasses import dataclass, field
from datetime import date, timedelta

from gerlines_predict.outlook import protocol
from gerlines_predict.outlook.stats import expit, logit

QUANTILES = protocol.NETWORK_QUANTILES
MEDIAN = QUANTILES.index(0.5)
SHARE_FLOOR = 0.005


def quantile_sorted(values: list[float], share: float) -> float:
    """The linear-interpolation quantile of an ascending list (numpy's default rule)."""
    position = share * (len(values) - 1)
    low = math.floor(position)
    high = min(low + 1, len(values) - 1)
    return values[low] + (position - low) * (values[high] - values[low])


@dataclass(slots=True)
class Forecast:
    origin: date
    target: date
    horizon: int
    usual: float
    model: tuple[float, ...] | None
    naive: tuple[float, ...] | None
    usual_only: float
    persistence: float
    worse_chance: float | None
    worse_base: float | None
    actual: float | None = None
    worse: bool | None = None
    centre: float | None = None
    naive_centre: float | None = None


@dataclass(slots=True)
class Horizon:
    """What one horizon has learnt from forecasts whose target has passed."""

    sxy: float = 0.0
    sxx: float = 0.0
    pairs: int = 0
    model_errors: list[float] = field(default_factory=list)
    naive_errors: list[float] = field(default_factory=list)
    worse: int = 0
    resolved: int = 0

    def learn(self, entry: tuple, value: float, share: float) -> None:
        """Takes in a forecast whose target day is now known."""
        _, x, model_centre, naive_centre, usual = entry
        self.sxy += x * (value - usual)
        self.sxx += x * x
        self.pairs += 1
        if model_centre is not None:
            insort(self.model_errors, value - model_centre)
        if naive_centre is not None:
            insort(self.naive_errors, value - naive_centre)
        self.resolved += 1
        self.worse += share < expit(usual) - protocol.WORSE_THAN_USUAL_POINTS


def clipped(share: float) -> float:
    return min(max(share, SHARE_FLOOR), 1 - SHARE_FLOOR)


def fan(centre: float, errors: list[float]) -> tuple[float, ...] | None:
    if len(errors) < protocol.NETWORK_MIN_PAIRS:
        return None
    return tuple(expit(centre + quantile_sorted(errors, share)) for share in QUANTILES)


def walk(
    shares: dict[date, float], horizons: tuple[int, ...] = protocol.NETWORK_HORIZONS
) -> list[Forecast]:
    """Every forecast of the series in origin order; a missing day is neither an origin nor a
    target, and the last origins forecast days beyond the series (``actual`` none)."""
    if not shares:
        return []
    first, last = min(shares), max(shares)
    z = {day: logit(clipped(share)) for day, share in shares.items()}
    recent: dict[str, list[float]] = {name: [] for name in protocol.DAY_TYPES}
    state = {h: Horizon() for h in horizons}
    pending: dict[date, list[tuple[int, float, float | None, float | None, float]]] = {}
    out: list[Forecast] = []
    day = first
    while day <= last:
        if day in z:
            for entry in pending.pop(day, []):
                state[entry[0]].learn(entry, z[day], shares[day])
            own = recent[protocol.day_type(day)]
            usual_today = median(own[-protocol.NETWORK_USUAL_DAYS :]) if own else None
            own.append(z[day])
            if usual_today is not None:
                x = z[day] - usual_today
                for h in horizons:
                    target = day + timedelta(days=h)
                    known = recent[protocol.day_type(target)]
                    if len(known) < protocol.NETWORK_USUAL_DAYS:
                        continue
                    usual = median(known[-protocol.NETWORK_USUAL_DAYS :])
                    learnt = state[h]
                    enough = learnt.pairs >= protocol.NETWORK_MIN_PAIRS and learnt.sxx > 0
                    model_centre = usual + learnt.sxy / learnt.sxx * x if enough else None
                    same_weekday = target - timedelta(days=7 * math.ceil(h / 7))
                    naive_centre = z.get(same_weekday)
                    model = None if model_centre is None else fan(model_centre, learnt.model_errors)
                    naive = None if naive_centre is None else fan(naive_centre, learnt.naive_errors)
                    chance = base = None
                    if model is not None:
                        limit = expit(usual) - protocol.WORSE_THAN_USUAL_POINTS
                        if 0 < limit < 1:
                            below = bisect_left(learnt.model_errors, logit(limit) - model_centre)
                            chance = below / len(learnt.model_errors)
                            base = learnt.worse / learnt.resolved if learnt.resolved else None
                    pending.setdefault(target, []).append((h, x, model_centre, naive_centre, usual))
                    out.append(
                        Forecast(
                            origin=day,
                            target=target,
                            horizon=h,
                            usual=expit(usual),
                            model=model,
                            naive=naive,
                            usual_only=expit(usual),
                            persistence=expit(z[day]),
                            worse_chance=chance,
                            worse_base=base,
                            centre=model_centre,
                            naive_centre=naive_centre,
                        )
                    )
        day += timedelta(days=1)
    for forecast in out:
        if forecast.target in shares:
            forecast.actual = shares[forecast.target]
            limit = forecast.usual - protocol.WORSE_THAN_USUAL_POINTS
            forecast.worse = forecast.actual < limit
    return out


def median(values: list[float]) -> float:
    ordered = sorted(values)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[middle]
    return (ordered[middle - 1] + ordered[middle]) / 2


def interval_score(low: float, high: float, actual: float, alpha: float) -> float:
    return (high - low) + 2 / alpha * max(low - actual, 0.0) + 2 / alpha * max(actual - high, 0.0)


def weighted_interval_score(quantiles: tuple[float, ...], actual: float) -> float:
    """The weighted interval score over the central 50, 80 and 90 % intervals and the median
    (Bracher and others 2021), on the quantiles 5, 10, 25, 50, 75, 90, 95 %."""
    q05, q10, q25, q50, q75, q90, q95 = quantiles
    total = 0.5 * abs(actual - q50)
    for low, high, alpha in ((q25, q75, 0.5), (q10, q90, 0.2), (q05, q95, 0.1)):
        total += alpha / 2 * interval_score(low, high, actual, alpha)
    return total / 3.5

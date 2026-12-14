"""Question rules for the card: how late (Q1m) and late by at least 6 or 16 minutes (Q1).

Outcomes follow docs/forecasting.md section 3. A question is asked only while it is open: the
stop's final arrival is after ``as_of``, and a cancellation was not known at ``as_of``
(``cancelled_known_at`` later or unknown). Q1m resolves
to the final arrival delay; a cancelled or unobserved stop voids it. Q1 resolves to yes when the
final delay reaches the threshold (360 and 960 s); a cancelled stop counts by the switch
:class:`CancelledRule`, whose default ``late`` is the traveller's view (open user question F7,
option a, recommended); ``void`` is DB's punctuality rule, which leaves cancelled stops out.
Voids are counted with their reason and never scored.

Delays are scored in ticks of a unit: ``minutes`` (60 s, the card's whole minutes, rounded down
like IRIS) or ``seconds`` (1 s).
"""

from enum import StrEnum

import polars as pl

THRESHOLDS_MIN = (6, 16)
TICK_SECONDS = {"minutes": 60, "seconds": 1}


class CancelledRule(StrEnum):
    LATE = "late"
    VOID = "void"


DEFAULT_RULE = CancelledRule.LATE


def tick_of(unit: str) -> int:
    if unit not in TICK_SECONDS:
        msg = f"unknown unit {unit!r}"
        raise ValueError(msg)
    return TICK_SECONDS[unit]


def is_open() -> pl.Expr:
    """True while the question was still open at ``as_of``: the stop's final arrival is later or
    missing, and a cancellation, if any, was not yet known (``cancelled_known_at`` after
    ``as_of`` or unknown)."""
    cancelled = pl.col("cancelled").fill_null(value=False)
    cancellation_known = cancelled & (pl.col("cancelled_known_at") <= pl.col("as_of")).fill_null(
        value=False
    )
    arrived = pl.col("final_arrival").is_not_null() & (pl.col("final_arrival") <= pl.col("as_of"))
    return ~cancellation_known & (cancelled | ~arrived)


TOWARD_ZERO = "toward_zero"
FLOOR = "floor"
DEFAULT_ROUNDING = TOWARD_ZERO


def whole(seconds: pl.Expr, tick: int, rounding: str = DEFAULT_ROUNDING) -> pl.Expr:
    """Seconds in whole ticks: truncated toward zero, the project's rule (D-085: -30 s is 0,
    -90 s is -1, 359 s is 5), or rounded down (``FLOOR``, which the frozen shadow check and the
    API's ``wholeMinutes`` use). The late rules are in seconds and do not depend on it."""
    value = seconds.cast(pl.Int64)
    if rounding == FLOOR:
        return value.floordiv(tick)
    return value.sign() * value.abs().floordiv(tick)


def resolve(
    frame: pl.DataFrame,
    unit: str = "minutes",
    rule: CancelledRule = DEFAULT_RULE,
    thresholds: tuple[int, ...] = THRESHOLDS_MIN,
    rounding: str = DEFAULT_ROUNDING,
) -> pl.DataFrame:
    """Open questions with ``truth`` (ticks, null when Q1m is void), ``late_<T>`` (0 or 1, null
    when Q1 is void) and the void reasons ``void_point`` and ``void_late``."""
    tick = tick_of(unit)
    cancelled = pl.col("cancelled").fill_null(value=False)
    observed = pl.col("final_delay_s").is_not_null() & ~cancelled
    void_point = (
        pl.when(cancelled)
        .then(pl.lit("cancelled"))
        .when(~observed)
        .then(pl.lit("unobserved"))
        .otherwise(pl.lit(None, dtype=pl.String))
    )
    void_late = (
        pl.when(cancelled & (pl.lit(rule) == CancelledRule.VOID))
        .then(pl.lit("cancelled_db_rule"))
        .when(~cancelled & ~observed)
        .then(pl.lit("unobserved"))
        .otherwise(pl.lit(None, dtype=pl.String))
    )
    late = {
        f"late_{threshold}": pl.when(void_late.is_not_null())
        .then(pl.lit(None, dtype=pl.Int8))
        .when(cancelled)
        .then(pl.lit(1, dtype=pl.Int8))
        .otherwise((pl.col("final_delay_s") >= 60 * threshold).cast(pl.Int8))
        for threshold in thresholds
    }
    return frame.filter(is_open()).with_columns(
        pl.when(observed)
        .then(whole(pl.col("final_delay_s"), tick, rounding))
        .otherwise(pl.lit(None, dtype=pl.Int64))
        .alias("truth"),
        void_point.alias("void_point"),
        void_late.alias("void_late"),
        **late,
    )


def void_counts(resolved: pl.DataFrame) -> dict[str, dict[str, int]]:
    """Counts of voided questions by reason, for the point and the threshold questions."""
    out: dict[str, dict[str, int]] = {}
    for column in ("void_point", "void_late"):
        counts = resolved.filter(pl.col(column).is_not_null()).group_by(column).len().sort(column)
        out[column] = {row[column]: row["len"] for row in counts.iter_rows(named=True)}
    return out

"""Slice dimensions: a label per scored row, in a fixed display order.

A slice is a tuple of dimensions; a row whose label is null in a dimension is counted in that
slice's ``unknown`` cell (the Land slice holds one ``unknown`` cell while no input carries a Land).
``all`` is the slice without dimensions.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass

import polars as pl

from gerlines_predict.quantiles import RAIL_CATEGORIES
from gerlines_predict.report import AHEAD_BINS, ahead_label

MINUTES_AHEAD = (("0_15", 15), ("16_30", 30), ("31_60", 60), ("61_120", 120))
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")


def ahead_bin() -> pl.Expr:
    expr = pl.lit(None, dtype=pl.String)
    for low, high in reversed(AHEAD_BINS):
        expr = (
            pl.when(pl.col("ahead").is_between(low, high))
            .then(pl.lit(ahead_label(low, high)))
            .otherwise(expr)
        )
    return expr


def minutes_bin() -> pl.Expr:
    """Planned arrival minus ``as_of`` in minutes; a planned time already past is 0 to 15."""
    minutes = (pl.col("scheduled_arrival") - pl.col("as_of")).dt.total_seconds() / 60
    expr = pl.lit("over_120")
    for label, high in reversed(MINUTES_AHEAD):
        expr = pl.when(minutes <= high).then(pl.lit(label)).otherwise(expr)
    return expr


def band(column: str = "current_delay_s") -> pl.Expr:
    """The delay band of the B1 table, of the current delay (or of the feed's forecast): on
    time (at most 0 whole minutes), 1 to 5, 6 to 15, over 15."""
    current = pl.col(column).cast(pl.Int64).floordiv(60)
    return (
        pl.when(current.is_null())
        .then(pl.lit(None, dtype=pl.String))
        .when(current <= 0)
        .then(pl.lit("on_time"))
        .when(current <= 5)
        .then(pl.lit("1_5"))
        .when(current <= 15)
        .then(pl.lit("6_15"))
        .otherwise(pl.lit("over_15"))
    )


def feed_band() -> pl.Expr:
    return band("feed_delay_s")


CATEGORY_GROUPS = {
    "hsr": "long_distance",
    "ld": "long_distance",
    "night": "long_distance",
    "rfast": "regional",
    "reg": "regional",
    "sbahn": "sbahn",
}


def category_group() -> pl.Expr:
    """Long-distance, regional or S-Bahn (forecasting.md section 7); other categories as is."""
    return (
        pl.col("category")
        .cast(pl.String)
        .replace_strict(
            list(CATEGORY_GROUPS), list(CATEGORY_GROUPS.values()), default=pl.col("category")
        )
    )


def final_known() -> pl.Expr:
    """Whether the final value was already known at ``as_of`` (the feed's value in force then is
    the final itself) or became known after it."""
    known = pl.col("final_known_at")
    return (
        pl.when(known.is_null())
        .then(pl.lit(None, dtype=pl.String))
        .when(known <= pl.col("as_of"))
        .then(pl.lit("known_by_as_of"))
        .otherwise(pl.lit("after_as_of"))
    )


FEED_AGE_MINUTES = (("0_1", 1), ("1_5", 5), ("5_15", 15), ("15_30", 30), ("30_60", 60))


def feed_age() -> pl.Expr:
    """How old the feed's value is at ``as_of``: ``as_of`` minus ``feed_known_at`` in minutes,
    each bin from its lower bound up to (not including) its upper bound. The archive stores a row
    only on a change, so this is the time since the value last changed, not since the last poll."""
    seconds = (pl.col("as_of") - pl.col("feed_known_at")).dt.total_seconds()
    expr = pl.when(seconds.is_null()).then(pl.lit(None, dtype=pl.String))
    for label, high in FEED_AGE_MINUTES:
        expr = expr.when(seconds < 60 * high).then(pl.lit(label))
    return expr.otherwise(pl.lit("over_60"))


def crawl_gap() -> pl.Expr:
    """Whether ``as_of`` falls in a gap of the crawl, as the producer marks it."""
    gap = pl.col("crawl_gap")
    return (
        pl.when(gap.is_null())
        .then(pl.lit(None, dtype=pl.String))
        .when(gap)
        .then(pl.lit("in_gap"))
        .otherwise(pl.lit("no_gap"))
    )


def horizon_group() -> pl.Expr:
    ahead = pl.col("ahead")
    return (
        pl.when(ahead.is_null())
        .then(pl.lit(None, dtype=pl.String))
        .when(ahead <= 1)
        .then(pl.lit("1"))
        .when(ahead <= 3)
        .then(pl.lit("2_3"))
        .when(ahead <= 10)
        .then(pl.lit("4_10"))
        .otherwise(pl.lit("11_30"))
    )


def hour() -> pl.Expr:
    local = pl.col("scheduled_arrival").dt.convert_time_zone("Europe/Berlin").dt.hour()
    return local.cast(pl.String).str.zfill(2)


def weekday() -> pl.Expr:
    return (pl.col("service_date").dt.weekday() - 1).replace_strict(
        list(range(7)), list(WEEKDAYS), return_dtype=pl.String
    )


def column(name: str) -> Callable[[], pl.Expr]:
    return lambda: pl.col(name).cast(pl.String)


@dataclass(frozen=True)
class Dimension:
    name: str
    label: Callable[[], pl.Expr]
    order: tuple[str, ...] = ()


DIMENSIONS: dict[str, Dimension] = {
    dimension.name: dimension
    for dimension in (
        Dimension(
            "ahead_bin", ahead_bin, tuple(ahead_label(low, high) for low, high in AHEAD_BINS)
        ),
        Dimension("minutes_bin", minutes_bin, (*(label for label, _ in MINUTES_AHEAD), "over_120")),
        Dimension("band", band, ("on_time", "1_5", "6_15", "over_15")),
        Dimension("feed_band", feed_band, ("on_time", "1_5", "6_15", "over_15")),
        Dimension("final_known", final_known, ("after_as_of", "known_by_as_of")),
        Dimension("feed_age", feed_age, (*(label for label, _ in FEED_AGE_MINUTES), "over_60")),
        Dimension("crawl_gap", crawl_gap, ("no_gap", "in_gap")),
        Dimension("category_group", category_group, ("long_distance", "regional", "sbahn")),
        Dimension("category", column("category"), RAIL_CATEGORIES),
        Dimension("hour", hour, tuple(f"{h:02d}" for h in range(24))),
        Dimension("weekday", weekday, WEEKDAYS),
        Dimension("land", column("land")),
        Dimension("source", column("source")),
        Dimension("prediction", column("prediction")),
        Dimension("basis", column("basis")),
        Dimension("level", column("b1_level"), ("train", "stop", "category")),
        Dimension("horizon_group", horizon_group, ("1", "2_3", "4_10", "11_30")),
    )
}
DEFAULT_SLICES: tuple[tuple[str, ...], ...] = (
    (),
    ("ahead_bin",),
    ("minutes_bin",),
    ("band",),
    ("category",),
    ("hour",),
    ("weekday",),
    ("land",),
    ("source",),
    ("feed_band",),
    ("category_group",),
    ("category_group", "minutes_bin"),
    ("final_known",),
    ("minutes_bin", "final_known"),
    ("feed_age",),
    ("crawl_gap",),
)
UNKNOWN = "unknown"


def label_column(name: str) -> str:
    return f"slice_{name}"


def labelled(frame: pl.DataFrame, dimensions: Sequence[str]) -> pl.DataFrame:
    """The frame with a ``slice_<name>`` label column per dimension; a row whose label is null
    (no Land, no feed value, no source) gets the label ``unknown``, so it stays counted."""
    return frame.with_columns(
        DIMENSIONS[name].label().fill_null(UNKNOWN).alias(label_column(name)) for name in dimensions
    )


def slice_name(slice_: Sequence[str]) -> str:
    return "+".join(slice_) if slice_ else "all"


def sort_key(name: str, label: str) -> tuple[int, str]:
    """Known labels in their order, others sorted after them, ``unknown`` last."""
    order = DIMENSIONS[name].order
    if label in order:
        return (order.index(label), "")
    return (len(order) + (label == UNKNOWN), label)

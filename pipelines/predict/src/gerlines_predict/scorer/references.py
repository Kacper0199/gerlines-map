"""References and the served forecasts, as forecast columns in ticks of the scoring unit.

A model ``m`` is scored from ``m`` (its point forecast), ``m_q<pct>`` (quantiles, percent
levels) and ``m_p<T>`` (the chance of at least ``T`` minutes late). Points and quantiles are
integers in ticks (whole minutes as shown are multiplied out in the seconds unit), chances are
floats. Each builder reads only the outcome-free frame (:func:`examples.without_outcomes`).

- ``b0``: persistence, the current delay rounded down to whole minutes; its chances are the hard
  event that the current delay is already at the threshold.
- ``feed``: the feed's own forecast at ``as_of``; its chances are the hard event of its value.
- ``b1`` and ``card``: the served B1 table (:class:`ServedTable`, the API's lookup) and the card
  rule D-065 (the feed's delay plus B1's spread where the feed predicts, B1 elsewhere). ``b1``
  is the method as trained, on the current delay rounded down; ``card`` is what the API serves:
  the start and the feed truncated toward zero (D-092) and the change added to that start (D-145).
- ``feed_spread``: the feed plus B1's spread, on every pair where both exist.
- ``clim``: climatology by category and local hour of the planned arrival (:class:`Climatology`).
"""

import gzip
import json
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import polars as pl

from gerlines_predict.scorer import questions

BERLIN = ZoneInfo("Europe/Berlin")
QUANTILE_LOW = -120
QUANTILE_HIGH = 899
TRAIN_NUMBER = r"^\d{1,9}$"
HARD_EVENTS = ("b0", "feed", "feed_or_plan")


def known_after(last_day: date) -> datetime:
    """A conservative time by which a service day's data is complete, for artefacts that do not
    record it: the end of the following day, Europe/Berlin. (A day's arrivals ran until 12:55 UTC
    the next day in the converted months, so 04:00 is not enough.)"""
    return datetime.combine(last_day + timedelta(days=2), time(0, 0), BERLIN).astimezone(UTC)


def minutes_to_ticks(minutes: pl.Expr, tick: int) -> pl.Expr:
    return (minutes.cast(pl.Int64) * (60 // tick)).cast(pl.Int64)


def hard_event(value_s: pl.Expr, threshold: int) -> pl.Expr:
    return (
        pl.when(value_s.is_null())
        .then(pl.lit(None, dtype=pl.Float64))
        .otherwise((value_s >= 60 * threshold).cast(pl.Float64))
    )


def persistence(
    frame: pl.DataFrame,
    tick: int,
    thresholds: Sequence[int],
    rounding: str = questions.DEFAULT_ROUNDING,
) -> list[pl.Expr]:
    current = pl.col("current_delay_s").cast(pl.Int64)
    return [
        minutes_to_ticks(questions.whole(current, 60, rounding), tick).alias("b0"),
        *[hard_event(current, t).alias(f"b0_p{t}") for t in thresholds],
    ]


def feed(
    frame: pl.DataFrame,
    tick: int,
    thresholds: Sequence[int],
    rule: str = "late",
    rounding: str = questions.DEFAULT_ROUNDING,
) -> list[pl.Expr]:
    """The feed's value and its hard events; a stop the feed already shows cancelled
    (``feed_cancelled``) has no value, and its chances are a certain yes under the default
    cancelled-stop rule and missing under DB's rule."""
    value = pl.col("feed_delay_s").cast(pl.Int64)
    said_cancelled = pl.col("feed_cancelled").fill_null(value=False)
    certain = pl.lit(1.0 if rule == "late" else None, dtype=pl.Float64)
    return [
        questions.whole(value, tick, rounding).alias("feed"),
        *[
            pl.when(said_cancelled)
            .then(certain)
            .otherwise(hard_event(value, t))
            .alias(f"feed_p{t}")
            for t in thresholds
        ],
    ]


def plan_stands_in() -> pl.Expr:
    """True where the plan (0) stands in for a feed without a value (``feed_from_plan`` as
    written, else derived: no value, and the feed does not show the stop cancelled)."""
    derived = pl.col("feed_delay_s").is_null() & ~pl.col("feed_cancelled").fill_null(value=False)
    return pl.coalesce(pl.col("feed_from_plan"), derived)


def feed_or_plan(
    frame: pl.DataFrame, tick: int, thresholds: Sequence[int], rule: str = "late"
) -> list[pl.Expr]:
    """``feed_or_plan``: the feed's value where it has one, else 0 (the plan), as written in
    ``feed_or_plan_delay_s`` or derived from ``feed_delay_s``; a stop the feed shows cancelled has
    no value and the feed's certain chance. It answers every open question, so it can be compared
    with any model on all examples."""
    said_cancelled = pl.col("feed_cancelled").fill_null(value=False)
    derived = (
        pl.when(said_cancelled)
        .then(pl.lit(None, dtype=pl.Int64))
        .otherwise(pl.col("feed_delay_s").cast(pl.Int64).fill_null(0))
    )
    value = pl.coalesce(pl.col("feed_or_plan_delay_s").cast(pl.Int64), derived)
    certain = pl.lit(1.0 if rule == "late" else None, dtype=pl.Float64)
    return [
        questions.whole(value, tick).alias("feed_or_plan"),
        *[
            pl.when(said_cancelled)
            .then(certain)
            .otherwise(hard_event(value, t))
            .alias(f"feed_or_plan_p{t}")
            for t in thresholds
        ],
    ]


def spread_models(b1: str = "b1", feed_column: str = "feed") -> list[pl.Expr]:
    """``feed_spread``: the feed plus B1's spread (p80 minus median) where both exist."""
    spread = pl.col(f"{b1}_q80") - pl.col(b1)
    return [
        pl.col(feed_column).alias("feed_spread"),
        (pl.col(feed_column) + spread).alias("feed_spread_q80"),
    ]


def ships(meta: dict) -> list[int]:
    return [ahead for ahead in meta["shippedAhead"] if ahead <= meta["maxAhead"]]


@dataclass(frozen=True)
class ServedTable:
    """The B1 table the API serves (format 2), looked up as ``apps/api/src/predictions`` does:
    the train row, else the stop row, else the category row of the packed key."""

    meta: dict
    levels: dict[str, pl.DataFrame]
    sha256: str

    @classmethod
    def read(cls, path: Path) -> "ServedTable":
        import hashlib  # noqa: PLC0415

        raw = path.read_bytes()
        document = json.loads(gzip.decompress(raw))
        levels = {
            level: pl.DataFrame(
                {
                    "key": pl.Series(document[level]["key"], dtype=pl.Float64).cast(pl.UInt64),
                    "runs": pl.Series(document[level]["runs"], dtype=pl.Int64),
                    "median": pl.Series(document[level]["median"], dtype=pl.Int64),
                    "p80": pl.Series(document[level]["p80"], dtype=pl.Int64),
                }
            )
            for level in ("train", "stop", "category")
        }
        return cls(document["meta"], levels, hashlib.sha256(raw).hexdigest())

    @property
    def known_at(self) -> datetime:
        year, month = map(int, self.meta["trainedTo"].split("-"))
        first_after = date(year + month // 12, month % 12 + 1, 1)
        return known_after(first_after - timedelta(days=1))

    def band(self, minutes: pl.Expr) -> pl.Expr:
        upper = self.meta["bandUpperMinutes"]
        expr = pl.lit(len(upper), dtype=pl.Int64)
        for index, edge in reversed(list(enumerate(upper))):
            expr = pl.when(minutes <= edge).then(pl.lit(index, dtype=pl.Int64)).otherwise(expr)
        return expr

    def horizon(self, ahead: pl.Expr) -> pl.Expr:
        upper = self.meta["horizonUpperStops"]
        expr = pl.lit(len(upper), dtype=pl.Int64)
        for index, edge in reversed(list(enumerate(upper))):
            expr = pl.when(ahead <= edge).then(pl.lit(index, dtype=pl.Int64)).otherwise(expr)
        return expr

    def packed(self, level: str, values: dict[str, pl.Expr]) -> pl.Expr:
        fields = self.meta["key"]["fields"]
        key = pl.lit(0, dtype=pl.Int64)
        valid = pl.lit(value=True)
        for name in self.meta["key"]["levels"][level]:
            shift, bits = fields[name]
            value = values[name]
            valid = valid & value.is_not_null() & (value >= 0) & (value < 2**bits)
            key = key + value * (2**shift)
        return pl.when(valid).then(key.cast(pl.UInt64)).otherwise(pl.lit(None, dtype=pl.UInt64))

    def lookup(self, frame: pl.DataFrame, tick: int) -> pl.DataFrame:
        """``b1``, ``b1_q80`` and ``b1_level`` per row (null where the API answers nothing),
        and the card's ``card`` and ``card_q80`` with ``basis``; needs ``category``,
        ``train_number``, ``eva``, ``ahead``, ``current_delay_s`` and ``feed_delay_s``."""
        categories = self.meta["key"]["categories"]
        current_min = pl.col("current_delay_s").cast(pl.Int64).floordiv(60)
        numeric = pl.col("train_number").str.contains(TRAIN_NUMBER).fill_null(value=False)
        usable = (
            numeric
            & pl.col("current_delay_s").is_not_null()
            & pl.col("eva").is_not_null()
            & pl.col("ahead").cast(pl.Int64).is_in(ships(self.meta))
            & pl.col("category").is_in(categories)
        )
        values = {
            "category": pl.col("category").replace_strict(
                categories, list(range(len(categories))), default=None, return_dtype=pl.Int64
            ),
            "train_number": pl.when(numeric)
            .then(pl.col("train_number").cast(pl.Int64, strict=False))
            .otherwise(None),
            "eva": pl.col("eva").cast(pl.Int64) - self.meta["key"]["evaBase"],
            "band": self.band(current_min),
            "horizon": self.horizon(pl.col("ahead").cast(pl.Int64)),
        }
        keyed = frame.with_row_index("_row").with_columns(
            *[
                pl.when(usable).then(self.packed(level, values)).alias(f"_key_{level}")
                for level in self.levels
            ]
        )
        for level, table in self.levels.items():
            keyed = keyed.join(
                table.rename({name: f"_{name}_{level}" for name in table.columns}),
                left_on=f"_key_{level}",
                right_on=f"_key_{level}",
                how="left",
            )
        order = list(self.levels)

        def first(column: str) -> pl.Expr:
            return pl.coalesce([pl.col(f"_{column}_{level}") for level in order])

        level_used = pl.lit(None, dtype=pl.String)
        for level in reversed(order):
            level_used = (
                pl.when(pl.col(f"_median_{level}").is_not_null())
                .then(pl.lit(level))
                .otherwise(level_used)
            )
        change = self.meta["variant"] == "change"
        base = current_min if change else pl.lit(0, dtype=pl.Int64)
        shown_min = questions.whole(pl.col("current_delay_s"), 60)
        shown_base = shown_min if change else pl.lit(0, dtype=pl.Int64)
        feed_min = questions.whole(pl.col("feed_delay_s"), 60)
        b1 = base + first("median")
        upper = base + first("p80")
        shown = shown_base + first("median")
        shown_upper = shown_base + first("p80")
        has_feed = pl.col("feed_delay_s").is_not_null()
        return keyed.sort("_row").select(
            minutes_to_ticks(b1, tick).alias("b1"),
            minutes_to_ticks(upper, tick).alias("b1_q80"),
            level_used.alias("b1_level"),
            first("runs").alias("b1_runs"),
            minutes_to_ticks(
                pl.when(b1.is_null())
                .then(pl.lit(None, dtype=pl.Int64))
                .when(has_feed)
                .then(feed_min)
                .otherwise(shown),
                tick,
            ).alias("card"),
            minutes_to_ticks(
                pl.when(has_feed).then(feed_min + upper - b1).otherwise(shown_upper), tick
            ).alias("card_q80"),
            pl.when(b1.is_null())
            .then(pl.lit(None, dtype=pl.String))
            .when(has_feed)
            .then(pl.lit("feed_plus_spread"))
            .otherwise(pl.lit("b1"))
            .alias("basis"),
        )


def lower_quantile(counts: np.ndarray, values: np.ndarray, share: float) -> int:
    running = np.cumsum(counts)
    return int(values[int(np.searchsorted(running, share * running[-1], side="left"))])


@dataclass(frozen=True)
class ClimatologySpec:
    rule: str = "late"
    quantiles: tuple[int, ...] = (10, 50, 80, 90)
    thresholds: tuple[int, ...] = (6, 16)
    min_count: int = 200


@dataclass(frozen=True)
class Climatology:
    """Arrival delay by category and local hour of the planned arrival, from days before the
    scored window: lower empirical quantiles of whole minutes (as B1) and the share of stops at or
    over each threshold, cancelled stops counted by the question rule. A cell with fewer than
    ``min_count`` observed arrivals falls back to the category's all-hours cell."""

    table: pl.DataFrame
    first_day: date
    last_day: date
    spec: ClimatologySpec
    known_at: datetime

    @property
    def quantiles(self) -> tuple[int, ...]:
        return self.spec.quantiles

    @property
    def thresholds(self) -> tuple[int, ...]:
        return self.spec.thresholds

    @staticmethod
    def counts(outcomes: pl.LazyFrame) -> pl.LazyFrame:
        """Counts per category, local hour, whole delay minute (clipped) and cancellation, from
        rows with ``category``, ``scheduled_arrival``, ``final_delay_s`` and ``cancelled``; sums
        of several days add up."""
        return (
            outcomes.filter(pl.col("scheduled_arrival").is_not_null())
            .filter(pl.col("cancelled") | pl.col("final_delay_s").is_not_null())
            .select(
                pl.col("category").cast(pl.String),
                pl.col("scheduled_arrival")
                .dt.convert_time_zone("Europe/Berlin")
                .dt.hour()
                .cast(pl.Int8)
                .alias("hour"),
                pl.when(pl.col("cancelled"))
                .then(pl.lit(None, dtype=pl.Int16))
                .otherwise(
                    questions.whole(pl.col("final_delay_s"), 60)
                    .clip(QUANTILE_LOW, QUANTILE_HIGH)
                    .cast(pl.Int16)
                )
                .alias("minute"),
            )
            .group_by("category", "hour", "minute")
            .agg(pl.len().cast(pl.Int64).alias("count"))
        )

    @staticmethod
    def latest_arrival(outcomes: pl.LazyFrame) -> datetime | None:
        """The latest final arrival in outcome rows with ``final_arrival``: the time the data a
        climatology is fitted on was complete."""
        return outcomes.select(pl.col("final_arrival").max()).collect().item()

    @classmethod
    def fit(
        cls,
        counts: pl.DataFrame,
        window: tuple[date, date],
        spec: ClimatologySpec,
        known_at: datetime,
    ) -> "Climatology":
        """Fits the table; ``known_at`` is the latest final arrival in the fitted data."""
        merged = (
            counts.group_by("category", "hour", "minute")
            .agg(pl.col("count").sum())
            .sort("category", "hour", "minute", nulls_last=True)
        )
        rows = []
        whole = merged.group_by("category", "minute").agg(pl.col("count").sum())
        for (category,), part in whole.sort("category", "minute").group_by(
            "category", maintain_order=True
        ):
            rows.append(cell_of({"category": category, "hour": None}, part, spec))
        for (category, hour), part in merged.group_by("category", "hour", maintain_order=True):
            rows.append(cell_of({"category": category, "hour": hour}, part, spec))
        table = pl.DataFrame(rows).sort("category", "hour", nulls_last=False)
        return cls(table, window[0], window[1], spec, known_at)

    def apply(self, frame: pl.DataFrame, tick: int) -> pl.DataFrame:
        """``clim``, ``clim_q<pct>`` and ``clim_p<T>`` per row."""
        hour = pl.col("scheduled_arrival").dt.convert_time_zone("Europe/Berlin").dt.hour()
        cells = self.table.filter(pl.col("observed") >= self.spec.min_count).drop_nulls("hour")
        fallback = self.table.filter(pl.col("hour").is_null()).drop("hour")
        values = [f"q{q}" for q in self.quantiles] + [f"p{t}" for t in self.thresholds]
        joined = (
            frame.select("category", hour.cast(pl.Int8).alias("hour"))
            .with_row_index("_row")
            .join(cells.select("category", "hour", *values), on=["category", "hour"], how="left")
            .join(
                fallback.select("category", *[pl.col(v).alias(f"_all_{v}") for v in values]),
                on="category",
                how="left",
            )
            .sort("_row")
        )
        picked = {v: pl.coalesce(v, f"_all_{v}") for v in values}
        return joined.select(
            minutes_to_ticks(picked["q50"], tick).alias("clim"),
            *[minutes_to_ticks(picked[f"q{q}"], tick).alias(f"clim_q{q}") for q in self.quantiles],
            *[picked[f"p{t}"].cast(pl.Float64).alias(f"clim_p{t}") for t in self.thresholds],
        )


def cell_of(key: dict, part: pl.DataFrame, spec: ClimatologySpec) -> dict:
    observed = part.filter(pl.col("minute").is_not_null()).sort("minute")
    cancelled = int(part.filter(pl.col("minute").is_null())["count"].sum())
    counts = observed["count"].to_numpy()
    values = observed["minute"].to_numpy()
    n = int(counts.sum())
    row: dict = {**key, "observed": n, "cancelled": cancelled}
    for level in spec.quantiles:
        row[f"q{level}"] = lower_quantile(counts, values, level / 100) if n else None
    extra = cancelled if spec.rule == "late" else 0
    for threshold in spec.thresholds:
        late = int(counts[values >= threshold].sum()) + extra
        row[f"p{threshold}"] = late / (n + extra) if n + extra else None
    return row

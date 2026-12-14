"""Examples: the scorer's input, one row per question asked at one as-of instant.

The column contract is binding for every producer (the shadow driver, the forecast-history sample
of WP-16.2, the piebro adapter): times are UTC milliseconds, delays are seconds, positive is late.
Outcome columns are never shown to a reference or a model.
"""

from collections.abc import Sequence
from pathlib import Path

import polars as pl

UTC_MS = pl.Datetime("ms", "UTC")

REQUIRED: dict[str, pl.DataType] = {
    "service_date": pl.Date(),
    "trip_id": pl.String(),
    "stop_index": pl.Int32(),
    "category": pl.String(),
    "as_of": UTC_MS,
    "scheduled_arrival": UTC_MS,
    "feed_delay_s": pl.Int32(),
    "feed_known_at": UTC_MS,
    "final_delay_s": pl.Int32(),
    "final_arrival": UTC_MS,
    "cancelled": pl.Boolean(),
    "cancelled_known_at": UTC_MS,
}
OPTIONAL: dict[str, pl.DataType] = {
    "eva": pl.Int32(),
    "train_number": pl.String(),
    "ahead": pl.Int16(),
    "current_delay_s": pl.Int32(),
    "current_known_at": UTC_MS,
    "source": pl.String(),
    "land": pl.String(),
    "feed_cancelled": pl.Boolean(),
    "final_known_at": UTC_MS,
    "feed_or_plan_delay_s": pl.Int32(),
    "feed_from_plan": pl.Boolean(),
    "crawl_gap": pl.Boolean(),
    "service_date_berlin": pl.Date(),
}
COLUMNS: dict[str, pl.DataType] = REQUIRED | OPTIONAL
OUTCOMES = (
    "final_delay_s",
    "final_arrival",
    "cancelled",
    "cancelled_known_at",
    "final_known_at",
)
NOT_NULL = ("service_date", "trip_id", "stop_index", "category", "as_of", "scheduled_arrival")


class ExampleError(ValueError):
    """The examples break the column contract."""


MILLISECOND_NS = 1_000_000


def times_of(schema: pl.Schema) -> dict[str, pl.Datetime]:
    """The contract's timestamp columns present in a schema, with their stored types; a column
    without a time zone is refused (a local wall-clock time cannot be compared with ``as_of``)."""
    out = {}
    for name, dtype in schema.items():
        if COLUMNS.get(name) != UTC_MS:
            continue
        if not isinstance(dtype, pl.Datetime):
            msg = f"{name} is {dtype}, not a timestamp"
            raise ExampleError(msg)
        if dtype.time_zone is None:
            msg = f"{name} has no time zone; store timestamps with a zone (UTC)"
            raise ExampleError(msg)
        out[name] = dtype
    return out


def check_precision(frame: pl.DataFrame | pl.LazyFrame) -> None:
    """Times are compared in milliseconds, the stored precision of the contract: a value with a
    part below the millisecond is refused, not rounded (it could hide a value known after its
    forecast)."""
    lazy = frame.lazy()
    finer = [
        name
        for name, dtype in times_of(lazy.collect_schema()).items()
        if dtype.time_unit in {"us", "ns"}
    ]
    if not finer:
        return
    counts = (
        lazy.select(
            (pl.col(name).dt.cast_time_unit("ns").dt.nanosecond() % MILLISECOND_NS != 0)
            .sum()
            .alias(name)
            for name in finer
        )
        .collect()
        .row(0, named=True)
    )
    bad = {name: count for name, count in counts.items() if count}
    if bad:
        msg = f"timestamps finer than a millisecond: {bad}; store whole milliseconds"
        raise ExampleError(msg)


def conform(frame: pl.DataFrame | pl.LazyFrame, keep: Sequence[str] = ()) -> pl.LazyFrame:
    """The examples with the contract's columns in its order and types (missing optional columns
    as nulls, timestamps converted to UTC) followed by the ``keep`` columns; raises when a
    required column is missing or a timestamp has no time zone."""
    lazy = frame.lazy()
    schema = lazy.collect_schema()
    present = schema.names()
    missing = [name for name in REQUIRED if name not in present]
    if missing:
        msg = f"examples lack required columns: {', '.join(missing)}"
        raise ExampleError(msg)
    times = times_of(schema)
    columns = [
        (
            pl.col(name).dt.convert_time_zone("UTC").cast(dtype, strict=True)
            if name in times
            else pl.col(name).cast(dtype, strict=True)
        )
        if name in present
        else pl.lit(None, dtype=dtype).alias(name)
        for name, dtype in COLUMNS.items()
    ]
    return lazy.select(*columns, *[pl.col(name) for name in keep])


def check_keys(frame: pl.DataFrame) -> None:
    nulls = frame.select(pl.col(name).null_count() for name in NOT_NULL).row(0, named=True)
    bad = {name: count for name, count in nulls.items() if count}
    if bad:
        msg = f"examples hold nulls in key columns: {bad}"
        raise ExampleError(msg)


KEY = ("service_date", "trip_id", "stop_index", "as_of")


def check_unique(frame: pl.DataFrame) -> None:
    """One example per question: the key (service day, trip, stop, as-of instant) is unique."""
    duplicated = frame.select(pl.struct(KEY).is_duplicated().sum()).item()
    if duplicated:
        msg = f"examples repeat a key ({', '.join(KEY)}) in {duplicated} rows"
        raise ExampleError(msg)


def check_feed_or_plan(frame: pl.DataFrame) -> None:
    """Where the producer writes ``feed_or_plan_delay_s`` and ``feed_from_plan``, they agree with
    the feed: the feed's value where it has one, and the plan standing in only where it has none."""
    feed = pl.col("feed_delay_s")
    given = pl.col("feed_or_plan_delay_s")
    counts = frame.select(
        (feed.is_not_null() & given.is_not_null() & (given != feed)).sum().alias("value"),
        (feed.is_not_null() & pl.col("feed_from_plan").fill_null(value=False)).sum().alias("plan"),
    ).row(0, named=True)
    bad = {name: count for name, count in counts.items() if count}
    if bad:
        msg = (
            f"feed_or_plan_delay_s or feed_from_plan disagree with feed_delay_s: {bad} rows "
            "(value: a different value where the feed has one; plan: the plan where it has one)"
        )
        raise ExampleError(msg)


def check_files(paths: Sequence[Path], digest) -> None:
    """The same file (equal sha256) may not be given twice."""
    seen: dict[str, Path] = {}
    for path in paths:
        key = digest(path)
        if key in seen:
            msg = f"{path} and {seen[key]} are the same file"
            raise ExampleError(msg)
        seen[key] = path


def read(paths: Sequence[Path]) -> pl.DataFrame:
    """Examples from Parquet files, conformed and checked."""
    if not paths:
        msg = "no example files"
        raise ExampleError(msg)
    scan = pl.scan_parquet(list(paths))
    check_precision(scan)
    frame = conform(scan).collect()
    check_keys(frame)
    check_unique(frame)
    return frame


def without_outcomes(frame: pl.DataFrame) -> pl.DataFrame:
    """The frame a reference or model may read: every outcome column dropped."""
    return frame.drop([name for name in OUTCOMES if name in frame.columns])

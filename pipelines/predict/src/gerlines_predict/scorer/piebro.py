"""Examples from the converted piebro days (docs/history.md), for windows of whole days.

A pair is the backtest's (``gerlines_predict.pairs``): a rail run's served stop ``i`` with a
known delay and a later served stop ``j`` up to 30 ahead, EVA numbers that pack, cancelled stops
left out before counting (piebro does not say when a cancellation became known, so a cancelled
stop is not asked). ``as_of`` is the actual departure at ``i`` (planned departure plus the current
delay), when that delay is known; piebro has no forecast, so the feed is missing throughout.
"""

from pathlib import Path

import polars as pl

from gerlines_predict.pairs import MAX_AHEAD
from gerlines_predict.quantiles import RAIL_CATEGORIES, packable
from gerlines_predict.scorer import examples

SOURCE = "piebro"


def served(stops: pl.LazyFrame, trips: pl.LazyFrame) -> pl.LazyFrame:
    runs = (
        trips.filter(pl.col("category_code").is_in(RAIL_CATEGORIES))
        .filter(pl.col("train_number").str.contains(r"^\d{1,9}$"))
        .select("trip_key", pl.col("category_code").alias("category"), "train_number")
        .unique("trip_key", keep="first")
    )
    return (
        stops.filter(~pl.col("cancelled"))
        .join(runs, on="trip_key", how="inner")
        .with_columns(pl.col("train_number").cast(pl.UInt32))
        .filter(packable())
        .with_columns(pl.col("train_number").cast(pl.String))
        .sort("trip_key", "stop_index")
        .with_columns(position=pl.int_range(pl.len()).over("trip_key").cast(pl.Int32))
    )


def day_examples(
    stops_file: Path, trips_file: Path, shard: int = 0, shards: int = 1
) -> pl.DataFrame:
    """The examples of one converted day; with ``shards`` above one only the runs whose train
    number falls in ``shard`` (to bound memory)."""
    trips = pl.scan_parquet(trips_file)
    if shards > 1:
        trips = trips.filter(
            pl.col("train_number").str.contains(r"^\d{1,9}$")
            & (pl.col("train_number").cast(pl.Int64, strict=False) % shards == shard)
        )
    rows = served(pl.scan_parquet(stops_file), trips).collect()
    current = pl.coalesce("departure_delay_s", "arrival_delay_s")
    origins = rows.filter(
        current.is_not_null() & pl.col("scheduled_departure").is_not_null()
    ).select(
        "service_date",
        "trip_key",
        "position",
        "category",
        "train_number",
        current.cast(pl.Int32).alias("current_delay_s"),
        (pl.col("scheduled_departure") + pl.duration(seconds=current))
        .dt.cast_time_unit("ms")
        .alias("as_of"),
    )
    targets = rows.filter(pl.col("arrival_delay_s").is_not_null()).select(
        "trip_key",
        pl.col("position").alias("target_position"),
        "stop_index",
        "eva",
        pl.col("scheduled_arrival").dt.cast_time_unit("ms"),
        pl.col("arrival_delay_s").cast(pl.Int32).alias("final_delay_s"),
    )
    pairs = pl.concat(
        origins.with_columns(target_position=pl.col("position") + ahead)
        .join(targets, on=["trip_key", "target_position"], how="inner")
        .with_columns(pl.lit(ahead, dtype=pl.Int16).alias("ahead"))
        for ahead in range(1, MAX_AHEAD + 1)
    )
    frame = pairs.select(
        "service_date",
        pl.col("trip_key").alias("trip_id"),
        pl.col("stop_index").cast(pl.Int32),
        "category",
        "as_of",
        "scheduled_arrival",
        pl.lit(None, dtype=pl.Int32).alias("feed_delay_s"),
        pl.lit(None, dtype=examples.UTC_MS).alias("feed_known_at"),
        "final_delay_s",
        (pl.col("scheduled_arrival") + pl.duration(seconds=pl.col("final_delay_s"))).alias(
            "final_arrival"
        ),
        pl.lit(value=False).alias("cancelled"),
        pl.lit(None, dtype=examples.UTC_MS).alias("cancelled_known_at"),
        "eva",
        "train_number",
        "ahead",
        "current_delay_s",
        pl.col("as_of").alias("current_known_at"),
        pl.lit(SOURCE).alias("source"),
        pl.lit(None, dtype=pl.String).alias("land"),
    )
    out = examples.conform(frame).collect()
    examples.check_keys(out)
    return out


def day_files(converted: Path, day: str) -> tuple[Path, Path]:
    month = day[:7]
    return (
        converted / month / "stops" / f"{day}.parquet",
        converted / month / "trips" / f"{day}.parquet",
    )


def outcomes(stops_file: Path, trips_file: Path) -> pl.LazyFrame:
    """Every rail stop arrival of a day with its category, for a climatology."""
    runs = (
        pl.scan_parquet(trips_file)
        .filter(pl.col("category_code").is_in(RAIL_CATEGORIES))
        .select("trip_key", pl.col("category_code").alias("category"))
        .unique("trip_key", keep="first")
    )
    return (
        pl.scan_parquet(stops_file)
        .join(runs, on="trip_key", how="inner")
        .select(
            "category",
            pl.col("scheduled_arrival").dt.cast_time_unit("ms"),
            pl.col("arrival_delay_s").alias("final_delay_s"),
            pl.col("final_arrival").dt.cast_time_unit("ms"),
            "cancelled",
        )
    )

"""Station size classes for the transfer table: observed rail arrivals per day of the transfer
fit window, cut at the protocol's values (chosen on that window before a pair was counted)."""

from pathlib import Path

import polars as pl

from gerlines_predict.outlook import protocol

FILE = "station_size.parquet"


def classify(per_day: pl.Expr) -> pl.Expr:
    small, medium, large = protocol.SIZE_CUTS
    names = protocol.SIZE_CLASSES
    return (
        pl.when(per_day < small)
        .then(pl.lit(names[0]))
        .when(per_day < medium)
        .then(pl.lit(names[1]))
        .when(per_day < large)
        .then(pl.lit(names[2]))
        .otherwise(pl.lit(names[3]))
    )


def station_sizes(station_hours: pl.LazyFrame) -> pl.DataFrame:
    first, last = protocol.TRANSFER_FIT
    span = (last - first).days + 1
    return (
        station_hours.filter(pl.col("day").is_between(first, last))
        .group_by("eva")
        .agg((pl.col("n_obs").sum() / span).alias("arrivals_per_day"))
        .with_columns(classify(pl.col("arrivals_per_day")).alias("size"))
        .sort("eva")
        .collect()
    )


def write_sizes(out: Path) -> dict:
    sizes = station_sizes(pl.scan_parquet(out / "station_hour" / "*.parquet"))
    sizes.write_parquet(out / FILE)
    counts = sizes.group_by("size").len().sort("size")
    return dict(zip(counts["size"].to_list(), counts["len"].to_list(), strict=True))


def read_sizes(out: Path) -> pl.DataFrame:
    return pl.read_parquet(out / FILE)

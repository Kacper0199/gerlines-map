"""Day by day counts from the converted piebro months: arrivals per station, hour and category
group, the same per line name and origin station, the station sets of each line name, and the
pairs of an arrival and a departure at one station.

One converted day is read at a time (its ``stops`` and ``trips`` files), so memory stays far under
the 2 GB rule. The day and the hour are those of the planned arrival in Europe/Berlin.
"""

from datetime import date
from pathlib import Path

import polars as pl

from gerlines_predict.outlook import protocol

RAIL = list(protocol.CATEGORY_GROUP)
COUNT_COLUMNS = ("n_obs", *(f"n_{name}" for name in protocol.THRESHOLD_NAMES), "n_cancelled")
BUCKET_MIN = 30


def day_files(converted: Path, day: date) -> tuple[Path, Path]:
    month = converted / f"{day.year:04d}-{day.month:02d}"
    name = f"{day.isoformat()}.parquet"
    return month / "stops" / name, month / "trips" / name


def rail_stops(converted: Path, day: date) -> pl.DataFrame:
    """The stops of the day's rail runs with the run's line name, category group and origin."""
    stops_path, trips_path = day_files(converted, day)
    trips = pl.scan_parquet(trips_path).filter(pl.col("category_code").is_in(RAIL))
    trips = trips.select(
        "trip_key",
        "line_name",
        "origin_eva",
        pl.col("category_code").replace_strict(protocol.CATEGORY_GROUP).alias("group"),
    ).unique("trip_key", keep="first")
    stops = pl.scan_parquet(stops_path).select(
        "trip_key",
        "stop_index",
        "eva",
        "scheduled_arrival",
        "scheduled_departure",
        "final_arrival",
        "final_departure",
        "arrival_delay_s",
        "cancelled",
    )
    return stops.join(trips, on="trip_key", how="inner").collect()


def counts() -> list[pl.Expr]:
    observed = pl.col("arrival_delay_s").is_not_null() & ~pl.col("cancelled")
    late = [
        (observed & (pl.col("arrival_delay_s") < limit)).sum().cast(pl.UInt32).alias(f"n_{name}")
        for limit, name in zip(protocol.THRESHOLDS_S, protocol.THRESHOLD_NAMES, strict=True)
    ]
    return [
        observed.sum().cast(pl.UInt32).alias("n_obs"),
        *late,
        pl.col("cancelled").sum().cast(pl.UInt32).alias("n_cancelled"),
    ]


def arrivals(stops: pl.DataFrame) -> pl.DataFrame:
    """Planned arrivals with their Berlin day and hour."""
    local = pl.col("scheduled_arrival").dt.convert_time_zone(protocol.BERLIN)
    return stops.filter(pl.col("scheduled_arrival").is_not_null()).with_columns(
        local.dt.date().alias("day"), local.dt.hour().cast(pl.UInt8).alias("hour")
    )


def station_hours(planned: pl.DataFrame) -> pl.DataFrame:
    return (
        planned.group_by("day", "eva", "group", "hour")
        .agg(counts())
        .sort("day", "eva", "group", "hour")
    )


def line_hours(planned: pl.DataFrame) -> pl.DataFrame:
    named = planned.filter(pl.col("line_name").is_not_null())
    keys = ("day", "line_name", "origin_eva", "group", "hour")
    return named.group_by(keys).agg(counts()).sort(keys)


def line_stations(stops: pl.DataFrame) -> pl.DataFrame:
    """Per line name and origin station: every station its runs serve, with the planned arrivals
    there and how often a run ends there."""
    named = stops.filter(pl.col("line_name").is_not_null())
    last = named.group_by("trip_key").agg(pl.col("stop_index").max().alias("last_index"))
    named = named.join(last, on="trip_key")
    return (
        named.group_by("line_name", "origin_eva", "eva", "group")
        .agg(
            pl.col("scheduled_arrival").is_not_null().sum().cast(pl.UInt32).alias("arrivals"),
            (pl.col("stop_index") == pl.col("last_index")).sum().cast(pl.UInt32).alias("ends"),
            pl.col("trip_key").n_unique().cast(pl.UInt32).alias("runs"),
        )
        .sort("line_name", "origin_eva", "eva", "group")
    )


def minutes(column: str) -> pl.Expr:
    return pl.col(column).dt.epoch("s") // 60


def transfer_pairs(stops: pl.DataFrame) -> pl.DataFrame:
    """Every pair of an arrival and a departure of two runs with different line names at one
    station whose planned slack is inside the protocol's range, with the realised gap in whole
    minutes (null when a final is missing) and whether a leg was cancelled."""
    low, high = protocol.TRANSFER_SLACK
    arriving = stops.filter(pl.col("scheduled_arrival").is_not_null()).select(
        "eva",
        pl.col("trip_key").alias("a_trip"),
        pl.col("line_name").alias("a_line"),
        pl.col("group").alias("from_group"),
        minutes("scheduled_arrival").alias("a_planned"),
        minutes("final_arrival").alias("a_final"),
        pl.col("cancelled").alias("a_cancelled"),
        pl.col("scheduled_arrival").dt.convert_time_zone(protocol.BERLIN).dt.date().alias("day"),
    )
    arriving = arriving.with_columns((pl.col("a_planned") // BUCKET_MIN).alias("bucket"))
    leaving_cancelled = (
        "departure_cancelled" if "departure_cancelled" in stops.columns else "cancelled"
    )
    leaving = stops.filter(pl.col("scheduled_departure").is_not_null()).select(
        "eva",
        pl.col("trip_key").alias("b_trip"),
        pl.col("line_name").alias("b_line"),
        pl.col("group").alias("to_group"),
        minutes("scheduled_departure").alias("b_planned"),
        minutes("final_departure").alias("b_final"),
        pl.col(leaving_cancelled).alias("b_cancelled"),
    )
    own = leaving.with_columns((pl.col("b_planned") // BUCKET_MIN).alias("bucket"))
    before = leaving.with_columns((pl.col("b_planned") // BUCKET_MIN - 1).alias("bucket"))
    pairs = arriving.join(pl.concat([own, before]), on=["eva", "bucket"], how="inner")
    slack = pl.col("b_planned") - pl.col("a_planned")
    other_line = (
        pl.col("a_line").is_null()
        | pl.col("b_line").is_null()
        | (pl.col("a_line") != pl.col("b_line"))
    )
    pairs = pairs.filter(
        (slack >= low) & (slack <= high) & (pl.col("a_trip") != pl.col("b_trip")) & other_line
    )
    return pairs.select(
        "day",
        "eva",
        "from_group",
        "to_group",
        slack.cast(pl.Int16).alias("slack"),
        (pl.col("a_cancelled") | pl.col("b_cancelled")).alias("cancelled"),
        (pl.col("b_final") - pl.col("a_final")).cast(pl.Int32).alias("gap"),
    )


def transfer_counts(pairs: pl.DataFrame, sizes: pl.DataFrame) -> pl.DataFrame:
    """Pairs counted per day, station size class, group pair, slack minute and outcome state:
    ``cancelled``, ``void`` (a final missing) or the realised gap clipped to the protocol's
    range."""
    low, high = protocol.TRANSFER_GAP
    state = (
        pl.when(pl.col("cancelled"))
        .then(pl.lit("cancelled"))
        .when(pl.col("gap").is_null())
        .then(pl.lit("void"))
        .otherwise(pl.lit("gap"))
        .alias("state")
    )
    clipped = (
        pl.when(pl.col("cancelled") | pl.col("gap").is_null())
        .then(None)
        .otherwise(pl.col("gap").clip(low, high))
        .cast(pl.Int16)
        .alias("gap")
    )
    keys = ("day", "size", "from_group", "to_group", "slack", "state", "gap")
    return (
        pairs.join(sizes.select("eva", "size"), on="eva", how="inner")
        .with_columns(state, clipped)
        .group_by(keys)
        .agg(pl.len().cast(pl.UInt32).alias("pairs"))
        .sort(keys)
    )


def write_month(frames: list[pl.DataFrame], path: Path) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    frame = pl.concat(frames) if frames else pl.DataFrame()
    frame.write_parquet(path, compression="zstd")
    return frame.height


def months(first: date, last: date) -> dict[str, list[date]]:
    grouped: dict[str, list[date]] = {}
    for day in protocol.days(first, last):
        grouped.setdefault(f"{day.year:04d}-{day.month:02d}", []).append(day)
    return grouped


def build_cells(converted: Path, out: Path, first: date, last: date) -> dict:
    """Pass 1: ``station_hour``, ``line_hour`` and ``line_station`` per month under ``out``."""
    written = {}
    for month, month_days in months(first, last).items():
        stations, lines, served = [], [], []
        for day in month_days:
            if not day_files(converted, day)[0].exists():
                continue
            stops = rail_stops(converted, day)
            planned = arrivals(stops)
            stations.append(station_hours(planned))
            lines.append(line_hours(planned))
            served.append(line_stations(stops))
        keys = ("line_name", "origin_eva", "eva", "group")
        merged = pl.concat(served).group_by(keys).agg(pl.all().sum()).sort(keys)
        day_keys = ("day", "eva", "group", "hour")
        merged_stations = pl.concat(stations).group_by(day_keys).agg(pl.all().sum()).sort(day_keys)
        line_keys = ("day", "line_name", "origin_eva", "group", "hour")
        merged_lines = pl.concat(lines).group_by(line_keys).agg(pl.all().sum()).sort(line_keys)
        written[month] = {
            "station_hour": write_month(
                [merged_stations], out / "station_hour" / f"{month}.parquet"
            ),
            "line_hour": write_month([merged_lines], out / "line_hour" / f"{month}.parquet"),
            "line_station": write_month([merged], out / "line_station" / f"{month}.parquet"),
        }
    return written


def build_transfers(
    converted: Path, out: Path, sizes: pl.DataFrame, first: date, last: date
) -> dict:
    """Pass 2: ``transfer_day`` per month under ``out``."""
    written = {}
    keys = ("day", "size", "from_group", "to_group", "slack", "state", "gap")
    for month, month_days in months(first, last).items():
        frames = []
        for day in month_days:
            if not day_files(converted, day)[0].exists():
                continue
            frames.append(transfer_counts(transfer_pairs(rail_stops(converted, day)), sizes))
        merged = pl.concat(frames).group_by(keys).agg(pl.col("pairs").sum()).sort(keys)
        written[month] = write_month([merged], out / "transfer_day" / f"{month}.parquet")
    return written

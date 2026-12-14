"""The second protocol's pass over the Bahn-Vorhersage archive, every station: per daily member
the stops of its rail runs in the shape of the converted piebro days, so the same counting code
gives arrivals per station and hour, per line and origin, transfer pairs, and the affected
passages by cause.

Only final rows are decoded. An arrival or departure is observed when its final row carries an
update time; a final row without one is the plan alone and counts as unobserved.
"""

import json
from datetime import date
from pathlib import Path

import polars as pl

from gerlines_backfill.bahnvorhersage import archive_for, members, read_day
from gerlines_backfill.categories import classify
from gerlines_predict.outlook import cells, passages, protocol

READ_COLUMNS = (
    "trip_id",
    "stop_sequence",
    "stop_id",
    "is_arrival",
    "is_final",
    "time_schedule",
    "time_real",
    "update_timestamp",
    "is_cancelled",
    "category",
    "line",
    "initial_stop_id",
    "message_codes",
)
UTC_US = pl.Datetime("us", "UTC")


def runs(rows: pl.DataFrame) -> pl.DataFrame:
    """One row per rail run: its line name, category group and origin station."""
    table = rows.group_by("trip_id").agg(
        pl.col("category").drop_nulls().first().alias("train_type"),
        pl.col("line").drop_nulls().first().alias("line_name"),
        pl.coalesce(
            pl.col("initial_stop_id").drop_nulls().first(),
            pl.col("stop_id").sort_by("stop_sequence").first(),
        )
        .cast(pl.Int32)
        .alias("origin_eva"),
    )
    kinds = table.select("train_type", "line_name").unique()
    codes = [classify(kind, line)[0] for kind, line in kinds.iter_rows()]
    kinds = kinds.with_columns(pl.Series("category_code", codes, dtype=pl.String))
    return (
        table.join(kinds, on=["train_type", "line_name"], nulls_equal=True)
        .filter(pl.col("category_code").is_in(list(protocol.CATEGORY_GROUP)))
        .select(
            "trip_id",
            "line_name",
            "origin_eva",
            pl.col("category_code").replace_strict(protocol.CATEGORY_GROUP).alias("group"),
        )
    )


def side(rows: pl.DataFrame, arrival: bool) -> pl.DataFrame:
    name = "arrival" if arrival else "departure"
    observed = pl.col("update_timestamp").is_not_null()
    return (
        rows.filter(pl.col("is_arrival") == arrival)
        .unique(["trip_id", "stop_sequence"], keep="last", maintain_order=True)
        .select(
            "trip_id",
            "stop_sequence",
            pl.col("stop_id").cast(pl.Int32).alias(f"eva_{name}"),
            pl.col("time_schedule").cast(UTC_US).alias(f"scheduled_{name}"),
            pl.when(observed).then(pl.col("time_real")).cast(UTC_US).alias(f"final_{name}"),
            pl.col("is_cancelled").alias(f"{name}_cancelled"),
        )
    )


def stops_of(rows: pl.DataFrame) -> pl.DataFrame:
    """The final rows of a member as stops of rail runs, in the columns ``cells`` counts from:
    ``cancelled`` is the arrival's, ``departure_cancelled`` the departure's."""
    joined = side(rows, arrival=True).join(
        side(rows, arrival=False), on=["trip_id", "stop_sequence"], how="full", coalesce=True
    )
    delay = (pl.col("final_arrival") - pl.col("scheduled_arrival")).dt.total_seconds()
    return joined.join(runs(rows), on="trip_id", how="inner").select(
        pl.col("trip_id").alias("trip_key"),
        pl.col("stop_sequence").cast(pl.Int16).alias("stop_index"),
        pl.coalesce("eva_arrival", "eva_departure").alias("eva"),
        "scheduled_arrival",
        "scheduled_departure",
        "final_arrival",
        "final_departure",
        delay.cast(pl.Int32).alias("arrival_delay_s"),
        pl.col("arrival_cancelled").fill_null(value=False).alias("cancelled"),
        pl.col("departure_cancelled").fill_null(value=False),
        "line_name",
        "origin_eva",
        "group",
    )


def build(archives: Path, out: Path, sizes: pl.DataFrame, first: date, last: date) -> dict:
    """Per month under ``out / "archive"``: ``station_hour``, ``line_hour``, ``line_station`` and
    ``transfer_day``; per day ``passages``. A month already written is kept."""
    found: dict[date, object] = {}
    for year in range(first.year, last.year + 1):
        found.update(members(archive_for(archives, date(year, 1, 1))))
    root = out / "archive"
    written = {}
    transfer_keys = ("day", "size", "from_group", "to_group", "slack", "state", "gap")
    for month, month_days in cells.months(first, last).items():
        note = root / "months" / f"{month}.json"
        if note.exists():
            written[month] = json.loads(note.read_text())
            continue
        parts: dict[str, list[pl.DataFrame]] = {
            "station_hour": [],
            "line_hour": [],
            "line_station": [],
            "transfer_day": [],
        }
        entries = []
        for day in month_days:
            member = found.get(day)
            if member is None:
                entries.append({"day": day.isoformat(), "member": None})
                continue
            read = read_day(member)
            rows = read.rows(READ_COLUMNS, where=pl.col("is_final"))
            sha256, final_rows = read.sha256, rows.height
            del read
            coded = passages.passages_of(rows.with_columns(pl.col("time_real").cast(UTC_US)))
            stops = stops_of(rows.drop("message_codes"))
            del rows
            planned = cells.arrivals(stops)
            parts["station_hour"].append(cells.station_hours(planned))
            parts["line_hour"].append(cells.line_hours(planned))
            parts["line_station"].append(cells.line_stations(stops))
            pairs = cells.transfer_pairs(stops)
            parts["transfer_day"].append(cells.transfer_counts(pairs, sizes))
            target = root / "passages" / f"{day.isoformat()}.parquet"
            target.parent.mkdir(parents=True, exist_ok=True)
            coded.write_parquet(target, compression="zstd")
            entries.append(
                {
                    "day": day.isoformat(),
                    "member": f"{member.archive.name}:{member.name}",
                    "sha256": sha256,
                    "final_rows": final_rows,
                    "stops": stops.height,
                    "pairs": pairs.height,
                    "pairs_at_stations_without_a_size": pairs.height
                    - pairs.join(sizes.select("eva"), on="eva", how="semi").height,
                    "passages": coded.height,
                }
            )
        if parts["station_hour"]:
            keys = {
                "station_hour": ("day", "eva", "group", "hour"),
                "line_hour": ("day", "line_name", "origin_eva", "group", "hour"),
                "line_station": ("line_name", "origin_eva", "eva", "group"),
                "transfer_day": transfer_keys,
            }
            for name, frames in parts.items():
                merged = pl.concat(frames).group_by(keys[name]).agg(pl.all().sum()).sort(keys[name])
                cells.write_month([merged], root / name / f"{month}.parquet")
        note.parent.mkdir(parents=True, exist_ok=True)
        note.write_text(json.dumps(entries, sort_keys=True) + "\n")
        written[month] = entries
    return {
        "months": len(written),
        "members": sum(
            entry["member"] is not None for month in written.values() for entry in month
        ),
    }

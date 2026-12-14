"""Planned rail arrivals from the Bahn-Vorhersage yearly tars (ODbL), written in the converted
layout ``cells`` reads, and their comparison with the piebro months on the days both cover.

Each daily member is read by its byte range and never unpacked (``gerlines_backfill``). Only rows
at the plan's EVA numbers are decoded. An arrival takes piebro's definitions so the two sources
mean the same thing: ``cancelled`` when the arrival's final row is cancelled and the departure at
the same stop does not run (an arrival-only cancellation, a run cut back to start there, counts as
neither cancelled nor observed, as piebro's conversion has it); ``arrival_delay_s`` from the
realtime final row when the stop is not cancelled, in whole seconds as the archive gives them
(whole minutes times 60). The service day is the Berlin date of the trip's first planned departure,
as piebro's; a member holds the trips whose first departure falls on its UTC date, so a Berlin day
is complete once the member of the same date is read.
"""

import json
from collections.abc import Iterable
from datetime import date, timedelta
from pathlib import Path

import polars as pl

from gerlines_backfill.bahnvorhersage import Member, archive_for, members, read_day
from gerlines_backfill.forecast_sample import events, ordered, trips
from gerlines_weather.cells import CATEGORY_GROUP, GROUPS, day_files

ARCHIVE_SOURCE = (
    "Bahn-Vorhersage parsed train delays (ODbL), DB Timetables (IRIS) as crawled by Bahn-Vorhersage"
)
READ_COLUMNS = (
    "trip_id",
    "stop_sequence",
    "is_arrival",
    "time_schedule",
    "time_real",
    "update_timestamp",
    "delay",
    "is_final",
    "is_cancelled",
    "category",
    "line",
    "number",
    "stop_id",
    "initial_scheduled_departure",
)
STOP_COLUMNS = {
    "service_date": pl.Date(),
    "trip_key": pl.String(),
    "eva": pl.Int32(),
    "scheduled_arrival": pl.Datetime("us", "UTC"),
    "arrival_delay_s": pl.Int32(),
    "cancelled": pl.Boolean(),
    "arrival_only_cancelled": pl.Boolean(),
    "realtime": pl.Boolean(),
}
TRIP_SCHEMA = {"trip_key": pl.String(), "train_number": pl.String(), "category_code": pl.String()}
LATE6_S = 360
BERLIN = "Europe/Berlin"
START_COLUMNS = ("trip_id", "time_schedule", "initial_scheduled_departure")


def trip_starts(rows: pl.DataFrame) -> pl.DataFrame:
    """The Berlin service day of each trip in ``rows`` (every row of the member, not only those at
    the plan's stations): the archive's first planned departure, else the trip's earliest planned
    time over all its stops."""
    first = pl.coalesce(
        pl.col("initial_scheduled_departure").drop_nulls().first(), pl.col("time_schedule").min()
    )
    return rows.group_by("trip_id").agg(
        first.dt.convert_time_zone(BERLIN).dt.date().alias("trip_start_day")
    )


def member_arrivals(
    rows: pl.DataFrame, starts: pl.DataFrame | None = None
) -> tuple[pl.DataFrame, pl.DataFrame]:
    """Arrival stops and trips (``trip_key``, ``category_code``) of the rail runs in ``rows``; with
    ``starts`` (``trip_starts`` over the whole member) the service day comes from there."""
    if rows.is_empty():
        return pl.DataFrame(schema=STOP_COLUMNS), pl.DataFrame(schema=TRIP_SCHEMA)
    rows = ordered(rows)
    trip_table = trips(rows).filter(pl.col("category").is_in(list(CATEGORY_GROUP)))
    if starts is not None:
        trip_table = (
            trip_table.join(starts, on="trip_id", how="left")
            .with_columns(
                pl.coalesce("trip_start_day", "service_date_berlin").alias("service_date_berlin")
            )
            .drop("trip_start_day")
        )
    stops = events(rows).join(
        trip_table.select("trip_id", "service_date_berlin"),
        on="trip_id",
        how="inner",
    )
    observed = pl.col("final_delay_s").is_not_null()
    arrivals = stops.select(
        pl.col("service_date_berlin").alias("service_date"),
        pl.col("trip_id").cast(pl.String).alias("trip_key"),
        pl.col("stop_id").cast(pl.Int32).alias("eva"),
        pl.col("scheduled_arrival").dt.cast_time_unit("us"),
        pl.when(observed).then(pl.col("final_delay_s")).cast(pl.Int32).alias("arrival_delay_s"),
        (pl.col("cancelled") & ~pl.col("arrival_only_cancelled")).alias("cancelled"),
        pl.col("arrival_only_cancelled"),
        pl.col("realtime"),
    ).filter(pl.col("scheduled_arrival").is_not_null())
    trip_rows = trip_table.select(
        pl.col("trip_id").cast(pl.String).alias("trip_key"),
        "train_number",
        pl.col("category").alias("category_code"),
    )
    return arrivals, trip_rows


def read_member(member: Member, evas: list[int]) -> tuple[pl.DataFrame, pl.DataFrame, dict]:
    day = read_day(member)
    rows = day.rows(READ_COLUMNS, where=pl.col("stop_id").is_in(evas))
    starts = trip_starts(day.rows(START_COLUMNS))
    arrivals, trip_rows = member_arrivals(rows, starts)
    entry = {
        "member": f"{member.archive.name}:{member.name}",
        "bytes": member.size,
        "sha256": day.sha256,
        "rows_at_plan_eva": rows.height,
        "arrivals": arrivals.height,
    }
    return arrivals, trip_rows, entry


def write_day(target: Path, day: date, stops: pl.DataFrame, trip_rows: pl.DataFrame) -> int:
    stops_path, trips_path = day_files(target, day)
    stops_path.parent.mkdir(parents=True, exist_ok=True)
    trips_path.parent.mkdir(parents=True, exist_ok=True)
    stops = stops.sort(["trip_key", "eva", "scheduled_arrival"])
    stops.write_parquet(stops_path)
    keys = stops["trip_key"].unique().to_list()
    trip_rows.filter(pl.col("trip_key").is_in(keys)).unique("trip_key", keep="first").sort(
        "trip_key"
    ).write_parquet(trips_path)
    return stops.height


def convert(archives: Path, target: Path, evas: Iterable[int], first: date, last: date) -> dict:
    """Berlin service days ``first`` to ``last`` from the members of ``first - 1`` to ``last``."""
    evas = sorted({int(e) for e in evas})
    found: dict[date, Member] = {}
    for year in range(first.year - 1, last.year + 1):
        path = archive_for(archives, date(year, 1, 1))
        if path.is_file():
            found.update(members(path))
    report: dict = {
        "source": ARCHIVE_SOURCE,
        "members": [],
        "missing_members": [],
        "days": {},
        "arrivals_before_their_member": 0,
    }
    empty_trips = pl.DataFrame(schema=TRIP_SCHEMA)
    stops, trip_rows = pl.DataFrame(schema=STOP_COLUMNS), empty_trips
    day = first - timedelta(days=1)
    while day <= last:
        member = found.get(day)
        if member is None:
            report["missing_members"].append(str(day))
        else:
            arrivals, member_trips, entry = read_member(member, evas)
            report["members"].append(entry)
            stops = pl.concat([stops, arrivals])
            trip_rows = pl.concat([trip_rows, member_trips])
        service_day = pl.col("service_date")
        if day >= first:
            report["days"][str(day)] = write_day(
                target, day, stops.filter(service_day == day), trip_rows
            )
            report["arrivals_before_their_member"] += stops.filter(service_day < day).height
        stops = stops.filter(service_day > day)
        trip_rows = trip_rows.filter(pl.col("trip_key").is_in(stops["trip_key"].unique().to_list()))
        day += timedelta(days=1)
    (target / f"manifest-{first}_{last}.json").write_text(json.dumps(report, indent=2))
    return {
        "days_written": len(report["days"]),
        "members_read": len(report["members"]),
        "missing_members": report["missing_members"],
        "arrivals": sum(report["days"].values()),
        "arrivals_before_their_member": report["arrivals_before_their_member"],
        "member_bytes": sum(m["bytes"] for m in report["members"]),
    }


def _arrivals(folder: Path, day: date, evas: list[int]) -> pl.DataFrame:
    stops_path, trips_path = day_files(folder, day)
    stops = pl.read_parquet(
        stops_path,
        columns=[
            "service_date",
            "trip_key",
            "eva",
            "scheduled_arrival",
            "arrival_delay_s",
            "cancelled",
        ],
    ).filter(pl.col("scheduled_arrival").is_not_null() & pl.col("eva").is_in(evas))
    trip_rows = pl.read_parquet(
        trips_path, columns=["trip_key", "train_number", "category_code"]
    ).unique("trip_key", keep="first")
    groups = trip_rows.with_columns(
        pl.col("category_code").replace_strict(CATEGORY_GROUP, default=None).alias("group")
    ).drop_nulls("group")
    return (
        stops.join(groups.select("trip_key", "train_number", "group"), on="trip_key", how="inner")
        .with_columns(
            pl.col("scheduled_arrival").dt.cast_time_unit("us"),
            pl.col("train_number").str.strip_chars().str.replace(r"^0+", "").alias("train_number"),
            (~pl.col("cancelled") & pl.col("arrival_delay_s").is_not_null()).alias("observed"),
        )
        .with_columns((pl.col("observed") & (pl.col("arrival_delay_s") >= LATE6_S)).alias("late6"))
    )


def _shares(frame: pl.DataFrame, keys: list[str]) -> pl.DataFrame:
    return (
        frame.group_by(keys)
        .agg(
            pl.len().alias("planned"),
            pl.col("cancelled").sum().alias("cancelled"),
            pl.col("observed").sum().alias("observed"),
            pl.col("late6").sum().alias("late6"),
        )
        .with_columns(
            (pl.col("cancelled") / pl.col("planned")).alias("cancelled_share"),
            (pl.col("late6") / pl.col("observed")).alias("late6_share"),
        )
        .sort(keys)
    )


def compare(piebro: Path, archive: Path, evas: Iterable[int], first: date, last: date) -> dict:
    """Both sources on the same Berlin service days at the plan's EVA numbers: coverage, levels
    and agreement on the arrivals in both (EVA, scheduled arrival, train number)."""
    evas = sorted({int(e) for e in evas})
    totals: list[pl.DataFrame] = []
    matched: list[pl.DataFrame] = []
    per_eva: list[pl.DataFrame] = []
    day = first
    while day <= last:
        frames = {}
        for name, folder in (("piebro", piebro), ("archive", archive)):
            frame = _arrivals(folder, day, evas)
            frames[name] = frame
            totals.append(_shares(frame, ["group"]).with_columns(pl.lit(name).alias("source")))
            per_eva.append(
                frame.group_by("eva")
                .agg(pl.len().alias("planned"))
                .with_columns(pl.lit(name).alias("source"))
            )
        key = ["eva", "scheduled_arrival", "train_number"]
        left = frames["piebro"].unique(key, keep="none")
        right = frames["archive"].unique(key, keep="none")
        both = left.join(right, on=key, how="inner", suffix="_archive")
        matched.append(
            both.group_by("group")
            .agg(
                pl.len().alias("matched"),
                (pl.col("group") != pl.col("group_archive")).sum().alias("group_differs"),
                (pl.col("cancelled") == pl.col("cancelled_archive")).sum().alias("cancelled_agree"),
                (pl.col("observed") & pl.col("observed_archive")).sum().alias("both_observed"),
                (
                    pl.col("observed")
                    & pl.col("observed_archive")
                    & (pl.col("late6") == pl.col("late6_archive"))
                )
                .sum()
                .alias("late6_agree"),
                (
                    pl.col("observed")
                    & pl.col("observed_archive")
                    & (pl.col("arrival_delay_s") == pl.col("arrival_delay_s_archive"))
                )
                .sum()
                .alias("delay_identical"),
                (pl.col("observed") & pl.col("observed_archive"))
                .filter(pl.col("late6"))
                .sum()
                .alias("late6_piebro_both_observed"),
                (pl.col("observed") & pl.col("observed_archive"))
                .filter(pl.col("late6_archive"))
                .sum()
                .alias("late6_archive_both_observed"),
            )
            .join(
                left.group_by("group").agg(pl.len().alias("piebro_keyed")),
                on="group",
                how="left",
            )
            .join(
                right.group_by("group").agg(pl.len().alias("archive_keyed")),
                on="group",
                how="left",
            )
        )
        day += timedelta(days=1)
    total = (
        pl.concat(totals)
        .group_by(["source", "group"])
        .agg(pl.col(["planned", "cancelled", "observed", "late6"]).sum())
    )
    total = total.with_columns(
        (pl.col("cancelled") / pl.col("planned")).alias("cancelled_share"),
        (pl.col("late6") / pl.col("observed")).alias("late6_share"),
    ).sort(["group", "source"])
    agree = pl.concat(matched).group_by("group").agg(pl.all().sum()).sort("group")
    eva_totals = pl.concat(per_eva).group_by(["source", "eva"]).agg(pl.col("planned").sum())
    piebro_eva = set(eva_totals.filter(pl.col("source") == "piebro")["eva"].to_list())
    archive_eva = set(eva_totals.filter(pl.col("source") == "archive")["eva"].to_list())
    by_group = {}
    for group, label in enumerate(GROUPS):
        rows = {
            r["source"]: r for r in total.filter(pl.col("group") == group).iter_rows(named=True)
        }
        match = agree.filter(pl.col("group") == group).to_dicts()
        match = match[0] if match else {}
        both_observed = match.get("both_observed", 0)
        by_group[label] = {
            "piebro": rows.get("piebro"),
            "archive": rows.get("archive"),
            "planned_ratio_archive_to_piebro": (
                rows["archive"]["planned"] / rows["piebro"]["planned"]
                if "archive" in rows and "piebro" in rows
                else None
            ),
            "late6_share_difference_points": (
                100 * (rows["archive"]["late6_share"] - rows["piebro"]["late6_share"])
                if "archive" in rows and "piebro" in rows
                else None
            ),
            "matched": match,
            "matched_share_of_piebro": (
                match.get("matched", 0) / match["piebro_keyed"]
                if match.get("piebro_keyed")
                else None
            ),
            "cancelled_agreement": (
                match["cancelled_agree"] / match["matched"] if match.get("matched") else None
            ),
            "late6_agreement": match["late6_agree"] / both_observed if both_observed else None,
            "delay_identical": match["delay_identical"] / both_observed if both_observed else None,
            "late6_share_on_matched_piebro": (
                match["late6_piebro_both_observed"] / both_observed if both_observed else None
            ),
            "late6_share_on_matched_archive": (
                match["late6_archive_both_observed"] / both_observed if both_observed else None
            ),
        }
    return {
        "window": [str(first), str(last)],
        "eva_numbers": len(evas),
        "eva_with_piebro_arrivals": len(piebro_eva),
        "eva_with_archive_arrivals": len(archive_eva),
        "eva_missing_in_archive": sorted(piebro_eva - archive_eva),
        "eva_missing_in_piebro": sorted(archive_eva - piebro_eva),
        "groups": by_group,
    }


def monthly_coverage(archive: Path, first: date, last: date) -> list[dict]:
    """Planned arrivals and EVA numbers per month and group in the converted archive days."""
    frames = []
    day = first
    while day <= last:
        stops_path, trips_path = day_files(archive, day)
        if stops_path.is_file():
            stops = pl.read_parquet(stops_path, columns=["trip_key", "eva", "cancelled"])
            trip_rows = pl.read_parquet(trips_path, columns=["trip_key", "category_code"])
            frames.append(
                stops.join(trip_rows, on="trip_key", how="inner")
                .with_columns(
                    pl.col("category_code")
                    .replace_strict(CATEGORY_GROUP, default=None)
                    .alias("group"),
                    pl.lit(day.strftime("%Y-%m")).alias("month"),
                    pl.lit(day).alias("day"),
                )
                .group_by(["month", "group"])
                .agg(pl.len().alias("planned"), pl.col("day").first())
            )
        day += timedelta(days=1)
    if not frames:
        return []
    return (
        pl.concat(frames)
        .group_by(["month", "group"])
        .agg(pl.col("planned").sum(), pl.col("day").n_unique().alias("days"))
        .sort(["month", "group"])
        .to_dicts()
    )

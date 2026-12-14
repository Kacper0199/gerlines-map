"""Arrivals of one service day joined to the weather at their nearest DWD sites, summed to cells.

A row is a planned arrival (a stop with a scheduled arrival) of a rail run at a selected station.
Its calendar stratum comes from the scheduled arrival in Berlin time; its weather hour is the DWD
hour that ends after the scheduled arrival (the hour that contains it), its snow day the local
date (DWD reads snow depth at 06 UTC; the check variable ``snow_next`` takes the next morning's
reading for arrivals from noon). ``gust_24h`` is the highest gust of the 24 hours ending with the
weather hour. ``shift_days`` takes the weather that many days earlier (the placebo). A cell is the
sum over rows with the same service day, stratum, Land, category group, variable and bin; bin -1
counts rows without a site or value.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_weather.dwd import Grid
from gerlines_weather.sources import VARIABLES
from gerlines_weather.strata import Holidays, season_period, stratum, weekday_type

BERLIN = "Europe/Berlin"
GROUPS: tuple[str, ...] = ("long_distance", "regional", "sbahn")
GROUP_LABELS: dict[str, str] = {
    "long_distance": "Long-distance (ICE, IC, EC, night)",
    "regional": "Regional (RE, RB)",
    "sbahn": "S-Bahn",
}
CATEGORY_GROUP: dict[str, int] = {
    "hsr": 0,
    "ld": 0,
    "night": 0,
    "rfast": 1,
    "reg": 1,
    "sbahn": 2,
}
THRESHOLDS: tuple[int, ...] = (*range(17), 20, 25, 30)
COUNTS: tuple[str, ...] = (
    "planned",
    "cancelled",
    "observed",
    *(f"ge{t}" for t in THRESHOLDS),
    "school",
)
KEYS: tuple[str, ...] = ("service_date", "stratum", "land", "group", "variable", "bin")


@dataclass(frozen=True, slots=True)
class DayFunnel:
    service_date: date
    stops: int
    with_arrival: int
    rail: int
    selected: int


def day_files(converted: Path, day: date) -> tuple[Path, Path]:
    month = converted / day.strftime("%Y-%m")
    name = f"{day.isoformat()}.parquet"
    return month / "stops" / name, month / "trips" / name


def _rail_arrivals(converted: Path, day: date) -> tuple[pl.DataFrame, int, int]:
    stops_path, trips_path = day_files(converted, day)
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
    )
    trips = pl.read_parquet(trips_path, columns=["trip_key", "category_code"]).unique(
        "trip_key", keep="first"
    )
    with_arrival = stops.filter(pl.col("scheduled_arrival").is_not_null())
    rail = with_arrival.join(
        trips.with_columns(
            pl.col("category_code").replace_strict(CATEGORY_GROUP, default=None).alias("group")
        ).drop_nulls("group"),
        on="trip_key",
        how="inner",
    )
    return rail, stops.height, with_arrival.height


def count_arrivals(converted: Path, day: date) -> pl.DataFrame:
    """Planned rail arrivals per EVA number on one service day."""
    rail, _, _ = _rail_arrivals(converted, day)
    return rail.group_by("eva").agg(pl.len().alias("arrivals"))


@dataclass(frozen=True, slots=True)
class Context:
    """The station plan (EVA, Land index, site per variable), weather grids and holidays."""

    plan: pl.DataFrame
    grids: Mapping[str, Grid]
    holidays: Holidays
    period: str = "half-month"


def day_cells(
    converted: Path, day: date, context: Context, *, shift_days: int = 0
) -> tuple[pl.DataFrame, DayFunnel]:
    """The cells of one service day and the row counts at each filter."""
    holidays = context.holidays
    rail, total, with_arrival = _rail_arrivals(converted, day)
    rows = rail.join(context.plan, on="eva", how="inner")
    funnel = DayFunnel(day, total, with_arrival, rail.height, rows.height)
    local = pl.col("scheduled_arrival").dt.convert_time_zone(BERLIN)
    rows = rows.with_columns(
        local.dt.hour().alias("hour"),
        (local.dt.weekday() - 1).alias("weekday"),
        local.dt.month().alias("month"),
        local.dt.day().alias("day_of_month"),
        local.dt.date().alias("local_date"),
    )
    land = rows["land_index"].to_numpy().astype(np.int64)
    local_day = (rows["local_date"] - holidays.origin).dt.total_days().to_numpy()
    public, school = holidays.flags(land, local_day)
    kind = weekday_type(rows["weekday"].to_numpy(), public)
    strata = stratum(
        rows["hour"].to_numpy().astype(np.int16),
        kind,
        season_period(
            rows["month"].to_numpy().astype(np.int16),
            rows["day_of_month"].to_numpy().astype(np.int16),
            context.period,
        ),
    )
    cancelled = rows["cancelled"].to_numpy().astype(bool)
    delay_s = rows["arrival_delay_s"].to_numpy(allow_copy=True)
    delay_s = np.asarray(delay_s, dtype=np.float64)
    observed = ~cancelled & ~np.isnan(delay_s)
    minutes = np.floor(np.where(observed, delay_s, 0.0) / 60.0)
    base = {
        "service_date": rows["service_date"],
        "stratum": strata,
        "land": land.astype(np.int8),
        "group": rows["group"].to_numpy().astype(np.int8),
        "planned": np.ones(rows.height, dtype=np.int32),
        "cancelled": cancelled.astype(np.int32),
        "observed": observed.astype(np.int32),
        **{f"ge{t}": (observed & (minutes >= t)).astype(np.int32) for t in THRESHOLDS},
        "school": school.astype(np.int32),
    }
    scheduled = rows["scheduled_arrival"]
    frames = []
    local_hour = rows["hour"].to_numpy()
    for code, variable in enumerate(VARIABLES):
        grid = context.grids[variable.name]
        sites = rows[f"{variable.site_key}_site"].fill_null(-1).to_numpy().astype(np.int32)
        if variable.hourly:
            hour = (scheduled - grid.origin).dt.total_hours().to_numpy()
            elapsed = (scheduled - grid.origin).dt.total_seconds().to_numpy()
            ends_after = np.where(elapsed % 3600 == 0, hour, hour + 1)
            steps = ends_after - shift_days * 24
        else:
            steps = local_day + (holidays.origin - grid.origin.date()).days - shift_days
            if variable.next_day_from_hour is not None:
                steps = steps + (local_hour >= variable.next_day_from_hour)
        values = grid.lookup(sites, np.asarray(steps, dtype=np.int64))
        frames.append(
            pl.DataFrame(
                {
                    **base,
                    "variable": np.full(rows.height, code, dtype=np.int8),
                    "bin": variable.bin_of(values),
                }
            )
        )
    cells = (
        pl.concat(frames)
        .group_by(list(KEYS))
        .agg([pl.col(name).sum() for name in COUNTS])
        .sort(list(KEYS))
    )
    return cells, funnel


def days_between(first: date, last: date) -> list[date]:
    return [first + timedelta(days=offset) for offset in range((last - first).days + 1)]

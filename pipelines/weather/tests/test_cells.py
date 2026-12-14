from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_weather.cells import Context, day_cells
from gerlines_weather.dwd import Grid, build_grid, rolling_max
from gerlines_weather.sources import (
    BASE_VARIABLES,
    CODE,
    GUST,
    GUST_24H,
    PRECIPITATION,
    SNOW,
    SNOW_NEXT,
    TEMPERATURE,
    VARIABLES,
)
from gerlines_weather.stations import LAND_INDEX
from gerlines_weather.strata import Holidays, unpack_stratum

DAY = date(2026, 1, 15)
ORIGIN = date(2026, 1, 1)


def _at(hour: int, minute: int = 0, day: date = DAY) -> datetime:
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=UTC)


def _write_day(root: Path) -> Path:
    month = root / "2026-01"
    (month / "stops").mkdir(parents=True)
    (month / "trips").mkdir(parents=True)
    stops = pl.DataFrame(
        {
            "service_date": [DAY] * 6,
            "trip_key": ["a", "a", "a", "b", "c", "c"],
            "stop_index": [0, 1, 2, 1, 0, 1],
            "eva": [8000001, 8000001, 8000002, 8000001, 8000001, 8000002],
            "scheduled_arrival": [None, _at(10), _at(10, 1), _at(12), None, _at(23, 30)],
            "arrival_delay_s": [None, 420, 0, 60, None, None],
            "cancelled": [False, False, False, False, False, True],
        },
        schema_overrides={"stop_index": pl.Int16, "eva": pl.Int32, "arrival_delay_s": pl.Int32},
    )
    trips = pl.DataFrame({"trip_key": ["a", "b", "c"], "category_code": ["hsr", "bus", "sbahn"]})
    stops.write_parquet(month / "stops" / f"{DAY}.parquet")
    trips.write_parquet(month / "trips" / f"{DAY}.parquet")
    return root


def _grids() -> dict:
    hourly = pl.DataFrame(
        {
            "site": [1, 1, 1, 1],
            "at": [
                _at(10),
                _at(11),
                _at(10, day=DAY - timedelta(days=28)),
                _at(0, day=DAY + timedelta(days=1)),
            ],
            "value": [2.0, 12.0, -12.0, -3.0],
        },
        schema_overrides={"site": pl.Int32, "value": pl.Float32},
    )
    daily = pl.DataFrame(
        {"site": [1, 1], "at": [DAY, DAY + timedelta(days=1)], "value": [3.0, 20.0]},
        schema_overrides={"site": pl.Int32, "value": pl.Float32},
    )
    last = date(2026, 2, 1)
    first = date(2025, 12, 1)
    gust = build_grid(GUST, [hourly], first, last)
    snow = build_grid(SNOW, [daily], first, last)
    return {
        TEMPERATURE.name: build_grid(TEMPERATURE, [hourly], first, last),
        GUST.name: gust,
        PRECIPITATION.name: build_grid(PRECIPITATION, [hourly.head(0)], first, last),
        SNOW.name: snow,
        GUST_24H.name: rolling_max(gust, GUST_24H, 1),
        SNOW_NEXT.name: Grid(SNOW_NEXT, snow.origin, snow.sites, snow.values),
    }


def _plan() -> pl.DataFrame:
    return pl.DataFrame(
        {
            "eva": [8000001, 8000002],
            "land_index": [LAND_INDEX["BY"], LAND_INDEX["BE"]],
            "temperature_site": [1, 1],
            "gust_site": [1, None],
            "precipitation_site": [1, 1],
            "snow_site": [1, 1],
        },
        schema_overrides={
            "eva": pl.Int32,
            "land_index": pl.Int8,
            **{f"{v.name}_site": pl.Int32 for v in BASE_VARIABLES},
        },
    )


def _holidays(public_by: bool = False) -> Holidays:
    width = 60
    public = np.zeros((16, width), dtype=bool)
    school = np.zeros((16, width), dtype=bool)
    school[LAND_INDEX["BE"], (DAY - ORIGIN).days + 1] = True
    if public_by:
        public[LAND_INDEX["BY"], (DAY - ORIGIN).days] = True
    return Holidays(ORIGIN, public, school)


def _rows(cells: pl.DataFrame, variable: int) -> pl.DataFrame:
    return cells.filter(pl.col("variable") == variable).sort(["group", "land", "stratum"])


def test_funnel_counts_each_filter(tmp_path):
    _, funnel = day_cells(_write_day(tmp_path), DAY, Context(_plan(), _grids(), _holidays()))
    assert (funnel.stops, funnel.with_arrival, funnel.rail, funnel.selected) == (6, 4, 3, 3)


def test_weather_hour_is_the_dwd_hour_that_contains_the_arrival(tmp_path):
    cells, _ = day_cells(_write_day(tmp_path), DAY, Context(_plan(), _grids(), _holidays()))
    temperature = _rows(cells, 0)
    long_distance = temperature.filter(pl.col("group") == 0)
    by_land = dict(
        zip(long_distance["land"].to_list(), long_distance["bin"].to_list(), strict=True)
    )
    assert by_land[LAND_INDEX["BY"]] == TEMPERATURE.bin_of(np.array([2.0]))[0]
    assert by_land[LAND_INDEX["BE"]] == TEMPERATURE.bin_of(np.array([12.0]))[0]


def test_outcomes_count_cancelled_observed_and_thresholds(tmp_path):
    cells, _ = day_cells(_write_day(tmp_path), DAY, Context(_plan(), _grids(), _holidays()))
    temperature = _rows(cells, 0)
    totals = temperature.select(
        pl.col(["planned", "cancelled", "observed", "ge6", "ge7", "ge8"]).sum()
    )
    assert totals.row(0) == (3, 1, 2, 1, 1, 0)


def test_cancelled_after_midnight_takes_the_local_date_and_school_holiday(tmp_path):
    cells, _ = day_cells(_write_day(tmp_path), DAY, Context(_plan(), _grids(), _holidays()))
    sbahn = _rows(cells, 0).filter(pl.col("group") == 2)
    hour, kind, half_month = unpack_stratum(sbahn["stratum"].to_numpy())
    assert (hour[0], kind[0], half_month[0]) == (0, 0, 1)
    assert sbahn["school"].to_list() == [1]
    assert sbahn["bin"].to_list() == [TEMPERATURE.bin_of(np.array([-3.0]))[0]]
    snow = _rows(cells, 3).filter(pl.col("group") == 2)
    assert snow["bin"].to_list() == [SNOW.bin_of(np.array([20.0]))[0]]


def test_missing_site_or_value_lands_in_bin_minus_one(tmp_path):
    cells, _ = day_cells(_write_day(tmp_path), DAY, Context(_plan(), _grids(), _holidays()))
    gust = _rows(cells, 1)
    assert gust.filter(pl.col("land") == LAND_INDEX["BE"])["bin"].to_list() == [-1, -1]
    precipitation = _rows(cells, 2)
    assert set(precipitation["bin"].to_list()) == {-1}


def test_public_holiday_sets_the_sunday_weekday_type(tmp_path):
    cells, _ = day_cells(
        _write_day(tmp_path), DAY, Context(_plan(), _grids(), _holidays(public_by=True))
    )
    bavaria = _rows(cells, 0).filter(pl.col("land") == LAND_INDEX["BY"])
    _, kind, _ = unpack_stratum(bavaria["stratum"].to_numpy())
    assert kind.tolist() == [2]


def test_shift_takes_the_weather_of_28_days_earlier(tmp_path):
    cells, _ = day_cells(
        _write_day(tmp_path), DAY, Context(_plan(), _grids(), _holidays()), shift_days=28
    )
    bavaria = _rows(cells, 0).filter(pl.col("land") == LAND_INDEX["BY"])
    assert bavaria["bin"].to_list() == [TEMPERATURE.bin_of(np.array([-12.0]))[0]]


def test_half_month_strata_split_the_month_on_the_16th(tmp_path):
    context = Context(_plan(), _grids(), _holidays(), period="half-month")
    cells, _ = day_cells(_write_day(tmp_path), DAY, context)
    _, _, period = unpack_stratum(_rows(cells, 0)["stratum"].to_numpy())
    assert set(period.tolist()) == {0, 1}


def _clock_change_day(root: Path, day: date, arrivals: list[datetime]) -> None:
    month = root / day.strftime("%Y-%m")
    (month / "stops").mkdir(parents=True, exist_ok=True)
    (month / "trips").mkdir(parents=True, exist_ok=True)
    keys = [f"t{i}" for i in range(len(arrivals))]
    pl.DataFrame(
        {
            "service_date": [day] * len(arrivals),
            "trip_key": keys,
            "eva": [8000001] * len(arrivals),
            "scheduled_arrival": arrivals,
            "arrival_delay_s": [0] * len(arrivals),
            "cancelled": [False] * len(arrivals),
        },
        schema_overrides={"eva": pl.Int32, "arrival_delay_s": pl.Int32},
    ).write_parquet(month / "stops" / f"{day}.parquet")
    pl.DataFrame({"trip_key": keys, "category_code": ["reg"] * len(arrivals)}).write_parquet(
        month / "trips" / f"{day}.parquet"
    )


def _clock_change_context(day: date, values: dict[int, float]) -> Context:
    hourly = pl.DataFrame(
        {
            "site": [1] * len(values),
            "at": [_at(hour, day=day) for hour in values],
            "value": list(values.values()),
        },
        schema_overrides={"site": pl.Int32, "value": pl.Float32},
    )
    first, last = day - timedelta(days=2), day + timedelta(days=2)
    grids = {v.name: build_grid(v, [hourly.head(0)], first, last) for v in VARIABLES}
    grids[TEMPERATURE.name] = build_grid(TEMPERATURE, [hourly], first, last)
    others = [v for v in BASE_VARIABLES if v is not TEMPERATURE]
    plan = (
        _plan()
        .head(1)
        .with_columns(*(pl.lit(None, dtype=pl.Int32).alias(f"{v.name}_site") for v in others))
    )
    blank = np.zeros((16, 400), dtype=bool)
    return Context(plan, grids, Holidays(date(2026, 1, 1), blank, blank))


def test_spring_clock_change_keeps_utc_weather_hours_and_local_strata(tmp_path):
    day = date(2026, 3, 29)
    _clock_change_day(tmp_path, day, [_at(0, 30, day), _at(1, 30, day)])
    cells, _ = day_cells(tmp_path, day, _clock_change_context(day, {1: -2.0, 2: 3.0}))
    temperature = _rows(cells, 0).sort("stratum")
    hours, _, _ = unpack_stratum(temperature["stratum"].to_numpy())
    assert hours.tolist() == [1, 3]
    assert temperature["bin"].to_list() == TEMPERATURE.bin_of(np.array([-2.0, 3.0])).tolist()


def test_autumn_clock_change_keeps_both_passes_through_the_repeated_hour(tmp_path):
    day = date(2026, 10, 25)
    _clock_change_day(tmp_path, day, [_at(0, 30, day), _at(1, 30, day)])
    cells, _ = day_cells(tmp_path, day, _clock_change_context(day, {1: 8.0, 2: 12.0}))
    temperature = _rows(cells, 0).sort("bin")
    hours, _, _ = unpack_stratum(temperature["stratum"].to_numpy())
    assert hours.tolist() == [2, 2]
    assert temperature["bin"].to_list() == TEMPERATURE.bin_of(np.array([8.0, 12.0])).tolist()
    assert temperature["planned"].to_list() == [1, 1]


def test_previous_24_hours_gust_keeps_the_highest_hour_of_the_window(tmp_path):
    _clock_change_day(tmp_path, DAY, [_at(10, 30), _at(12, 30)])
    context = Context(_plan().head(1), _grids(), _holidays())
    cells, _ = day_cells(tmp_path, DAY, context)
    window = _rows(cells, CODE[GUST_24H.name]).sort("stratum")
    same_hour = _rows(cells, CODE[GUST.name]).sort("stratum")
    assert window["bin"].to_list() == GUST.bin_of(np.array([12.0, 12.0])).tolist()
    assert same_hour["bin"].to_list() == [GUST.bin_of(np.array([12.0]))[0], -1]


def test_rolling_max_needs_enough_hours_in_the_window():
    hourly = pl.DataFrame(
        {"site": [1, 1], "at": [_at(10), _at(11)], "value": [5.0, 30.0]},
        schema_overrides={"site": pl.Int32, "value": pl.Float32},
    )
    grid = build_grid(GUST, [hourly], DAY, DAY)
    window = rolling_max(grid, GUST_24H, 1)
    assert window.values[0, 10] == 5.0
    assert window.values[0, 23] == 30.0
    assert np.isnan(window.values[0, 9])
    assert np.isnan(rolling_max(grid, GUST_24H, 3).values[0, 23])


def test_snow_check_takes_the_next_morning_for_afternoon_arrivals(tmp_path):
    _clock_change_day(tmp_path, DAY, [_at(10, 30), _at(12, 30)])
    context = Context(_plan().head(1), _grids(), _holidays())
    cells, _ = day_cells(tmp_path, DAY, context)
    same_day = _rows(cells, CODE[SNOW.name]).sort("stratum")
    next_day = _rows(cells, CODE[SNOW_NEXT.name]).sort("stratum")
    assert same_day["bin"].to_list() == [SNOW.bin_of(np.array([3.0]))[0]] * 2
    assert next_day["bin"].to_list() == SNOW.bin_of(np.array([3.0, 20.0])).tolist()

import io
import tarfile
import zipfile
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import numpy as np
import polars as pl
import pytest

from gerlines_weather.archive import compare, convert
from gerlines_weather.cells import day_files
from gerlines_weather.cli import analysis_days, main
from gerlines_weather.curves import decide, season_of
from gerlines_weather.dwd import historical_site, read_grid
from gerlines_weather.sources import TEMPERATURE
from gerlines_weather.stations import LAND_INDEX
from gerlines_weather.strata import (
    SEASON_STRATA,
    STRATA,
    calendar_year,
    easter,
    parse_holidays,
    rule_holidays,
    season_period,
    stratum,
    unpack_stratum,
    weekday_type,
)

FIXTURES = Path(__file__).parent / "fixtures"
PLAN_EVA = [8000001, 8000002, 8000003]


def _utc(text: str) -> datetime:
    return datetime.fromisoformat(text).replace(tzinfo=UTC)


def _row(trip: int, stop: int, arrival: bool, at: str, **values) -> dict:
    kind = values.pop("kind", ("RE", "RE1", "4711"))
    first = values.pop("first", at)
    final = values.pop("final", True)
    realtime = values.pop("realtime", True)
    delay = values.pop("delay", 0)
    return {
        "trip_id": trip,
        "stop_sequence": stop,
        "is_arrival": arrival,
        "time_schedule": _utc(at),
        "time_real": _utc(at) + timedelta(seconds=delay),
        "update_timestamp": _utc(at) if realtime else None,
        "delay": delay,
        "is_final": final,
        "is_cancelled": values.pop("cancelled", False),
        "category": kind[0],
        "line": kind[1],
        "number": kind[2],
        "stop_id": values.pop("eva", 8000002),
        "initial_scheduled_departure": _utc(first) if first else None,
    }


SCHEMA = {
    "trip_id": pl.Int64,
    "stop_sequence": pl.UInt16,
    "is_arrival": pl.Boolean,
    "time_schedule": pl.Datetime("us", "UTC"),
    "time_real": pl.Datetime("us", "UTC"),
    "update_timestamp": pl.Datetime("us", "UTC"),
    "delay": pl.Int32,
    "is_final": pl.Boolean,
    "is_cancelled": pl.Boolean,
    "category": pl.String,
    "line": pl.String,
    "number": pl.String,
    "stop_id": pl.Int64,
    "initial_scheduled_departure": pl.Datetime("us", "UTC"),
}


def _members() -> dict[str, list[dict]]:
    ice = ("ICE", None, "100")
    sbahn = ("S", "S1", "35123")
    bus = ("BUS", "SEV", "9")
    night = "2025-01-01T23:30:00"
    return {
        "2025-01-01.parquet": [
            _row(1, 1, False, night, kind=ice, eva=8000001),
            _row(1, 2, True, "2025-01-02T00:30:00", kind=ice, first=night),
            _row(2, 2, True, "2025-01-01T11:00:00", first="2025-01-01T10:00:00", delay=60),
            _row(7, 1, False, "2025-01-01T22:50:00", first=None, eva=8000009),
            _row(7, 2, True, "2025-01-01T23:10:00", first=None),
        ],
        "2025-01-02.parquet": [
            _row(3, 2, True, "2025-01-02T08:10:00", kind=sbahn, delay=420),
            _row(3, 3, True, "2025-01-02T08:20:00", kind=sbahn, cancelled=True, eva=8000003),
            _row(3, 3, False, "2025-01-02T08:21:00", kind=sbahn, eva=8000003),
            _row(4, 2, True, "2025-01-02T08:30:00", kind=bus),
            _row(5, 2, True, "2025-01-02T09:00:00", cancelled=True),
            _row(5, 2, False, "2025-01-02T09:01:00", cancelled=True),
            _row(5, 3, True, "2025-01-02T09:10:00", realtime=False, final=False, eva=8000003),
            _row(6, 2, True, "2025-01-02T09:30:00", eva=8000009),
        ],
    }


def _archive(folder: Path) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    with tarfile.open(folder / "2025.tar", "w") as tar:
        for name, rows in _members().items():
            buffer = io.BytesIO()
            pl.DataFrame(rows, schema=SCHEMA).write_parquet(buffer)
            data = buffer.getvalue()
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return folder


def test_archive_days_take_piebro_definitions_and_the_berlin_service_day(tmp_path):
    archives = _archive(tmp_path / "archives")
    target = tmp_path / "converted"
    report = convert(archives, target, PLAN_EVA, date(2025, 1, 2), date(2025, 1, 2))
    assert report["members_read"] == 2
    assert report["missing_members"] == []
    stops_path, trips_path = day_files(target, date(2025, 1, 2))
    stops = pl.read_parquet(stops_path).sort(["trip_key", "eva"])
    trips = pl.read_parquet(trips_path).sort("trip_key")
    assert stops["service_date"].unique().to_list() == [date(2025, 1, 2)]
    assert stops.select("trip_key", "eva", "arrival_delay_s", "cancelled").rows() == [
        ("1", 8000002, 0, False),
        ("3", 8000002, 420, False),
        ("3", 8000003, None, False),
        ("5", 8000002, None, True),
        ("5", 8000003, None, False),
    ]
    assert stops.filter(pl.col("arrival_only_cancelled"))["trip_key"].to_list() == ["3"]
    assert trips.select("trip_key", "category_code").rows() == [
        ("1", "hsr"),
        ("3", "sbahn"),
        ("5", "rfast"),
    ]
    assert (target / "manifest-2025-01-02_2025-01-02.json").is_file()


def test_comparison_matches_arrivals_on_eva_time_and_number(tmp_path):
    archives = _archive(tmp_path / "archives")
    archive_days = tmp_path / "converted"
    convert(archives, archive_days, PLAN_EVA, date(2025, 1, 2), date(2025, 1, 2))
    piebro = tmp_path / "piebro"
    stops_path, trips_path = day_files(piebro, date(2025, 1, 2))
    stops_path.parent.mkdir(parents=True)
    trips_path.parent.mkdir(parents=True)
    pl.read_parquet(day_files(archive_days, date(2025, 1, 2))[0]).with_columns(
        pl.when(pl.col("trip_key") == "3")
        .then(pl.lit(300, dtype=pl.Int32))
        .otherwise(pl.col("arrival_delay_s"))
        .alias("arrival_delay_s")
    ).write_parquet(stops_path)
    pl.read_parquet(day_files(archive_days, date(2025, 1, 2))[1]).write_parquet(trips_path)
    result = compare(piebro, archive_days, PLAN_EVA, date(2025, 1, 2), date(2025, 1, 2))
    sbahn = result["groups"]["sbahn"]
    assert sbahn["matched"]["matched"] == 2
    assert sbahn["late6_agreement"] == 0.0
    assert sbahn["cancelled_agreement"] == 1.0
    assert result["groups"]["long_distance"]["late6_agreement"] == 1.0
    assert result["eva_missing_in_archive"] == []


def test_easter_and_statutory_holidays_by_land():
    assert easter(2024) == date(2024, 3, 31)
    assert easter(2025) == date(2025, 4, 20)
    assert easter(2026) == date(2026, 4, 5)
    holidays = rule_holidays(date(2024, 1, 1), date(2025, 12, 31))

    def public(land: str, day: date) -> bool:
        return bool(holidays.public[LAND_INDEX[land], (day - holidays.origin).days])

    assert all(public(land, date(2024, 10, 3)) for land in LAND_INDEX)
    assert public("BY", date(2024, 5, 30))
    assert not public("BE", date(2024, 5, 30))
    assert public("SN", date(2024, 11, 20))
    assert not public("BY", date(2024, 11, 20))
    assert public("MV", date(2024, 3, 8))
    assert public("BE", date(2025, 5, 8))
    assert not public("BE", date(2024, 5, 8))
    assert public("TH", date(2024, 9, 20))
    assert public("SL", date(2024, 8, 15))
    assert public("BY", date(2024, 8, 15))
    assert not public("BE", date(2024, 8, 15))
    assert not holidays.school.any()


def test_statutory_holidays_agree_with_the_openholidays_cut():
    first, last = date(2025, 10, 1), date(2026, 10, 31)
    answered = parse_holidays(
        (FIXTURES / "openholidays-public.json").read_bytes(),
        (FIXTURES / "openholidays-school.json").read_bytes(),
        first,
        last,
    )
    rules = rule_holidays(first, last)
    marked = np.argwhere(answered.public)
    assert len(marked)
    assert rules.public[marked[:, 0], marked[:, 1]].all()


def test_calendar_year_keeps_each_half_month_of_each_year_apart():
    hour = np.array([0, 0, 0, 0])
    kind = weekday_type(np.array([2, 2, 2, 2]), np.zeros(4, dtype=bool))
    month = np.array([1, 1, 1, 12])
    period = season_period(month, np.array([1, 1, 1, 31]), "half-month")
    codes = stratum(hour, kind, period)
    with_year = calendar_year(
        codes, np.array([2024, 2025, 2024, 2025]), np.array([1, 1, 12, 12]), "half-month"
    )
    assert with_year.tolist() == [
        codes[0],
        codes[1] + SEASON_STRATA,
        codes[2] + SEASON_STRATA,
        codes[3] + SEASON_STRATA,
    ]
    assert with_year.max() < STRATA
    _, _, unpacked_period = unpack_stratum(with_year.astype(np.int64) % SEASON_STRATA)
    assert unpacked_period.tolist() == period.tolist()
    with pytest.raises(ValueError, match="years outside"):
        calendar_year(codes[:1], np.array([2030]), np.array([5]), "half-month")


def test_holm_family_takes_the_stored_rows_of_variables_not_run():
    frame = pl.DataFrame(
        {
            "primary": [True, True],
            "shown": [True, True],
            "kish_days": [25.0, 25.0],
            "effective_episodes": [3.0, 3.0],
            "diff_late6_adjusted_nw_p": [0.001, 0.04],
            "diff_late6_adjusted_nw_low": [0.1, 0.1],
            "diff_late6_adjusted_block_low": [0.1, 0.1],
            "paired_diff_late6_adjusted_nw_low": [0.1, 0.1],
            "paired_diff_late6_adjusted_block_low": [0.1, 0.1],
        }
    )
    alone = decide(frame)["holm_p"].to_list()
    family = decide(frame, [0.5] * 31)["holm_p"].to_list()
    assert alone == pytest.approx([0.002, 0.04])
    assert family == pytest.approx([0.033, 1.0])


def _zip(rows: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("produkt_tu_stunde_20231201_20251231_05426.txt", rows)
    return buffer.getvalue()


def test_historical_file_is_cut_to_the_window_and_named_by_site(tmp_path):
    header = "STATIONS_ID;MESS_DATUM;QN_9;TT_TU;RF_TU;eor\n"
    lines = [
        "5426;2023113023;3;  -1.5;  90.0;eor",
        "5426;2024010100;3;  -2.0;  90.0;eor",
        "5426;2024010101;3;-999;  90.0;eor",
        "5426;2024010300;3;   4.0;  90.0;eor",
    ]
    path = tmp_path / "stundenwerte_TU_05426_20231201_20251231_hist.zip"
    path.write_bytes(_zip(header + "\n".join(lines) + "\n"))
    grid = read_grid(TEMPERATURE, [path], date(2024, 1, 1), date(2024, 1, 2))
    assert grid.sites.tolist() == [5426]
    assert grid.values.shape == (1, 48)
    assert grid.values[0, 0] == pytest.approx(-2.0)
    assert np.isnan(grid.values[0, 1])
    assert (
        historical_site(
            "https://example.invalid/hourly/air_temperature/historical/"
            "stundenwerte_TU_05426_20231201_20251231_hist.zip"
        )
        == 5426
    )
    assert historical_site("https://example.invalid/stundenwerte_TU_05426_akt.zip") is None


def test_analysis_days_leave_out_named_days_incomplete_ones_and_days_without_finals():
    frame = pl.LazyFrame(
        {
            "service_date": [date(2024, 1, d) for d in (1, 2, 3, 4, 5, 6)],
            "variable": [0] * 6,
            "planned": [100, 100, 10, 100, 100, 100],
            "cancelled": [0, 0, 0, 0, 70, 10],
            "observed": [95, 95, 10, 95, 29, 60],
        }
    )
    days, left_out = analysis_days(
        frame, without_timetable_change=False, without=(date(2024, 1, 2),)
    )
    assert days == [date(2024, 1, 1), date(2024, 1, 4), date(2024, 1, 5)]
    assert left_out == [date(2024, 1, 2), date(2024, 1, 3), date(2024, 1, 6)]


def _robust_frame(episodes: float, gap14: float, seasons: float, *, same: bool) -> pl.DataFrame:
    return pl.DataFrame(
        {
            "primary": [True],
            "shown": [True],
            "kish_days": [30.0],
            "effective_episodes": [episodes],
            "effective_episodes_gap14": [gap14],
            "effective_seasons": [seasons],
            "seasons_same_sign": [same],
            "diff_late6_adjusted_nw_p": [0.0001],
            "diff_late6_adjusted_nw_low": [0.1],
            "diff_late6_adjusted_block_low": [0.1],
            "paired_diff_late6_adjusted_nw_low": [0.1],
            "paired_diff_late6_adjusted_block_low": [0.1],
        }
    )


def test_robustness_rule_holds_back_rows_with_2_to_2_5_episodes_only():
    assert decide(_robust_frame(2.11, 2.11, 2.6, same=True))["allowed"].to_list() == [True]
    regional_snow = decide(_robust_frame(2.31, 1.35, 1.35, same=True))
    assert regional_snow["gates_failed"].to_list() == ["robustness"]
    split = decide(_robust_frame(2.2, 2.2, 2.2, same=False))
    assert split["gates_failed"].to_list() == ["robustness"]
    assert decide(_robust_frame(2.6, 1.0, 1.0, same=False))["allowed"].to_list() == [True]
    thin = decide(_robust_frame(1.9, 1.0, 1.0, same=True))
    assert thin["gates_failed"].to_list() == ["effective_episodes"]


def test_seasons_are_winters_for_snow_and_frost_and_years_otherwise():
    assert season_of(date(2025, 1, 5), "snow", 2) == "2024/25"
    assert season_of(date(2024, 11, 20), "snow", 2) == "2024/25"
    assert season_of(date(2024, 1, 10), "temperature", 0) == "2023/24"
    assert season_of(date(2024, 7, 10), "temperature", 9) == "2024"


def test_curves_refuse_several_cell_folders_without_calendar_years(tmp_path):
    with pytest.raises(SystemExit, match="calendar-years"):
        main(["curves", "--out", str(tmp_path), "--cells", "cells", "cells-second-year"])

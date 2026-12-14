import io
import zipfile
from datetime import UTC, date, datetime, timedelta, timezone
from itertools import pairwise
from pathlib import Path

import polars as pl
import pytest

from gerlines_weather.compare import (
    Station,
    against_bright_sky,
    bright_sky_url,
    open_meteo_url,
    parse_bright_sky,
    parse_open_meteo,
    stamps,
)
from gerlines_weather.history import columns_of, hour_frame
from gerlines_weather.obs import (
    GUST_OBS,
    PRECIPITATION_OBS,
    SNOW_OBS,
    TEMPERATURE_OBS,
    ProductFileError,
    hour_containing,
    read_missing_report,
    read_product_file,
)
from gerlines_weather.read import local_day_stamps, local_hour_stamps

FIXTURES = Path(__file__).parent / "fixtures"
SPAN = "20250511_20261111"


def utc(*parts: int) -> datetime:
    return datetime(*parts, tzinfo=UTC)


def station_zip(fixture: str, member: str, extras: dict[str, str] | None = None) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, source in (extras or {}).items():
            archive.writestr(name, (FIXTURES / source).read_bytes())
        archive.writestr(member, (FIXTURES / fixture).read_bytes())
    return buffer.getvalue()


def weinbiet_temperature() -> bytes:
    return station_zip(
        "dwd-produkt-tu-05426.txt",
        f"produkt_tu_stunde_{SPAN}_05426.txt",
        {
            f"Metadaten_Fehlwerte_05426_{SPAN}.txt": "dwd-fehlwerte-tu-05426.txt",
            f"Metadaten_Fehldaten_05426_{SPAN}.txt": "dwd-fehldaten-tu-05426.txt",
        },
    )


def test_a_station_file_keeps_values_quality_and_utc_hours_and_drops_the_missing_marker():
    pf = read_product_file(weinbiet_temperature(), TEMPERATURE_OBS, 5426)
    rows = {row["at"]: row for row in pf.rows.iter_rows(named=True)}
    assert pf.member == f"produkt_tu_stunde_{SPAN}_05426.txt"
    assert (pf.span_first, pf.span_last) == (date(2025, 5, 11), date(2026, 11, 11))
    assert pf.window == 550 * 24
    assert rows[utc(2025, 7, 15, 18)]["value"] == pytest.approx(19.3)
    assert rows[utc(2025, 7, 15, 18)]["qn"] == 3
    assert rows[utc(2025, 7, 15, 20)]["value"] is None
    assert rows[utc(2025, 7, 15, 20)]["qn"] == 3
    assert pf.missing == 4
    assert pf.duplicates == 0
    assert pf.rows["value"].drop_nulls().min() > -999


def test_a_station_file_of_another_site_or_product_is_refused():
    raw = weinbiet_temperature()
    with pytest.raises(ProductFileError, match="not a product file of site 01072"):
        read_product_file(raw, TEMPERATURE_OBS, 1072)
    with pytest.raises(ProductFileError, match="lacks"):
        read_product_file(raw, GUST_OBS, 5426)


def test_daily_snow_depth_is_read_by_date():
    raw = station_zip("dwd-produkt-nieder-tag-05426.txt", f"produkt_nieder_tag_{SPAN}_05426.txt")
    pf = read_product_file(raw, SNOW_OBS, 5426)
    assert pf.rows.filter(pl.col("at") == date(2026, 1, 4))["value"].to_list() == [5.0]
    assert pf.rows.height == 8
    assert pf.window == 550


def test_dwd_missing_lists_are_read_with_totals_and_stretches():
    report = read_missing_report(weinbiet_temperature())
    assert report is not None
    assert report.totals == {"TT_TU": 43, "RF_TU": 44}
    first = report.spans[0]
    assert (first.parameter, first.first, first.last, first.count) == (
        "TT_TU",
        utc(2025, 7, 15, 19),
        utc(2025, 7, 15, 22),
        4,
    )
    plain = station_zip("dwd-produkt-rr-05426.txt", f"produkt_rr_stunde_{SPAN}_05426.txt")
    assert read_missing_report(plain) is None


def test_the_hour_an_instant_falls_in_is_stamped_at_its_end():
    berlin = timezone(timedelta(hours=1))
    assert hour_containing(datetime(2025, 11, 20, 13, 23, tzinfo=berlin)) == utc(2025, 11, 20, 13)
    assert hour_containing(utc(2025, 11, 20, 12)) == utc(2025, 11, 20, 13)
    with pytest.raises(ValueError, match="time zone"):
        hour_containing(datetime(2025, 11, 20, 12))


def test_local_hours_map_to_none_one_or_two_dwd_stamps():
    assert local_hour_stamps(date(2025, 10, 26), 2) == [utc(2025, 10, 26, 1), utc(2025, 10, 26, 2)]
    assert local_hour_stamps(date(2026, 3, 29), 2) == []
    assert local_hour_stamps(date(2026, 3, 29), 3) == [utc(2026, 3, 29, 2)]
    assert local_hour_stamps(date(2025, 11, 20), 14) == [utc(2025, 11, 20, 14)]
    assert local_hour_stamps(date(2025, 7, 15), 14) == [utc(2025, 7, 15, 13)]
    for day, hours in ((date(2025, 10, 26), 25), (date(2026, 3, 29), 23), (date(2025, 11, 20), 24)):
        day_stamps = [stamp for _, stamp in local_day_stamps(day)]
        assert len(day_stamps) == hours
        assert all(b - a == timedelta(hours=1) for a, b in pairwise(day_stamps))


def test_hourly_files_of_a_site_become_one_row_per_hour_with_a_file_per_product():
    temperature = read_product_file(weinbiet_temperature(), TEMPERATURE_OBS, 5426)
    rain = read_product_file(
        station_zip("dwd-produkt-rr-05426.txt", f"produkt_rr_stunde_{SPAN}_05426.txt"),
        PRECIPITATION_OBS,
        5426,
    )
    frame = hour_frame(5426, {"temperature": (temperature, 11), "precipitation": (rain, 12)})
    assert frame.height == temperature.rows.height
    row = frame.filter(pl.col("obs_hour") == "2025-07-15 20:00:00+00").row(0, named=True)
    assert row == {
        "site_id": 5426,
        "obs_hour": "2025-07-15 20:00:00+00",
        "temperature_c": None,
        "temperature_qn": 3,
        "temperature_file_id": 11,
        "precipitation_mm": 0.0,
        "precipitation_qn": 3,
        "precipitation_file_id": 12,
        "gust_m_s": None,
        "gust_qn": None,
        "gust_file_id": None,
    }
    assert columns_of(SNOW_OBS) == ("snow_depth_cm", "snow_depth_qn", "snow_depth_file_id")


def test_open_meteo_answers_become_values_in_our_units():
    stations = [
        Station("a", "first", 13.40782, 52.54833, 40.0, 1),
        Station("b", "second", 9.98088, 53.53251, 10.0, 1),
    ]
    values = parse_open_meteo((FIXTURES / "openmeteo-archive-cut.json").read_bytes(), stations)
    assert values[("a", utc(2025, 11, 18, 6), "temperature_c")] == 1.7
    assert values[("a", utc(2025, 11, 18, 6), "snow_depth_cm")] == 1.0
    assert values[("a", utc(2025, 11, 18, 6), "gust_m_s")] == 8.7
    with pytest.raises(ValueError, match="answered 2 locations for 1"):
        parse_open_meteo((FIXTURES / "openmeteo-archive-cut.json").read_bytes(), stations[:1])
    url = open_meteo_url(stations, date(2025, 11, 17), date(2025, 11, 21))
    assert "latitude=52.54833,53.53251" in url
    assert "wind_speed_unit=ms" in url
    assert "timezone=GMT" in url


def test_bright_sky_answers_name_the_dwd_site_of_every_value():
    values = parse_bright_sky((FIXTURES / "brightsky-weather-cut.json").read_bytes(), "n")
    temperature = values[("n", utc(2025, 11, 20, 12), "temperature_c")]
    assert (temperature["value"], temperature["site_id"], temperature["fallback"]) == (
        1.9,
        5426,
        False,
    )
    assert values[("n", utc(2025, 11, 20, 12), "gust_m_s")]["value"] == 8.0
    fallback = parse_bright_sky(
        (FIXTURES / "brightsky-weather-fallback-cut.json").read_bytes(), "b"
    )
    moved = fallback[("b", utc(2025, 11, 5, 0), "temperature_c")]
    assert (moved["site_id"], moved["fallback"]) == (403, True)
    assert fallback[("b", utc(2025, 11, 5, 0), "precipitation_mm")]["site_id"] == 19897
    assert "lat=49.34994&lon=8.14038" in bright_sky_url(
        Station("n", "Neustadt", 8.14038, 49.349935, 141.0, 1),
        date(2025, 11, 5),
        date(2025, 11, 21),
    )


def test_bright_sky_on_the_same_site_must_agree_to_the_tenth():
    stations = {"n": Station("n", "Neustadt", 8.14, 49.35, 141.0, 1)}
    at = utc(2025, 11, 20, 12)
    ours = {
        ("n", at, "temperature_c"): {
            "value": 1.9,
            "status": "value",
            "site_id": 5426,
            "site_name": "Weinbiet",
            "site_role": "nearest",
        },
        ("n", at, "precipitation_mm"): {
            "value": 0.4,
            "status": "value",
            "site_id": 5426,
            "site_name": "Weinbiet",
            "site_role": "nearest",
        },
    }
    theirs = parse_bright_sky((FIXTURES / "brightsky-weather-cut.json").read_bytes(), "n")
    result = against_bright_sky(ours, theirs, stations)
    assert result["same_site"]["temperature_c"]["equal"] == 1
    assert result["same_site"]["precipitation_mm"]["equal"] == 0
    assert result["same_site_unequal"][0]["parameter"] == "precipitation_mm"
    assert len(stamps()) == 6 * 24

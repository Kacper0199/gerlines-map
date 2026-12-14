import io
import zipfile
from datetime import UTC, date, datetime
from pathlib import Path

import numpy as np
import polars as pl
import pytest

from gerlines_weather.dwd import (
    build_grid,
    listed_sites,
    parse_site_list,
    read_product,
    reported_share,
)
from gerlines_weather.sources import GUST, PRECIPITATION, SNOW, TEMPERATURE
from gerlines_weather.stations import (
    LAND_INDEX,
    busiest,
    haversine_km,
    nearest_sites,
    ranked_sites,
    read_stada,
)
from gerlines_weather.strata import (
    STRATA,
    parse_holidays,
    season_period,
    stratum,
    unpack_stratum,
    weekday_type,
)

FIXTURES = Path(__file__).parent / "fixtures"


def _zip(member: str, fixture: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("Metadaten_Geographie_00433.txt", b"metadata")
        archive.writestr(member, (FIXTURES / fixture).read_bytes())
    return buffer.getvalue()


def test_site_list_rows_keep_names_with_spaces_and_the_land():
    sites = {
        site.site: site
        for site in parse_site_list((FIXTURES / "dwd-tu-site-list.txt").read_bytes())
    }
    assert set(sites) == {3, 44, 433}
    assert sites[433].name == "Berlin-Tempelhof"
    assert sites[433].land == "Berlin"
    assert sites[44].name == "Großenkneten"
    assert sites[3].last == date(2011, 3, 31)
    assert sites[433].lat == pytest.approx(52.4675, abs=0.01)


def test_folder_listing_gives_the_sites_that_have_a_file():
    assert listed_sites((FIXTURES / "dwd-fx-index.html").read_bytes(), GUST) == {433}
    assert listed_sites((FIXTURES / "dwd-fx-index.html").read_bytes(), TEMPERATURE) == set()


def test_hourly_product_is_read_in_utc_with_missing_values_null():
    raw = _zip("produkt_fx_stunde_20250511_20261111_00433.txt", "dwd-fx-stunde.txt")
    frame = read_product(raw, GUST.column, hourly=True)
    storm = frame.filter(pl.col("site") == 433).sort("at")
    assert storm["at"][0] == datetime(2025, 6, 23, 14, tzinfo=UTC)
    assert storm.filter(pl.col("at") == datetime(2025, 6, 23, 16, tzinfo=UTC))["value"][
        0
    ] == pytest.approx(27.7)
    assert frame["value"].null_count() == 1


def test_daily_snow_depth_is_read_by_date():
    raw = _zip("produkt_nieder_tag_20250511_20261111_00433.txt", "dwd-nieder-tag.txt")
    frame = read_product(raw, SNOW.column, hourly=False)
    berlin = frame.filter(pl.col("site") == 433).sort("at")
    assert berlin["at"].to_list() == [date(2026, 1, 2), date(2026, 1, 3), date(2026, 1, 4)]
    assert berlin["value"].to_list() == [0.0, 1.0, 6.0]
    assert frame["value"].null_count() == 1


def test_a_zip_without_one_product_file_is_refused():
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("readme.txt", b"no product")
    with pytest.raises(ValueError, match="produkt_"):
        read_product(buffer.getvalue(), GUST.column, hourly=True)


def test_grid_lookup_is_nan_outside_the_window_and_for_unknown_sites():
    raw = _zip("produkt_fx_stunde_20250511_20261111_00433.txt", "dwd-fx-stunde.txt")
    grid = build_grid(
        GUST, [read_product(raw, GUST.column, hourly=True)], date(2025, 6, 23), date(2025, 6, 23)
    )
    values = grid.lookup(np.array([433, 433, 999, 433]), np.array([16, 30, 16, -1]))
    assert values[0] == pytest.approx(27.7)
    assert np.isnan(values[1:]).all()


@pytest.mark.parametrize(
    ("variable", "values", "bins"),
    [
        (TEMPERATURE, [-10.1, -10.0, 9.9, 10.0, 30.0, np.nan], [0, 1, 4, 5, 9, -1]),
        (GUST, [9.9, 13.8, 13.9, 18.1, 25.0, 29.2], [0, 1, 2, 3, 4, 5]),
        (PRECIPITATION, [0.0, 0.1, 0.9, 1.0, 14.9, 15.0], [0, 1, 1, 2, 3, 4]),
        (SNOW, [0.0, 1.0, 4.0, 5.0, 29.0, 30.0], [0, 1, 1, 2, 3, 4]),
    ],
)
def test_bins_follow_the_stated_edges(variable, values, bins):
    assert variable.bin_of(np.array(values, dtype=np.float32)).tolist() == bins


def test_stada_rows_carry_land_and_position_for_every_eva_number():
    stations = read_stada(FIXTURES / "stada-cut.json")
    aachen = stations.filter(pl.col("eva") == 8000001)
    assert aachen["land"].to_list() == ["NW"]
    assert aachen["lat"][0] == pytest.approx(50.7678)
    assert stations.height == 3
    assert stations.filter(pl.col("eva") == 8000001)["station"].to_list() == [1]
    assert stations.filter(pl.col("eva").is_in([8011003, 8089188]))["name"].unique().to_list() == [
        "Ahrensfelde"
    ]


def test_busiest_ranks_stations_by_the_sum_over_their_eva_numbers():
    stations = pl.DataFrame(
        {
            "eva": [1, 2, 3, 4, 5],
            "station": [10, 10, 20, 30, 40],
            "name": list("aabcd"),
            "land": ["BE", "BE", "BE", "BE", "BY"],
            "lat": [0.0] * 5,
            "lon": [0.0] * 5,
        },
        schema_overrides={"eva": pl.Int32, "station": pl.Int32},
    )
    counts = pl.DataFrame(
        {"eva": [1, 2, 3, 4, 5], "arrivals": [10, 15, 20, 5, 1]},
        schema_overrides={"eva": pl.Int32},
    )
    chosen = busiest(counts, stations, per_land=1)
    assert sorted(chosen["eva"].to_list()) == [1, 2, 5]
    assert chosen.filter(pl.col("eva") == 1)["station_arrivals"].to_list() == [25]


def test_nearest_site_needs_coverage_and_respects_the_limit():
    sites = parse_site_list((FIXTURES / "dwd-tu-site-list.txt").read_bytes())
    stations = pl.DataFrame(
        {"eva": [1, 2], "lat": [52.47, 50.77], "lon": [13.40, 6.09]},
        schema_overrides={"eva": pl.Int32},
    )
    mapped = nearest_sites(stations, sites, TEMPERATURE, date(2025, 10, 1), date(2026, 11, 1))
    rows = dict(zip(mapped["eva"].to_list(), mapped["site"].to_list(), strict=True))
    assert rows[1] == 433
    assert rows[2] is None


def test_haversine_matches_a_known_distance():
    berlin_hamburg = haversine_km(
        np.array([52.5251]), np.array([13.3694]), np.array([53.5530]), np.array([10.0069])
    )
    assert berlin_hamburg[0, 0] == pytest.approx(255.0, abs=3.0)


def test_holidays_by_land_from_the_openholidays_answers():
    holidays = parse_holidays(
        (FIXTURES / "openholidays-public.json").read_bytes(),
        (FIXTURES / "openholidays-school.json").read_bytes(),
        date(2025, 10, 1),
        date(2026, 10, 31),
    )
    origin = holidays.origin

    def flag(table: np.ndarray, land: str, day: date) -> bool:
        return bool(table[LAND_INDEX[land], (day - origin).days])

    assert all(flag(holidays.public, land, date(2025, 10, 3)) for land in LAND_INDEX)
    assert flag(holidays.public, "SN", date(2025, 11, 19))
    assert not flag(holidays.public, "BY", date(2025, 11, 19))
    assert flag(holidays.public, "BY", date(2026, 1, 6))
    assert not flag(holidays.public, "BY", date(2026, 8, 8))
    assert flag(holidays.school, "BY", date(2025, 12, 24))
    assert not holidays.school[LAND_INDEX["MV"]].any()


def test_strata_pack_and_unpack():
    hour = np.array([0, 23, 7])
    kind = weekday_type(np.array([2, 5, 6]), np.array([False, False, False]))
    period = season_period(np.array([1, 12, 6]), np.array([1, 31, 15]), "half-month")
    assert period.tolist() == [0, 23, 10]
    codes = stratum(hour, kind, period)
    assert codes.max() < STRATA
    unpacked = unpack_stratum(codes)
    assert [part.tolist() for part in unpacked] == [[0, 23, 7], [0, 1, 2], [0, 23, 10]]
    assert season_period(np.array([12]), np.array([31])).tolist() == [11]
    with pytest.raises(ValueError, match="season period"):
        season_period(np.array([1]), np.array([1]), "week")
    holiday = weekday_type(np.array([2]), np.array([True]))
    assert holiday.tolist() == [2]


def test_ranked_sites_lists_covering_sites_nearest_first_within_the_limit():
    sites = parse_site_list((FIXTURES / "dwd-tu-site-list.txt").read_bytes())
    stations = pl.DataFrame(
        {"eva": [1], "lat": [52.47], "lon": [13.40]}, schema_overrides={"eva": pl.Int32}
    )
    ranked = ranked_sites(stations, sites, TEMPERATURE, date(2025, 10, 1), date(2026, 11, 1))
    assert [site for site, _ in ranked[1]] == [433]
    assert ranked[1][0][1] < 5


def test_reported_share_counts_winter_days_with_a_value():
    frame = pl.DataFrame(
        {
            "site": [1, 1, 1, 1],
            "at": [date(2025, 12, 1), date(2025, 12, 2), date(2025, 12, 3), date(2026, 6, 1)],
            "value": [0.0, None, 2.0, 0.0],
        },
        schema_overrides={"value": pl.Float32},
    )
    share = reported_share(frame, date(2025, 12, 1), date(2025, 12, 4), (12, 1, 2))
    assert share == pytest.approx(0.5)

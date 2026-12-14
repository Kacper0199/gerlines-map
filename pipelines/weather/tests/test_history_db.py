import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import psycopg
import pytest

from gerlines_weather.cli import main
from gerlines_weather.history import LoadError, load_observations
from gerlines_weather.obs import PRODUCER
from gerlines_weather.obs_checks import check_observations
from gerlines_weather.read import Place, local_day_stamps, raw_line, read_hour, read_local_hour

NEUSTADT = "4e23329d-d5b2-591f-85f3-dfaa0f349dab"
EIBSEE = "140a44df-b824-58f5-8bd1-663798dd473e"
SUMMIT = "0a5f0c39-7d1e-5b52-9b0c-3f6a8e2d1c40"
FAR = "0b6f1d4a-8e2f-5c63-ac1d-4a7b9f3e2d51"
COAST = "0c7a2e5b-9f3a-5d74-bd2e-5b8c0a4f3e62"
TOWN = "0d8b3f6c-0a4b-5e85-8e3f-6c9d1b5a4f73"
SITES = [
    (1072, "Dürkheim, Bad", "Rheinland-Pfalz", "DE-RP", 8.1929, 49.4719, 107),
    (1550, "Garmisch-Partenkirchen", "Bayern", "DE-BY", 11.0621, 47.483, 719),
    (5426, "Weinbiet", "Rheinland-Pfalz", "DE-RP", 8.1212, 49.3758, 553),
    (5792, "Zugspitze", "Bayern", "DE-BY", 10.9848, 47.421, 2956),
    (6307, "Garmisch-Partenkirchen-Griesen", "Bayern", "DE-BY", 10.9403, 47.4772, 825),
    (14006, "Mußbach (Neustadt)", "Rheinland-Pfalz", "DE-RP", 8.1854, 49.3683, 145),
    (917, "Darmstadt", "Hessen", "DE-HE", 8.6779, 49.8809, 162),
    (1757, "Greifswald", "Mecklenburg-Vorpommern", "DE-MV", 13.4056, 54.0967, 2),
]
PRODUCTS = {
    1072: ("precipitation", "temperature"),
    1550: ("gust", "precipitation", "temperature"),
    5426: ("gust", "precipitation", "temperature"),
    5792: ("gust", "temperature"),
    6307: ("precipitation",),
    14006: ("gust", "precipitation"),
    917: ("precipitation", "temperature"),
    1757: ("gust", "precipitation", "temperature"),
}
LIMITS = {"temperature": 30000, "precipitation": 20000, "gust": 40000}
PLACE_SITES = [
    (NEUSTADT, "temperature", 5426, 3196.25, 411.55, 1072, 14089.92, -34.45),
    (NEUSTADT, "precipitation", 5426, 3196.25, 411.55, None, None, None),
    (NEUSTADT, "gust", 5426, 3196.25, 411.55, 14006, 3855.85, 3.55),
    (EIBSEE, "temperature", 5792, 3947.69, 1950.50, 1550, 5852.89, -286.50),
    (EIBSEE, "precipitation", 6307, 4810.09, -180.50, None, None, None),
    (EIBSEE, "gust", 5792, 3947.69, 1950.50, 1550, 5852.89, -286.50),
    (SUMMIT, "temperature", 5426, 120.0, 20.0, None, None, None),
    (SUMMIT, "precipitation", 5426, 120.0, 20.0, None, None, None),
    (SUMMIT, "gust", 5426, 120.0, 20.0, None, None, None),
    (FAR, "temperature", None, 31500.0, None, None, None, None),
    (COAST, "gust", 1757, 2350.0, -1.0, None, None, None),
    (TOWN, "precipitation", 917, 3593.0, 38.0, None, None, None),
]


def utc(*parts: int) -> datetime:
    return datetime(*parts, tzinfo=UTC)


def seed(url: str) -> int:
    with psycopg.connect(url) as conn:
        conn.execute(
            """INSERT INTO source (source_id, name, licence, attribution) VALUES
                 ('test-weather', 'Test timetable', 'CC-BY-4.0', 'Test'),
                 ('dwd-cdc-stations', 'DWD site lists', 'CC-BY-4.0', 'Deutscher Wetterdienst')"""
        )
        run = conn.execute(
            """INSERT INTO ingest_run (source_id, job, app_version)
               VALUES ('test-weather', 'poll', '0.0.0-test') RETURNING ingest_run_id"""
        ).fetchone()[0]
        raw = conn.execute(
            """INSERT INTO raw_object (source_id, ingest_run_id, object_key, sha256, bytes,
                                       content_type, fetched_at, http_status)
               VALUES ('test-weather', %s, 'inputs/delfi.zip', repeat('a', 64), 1,
                       'application/zip', '2026-10-19', 200) RETURNING raw_object_id""",
            (run,),
        ).fetchone()[0]
        version = conn.execute(
            """INSERT INTO feed_version (source_id, raw_object_id, published_on, sha256,
                                         category_codes, ingest_run_id)
               VALUES ('test-weather', %s, '2026-10-19', repeat('c', 64), '{rfast}', %s)
               RETURNING feed_version_id""",
            (raw, run),
        ).fetchone()[0]
        for place, name in (
            (NEUSTADT, "Neustadt, Hauptbahnhof"),
            (EIBSEE, "Eibsee"),
            (SUMMIT, "Weinbiet summit test place"),
            (FAR, "Place beyond every limit"),
            (COAST, "Greifswald"),
            (TOWN, "Darmstadt Hauptbahnhof"),
        ):
            conn.execute(
                """INSERT INTO stop_place (stop_place_id, name, name_source_id)
                   VALUES (%s, %s, 'test-weather')""",
                (place, name),
            )
        for site_id, name, state, land, lon, lat, height in SITES:
            conn.execute(
                """INSERT INTO weather_site (site_id, name, state_name, land_code, geom, height_m,
                                             source_id)
                   VALUES (%s, %s, %s, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326), %s,
                           'dwd-cdc-stations')""",
                (site_id, name, state, land, lon, lat, height),
            )
            for group in PRODUCTS[site_id]:
                conn.execute(
                    """INSERT INTO weather_site_product (site_id, parameter_group, resolution,
                         first_date, last_date, released, active, release_date, source_url,
                         source_sha256)
                       VALUES (%s, %s, 'hourly', '2000-01-01', '2026-11-11', true, true,
                               '2026-11-12', 'https://opendata.dwd.de/', repeat('b', 64))""",
                    (site_id, group),
                )
        for place, group, site, distance, height, band, band_distance, band_height in PLACE_SITES:
            conn.execute(
                """INSERT INTO stop_place_weather_site (feed_version_id, stop_place_id,
                     parameter_group, resolution, site_id, distance_m, nearest_site_id, limit_m,
                     height_diff_m, band_site_id, band_distance_m, band_height_diff_m)
                   VALUES (%s, %s, %s, 'hourly', %s, %s, %s, %s, %s, %s, %s, %s)""",
                (
                    version,
                    place,
                    group,
                    site,
                    distance,
                    site if site is not None else 5426,
                    LIMITS[group],
                    height,
                    band,
                    band_distance,
                    band_height,
                ),
            )
    return version


@pytest.fixture
def loaded(database_url: str, tmp_path: Path, pin) -> tuple[str, int, Path]:
    version = seed(database_url)
    folder = tmp_path / "downloads"
    pin(folder)
    with psycopg.connect(database_url) as conn:
        load_observations(conn, folder, version)
    return database_url, version, folder


def by_parameter(readings):
    return {r.parameter: r for r in readings}


def digest(conn: psycopg.Connection) -> list:
    return conn.execute(
        """SELECT (SELECT md5(string_agg(t::text, '|' ORDER BY site_id, obs_hour))
                     FROM weather_obs_hour t),
                  (SELECT md5(string_agg(t::text, '|' ORDER BY site_id, obs_date))
                     FROM weather_obs_day t),
                  (SELECT md5(string_agg(t::text, '|' ORDER BY file_id)) FROM weather_obs_file t)"""
    ).fetchone()


def test_load_keeps_missing_values_as_null_with_their_quality_and_file(loaded):
    url, _, _ = loaded
    with psycopg.connect(url) as conn:
        row = conn.execute(
            """SELECT temperature_c, temperature_qn, temperature_file_id IS NOT NULL,
                      precipitation_mm, gust_m_s, gust_file_id, producer
                 FROM weather_obs_hour WHERE site_id = 5426 AND obs_hour = %s""",
            (utc(2025, 7, 15, 20),),
        ).fetchone()
        counts = conn.execute(
            """SELECT (SELECT count(*) FROM weather_obs_hour WHERE site_id = 1072),
                      (SELECT count(*) FROM weather_obs_hour WHERE site_id = 5426),
                      (SELECT count(*) FROM weather_obs_day),
                      (SELECT count(*) FROM weather_obs_file),
                      (SELECT min(temperature_c) FROM weather_obs_hour)"""
        ).fetchone()
    assert row == (None, 3, True, 0.0, None, None, PRODUCER)
    assert counts[:4] == (17, 23, 10, 7)
    assert counts[4] > -999


def test_read_takes_the_band_site_with_its_distance_and_height(loaded):
    url, version, folder = loaded
    with psycopg.connect(url) as conn:
        readings = by_parameter(read_hour(conn, Place(version, NEUSTADT), utc(2025, 11, 20, 12)))
        temperature = readings["temperature_c"]
        assert (temperature.status, temperature.value, temperature.site_id) == ("value", 5.9, 1072)
        assert (temperature.site_name, temperature.site_role) == ("Dürkheim, Bad", "band")
        assert temperature.distance_m == pytest.approx(14089.92)
        assert temperature.height_diff_m == pytest.approx(-34.45)
        assert temperature.source_id == "dwd-cdc-observations"
        url_, sha, _ = conn.execute(
            "SELECT url, sha256, member FROM weather_obs_file WHERE file_id = %s",
            (temperature.file_id,),
        ).fetchone()
        line = raw_line(folder, url_, sha, temperature.observed_at, hourly=True)
        assert line.split(";")[1:4] == ["2025112012", "    3", "   5.9"]
        rain = readings["precipitation_mm"]
        assert (rain.site_id, rain.site_role, rain.value) == (5426, "nearest_out_of_band", 0.0)
        gust = readings["gust_m_s"]
        assert (gust.site_id, gust.site_role, gust.status) == (14006, "band", "no_file")


def test_a_gap_at_the_band_site_is_never_filled_from_the_nearest_site(loaded):
    url, version, _ = loaded
    with psycopg.connect(url) as conn:
        weinbiet = conn.execute(
            "SELECT temperature_c FROM weather_obs_hour WHERE site_id = 5426 AND obs_hour = %s",
            (utc(2025, 7, 15, 18),),
        ).fetchone()[0]
        reading = by_parameter(read_hour(conn, Place(version, NEUSTADT), utc(2025, 7, 15, 18)))
    assert weinbiet == pytest.approx(19.3)
    temperature = reading["temperature_c"]
    assert (temperature.status, temperature.value, temperature.site_id) == ("no_hour", None, 1072)


def test_eibsee_reads_garmisch_partenkirchen_not_the_zugspitze(loaded):
    url, version, _ = loaded
    with psycopg.connect(url) as conn:
        readings = by_parameter(read_hour(conn, Place(version, EIBSEE), utc(2025, 11, 20, 12)))
    temperature = readings["temperature_c"]
    assert (temperature.site_id, temperature.site_name) == (1550, "Garmisch-Partenkirchen")
    assert temperature.site_role == "band"
    assert temperature.height_diff_m == pytest.approx(-286.5)
    assert temperature.status == "no_file"
    assert temperature.value is None
    assert readings["gust_m_s"].site_id == 1550
    assert readings["precipitation_mm"].site_id == 6307


def test_a_value_dwd_marks_missing_stays_missing(loaded):
    url, version, _ = loaded
    with psycopg.connect(url) as conn:
        reading = by_parameter(read_hour(conn, Place(version, SUMMIT), utc(2025, 7, 15, 20)))
        far = by_parameter(read_hour(conn, Place(version, FAR), utc(2025, 7, 15, 20)))
    temperature = reading["temperature_c"]
    assert (temperature.status, temperature.value, temperature.quality) == ("missing", None, 3)
    assert temperature.file_id is not None
    assert (temperature.site_id, temperature.site_role) == (5426, "nearest")
    assert far["temperature_c"].status == "no_site"
    assert (far["temperature_c"].site_id, far["temperature_c"].site_role) == (5426, "beyond_limit")
    assert far["temperature_c"].distance_m == pytest.approx(31500.0)
    assert far["temperature_c"].value is None


def test_snow_depth_is_the_reading_of_the_06_utc_term(loaded):
    url, version, _ = loaded
    with psycopg.connect(url) as conn:
        before = by_parameter(read_hour(conn, Place(version, NEUSTADT), utc(2026, 1, 5, 5)))
        after = by_parameter(read_hour(conn, Place(version, NEUSTADT), utc(2026, 1, 5, 6)))
    assert before["snow_depth_cm"].value == 5.0
    assert before["snow_depth_cm"].observed_at == utc(2026, 1, 4, 6)
    assert after["snow_depth_cm"].value == 4.0
    assert after["snow_depth_cm"].observed_at == utc(2026, 1, 5, 6)
    assert after["snow_depth_cm"].site_id == 5426


def test_local_hours_across_both_clock_changes(loaded):
    url, version, _ = loaded
    place = Place(version, NEUSTADT)
    with psycopg.connect(url) as conn:
        autumn = read_local_hour(conn, place, date(2025, 10, 26), 2)
        spring_skipped = read_local_hour(conn, place, date(2026, 3, 29), 2)
        spring_before = read_local_hour(conn, place, date(2026, 3, 29), 1)
        spring_after = read_local_hour(conn, place, date(2026, 3, 29), 3)
    assert [(stamp, by_parameter(r)["temperature_c"].value) for stamp, r in autumn] == [
        (utc(2025, 10, 26, 1), 9.3),
        (utc(2025, 10, 26, 2), 9.0),
    ]
    assert spring_skipped == []
    assert [(s, by_parameter(r)["temperature_c"].value) for s, r in spring_before] == [
        (utc(2026, 3, 29, 1), 4.6)
    ]
    assert [(s, by_parameter(r)["temperature_c"].value) for s, r in spring_after] == [
        (utc(2026, 3, 29, 2), 4.0)
    ]
    assert len(local_day_stamps(date(2025, 10, 26))) == 25
    assert len(local_day_stamps(date(2026, 3, 29))) == 23


def test_a_read_as_of_an_instant_refuses_rows_produced_later(loaded):
    url, version, _ = loaded
    place = Place(version, NEUSTADT)
    with psycopg.connect(url) as conn:
        produced = conn.execute(
            "SELECT max(temperature_produced_at) FROM weather_obs_hour"
        ).fetchone()[0]
        early = by_parameter(read_hour(conn, place, utc(2025, 11, 20, 12), utc(2026, 11, 12)))
        late = by_parameter(
            read_hour(conn, place, utc(2025, 11, 20, 12), produced + timedelta(seconds=1))
        )
    assert early["temperature_c"].status == "produced_later"
    assert early["temperature_c"].value is None
    assert early["temperature_c"].file_id is None
    assert late["temperature_c"].status == "value"
    assert late["temperature_c"].available_at <= produced + timedelta(seconds=1)


def test_a_second_load_changes_no_row(loaded):
    url, version, folder = loaded
    with psycopg.connect(url) as conn:
        first = digest(conn)
        report = load_observations(conn, folder, version)
        second = digest(conn)
    assert first == second
    assert report.tables["weather_obs_hour"].rows_new == 0
    assert report.tables["weather_obs_hour"].rows_value_changed == 0
    assert report.tables["weather_obs_hour"].rows_quality_only == 0
    assert report.tables["weather_obs_day"].rows_new == 0


def test_a_corrected_file_changes_only_the_changed_value_with_its_file_and_time(
    loaded, pin, cut_text
):
    url, version, folder = loaded
    text = cut_text("temperature", 1072)
    corrected = text.replace(b"1072;2025112012;    3;   5.9;", b"1072;2025112012;    3;   6.0;")
    assert corrected != text
    pin(folder, {("temperature", 1072): corrected}, fetched_at="2026-11-12T23:00:00+00:00")
    with psycopg.connect(url) as conn:
        before = conn.execute(
            """SELECT obs_hour, temperature_file_id, temperature_produced_at FROM weather_obs_hour
                WHERE site_id = 1072 ORDER BY obs_hour"""
        ).fetchall()
        report = load_observations(conn, folder, version)
        after = conn.execute(
            """SELECT obs_hour, temperature_c, temperature_file_id, temperature_produced_at
                 FROM weather_obs_hour WHERE site_id = 1072 ORDER BY obs_hour"""
        ).fetchall()
        files = conn.execute(
            "SELECT count(*) FROM weather_obs_file WHERE site_id = 1072"
        ).fetchone()[0]
        between = before[0][2] + timedelta(microseconds=1)
        place = Place(version, NEUSTADT)
        refused = by_parameter(read_hour(conn, place, utc(2025, 11, 20, 12), between))
        kept = by_parameter(read_hour(conn, place, utc(2025, 11, 20, 11), between))
    assert report.tables["weather_obs_hour"].rows_value_changed == 1
    assert files == 2
    changed = [(b, a) for b, a in zip(before, after, strict=True) if b[1] != a[2]]
    assert len(changed) == 1
    old, new = changed[0]
    assert new[0] == utc(2025, 11, 20, 12)
    assert new[1] == pytest.approx(6.0)
    assert new[3] > old[2]
    assert refused["temperature_c"].status == "produced_later"
    assert kept["temperature_c"].status == "value"


def test_a_file_that_differs_from_its_manifest_is_refused(database_url, tmp_path, pin):
    version = seed(database_url)
    folder = tmp_path / "downloads"
    urls = pin(folder)
    target = folder / ("dwd/" + urls[("temperature", 1072)].split("/climate/", 1)[1])
    target.write_bytes(target.read_bytes() + b"\0")
    with psycopg.connect(database_url) as conn:
        report = load_observations(conn, folder, version)
        rows = conn.execute("SELECT count(*) FROM weather_obs_hour WHERE site_id = 1072").fetchone()
    refused = report.products["temperature"].files_refused
    assert [entry["site_id"] for entry in refused] == [1072]
    assert "differs from its manifest entry" in refused[0]["reason"]
    assert rows[0] == 0


def test_sites_without_a_pinned_file_are_listed_and_stay_empty(loaded):
    url, version, folder = loaded
    with psycopg.connect(url) as conn:
        report = load_observations(conn, folder, version)
        empty = conn.execute(
            "SELECT count(*) FROM weather_obs_hour WHERE site_id IN (1550, 5792, 14006)"
        ).fetchone()[0]
    listed = {
        (entry["site_id"], entry["role"])
        for entry in report.products["temperature"].without_pinned_file
    }
    assert listed == {(1550, "serving"), (5792, "nearest_only")}
    assert report.products["temperature"].sites_serving == 3
    assert report.wind_sites_referenced == 0
    assert empty == 0


def test_two_loads_never_run_at_once(loaded):
    url, version, folder = loaded
    with psycopg.connect(url) as holder:
        holder.execute("SELECT pg_advisory_lock(hashtextextended('gerlines-weather load-obs', 0))")
        with psycopg.connect(url) as conn, pytest.raises(LoadError, match="holds the lock"):
            load_observations(conn, folder, version)


def test_a_read_needs_a_whole_hour(loaded):
    url, version, _ = loaded
    with psycopg.connect(url) as conn, pytest.raises(psycopg.errors.InvalidParameterValue):
        read_hour(conn, Place(version, NEUSTADT), utc(2025, 11, 20, 12) + timedelta(minutes=30))


def test_checks_compare_our_missing_hours_with_dwd_lists(loaded):
    url, _, folder = loaded
    with psycopg.connect(url) as conn:
        report = check_observations(conn, folder)
    temperature = report["gaps"]["temperature"]
    assert temperature["window"] == ["2025-05-11", "2026-11-11"]
    weinbiet = next(e for e in temperature["above_2_percent"] if e["site_id"] == 5426)
    assert "DWD lists 12 missing values in 4 stretches" in weinbiet["reason"]
    assert report["missing_vs_dwd"]["temperature"]["values_inside_dwd_stretches"] == 0
    assert report["files_with_repeated_stamps"] == []
    assert report["duplicates_in_table"]["weather_obs_hour"] == "PRIMARY KEY (site_id, obs_hour)"


def test_read_obs_prints_each_value_with_its_site_and_raw_file_line(loaded, monkeypatch, capsys):
    url, version, folder = loaded
    monkeypatch.setenv("DATABASE_URL", url)
    code = main(
        [
            "read-obs",
            "--out",
            str(folder.parent),
            "--feed-version",
            str(version),
            "--stop-place",
            NEUSTADT,
            "--local",
            "2025-10-26T02",
        ]
    )
    printed = json.loads(capsys.readouterr().out)
    temperatures = [r for r in printed["readings"] if r["parameter"] == "temperature_c"]
    assert code == 0
    assert [(r["obs_hour"], r["value"], r["site_name"]) for r in temperatures] == [
        ("2025-10-26 01:00:00+00:00", 9.3, "Dürkheim, Bad"),
        ("2025-10-26 02:00:00+00:00", 9.0, "Dürkheim, Bad"),
    ]
    assert temperatures[0]["raw_line"].split(";")[1] == "2025102601"
    assert temperatures[0]["attribution"]["de"] == "Quelle: Deutscher Wetterdienst"


def test_a_corrected_gust_on_a_compressed_chunk_moves_only_the_gust_time(loaded, pin, cut_text):
    url, version, folder = loaded
    place = Place(version, SUMMIT)
    at = utc(2025, 11, 20, 12)
    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute("SELECT compress_chunk(c) FROM show_chunks('weather_obs_hour') c")
        compressed = conn.execute(
            """SELECT count(*) FROM timescaledb_information.chunks
                WHERE hypertable_name = 'weather_obs_hour' AND is_compressed"""
        ).fetchone()[0]
        first = conn.execute(
            """SELECT temperature_produced_at, precipitation_produced_at, gust_produced_at
                 FROM weather_obs_hour WHERE site_id = 5426 AND obs_hour = %s""",
            (at,),
        ).fetchone()
    gust = cut_text("gust", 5426).replace(
        b"5426;2025112012;    3;   9.2;", b"5426;2025112012;    3;   9.3;"
    )
    temperature = cut_text("temperature", 5426).replace(
        b"5426;2025112012;    3;   1.9;", b"5426;2025112012;    5;   1.9;"
    )
    pin(
        folder,
        {("gust", 5426): gust, ("temperature", 5426): temperature},
        fetched_at="2026-11-12T23:00:00+00:00",
    )
    with psycopg.connect(url) as conn:
        report = load_observations(conn, folder, version)
        second = conn.execute(
            """SELECT temperature_produced_at, precipitation_produced_at, gust_produced_at,
                      temperature_qn, gust_m_s
                 FROM weather_obs_hour WHERE site_id = 5426 AND obs_hour = %s""",
            (at,),
        ).fetchone()
        between = by_parameter(read_hour(conn, place, at, first[2] + timedelta(microseconds=1)))
    assert compressed > 0
    assert report.tables["weather_obs_hour"].rows_value_changed == 1
    assert report.tables["weather_obs_hour"].rows_quality_only == 0
    assert second[0] == first[0]
    assert second[1] == first[1]
    assert second[2] > first[2]
    assert second[3] == 5
    assert second[4] == pytest.approx(9.3)
    assert between["temperature_c"].status == "value"
    assert between["temperature_c"].quality == 5
    assert between["precipitation_mm"].status == "value"
    assert between["gust_m_s"].status == "produced_later"


def test_a_new_quality_level_alone_keeps_the_value_file_and_time(loaded, pin, cut_text):
    url, version, folder = loaded
    at = utc(2025, 11, 20, 11)
    temperature = cut_text("temperature", 5426).replace(
        b"5426;2025112011;    3;", b"5426;2025112011;    5;"
    )
    with psycopg.connect(url) as conn:
        before = conn.execute(
            """SELECT temperature_c, temperature_file_id, temperature_produced_at
                 FROM weather_obs_hour WHERE site_id = 5426 AND obs_hour = %s""",
            (at,),
        ).fetchone()
        pin(folder, {("temperature", 5426): temperature}, fetched_at="2026-11-12T23:00:00+00:00")
        report = load_observations(conn, folder, version)
        after = conn.execute(
            """SELECT temperature_c, temperature_file_id, temperature_produced_at, temperature_qn
                 FROM weather_obs_hour WHERE site_id = 5426 AND obs_hour = %s""",
            (at,),
        ).fetchone()
    assert report.tables["weather_obs_hour"].rows_quality_only == 1
    assert report.tables["weather_obs_hour"].rows_value_changed == 0
    assert after[:3] == before
    assert after[3] == 5


def test_a_value_outside_the_range_checks_is_stored_as_null_and_listed(database_url, tmp_path, pin):
    version = seed(database_url)
    folder = tmp_path / "downloads"
    seeded = (
        (Path(__file__).parent / "fixtures" / "dwd-produkt-fx-05426.txt")
        .read_bytes()
        .replace(b"5426;2025112012;    3;   9.2;", b"5426;2025112012;    3; 150.0;")
    )
    urls = pin(folder, {("gust", 5426): seeded})
    with psycopg.connect(database_url) as conn:
        report = load_observations(conn, folder, version)
        row = conn.execute(
            """SELECT gust_m_s, gust_qn, gust_file_id IS NOT NULL FROM weather_obs_hour
                WHERE site_id = 5426 AND obs_hour = %s""",
            (utc(2025, 11, 20, 12),),
        ).fetchone()
        others = conn.execute(
            "SELECT count(gust_m_s) FROM weather_obs_hour WHERE site_id = 5426"
        ).fetchone()[0]
    assert report.products["gust"].values_refused == [
        {
            "url": urls[("gust", 5426)],
            "site_id": 5426,
            "at": "2025-11-20 12:00:00+00:00",
            "value": 150.0,
        }
    ]
    assert report.products["gust"].files_refused == []
    assert row == (None, 3, True)
    assert others == 4


def test_snow_at_a_site_that_stopped_measuring_it_is_not_measured(loaded):
    url, version, _ = loaded
    with psycopg.connect(url) as conn:
        town = by_parameter(read_hour(conn, Place(version, TOWN), utc(2026, 1, 5, 12)))
        neustadt = by_parameter(read_hour(conn, Place(version, NEUSTADT), utc(2026, 1, 5, 12)))
        periods = conn.execute(
            """SELECT p.first_date, p.last_date FROM weather_obs_period p
                 JOIN weather_obs_file f USING (file_id)
                WHERE f.site_id = 917 AND f.product = 'snow_depth' ORDER BY 1"""
        ).fetchall()
    assert periods == [(date(1995, 8, 1), date(2019, 2, 1))]
    snow = town["snow_depth_cm"]
    assert (snow.status, snow.value, snow.site_id) == ("not_measured", None, 917)
    assert town["precipitation_mm"].status == "no_file"
    assert neustadt["snow_depth_cm"].status == "value"


def test_a_stop_place_without_reference_rows_is_not_a_place_without_sites(loaded):
    url, version, _ = loaded
    with psycopg.connect(url) as conn:
        unknown = read_hour(
            conn, Place(version, "00000000-0000-5000-8000-000000000000"), utc(2025, 11, 20, 12)
        )
        other_feed = read_hour(conn, Place(version + 98, NEUSTADT), utc(2025, 11, 20, 12))
    assert {r.status for r in unknown} == {"no_reference"}
    assert {r.status for r in other_feed} == {"no_reference"}
    assert {r.site_id for r in other_feed} == {None}


def test_a_spike_against_both_neighbouring_hours_is_suspect(loaded):
    url, version, _ = loaded
    with psycopg.connect(url) as conn:
        spike = by_parameter(read_hour(conn, Place(version, COAST), utc(2026, 7, 10, 11)))
        before = by_parameter(read_hour(conn, Place(version, COAST), utc(2026, 7, 10, 10)))
        stored = conn.execute(
            "SELECT gust_m_s, gust_qn FROM weather_obs_hour WHERE site_id = 1757 AND obs_hour = %s",
            (utc(2026, 7, 10, 11),),
        ).fetchone()
    assert (spike["gust_m_s"].status, spike["gust_m_s"].value) == ("suspect", 84.0)
    assert (before["gust_m_s"].status, before["gust_m_s"].value) == ("value", 7.1)
    assert stored == (pytest.approx(84.0), 3)


def test_local_hours_map_to_dwd_stamps_in_sql(database_url):
    query = "SELECT dwd_hour_stamps(%s::date, %s)"
    with psycopg.connect(database_url) as conn:
        found = {
            (day, hour): [row[0] for row in conn.execute(query, (day, hour)).fetchall()]
            for day, hour in (
                ("2025-10-26", 2),
                ("2026-03-29", 2),
                ("2026-03-29", 3),
                ("2025-07-15", 14),
            )
        }
        day_count = conn.execute(
            """SELECT count(*) FROM generate_series(0, 23) h
                 CROSS JOIN LATERAL dwd_hour_stamps('2025-10-26', h) s"""
        ).fetchone()[0]
    assert found[("2025-10-26", 2)] == [utc(2025, 10, 26, 1), utc(2025, 10, 26, 2)]
    assert found[("2026-03-29", 2)] == []
    assert found[("2026-03-29", 3)] == [utc(2026, 3, 29, 2)]
    assert found[("2025-07-15", 14)] == [utc(2025, 7, 15, 13)]
    assert day_count == 25


def test_load_obs_exits_non_zero_when_a_file_is_refused(database_url, tmp_path, pin, monkeypatch):
    version = seed(database_url)
    folder = tmp_path / "downloads"
    urls = pin(folder)
    target = folder / ("dwd/" + urls[("temperature", 1072)].split("/climate/", 1)[1])
    target.write_bytes(target.read_bytes() + b"\0")
    monkeypatch.setenv("DATABASE_URL", database_url)
    code = main(["load-obs", "--out", str(tmp_path), "--feed-version", str(version)])
    assert code == 1

import csv
import json
import uuid
from collections.abc import Callable
from pathlib import Path

import numpy as np
import psycopg
import pytest
import shapely
from shapely.geometry import shape

from gerlines_signals.build import (
    BUILD_LOCK,
    BuildError,
    Elevation,
    Release,
    build_reference,
)
from gerlines_signals.checks import CapArea, Municipality, resolve_cells, vg250_check
from gerlines_signals.fetch import read_manifest
from gerlines_signals.report import reference_report
from gerlines_signals.sources import (
    CELL_NEAREST_LIMIT_M,
    HEIGHT_BAND_M,
    NEAR_CELL_M,
    SITE_LIMITS_M,
    Group,
)

FIXTURES = Path(__file__).parent / "fixtures"
SAARLAND = FIXTURES / "dwd-reference-saarland"
PLACE_HEIGHT_M = 200.0
SAARLOUIS = 810044115
DILLINGEN = 810044111
NAMESPACE = uuid.UUID("6f1c2d3e-4b5a-5c6d-8e7f-0a1b2c3d4e5f")
TABLES = (
    "area",
    "area_place",
    "weather_site",
    "weather_site_product",
    "stop_place_weather_site",
    "stop_place_height",
)


def flat_heights(lon: np.ndarray, _lat: np.ndarray) -> np.ndarray:
    return np.full(len(lon), PLACE_HEIGHT_M)


FLAT = Elevation(flat_heights, "test-flat", "d" * 64)


def _outside_point() -> tuple[float, float]:
    cells = json.loads((SAARLAND / "warncells-municipality.geojson").read_text(encoding="utf-8"))
    coords = shapely.get_coordinates([shape(f["geometry"]) for f in cells["features"]])
    x, y = coords[np.argmin(coords[:, 0])]
    return float(x) - 0.005, float(y)


def _near_border_point() -> tuple[float, float]:
    cells = json.loads((SAARLAND / "warncells-municipality.geojson").read_text(encoding="utf-8"))
    shapes = {f["properties"]["WARNCELLID"]: shape(f["geometry"]) for f in cells["features"]}
    shared = shapes[SAARLOUIS].boundary.intersection(shapes[DILLINGEN].boundary)
    point = shared.interpolate(0.5, normalized=True)
    for dx, dy in ((0.0008, 0), (-0.0008, 0), (0, 0.0008), (0, -0.0008)):
        candidate = shapely.Point(point.x + dx, point.y + dy)
        if shapes[SAARLOUIS].contains(candidate) and not shapes[DILLINGEN].intersects(candidate):
            return candidate.x, candidate.y
    msg = "no point beside the Saarlouis and Dillingen border"
    raise AssertionError(msg)


def _places() -> list[tuple[str, str, str, float, float, str]]:
    with (FIXTURES / "delfi-stop-places-saarlouis.csv").open(encoding="utf-8") as handle:
        rows = [
            (r["stop_place_id"], r["name"], r["dhid"], float(r["lon"]), float(r["lat"]), "DE-SL")
            for r in csv.DictReader(handle)
        ]
    near = _outside_point()
    border = _near_border_point()
    return [
        *rows,
        (str(uuid.uuid5(NAMESPACE, "near")), "Just outside", "", near[0], near[1], "DE-SL"),
        (str(uuid.uuid5(NAMESPACE, "border")), "At the border", "", border[0], border[1], "DE-SL"),
        (str(uuid.uuid5(NAMESPACE, "abroad")), "Abroad", "", 6.60, 49.20, "foreign"),
    ]


FAR_AWAY = (str(uuid.uuid5(NAMESPACE, "far")), "Far away", "", 7.60, 49.00, "DE-RP")


def seed_feed_version(
    conn: psycopg.Connection,
    label: str,
    names: set[str] | None = None,
    extra: tuple[tuple[str, str, str, float, float, str], ...] = (),
) -> int:
    conn.execute(
        """INSERT INTO source (source_id, name, licence, attribution)
           VALUES ('delfi-gtfs', 'DELFI', 'CC-BY-4.0', 'DELFI e.V.') ON CONFLICT DO NOTHING"""
    )
    run = conn.execute(
        "INSERT INTO ingest_run (source_id, job, app_version) VALUES ('delfi-gtfs', 'load', 't')"
        " RETURNING ingest_run_id"
    ).fetchone()[0]
    raw = conn.execute(
        """INSERT INTO raw_object (source_id, ingest_run_id, object_key, sha256, bytes,
                                   content_type, fetched_at)
           VALUES ('delfi-gtfs', %s, %s, %s, 1, 'application/zip', now())
           RETURNING raw_object_id""",
        (run, f"inputs/delfi/{label}.zip", "a" * 63 + label[-1]),
    ).fetchone()[0]
    version = conn.execute(
        """INSERT INTO feed_version (source_id, raw_object_id, published_on, sha256,
                                     category_codes, status, loaded_at, ingest_run_id)
           VALUES ('delfi-gtfs', %s, '2026-10-19', %s, '{rfast}', 'loaded', now(), %s)
           RETURNING feed_version_id""",
        (raw, "b" * 63 + label[-1], run),
    ).fetchone()[0]
    conn.execute(
        """INSERT INTO route (feed_version_id, route_key, gtfs_route_type, category_code,
                              category_rule, is_foreign)
           VALUES (%s, 'r1', 2, 'rfast', 'test', false)""",
        (version,),
    )
    places = [p for p in _places() if names is None or p[1] in names] + list(extra)
    pattern = uuid.uuid5(NAMESPACE, f"pattern-{label}")
    conn.execute(
        """INSERT INTO trip_pattern (feed_version_id, trip_pattern_id, route_key, stop_count)
           VALUES (%s, %s, 'r1', %s)""",
        (version, pattern, len(places)),
    )
    for index, (place_id, name, dhid, lon, lat, land) in enumerate(places):
        conn.execute(
            """INSERT INTO stop_place (stop_place_id, name, name_source_id, dhid, geom,
                                       geom_source_id)
               VALUES (%s, %s, 'delfi-gtfs', NULLIF(%s, ''),
                       ST_SetSRID(ST_MakePoint(%s, %s), 4326), 'delfi-gtfs')
               ON CONFLICT DO NOTHING""",
            (place_id, name, dhid, lon, lat),
        )
        point = uuid.uuid5(NAMESPACE, f"point-{place_id}")
        conn.execute(
            """INSERT INTO stop_point (stop_point_id, stop_place_id) VALUES (%s, %s)
               ON CONFLICT DO NOTHING""",
            (point, place_id),
        )
        conn.execute(
            "INSERT INTO trip_pattern_stop VALUES (%s, %s, %s, %s)",
            (version, pattern, index, point),
        )
        outside = land == "foreign"
        conn.execute(
            """INSERT INTO stop_place_land (stop_place_id, land_code, method, distance_m, edition)
               VALUES (%s, %s, %s, %s, 'test') ON CONFLICT (stop_place_id) DO NOTHING""",
            (place_id, land, "outside" if outside else "within", 5000.0 if outside else 0.0),
        )
    return version


def dump(conn: psycopg.Connection) -> dict[str, list[tuple]]:
    out = {}
    for table in TABLES:
        columns = [
            row[0]
            for row in conn.execute(
                """SELECT column_name FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = %s ORDER BY ordinal_position""",
                (table,),
            ).fetchall()
        ]
        select = ", ".join(f"ST_AsText({c})" if c == "geom" else c for c in columns)
        out[table] = conn.execute(f"SELECT {select} FROM {table} ORDER BY 1, 2, 3, 4").fetchall()
    return out


def place_rows(conn: psycopg.Connection, kind: str) -> dict[str, tuple]:
    rows = conn.execute(
        """SELECT sp.name, ap.area_id, ap.relation, ap.cells_covering, ap.distance_m, ap.border_m
             FROM area_place ap JOIN stop_place sp USING (stop_place_id)
            WHERE ap.area_kind = %s AND ap.relation <> 'near'""",
        (kind,),
    ).fetchall()
    return {row[0]: row[1:] for row in rows}


@pytest.fixture
def release(tmp_path: Path, release_writer: Callable[..., dict]) -> Release:
    folder = tmp_path / "release"
    release_writer(folder)
    return Release(folder, read_manifest(folder))


def test_places_every_german_stop_place_in_one_cell_of_each_kind(
    database_url: str, release: Release
) -> None:
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1")
        conn.commit()
        result = build_reference(conn, version, release, FLAT)
        assert result.feed_versions == [version]
        municipal = place_rows(conn, "municipality")
        assert municipal["Saarlouis Hbf"][:3] == (810044115, "inside", 1)
        assert municipal["Dillingen (Saar)"][0] == 810044111
        assert municipal["Bous (Saar)"][0] == 810044122
        assert municipal["Lebach"][0] == 810044112
        assert municipal["Fremersdorf"][0] == 810044114
        _, method, covering, distance, border = municipal["Just outside"]
        assert (method, covering) == ("nearest", 0)
        assert 0 < distance <= CELL_NEAREST_LIMIT_M
        assert border == distance
        assert "Abroad" not in municipal
        assert place_rows(conn, "county")["Saarlouis Hbf"][0] == 110044000
        assert place_rows(conn, "land")["Saarlouis Hbf"][0] == 910000000
        assert all(row[3] == 0 for row in municipal.values() if row[1] == "inside")
        assert all(row[4] > 0 for row in municipal.values())


def test_maps_the_nearest_active_site_and_leaves_far_places_without_one(
    database_url: str, release: Release
) -> None:
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1")
        conn.commit()
        build_reference(conn, version, release, FLAT)
        rows = {
            (r[0], r[1], r[2]): r[3:]
            for r in conn.execute(
                """SELECT sp.name, w.parameter_group, w.resolution, w.site_id, w.nearest_site_id,
                          w.distance_m, w.limit_m, w.height_diff_m
                     FROM stop_place_weather_site w JOIN stop_place sp USING (stop_place_id)"""
            ).fetchall()
        }
        site, nearest, distance, limit, diff = rows[("Saarlouis Hbf", "temperature", "10_minutes")]
        assert site == nearest == 460
        assert 8_000 < distance < 9_500
        assert limit == SITE_LIMITS_M[Group.TEMPERATURE]
        assert diff == pytest.approx(362 - PLACE_HEIGHT_M)
        heights = conn.execute(
            "SELECT DISTINCT height_m, elevation_source, elevation_sha256 FROM stop_place_height"
        ).fetchall()
        assert heights == [(PLACE_HEIGHT_M, "test-flat", "d" * 64)]
        assert conn.execute("SELECT count(*) FROM stop_place_height").fetchone() == (7,)
        assert ("Abroad", "temperature", "10_minutes") not in rows
        hourly_wind = {
            r[0]
            for r in conn.execute(
                "SELECT DISTINCT nearest_site_id FROM stop_place_weather_site"
                " WHERE parameter_group = 'wind' AND resolution = 'hourly'"
            ).fetchall()
        }
        assert hourly_wind <= {460, 3905}
        products = dict(
            conn.execute(
                "SELECT site_id, active FROM weather_site_product"
                " WHERE parameter_group = 'precipitation' AND resolution = 'hourly'"
            ).fetchall()
        )
        assert products[6255] is False
        assert conn.execute(
            "SELECT name, land_code FROM weather_site WHERE site_id = 460"
        ).fetchone() == ("Berus", "DE-SL")


def _band_rows(conn: psycopg.Connection, name: str) -> dict[tuple[str, str], tuple]:
    rows = conn.execute(
        """SELECT w.parameter_group, w.resolution, w.site_id, w.height_diff_m, w.band_site_id,
                  w.band_distance_m, w.band_height_diff_m
             FROM stop_place_weather_site w JOIN stop_place sp USING (stop_place_id)
            WHERE sp.name = %s""",
        (name,),
    ).fetchall()
    return {(r[0], r[1]): r[2:] for r in rows}


def test_the_band_site_is_the_nearest_within_300_m_of_height(
    database_url: str, release: Release
) -> None:
    low = Elevation(lambda lon, _lat: np.full(len(lon), 50.0), "test-low", "e" * 64)
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1")
        conn.commit()
        build_reference(conn, version, release, FLAT)
        same = _band_rows(conn, "Saarlouis Hbf")[("temperature", "10_minutes")]
        assert same[0] == same[2] == 460
        assert 8_000 < same[3] < 9_500
        build_reference(conn, version, release, low)
        rows = _band_rows(conn, "Saarlouis Hbf")
    site, diff, band, band_distance, band_diff = rows[("temperature", "10_minutes")]
    assert (site, diff) == (460, pytest.approx(362 - 50))
    assert band == 4336
    assert 25_000 < band_distance <= SITE_LIMITS_M[Group.TEMPERATURE]
    assert band_diff == pytest.approx(319 - 50)
    assert abs(band_diff) <= HEIGHT_BAND_M
    assert rows[("wind", "10_minutes")][2] == 4336
    assert rows[("precipitation", "10_minutes")][2:] == (None, None, None)


def test_a_station_near_a_border_keeps_the_neighbouring_cell_as_near(
    database_url: str, release: Release
) -> None:
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1")
        conn.commit()
        build_reference(conn, version, release, FLAT)
        rows = conn.execute(
            """SELECT sp.name, ap.area_kind, ap.area_id, ap.relation, ap.distance_m
                 FROM area_place ap JOIN stop_place sp USING (stop_place_id)
                ORDER BY 1, 2, 3"""
        ).fetchall()
    border = [r[1:] for r in rows if r[0] == "At the border" and r[1] == "municipality"]
    assert [r[:3] for r in border] == [
        ("municipality", DILLINGEN, "near"),
        ("municipality", SAARLOUIS, "inside"),
    ]
    assert 0 < border[0][3] <= NEAR_CELL_M
    near = [r for r in rows if r[3] == "near"]
    assert all(r[1] == "municipality" and r[4] <= NEAR_CELL_M for r in near)
    primary = {(r[0], r[1]): r[2] for r in rows if r[3] != "near"}
    assert all(primary[(r[0], r[1])] != r[2] for r in near)


def test_a_place_farther_than_the_limit_from_every_site_gets_none(
    database_url: str, tmp_path: Path, release_writer: Callable[..., dict]
) -> None:
    lines = (SAARLAND / "sites-temperature-10_minutes.txt").read_bytes().split(b"\r\n")
    kept = lines[:2] + [line for line in lines if line[:5] == b"03904"]
    only_perl = b"\r\n".join(kept)
    folder = tmp_path / "far-sites"
    release_writer(folder, {"sites-temperature-10_minutes.txt": only_perl + b"\r\n"})
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1", {"Saarlouis Hbf", "Lebach"})
        build_reference(conn, version, Release(folder, read_manifest(folder)), FLAT)
        row = conn.execute(
            """SELECT w.site_id, w.nearest_site_id, w.distance_m, w.limit_m, w.height_diff_m,
                      w.band_site_id
                 FROM stop_place_weather_site w JOIN stop_place sp USING (stop_place_id)
                WHERE sp.name = 'Saarlouis Hbf' AND w.parameter_group = 'temperature'
                  AND w.resolution = '10_minutes'"""
        ).fetchone()
    site, nearest, distance, limit, diff, band = row
    assert (site, nearest, diff, band) == (None, 3904, None, None)
    assert distance > limit == SITE_LIMITS_M[Group.TEMPERATURE]


def test_the_build_fails_when_a_station_lies_far_from_every_cell(
    database_url: str, release: Release
) -> None:
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1", {"Saarlouis Hbf"}, extra=(FAR_AWAY,))
        conn.commit()
        with pytest.raises(BuildError, match=r"more than 500 m.*Far away"):
            build_reference(conn, version, release, FLAT)
        assert conn.execute("SELECT count(*) FROM area").fetchone() == (0,)
        assert conn.execute("SELECT count(*) FROM area_place").fetchone() == (0,)


def test_a_second_run_writes_identical_rows(database_url: str, release: Release) -> None:
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1")
        conn.commit()
        build_reference(conn, version, release, FLAT)
        first = dump(conn)
        build_reference(conn, version, release, FLAT)
        assert dump(conn) == first
        assert all(first[table] for table in TABLES)


def test_an_overlap_takes_the_cell_the_place_lies_deepest_in(
    database_url: str, tmp_path: Path, release_writer: Callable[..., dict]
) -> None:
    cells = json.loads((SAARLAND / "warncells-municipality.geojson").read_text(encoding="utf-8"))
    square = {
        "type": "Feature",
        "properties": {
            **cells["features"][0]["properties"],
            "WARNCELLID": 810044199,
            "AGS": "10044199",
            "NAME": "Overlap test cell",
        },
        "geometry": shapely.geometry.mapping(shapely.Point(6.7502, 49.3278).buffer(0.0005)),
    }
    cells["features"].append(square)
    folder = tmp_path / "overlap"
    release_writer(folder, {"warncells-municipality.geojson": json.dumps(cells).encode()})
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1")
        conn.commit()
        build_reference(conn, version, Release(folder, read_manifest(folder)), FLAT)
        cell, relation, covering, distance, _ = place_rows(conn, "municipality")["Saarlouis Hbf"]
        assert (cell, relation, covering, distance) == (810044115, "inside", 2, 0)
        near = conn.execute(
            """SELECT ap.area_id, ap.distance_m FROM area_place ap
                 JOIN stop_place sp USING (stop_place_id)
                WHERE sp.name = 'Saarlouis Hbf' AND ap.relation = 'near'"""
        ).fetchall()
        assert near == [(810044199, 0.0)]


def test_a_new_release_rebuilds_every_feed_version_with_rows(
    database_url: str, tmp_path: Path, release_writer: Callable[..., dict], release: Release
) -> None:
    with psycopg.connect(database_url) as conn:
        first = seed_feed_version(conn, "v1")
        second = seed_feed_version(conn, "v2", {"Lebach", "Bous (Saar)"})
        conn.commit()
        assert build_reference(conn, first, release, FLAT).release_changed is True
        again = build_reference(conn, second, release, FLAT)
        assert (again.feed_versions, again.release_changed) == ([second], False)
        lines = (SAARLAND / "sites-temperature-10_minutes.txt").read_bytes().split(b"\r\n")
        without_berus = b"\r\n".join(line for line in lines if not line.startswith(b"00460"))
        folder = tmp_path / "next"
        release_writer(folder, {"sites-temperature-10_minutes.txt": without_berus})
        result = build_reference(conn, second, Release(folder, read_manifest(folder)), FLAT)
        assert result.feed_versions == [first, second]
        nearest = conn.execute(
            """SELECT DISTINCT nearest_site_id FROM stop_place_weather_site
                WHERE parameter_group = 'temperature' AND resolution = '10_minutes'"""
        ).fetchall()
        assert (460,) not in nearest
        counts = dict(
            conn.execute(
                "SELECT feed_version_id, count(DISTINCT stop_place_id) FROM area_place GROUP BY 1"
            ).fetchall()
        )
        assert counts == {first: 7, second: 2}


def test_refuses_a_feed_version_that_is_missing_or_still_loading(
    database_url: str, release: Release
) -> None:
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1")
        conn.execute(
            "UPDATE feed_version SET status = 'loading', loaded_at = NULL"
            " WHERE feed_version_id = %s",
            (version,),
        )
        conn.commit()
        with pytest.raises(BuildError, match="loading"):
            build_reference(conn, version, release, FLAT)
        with pytest.raises(BuildError, match="does not exist"):
            build_reference(conn, 999, release, FLAT)
        assert conn.execute("SELECT count(*) FROM area").fetchone() == (0,)


def test_the_report_counts_places_per_land_and_lists_the_rule_cases(
    database_url: str, release: Release
) -> None:
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1")
        conn.commit()
        result = build_reference(conn, version, release, FLAT)
        report = reference_report(conn, result, version, release, None)
    assert report["places"] == {
        "total": 8,
        "german": 7,
        "foreign": 1,
        "no_geometry": 0,
        "no_land": 0,
    }
    assert report["exactly_one_municipality_cell"] == 6
    assert report["near_cells"]["stations_with_a_near_cell"] >= 1
    assert report["municipality_nearest"] == 1
    assert report["no_cell"]["municipality"] == []
    assert {c["name"] for c in report["cases"] if c["area_kind"] == "municipality"} == {
        "Just outside"
    }
    saarland = next(row for row in report["by_land"] if row["land_code"] == "DE-SL")
    assert (saarland["places"], saarland["within_one_cell"], saarland["nearest"]) == (7, 6, 1)
    assert report["areas"]["cells"] == {
        "municipality": 13,
        "county": 2,
        "land": 1,
        "coast": 1,
        "lake": 1,
    }
    json.dumps(report, default=str)


def test_cap_cells_resolve_against_the_area_table(database_url: str, release: Release) -> None:
    areas = [
        CapArea("a", "STURMBÖEN", "Stadt Saarlouis", 810044115),
        CapArea("a", "STURMBÖEN", "Kreis Saarlouis", 110044000),
        CapArea("b", "STURM", "Helgoland", 501000002),
        CapArea("b", "STURM", "Östlich Rügen", 501000008),
    ]
    with psycopg.connect(database_url) as conn:
        build_reference(conn, seed_feed_version(conn, "v1"), release, FLAT)
        result = resolve_cells(conn, areas)
    assert result["messages"] == 2
    assert result["resolved_by_kind"] == {"municipality": 1, "county": 1, "coast": 1}
    assert result["unresolved_by_first_digit"] == {"5": 1}


class FakeVg250:
    def at(self, lon: float, _lat: float) -> list[Municipality]:
        if lon < 6.65:
            return [Municipality("10042113", "Merzig")]
        if lon > 7.5:
            return []
        return [Municipality("10044115", "Saarlouis")]


def test_the_vg250_check_counts_agreeing_and_differing_municipalities(
    database_url: str, release: Release
) -> None:
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1", {"Saarlouis Hbf", "Fremersdorf", "Lebach"})
        build_reference(conn, version, release, FLAT)
        result = vg250_check(conn, version, FakeVg250())
    assert result["outcome"] == {"same_ags": 1, "different_ags": 2}
    assert {d["name"] for d in result["different"]} == {"Fremersdorf", "Lebach"}


def test_the_down_migration_removes_the_tables_and_up_restores_them(
    database_url: str, file_runner: Callable[[str, Path], None]
) -> None:
    migrations = Path(__file__).resolve().parents[3] / "packages" / "db" / "migrations"
    file_runner(database_url, migrations / "0099_reference_areas.down.sql")
    with psycopg.connect(database_url) as conn:
        found = [conn.execute("SELECT to_regclass(%s)", (t,)).fetchone()[0] for t in TABLES]
        assert found == [None] * len(TABLES)
    file_runner(database_url, migrations / "0099_reference_areas.up.sql")
    with psycopg.connect(database_url) as conn:
        found = [conn.execute("SELECT to_regclass(%s)", (t,)).fetchone()[0] for t in TABLES]
        assert all(found)


def _site_line(site_id: int, lat: float, lon: float, height: int, name: str) -> bytes:
    return (
        f"{site_id:05d} 20000101 20261112 {height:14d} {lat:11.4f} {lon:9.4f} "
        f"{name:<41}{'Saarland':<41}Frei"
    ).encode("latin-1")


def test_a_tie_between_two_equally_near_sites_goes_to_the_lower_site_id(
    database_url: str, tmp_path: Path, release_writer: Callable[..., dict]
) -> None:
    head = (SAARLAND / "sites-temperature-10_minutes.txt").read_bytes().split(b"\r\n")[:2]
    lines = [
        _site_line(1002, 49.33, 6.875, 200, "Tie East"),
        _site_line(1001, 49.33, 6.625, 200, "Tie West"),
    ]
    folder = tmp_path / "tie"
    listing = b"\r\n".join(head + lines) + b"\r\n"
    release_writer(folder, {"sites-temperature-10_minutes.txt": listing})
    tie = (str(uuid.uuid5(NAMESPACE, "tie")), "Tie point", "", 6.75, 49.33, "DE-SL")
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1", {"Saarlouis Hbf"}, extra=(tie,))
        build_reference(conn, version, Release(folder, read_manifest(folder)), FLAT)
        distances = conn.execute(
            """SELECT ST_Distance(w.geom::geography, ST_SetSRID(ST_MakePoint(6.75, 49.33), 4326)
                                  ::geography)
                 FROM weather_site w WHERE site_id IN (1001, 1002) ORDER BY site_id"""
        ).fetchall()
        row = _band_rows(conn, "Tie point")[("temperature", "10_minutes")]
    assert distances[0] == distances[1]
    assert row[0] == row[2] == 1001


def test_a_cell_that_vanished_from_the_next_release_stops_the_build(
    database_url: str, tmp_path: Path, release_writer: Callable[..., dict], release: Release
) -> None:
    cells = json.loads((SAARLAND / "warncells-municipality.geojson").read_text(encoding="utf-8"))
    cells["features"] = [f for f in cells["features"] if f["properties"]["WARNCELLID"] != SAARLOUIS]
    folder = tmp_path / "without-saarlouis"
    release_writer(folder, {"warncells-municipality.geojson": json.dumps(cells).encode()})
    with psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1")
        conn.commit()
        build_reference(conn, version, release, FLAT)
        before = dump(conn)
        with pytest.raises(BuildError, match=r"Saarlouis Hbf"):
            build_reference(conn, version, Release(folder, read_manifest(folder)), FLAT)
        assert dump(conn) == before


def test_a_build_waits_for_the_lock_another_build_holds(
    database_url: str, release: Release
) -> None:
    with psycopg.connect(database_url) as holder, psycopg.connect(database_url) as conn:
        version = seed_feed_version(conn, "v1")
        conn.commit()
        holder.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (BUILD_LOCK,))
        conn.execute("SET lock_timeout = '300ms'")
        conn.commit()
        with pytest.raises(psycopg.errors.LockNotAvailable):
            build_reference(conn, version, release, FLAT)
        holder.rollback()
        assert build_reference(conn, version, release, FLAT).feed_versions == [version]

import hashlib
import json
from pathlib import Path

import psycopg
import pytest

from gerlines_static_import.categories import TRAIN_CATEGORIES
from gerlines_static_import.cli import main
from gerlines_static_import.load import LoadOptions, run_load
from gerlines_static_import.station_tiers import RULE_VERSION

FIXTURE = Path(__file__).parent / "fixtures" / "stada-2026-11-12-excerpt.json"
RECORDED = Path(__file__).parent / "fixtures" / "recorded-stada"


def load(feed: Path, data_root: Path, database_url: str, mirror: Path) -> int:
    run_load(
        LoadOptions(
            feed_path=feed,
            database_url=database_url,
            categories=TRAIN_CATEGORIES,
            data_root=data_root,
            eva_path=mirror,
            report_dir=data_root / "static" / feed.parent.name,
        )
    )
    with psycopg.connect(database_url) as conn:
        conn.execute(
            """INSERT INTO stop_place_land (stop_place_id, land_code, method, distance_m, edition)
               SELECT p.stop_place_id, v.land, v.method, v.distance, 'test'
                 FROM stop_place p
                 JOIN (VALUES ('S+U Berlin Hauptbahnhof', 'DE-BE', 'within', 0),
                              ('Hamburg Hauptbahnhof', 'DE-HH', 'within', 0),
                              ('Bregenz', 'foreign', 'outside', 900),
                              ('Kufstein', 'foreign', 'outside', 2000))
                   AS v (name, land, method, distance) ON v.name = p.name
               ON CONFLICT (stop_place_id) DO UPDATE
                 SET land_code = excluded.land_code, method = excluded.method,
                     distance_m = excluded.distance_m, edition = excluded.edition"""
        )
        row = conn.execute("SELECT max(feed_version_id) FROM feed_version").fetchone()
    assert row is not None
    return int(row[0])


def read_rows(database_url: str, version: int) -> list[tuple]:
    with psycopg.connect(database_url) as conn:
        return conn.execute(
            """SELECT name, tier, rule_tier, decided_by, decided_source_id, trains, long_distance,
                      stada_number, stada_price_class, land_code, cardinality(member_ids),
                      service_date::text, rule_version, stada_sha256 IS NOT NULL
                 FROM station_tier WHERE feed_version_id = %s ORDER BY name""",
            (version,),
        ).fetchall()


def test_station_tiers_fill_the_table_once_per_feed_version(  # noqa: PLR0913, PLR0917
    mini_feed: Path,
    data_root: Path,
    database_url: str,
    mini_mirror: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    version = load(mini_feed, data_root, database_url, mini_mirror)
    monkeypatch.setenv("DATABASE_URL", database_url)
    report_path = tmp_path / "report.json"
    args = ["station-tiers", "--feed-version", str(version), "--stada", str(FIXTURE)]

    assert main([*args, "--dry-run"]) == 0
    assert read_rows(database_url, version) == []
    assert main([*args, "--report", str(report_path)]) == 0
    first = read_rows(database_url, version)
    assert main(args) == 0
    assert read_rows(database_url, version) == first

    day = "2026-10-21"
    foreign = ("long_distance", "delfi-gtfs", 1, 1, None, None, "foreign", 1, day)
    hamburg = (2, 2, 2514, 1, "DE-HH", 1, day)
    berlin = (2, 2, None, None, "DE-BE", 1, day)
    assert [row[:-2] for row in first] == [
        ("Bregenz", 2, 2, *foreign),
        ("Hamburg Hauptbahnhof", 1, 1, "stada_price_class", "db-stada-stations", *hamburg),
        ("Kufstein", 2, 2, *foreign),
        ("S+U Berlin Hauptbahnhof", 1, 2, "grid", "delfi-gtfs", *berlin),
    ]
    assert {row[-2:] for row in first} == {(RULE_VERSION, True)}
    report = json.loads(report_path.read_text())
    assert report["feed_version_id"] == version
    assert report["service_date"] == day
    assert report["stada"]["origin"] == str(FIXTURE)
    assert report["written"] == 4
    assert report["germany"]["tiers"] == {"1": 2, "2": 0, "3": 0, "4": 0}
    assert report["germany"]["grid_promotions"] == 1
    assert report["checks"]["passed"] is True
    assert report["per_land"] == {
        "DE-BE": {"1": 1, "2": 0, "3": 0, "4": 0, "all": 1},
        "DE-HH": {"1": 1, "2": 0, "3": 0, "4": 0, "all": 1},
    }
    assert stada_payloads(database_url, version) == [
        (hashlib.sha256(FIXTURE.read_bytes()).hexdigest(), None)
    ]
    with psycopg.connect(database_url) as conn:
        keys = conn.execute(
            "SELECT name, stada_match FROM station_tier WHERE feed_version_id = %s ORDER BY name",
            (version,),
        ).fetchall()
    assert keys == [
        ("Bregenz", None),
        ("Hamburg Hauptbahnhof", "eva"),
        ("Kufstein", None),
        ("S+U Berlin Hauptbahnhof", None),
    ]
    assert report["germany"]["stada_matches"] == {"eva": 1, "ifopt": 0, "none": 1}
    assert report["stada"]["conflicts"] == []


def stada_payloads(database_url: str, version: int) -> list[tuple]:
    with psycopg.connect(database_url) as conn:
        return conn.execute(
            """SELECT DISTINCT stada_sha256,
                   to_char(stada_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
                 FROM station_tier
                WHERE feed_version_id = %s""",
            (version,),
        ).fetchall()


def test_a_rebuild_reads_the_recorded_stada_nearest_the_feed_publication(
    mini_feed: Path, data_root: Path, database_url: str, mini_mirror: Path, monkeypatch
) -> None:
    """The fixture holds two stored payloads of 2026-11-12 (05:40 and 05:42); the feed of
    2026-10-19 takes the 05:40 one, the nearer to its publication day."""
    version = load(mini_feed, data_root, database_url, mini_mirror)
    monkeypatch.setenv("DATABASE_URL", database_url)
    args = ["station-tiers", "--feed-version", str(version), "--recordings", str(RECORDED)]
    assert main(args) == 0
    keyframe = json.loads(
        (RECORDED / "db-stada-stations" / "2026-11-12" / "day.jsonl").read_text().splitlines()[0]
    )
    assert stada_payloads(database_url, version) == [(keyframe["sha256"], "2026-11-12 05:40:00")]


def test_station_tiers_refuse_a_day_without_trains(
    mini_feed: Path, data_root: Path, database_url: str, mini_mirror: Path, monkeypatch
) -> None:
    version = load(mini_feed, data_root, database_url, mini_mirror)
    monkeypatch.setenv("DATABASE_URL", database_url)
    args = ["station-tiers", "--feed-version", str(version), "--stada", str(FIXTURE)]
    with pytest.raises(SystemExit, match="no trains"):
        main([*args, "--day", "2027-01-06"])


def station_ids(database_url: str, version: int) -> dict[str, str]:
    with psycopg.connect(database_url) as conn:
        rows = conn.execute(
            "SELECT name, station_id::text FROM station_tier WHERE feed_version_id = %s",
            (version,),
        ).fetchall()
    return dict(rows)


def test_two_feed_versions_are_built_apart(  # noqa: PLR0913, PLR0917
    mini_feed: Path,
    second_version_feed: Path,
    data_root: Path,
    database_url: str,
    mini_mirror: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first = load(mini_feed, data_root, database_url, mini_mirror)
    second = load(second_version_feed, data_root, database_url, mini_mirror)
    monkeypatch.setenv("DATABASE_URL", database_url)

    def build(version: int) -> int:
        return main(["station-tiers", "--feed-version", str(version), "--stada", str(FIXTURE)])

    assert build(first) == 0
    before = read_rows(database_url, first)
    assert build(second) == 0
    assert read_rows(database_url, first) == before
    later = read_rows(database_url, second)
    assert build(first) == 0
    assert read_rows(database_url, second) == later
    assert read_rows(database_url, first) == before

    berlin = next(row for row in later if row[0] == "S+U Berlin Hauptbahnhof")
    assert berlin[1:7] == (1, 1, "long_distance", "delfi-gtfs", 3002, 3002)
    assert berlin[11] == "2026-10-28"
    assert {row[11] for row in before} == {"2026-10-21"}
    assert station_ids(database_url, first) == station_ids(database_url, second)

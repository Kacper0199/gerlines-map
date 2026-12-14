import hashlib
import importlib.util
import os
import subprocess
import tarfile
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import polars as pl
import pytest

from gerlines_backfill import bahnvorhersage, crawl_gaps, forecast_job, forecast_sample

FIXTURES = Path(__file__).parent / "fixtures"
FIXTURE = FIXTURES / "bahn-vorhersage-2025-11-04.parquet"
DAY = date(2025, 11, 4)
ARCHIVE_PATH = Path("data", "inputs", "bahn-vorhersage", "2026-10-29", "2025.tar")


def main_checkout() -> Path:
    """The repository's main checkout, also from a worktree (the data folder lives there)."""
    try:
        common = subprocess.run(
            ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],  # noqa: S607
            cwd=Path(__file__).parent,
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return Path(__file__).resolve().parents[3]
    return Path(common).parent


ARCHIVE = main_checkout() / ARCHIVE_PATH
FEATURES = (
    "as_of",
    "scheduled_arrival",
    "feed_delay_s",
    "feed_known_at",
    "feed_cancelled",
    "current_delay_s",
    "current_known_at",
    "ahead",
)


def rows() -> pl.DataFrame:
    return pl.read_parquet(FIXTURE)


def build(frame: pl.DataFrame, shards: int = 1) -> pl.DataFrame:
    return forecast_sample.day_examples(frame, DAY, shards=shards)[0]


def key(frame: pl.DataFrame) -> pl.DataFrame:
    """The order the sample is written in: archive trip id as a number, stop, horizon."""
    return frame.sort(pl.col("trip_id").cast(pl.Int64), "stop_index", "horizon_min")


def test_examples_follow_the_schema_and_key() -> None:
    out = build(rows())
    assert out.schema == pl.Schema(forecast_sample.BUILT)
    assert out.height > 0
    assert out.select(pl.struct("trip_id", "stop_index", "as_of").is_unique().all()).item()
    assert set(out["horizon_min"].unique()) == set(forecast_sample.HORIZONS_MIN)
    assert out.equals(key(out))


def test_buses_and_stops_without_realtime_give_no_examples() -> None:
    raw = rows()
    out = build(raw)
    assert "-9085327815198433633" not in set(out["trip_id"])
    planned_only = (
        raw.filter(pl.col("is_arrival"))
        .group_by("trip_id", "stop_sequence")
        .agg(pl.col("update_timestamp").is_not_null().any().alias("realtime"))
        .filter(~pl.col("realtime"))
    )
    assert planned_only.height > 0
    asked = out.select(pl.col("trip_id").cast(pl.Int64), pl.col("stop_index").cast(pl.UInt16))
    clash = planned_only.join(
        asked.rename({"stop_index": "stop_sequence"}), on=["trip_id", "stop_sequence"]
    )
    assert clash.height == 0


def test_no_value_is_known_after_its_as_of() -> None:
    out = build(rows())
    for known, values in forecast_sample.KNOWN_AT.items():
        for value in values:
            assert out.filter(pl.col(value).is_not_null() & pl.col(known).is_null()).height == 0
        assert out.filter(pl.col(known) > pl.col("as_of")).height == 0
    known = out.filter(pl.col("feed_known_at").is_not_null())
    assert known.height > 0
    assert out["current_known_at"].drop_nulls().len() > 0
    assert (known["feed_known_at"] < known["as_of"]).all()


def test_feed_is_the_last_archive_row_known_by_as_of() -> None:
    raw = rows().filter(pl.col("is_arrival") & pl.col("update_timestamp").is_not_null())
    updates: dict[tuple[int, int], list[tuple[datetime, int, bool]]] = {}
    for trip, stop, known, delay, cancelled in raw.select(
        "trip_id", "stop_sequence", "update_timestamp", "delay", "is_cancelled"
    ).iter_rows():
        updates.setdefault((trip, stop), []).append((known, delay, cancelled))
    out = build(rows())
    checked = 0
    for row in out.iter_rows(named=True):
        known = [
            u for u in updates[(int(row["trip_id"]), row["stop_index"])] if u[0] <= row["as_of"]
        ]
        if not known:
            assert row["feed_known_at"] is None
            continue
        latest = max(known)
        truncated = latest[0].replace(microsecond=latest[0].microsecond // 1000 * 1000)
        assert row["feed_known_at"] == truncated
        assert row["feed_cancelled"] == latest[2]
        assert row["feed_delay_s"] == (None if latest[2] else latest[1])
        checked += 1
    assert checked > 50


def test_rows_received_after_a_cutoff_cannot_change_earlier_examples() -> None:
    raw = rows()
    times = raw["update_timestamp"].drop_nulls().sort()
    cutoff = times[times.len() // 2]
    later = pl.col("update_timestamp") > cutoff
    rewritten = raw.with_columns(
        pl.when(later).then(pl.col("delay") + 600).otherwise(pl.col("delay")).alias("delay"),
        pl.when(later)
        .then(pl.col("time_real") + timedelta(minutes=10))
        .otherwise(pl.col("time_real"))
        .alias("time_real"),
        pl.when(later)
        .then(~pl.col("is_cancelled"))
        .otherwise(pl.col("is_cancelled"))
        .alias("is_cancelled"),
    )
    before = pl.col("as_of") <= cutoff
    original = key(build(raw).filter(before)).select("trip_id", "stop_index", *FEATURES)
    changed = key(build(rewritten).filter(before)).select("trip_id", "stop_index", *FEATURES)
    assert original.height > 20
    assert original.equals(changed)
    assert (
        not build(raw)
        .select(forecast_sample.OUTCOMES)
        .equals(build(rewritten).select(forecast_sample.OUTCOMES))
    )


def test_the_final_flag_is_never_read_by_a_feature() -> None:
    raw = rows()
    assert "is_final" not in forecast_sample.FEATURE_COLUMNS
    assert not set(forecast_sample.OUTCOMES) & set(FEATURES)
    moved = raw.with_columns(
        (pl.col("stop_sequence") == pl.col("stop_sequence").min().over("trip_id")).alias("is_final")
    )
    original = key(build(raw))
    shifted = key(build(moved))
    columns = ["trip_id", "stop_index", *FEATURES]
    assert original.select(columns).equals(shifted.select(columns))
    assert not original.select(forecast_sample.OUTCOMES).equals(
        shifted.select(forecast_sample.OUTCOMES)
    )


def instant(hour: int, minute: int, second: int = 0) -> datetime:
    return datetime(2025, 11, 4, hour, minute, second, tzinfo=UTC)


def synthetic(entries: list[tuple]) -> pl.DataFrame:
    """Rows of one trip: (stop, is_arrival, scheduled, real, known, final, cancelled)."""
    return pl.DataFrame(
        [
            {
                "trip_id": 7,
                "stop_sequence": stop,
                "is_arrival": arrival,
                "time_schedule": scheduled,
                "time_real": real,
                "update_timestamp": known,
                "delay": int((real - scheduled).total_seconds()),
                "is_final": final,
                "is_cancelled": cancelled,
                "category": "RE",
                "line": "RE1",
                "number": "4711",
                "stop_id": 8000000 + stop,
                "initial_scheduled_departure": None,
            }
            for stop, arrival, scheduled, real, known, final, cancelled in entries
        ],
        schema={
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
        },
    )


def test_cancelled_known_at_is_the_start_of_the_last_cancelled_run() -> None:
    planned = instant(10, 30)
    frame = synthetic(
        [
            (1, False, instant(10, 0), instant(10, 2), instant(9, 0, 5), True, False),
            (2, True, planned, planned, instant(9, 10, 1), False, True),
            (2, True, planned, planned, instant(9, 40, 2), False, False),
            (2, True, planned, planned, instant(10, 5, 3), False, True),
            (2, True, planned, planned, instant(10, 7, 4), True, True),
        ]
    )
    out = build(frame).filter(pl.col("stop_index") == 2)
    assert out["cancelled"].all()
    assert out["final_delay_s"].is_null().all()
    assert out["cancelled_known_at"].unique().to_list() == [instant(10, 5, 3)]
    at_15 = out.filter(pl.col("horizon_min") == 15).row(0, named=True)
    assert at_15["feed_cancelled"] is True
    assert at_15["feed_delay_s"] is None
    at_90 = out.filter(pl.col("horizon_min") == 90).row(0, named=True)
    assert at_90["feed_known_at"] is None
    at_45 = out.filter(pl.col("horizon_min") == 45).row(0, named=True)
    assert at_45["feed_cancelled"] is False


def test_an_arrival_cancelled_where_the_departure_runs_is_marked() -> None:
    start = instant(10, 30)
    frame = synthetic(
        [
            (1, False, instant(10, 0), instant(10, 0), instant(9, 0, 5), True, True),
            (2, True, start, start, instant(9, 10, 1), True, True),
            (2, False, instant(10, 31), instant(10, 31), instant(9, 10, 1), True, False),
            (3, True, instant(10, 50), instant(10, 50), instant(9, 20, 2), True, True),
        ]
    )
    out = build(frame)
    marked = dict(out.select("stop_index", "arrival_only_cancelled").unique().iter_rows())
    assert marked == {2: True, 3: False}
    assert out["cancelled"].all()
    assert out.filter(pl.col("stop_index") == 2)["final_delay_s"].is_null().all()


def test_current_delay_is_the_last_stop_passed_as_the_feed_knew_it() -> None:
    frame = synthetic(
        [
            (1, False, instant(10, 0), instant(10, 3), instant(9, 50, 7), True, False),
            (2, True, instant(10, 10), instant(10, 14), instant(10, 6, 1), False, False),
            (2, True, instant(10, 10), instant(10, 16), instant(10, 12, 9), True, False),
            (2, False, instant(10, 11), instant(10, 17), instant(10, 12, 9), True, False),
            (3, True, instant(10, 30), instant(10, 36), instant(10, 12, 9), False, False),
            (3, True, instant(10, 30), instant(10, 37), instant(10, 31, 0), True, False),
        ]
    )
    out = build(frame, shards=1).filter(pl.col("stop_index") == 3)
    by = {row["horizon_min"]: row for row in out.iter_rows(named=True)}
    assert by[25]["current_delay_s"] == 180
    assert by[25]["current_known_at"] == instant(10, 4)
    assert by[25]["ahead"] == 2
    assert by[10]["current_delay_s"] == 360
    assert by[10]["current_known_at"] == instant(10, 18)
    assert by[10]["ahead"] == 1
    assert by[10]["feed_delay_s"] == 360
    assert by[45]["current_delay_s"] is None
    assert by[45]["current_or_plan_delay_s"] == 0
    assert by[45]["current_from_plan"] is True
    assert by[25]["current_or_plan_delay_s"] == 180
    assert by[25]["current_from_plan"] is False
    assert by[5]["final_delay_s"] == 420
    assert by[5]["final_known_at"] == instant(10, 31)


def test_feed_or_plan_is_the_feed_where_it_speaks_and_the_plan_where_it_is_silent() -> None:
    out = build(rows())
    silent = out.filter(pl.col("feed_known_at").is_null())
    speaks = out.filter(pl.col("feed_known_at").is_not_null())
    assert silent.height > 0
    assert speaks.height > 0
    assert silent["feed_from_plan"].all()
    assert (silent["feed_or_plan_delay_s"] == 0).all()
    assert not speaks["feed_from_plan"].any()
    assert speaks.select(
        (pl.col("feed_or_plan_delay_s").eq_missing(pl.col("feed_delay_s"))).all()
    ).item()
    assert speaks.filter(pl.col("feed_cancelled"))["feed_or_plan_delay_s"].is_null().all()


def test_persistence_or_plan_is_the_current_delay_or_the_plan_before_the_first_stop() -> None:
    out = build(rows())
    started = out.filter(pl.col("current_delay_s").is_not_null())
    not_started = out.filter(pl.col("current_from_plan"))
    passed = out.filter(pl.col("current_delay_s").is_null() & ~pl.col("current_from_plan"))
    assert started.height > 0
    assert not_started.height > 0
    assert started.select(
        (pl.col("current_or_plan_delay_s") == pl.col("current_delay_s")).all()
    ).item()
    assert not started["current_from_plan"].any()
    assert (not_started["current_or_plan_delay_s"] == 0).all()
    assert not_started["current_delay_s"].is_null().all()
    assert passed["current_or_plan_delay_s"].is_null().all()


def test_the_berlin_service_date_is_the_local_date_of_the_first_departure() -> None:
    late_start = synthetic(
        [
            (1, False, instant(23, 30), instant(23, 30), instant(23, 20, 1), True, False),
            (2, True, instant(23, 50), instant(23, 51), instant(23, 40, 2), True, False),
        ]
    )
    out = build(late_start)
    assert out["service_date"].unique().to_list() == [DAY]
    assert out["service_date_berlin"].unique().to_list() == [DAY + timedelta(days=1)]
    raw = rows()
    first = raw.group_by("trip_id").agg(
        pl.coalesce(
            pl.col("initial_scheduled_departure").drop_nulls().first(),
            pl.col("time_schedule").min(),
        )
        .dt.convert_time_zone("Europe/Berlin")
        .dt.date()
        .alias("expected")
    )
    built = build(raw).select(pl.col("trip_id").cast(pl.Int64), "service_date_berlin").unique()
    joined = built.join(first, on="trip_id")
    assert joined.height == built.height
    assert (joined["service_date_berlin"] == joined["expected"]).all()


def test_a_stop_counts_as_passed_only_once_its_reported_minute_has_ended() -> None:
    frame = synthetic(
        [
            (1, False, instant(10, 0), instant(10, 0), instant(9, 50, 7), True, False),
            (2, True, instant(10, 10), instant(10, 10), instant(9, 55, 3), True, False),
        ]
    )
    out = build(frame).filter(pl.col("stop_index") == 2)
    by = {row["horizon_min"]: row for row in out.iter_rows(named=True)}
    assert by[10]["current_delay_s"] is None
    assert by[10]["current_from_plan"] is True
    assert by[5]["current_delay_s"] == 0
    assert by[5]["current_known_at"] == instant(10, 1)
    assert (
        out["current_known_at"].drop_nulls()
        <= out.filter(pl.col("current_known_at").is_not_null())["as_of"]
    ).all()


def test_shards_do_not_change_the_examples() -> None:
    one, counts_one = forecast_sample.day_examples(rows(), DAY, shards=1)
    three, counts_three = forecast_sample.day_examples(rows(), DAY, shards=3)
    assert one.equals(three)
    assert counts_one == counts_three


def test_counts_name_what_was_read_and_left_out() -> None:
    raw = rows()
    _, counts = forecast_sample.day_examples(raw, DAY)
    assert counts["rows_read"] == raw.height
    assert counts["finals_read"] == raw["is_final"].sum()
    assert counts["trips"] == raw["trip_id"].n_unique()
    assert counts["trips_by_category"]["bus"] == 1
    assert counts["arrival_events_without_realtime"] > 0
    for values in counts["by_horizon"].values():
        assert values["feed_delay_without_known_at"] == 0
        assert values["current_delay_without_known_at"] == 0
        assert values["cancelled_without_known_at"] == 0
    on_day = raw.filter(pl.col("update_timestamp").dt.date() == DAY)
    assert len(counts["updates_by_hour"]) == 24
    assert sum(counts["updates_by_hour"]) == on_day.height
    for hour, count in enumerate(counts["updates_by_hour"]):
        assert count == on_day.filter(pl.col("update_timestamp").dt.hour() == hour).height
    planned = raw.filter(pl.col("is_final") & (pl.col("time_schedule").dt.date() == DAY))
    assert sum(counts["planned_by_hour"]) == planned.height


def tar_of(folder: Path, members: dict[str, Path]) -> Path:
    archive = folder / "2025.tar"
    with tarfile.open(archive, "w") as tar:
        for name, path in members.items():
            tar.add(path, arcname=name)
    return archive


def test_members_are_read_by_their_byte_range(tmp_path: Path) -> None:
    other = tmp_path / "other.parquet"
    pl.DataFrame({"a": [1]}).write_parquet(other)
    archive = tar_of(tmp_path, {"2025-11-03.parquet": other, "2025-11-04.parquet": FIXTURE})
    found = bahnvorhersage.members(archive)
    assert sorted(found) == [date(2025, 11, 3), DAY]
    day = bahnvorhersage.read_day(found[DAY])
    assert day.sha256 == hashlib.sha256(FIXTURE.read_bytes()).hexdigest()
    assert day.rows().equals(rows())
    assert (
        day.rows(["trip_id"], pl.col("trip_id") > 0).height
        == rows().filter(pl.col("trip_id") > 0).height
    )


def test_a_rerun_writes_the_same_bytes(tmp_path: Path) -> None:
    inputs = tmp_path / "inputs"
    inputs.mkdir()
    tar_of(inputs, {"2025-11-04.parquet": FIXTURE, "2025-11-05.parquet": FIXTURE})
    hashes = []
    for run, shards in (("a", 1), ("b", 3)):
        out = tmp_path / run
        manifest = forecast_job.run(forecast_job.Request(inputs, DAY, DAY, out, shards=shards))
        assert (
            manifest["days"][0]["member"]["sha256"]
            == hashlib.sha256(FIXTURE.read_bytes()).hexdigest()
        )
        files = [out / "manifest.json", out / "examples" / "2025-11-04.parquet"]
        hashes.append([hashlib.sha256(path.read_bytes()).hexdigest() for path in files])
        assert sorted(path.name for path in (out / "examples").iterdir()) == ["2025-11-04.parquet"]
    assert hashes[0] == hashes[1]
    written = pl.read_parquet(tmp_path / "a" / "examples" / "2025-11-04.parquet")
    assert written.schema == pl.Schema(forecast_sample.SCHEMA)
    clock = crawl_gaps.clock([crawl_gaps.minutes(rows()["update_timestamp"])])
    assert written["crawl_gap"].equals(crawl_gaps.in_gap(clock, written))
    assert manifest["source"]["clock_neighbours"]["before"] is None
    assert manifest["source"]["clock_neighbours"]["after"]["name"] == "2025-11-05.parquet"
    assert manifest["days"][0]["counts"]["examples_in_crawl_gap"] == written["crawl_gap"].sum()
    assert manifest["crawl_gaps"]["rule"]["gap_age_minutes"] == 6
    assert manifest["crawl_gaps"]["scored_by"] == "days_not_degraded"
    assert manifest["crawl_gaps"]["whole_weeks"] == []


def test_the_window_refuses_a_timetable_change() -> None:
    assert forecast_job.timetable_change(2025) == date(2025, 12, 14)
    forecast_job.check_window(date(2025, 11, 3), date(2025, 12, 7))
    for first, last in (
        (date(2025, 12, 1), date(2025, 12, 13)),
        (date(2025, 12, 20), date(2026, 1, 5)),
    ):
        with pytest.raises(forecast_job.WindowError):
            forecast_job.check_window(first, last)
    with pytest.raises(forecast_job.WindowError):
        forecast_job.check_window(date(2025, 11, 5), date(2025, 11, 4))


def test_the_window_refuses_the_autumn_clock_change_night() -> None:
    assert forecast_job.autumn_clock_changes(date(2025, 3, 1), date(2025, 12, 1)) == [
        date(2025, 10, 26)
    ]
    for first, last in (
        (date(2025, 10, 20), date(2025, 10, 26)),
        (date(2025, 10, 25), date(2025, 10, 25)),
        (date(2025, 10, 26), date(2025, 11, 2)),
    ):
        with pytest.raises(forecast_job.WindowError, match="autumn clock change"):
            forecast_job.check_window(first, last)
    forecast_job.check_window(date(2025, 10, 27), date(2025, 12, 7))
    forecast_job.check_window(date(2025, 3, 24), date(2025, 4, 6))
    forecast_job.check_window(date(2025, 10, 13), date(2025, 10, 24))


@pytest.mark.skipif(
    os.environ.get("GERLINES_ARCHIVE_TESTS") != "1" or not ARCHIVE.exists(),
    reason="reads full archive members: set GERLINES_ARCHIVE_TESTS=1 where the 2025 archive is",
)
def test_the_source_notes_sample_day_reproduces() -> None:
    member = bahnvorhersage.members(ARCHIVE)[date(2025, 10, 15)]
    day = bahnvorhersage.read_day(member).rows(["trip_id", "is_final"])
    assert day.height == 6_550_028
    assert day["is_final"].sum() == 1_231_682
    assert day["trip_id"].n_unique() == 53_333


@pytest.mark.skipif(
    importlib.util.find_spec("gerlines_predict") is None, reason="the scorer is not installed"
)
def test_the_scorer_accepts_the_examples() -> None:
    from gerlines_predict.scorer import examples, knowntime  # noqa: PLC0415

    for name, dtype in {**examples.REQUIRED, **examples.OPTIONAL}.items():
        if name in forecast_sample.SCHEMA:
            assert forecast_sample.SCHEMA[name] == dtype, name
    assert set(examples.REQUIRED) <= set(forecast_sample.SCHEMA)
    conformed = examples.conform(build(rows())).collect()
    examples.check_keys(conformed)
    examples.check_feed_or_plan(conformed)
    assert conformed["feed_from_plan"].any()
    checked = knowntime.check(conformed, {})
    assert checked["values_checked"] > 0

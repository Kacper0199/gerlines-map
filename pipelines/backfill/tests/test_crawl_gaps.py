import os
import subprocess
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import polars as pl
import pytest

from gerlines_backfill import bahnvorhersage, crawl_gaps


def at(hour: int, minute: int, second: int = 0, day: int = 4) -> datetime:
    return datetime(2025, 11, day, hour, minute, second, tzinfo=UTC)


def times(*instants: datetime) -> pl.Series:
    return pl.Series("update_timestamp", list(instants), dtype=pl.Datetime("us", "UTC"))


def quiet_quarter() -> pl.DataFrame:
    """Updates every minute from 10:00 to 10:30 (at 30 s), then none until 10:45:10."""
    every = [at(10, minute, 30) for minute in range(31)]
    return crawl_gaps.clock([crawl_gaps.minutes(times(*every, at(10, 45, 10), at(10, 50, 5)))])


def test_an_instant_is_in_a_gap_when_the_newest_update_is_over_six_minutes_old() -> None:
    clock = quiet_quarter()
    instants = [at(9, 59), at(10, 20), at(10, 36), at(10, 37), at(10, 45), at(10, 46)]
    frame = pl.DataFrame({"as_of": instants}, schema={"as_of": pl.Datetime("ms", "UTC")})
    assert crawl_gaps.in_gap(clock, frame).to_list() == [True, False, False, True, True, False]


def test_gaps_are_listed_as_runs_of_whole_minutes() -> None:
    found = crawl_gaps.runs(quiet_quarter(), at(10, 10), at(10, 55))
    assert found == [
        {
            "first": "2025-11-04 10:37",
            "last": "2025-11-04 10:45",
            "minutes": 9,
            "max_age_minutes": 14.5,
        }
    ]


def test_a_member_without_rows_adds_nothing_and_the_newest_never_goes_back() -> None:
    early = crawl_gaps.minutes(times(at(10, 0, 50)))
    late_but_old = crawl_gaps.minutes(times(at(10, 1, 5)))
    clock = crawl_gaps.clock([early, late_but_old, crawl_gaps.minutes(times())])
    assert clock["newest"].to_list() == [at(10, 0, 50), at(10, 1, 5)]


def entry(
    day: str, weekday: str, *, planned: int = 5000, low_hour: int | None = None, gap: int = 0
) -> dict:
    planned_by_hour = [planned] * 24
    updates_by_hour = [50000] * 24
    if low_hour is not None:
        planned_by_hour[low_hour] = planned // 10
    return {
        "service_date": day,
        "weekday": weekday,
        "counts": {
            "planned_by_hour": planned_by_hour,
            "updates_by_hour": updates_by_hour,
            "examples": 1000,
            "examples_in_crawl_gap": gap,
        },
    }


def test_holes_and_degraded_days_follow_the_fixed_thresholds() -> None:
    entries = [
        entry("2025-11-03", "mon"),
        entry("2025-11-04", "tue", low_hour=13),
        entry("2025-11-05", "wed", gap=9),
        entry("2025-11-06", "thu", gap=10),
        entry("2025-11-08", "sat", planned=900, low_hour=3),
    ]
    holes = crawl_gaps.holes(entries)
    assert holes == {"2025-11-04": ["13 UTC planned 500 (median 5,000)"]}
    bad = crawl_gaps.degraded(entries)
    assert sorted(bad) == ["2025-11-04", "2025-11-06"]
    assert bad["2025-11-06"] == ["1.0% of examples in crawl gaps"]


def test_scored_days_are_whole_weeks_without_a_degraded_day() -> None:
    window = [date(2025, 10, 27) + timedelta(days=offset) for offset in range(24)]
    weeks = crawl_gaps.whole_weeks(window, ["2025-11-04"])
    assert weeks[0] == "2025-10-27"
    assert weeks[6] == "2025-11-02"
    assert weeks[7] == "2025-11-10"
    assert len(weeks) == 14
    assert "2025-11-17" not in weeks
    longer = [date(2025, 10, 27) + timedelta(days=offset) for offset in range(42)]
    chosen, how = crawl_gaps.scored_days(longer, ["2025-11-04"])
    assert how == "whole_weeks"
    assert len(chosen) == 35


def test_too_few_whole_weeks_fall_back_to_every_good_day() -> None:
    window = [date(2025, 10, 27) + timedelta(days=offset) for offset in range(42)]
    bad = ["2025-11-02", "2025-11-09", "2025-11-12", "2025-11-30"]
    assert len(crawl_gaps.whole_weeks(window, bad)) == 14
    chosen, how = crawl_gaps.scored_days(window, bad)
    assert how == "days_not_degraded"
    assert len(chosen) == 38
    assert not set(bad) & set(chosen)


def test_the_rule_for_models_keeps_days_with_few_flagged_rows() -> None:
    window = [date(2025, 10, 27) + timedelta(days=offset) for offset in range(42)]
    flagged = {"2025-11-02": 16, "2025-11-09": 331, "2025-11-12": 21, "2025-11-30": 20}
    entries = [
        entry(
            day.isoformat(),
            ("mon", "tue", "wed", "thu", "fri", "sat", "sun")[day.weekday()],
            low_hour=13 if day.isoformat() == "2025-11-30" else None,
            gap=flagged.get(day.isoformat(), 0),
        )
        for day in window
    ]
    left_out, weeks = crawl_gaps.model_days(entries, window)
    assert sorted(left_out) == ["2025-11-09", "2025-11-30"]
    assert left_out["2025-11-09"][0] == "33.1% of examples in crawl gaps"
    assert len(weeks) == 28
    assert weeks[0] == "2025-10-27"
    assert [weeks[i] for i in (7, 14, 21)] == ["2025-11-10", "2025-11-17", "2025-12-01"]
    edge = [entry("2025-11-03", "mon", gap=50), entry("2025-11-04", "tue", gap=51)]
    assert list(crawl_gaps.model_days(edge, [date(2025, 11, 3), date(2025, 11, 4)])[0]) == [
        "2025-11-04"
    ]


def main_checkout() -> Path:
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


ARCHIVE = main_checkout() / "data" / "inputs" / "bahn-vorhersage" / "2026-10-29" / "2025.tar"


def real_clock(*days: date) -> pl.DataFrame:
    listed = bahnvorhersage.members(ARCHIVE)
    tables = [
        crawl_gaps.minutes(
            bahnvorhersage.read_day(listed[day]).rows(["update_timestamp"])["update_timestamp"]
        )
        for day in days
    ]
    return crawl_gaps.clock(tables)


def covers(found: list[dict], first: str, last: str) -> bool:
    return any(run["first"] <= first and run["last"] >= last for run in found)


@pytest.mark.skipif(
    os.environ.get("GERLINES_ARCHIVE_TESTS") != "1" or not ARCHIVE.exists(),
    reason="reads full archive members: set GERLINES_ARCHIVE_TESTS=1 where the 2025 archive is",
)
def test_the_rule_finds_the_known_gaps_of_november_2025() -> None:
    night = crawl_gaps.runs(
        real_clock(date(2025, 11, 11), date(2025, 11, 12), date(2025, 11, 13)),
        at(0, 0, day=12),
        at(4, 0, day=12),
    )
    assert covers(night, "2025-11-12 01:50", "2025-11-12 02:10")
    reach = crawl_gaps.runs(
        real_clock(date(2025, 11, 7), date(2025, 11, 8), date(2025, 11, 9)),
        at(23, 0, day=8),
        at(1, 0, day=9),
    )
    assert covers(reach, "2025-11-09 00:10", "2025-11-09 00:45")
    quiet = crawl_gaps.runs(
        real_clock(date(2025, 11, 3), date(2025, 11, 4), date(2025, 11, 5)),
        at(0, 0),
        at(23, 59),
    )
    assert sum(run["minutes"] for run in quiet) < 10

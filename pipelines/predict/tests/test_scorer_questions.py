import json
from datetime import date, timedelta
from pathlib import Path

import polars as pl
import pytest

from gerlines_predict.scorer import calendar, questions


@pytest.fixture
def outcomes(examples_of, as_of):
    return examples_of(
        6,
        final_delay_s=[359, 360, 960, None, None, 2000],
        cancelled=[False, False, False, True, False, False],
        final_arrival=[
            as_of + timedelta(minutes=5),
            as_of + timedelta(minutes=5),
            as_of + timedelta(minutes=5),
            None,
            None,
            as_of - timedelta(minutes=1),
        ],
    )


def test_thresholds_and_the_default_cancelled_rule(outcomes):
    resolved = questions.resolve(outcomes)
    assert resolved.height == 5
    assert resolved["truth"].to_list() == [5, 6, 16, None, None]
    assert resolved["late_6"].to_list() == [0, 1, 1, 1, None]
    assert resolved["late_16"].to_list() == [0, 0, 1, 1, None]
    assert resolved["void_point"].to_list() == [None, None, None, "cancelled", "unobserved"]
    assert questions.void_counts(resolved) == {
        "void_point": {"cancelled": 1, "unobserved": 1},
        "void_late": {"unobserved": 1},
    }


def test_db_rule_voids_cancelled_stops(outcomes):
    resolved = questions.resolve(outcomes, rule=questions.CancelledRule.VOID)
    assert resolved["late_6"].to_list() == [0, 1, 1, None, None]
    assert resolved["void_late"].to_list() == [None, None, None, "cancelled_db_rule", "unobserved"]


def test_seconds_unit_keeps_seconds(outcomes):
    assert questions.resolve(outcomes, "seconds")["truth"].to_list()[:3] == [359, 360, 960]


def test_a_question_resolved_before_the_forecast_is_not_asked(outcomes):
    asked = questions.resolve(outcomes)
    assert 2000 not in pl.Series(asked["final_delay_s"]).drop_nulls().to_list()


def test_unknown_unit_is_an_error(outcomes):
    with pytest.raises(ValueError, match="hours"):
        questions.resolve(outcomes, "hours")


def test_easter_and_the_timetable_change_dates():
    assert calendar.easter(2025) == date(2025, 4, 20)
    assert calendar.easter(2026) == date(2026, 4, 5)
    assert calendar.easter(2027) == date(2027, 3, 28)
    assert calendar.timetable_change(2024) == date(2024, 12, 15)
    assert calendar.timetable_change(2025) == date(2025, 12, 14)
    assert calendar.timetable_change(2026) == date(2026, 12, 13)


def test_named_days_of_a_winter_window():
    named = calendar.named_days(date(2026, 12, 1), date(2027, 1, 10))
    assert named[date(2026, 12, 13)] == ["timetable_change_week:2026-12-13"]
    assert named[date(2026, 12, 12)] == ["timetable_change_week:2026-12-13"]
    assert date(2026, 12, 20) not in named
    assert named[date(2026, 12, 25)] == ["christmas_new_year_weeks", "public_holiday:christmas_day"]
    assert named[date(2027, 1, 6)] == ["christmas_new_year_weeks"]
    assert date(2027, 1, 7) not in named
    assert len(named) == 8 + 14


def test_excluded_filters_by_reason():
    window = (date(2026, 5, 1), date(2026, 5, 31))
    assert sorted(calendar.excluded(*window)) == [
        date(2026, 5, 1),
        date(2026, 5, 14),
        date(2026, 5, 25),
    ]
    assert calendar.excluded(*window, reasons=(calendar.CHRISTMAS,)) == {}


def test_a_cancellation_known_before_the_forecast_resolves_it(examples_of, as_of):
    frame = examples_of(
        4,
        final_delay_s=None,
        final_arrival=None,
        cancelled=True,
        cancelled_known_at=[
            as_of - timedelta(minutes=5),
            as_of,
            as_of + timedelta(minutes=1),
            None,
        ],
    )
    resolved = questions.resolve(frame)
    assert resolved["stop_index"].to_list() == [2, 3]
    assert resolved["late_6"].to_list() == [1, 1]


def test_the_minute_rule_fixture_is_the_scorers_rule(examples_of):
    fixture = json.loads((Path(__file__).parent / "fixtures" / "minute-rule.json").read_text())
    rows = fixture["rows"]
    assert {359, 360, 959, 960} <= {row["seconds"] for row in rows}
    assert any(row["seconds"] < 0 for row in rows)
    frame = examples_of(len(rows), final_delay_s=[row["seconds"] for row in rows])
    resolved = questions.resolve(frame).sort("stop_index")
    assert resolved["truth"].to_list() == [row["minute_shown"] for row in rows]
    assert resolved["late_6"].to_list() == [int(row["late_6"]) for row in rows]
    assert resolved["late_16"].to_list() == [int(row["late_16"]) for row in rows]
    shown = [row["minute_shown"] for row in rows]
    assert [m >= 6 for m in shown] == [row["late_6"] for row in rows]
    by_seconds = {row["seconds"]: row["minute_shown"] for row in rows}
    assert (by_seconds[-30], by_seconds[-90], by_seconds[359], by_seconds[360]) == (0, -1, 5, 6)
    legacy = questions.resolve(frame, rounding=questions.FLOOR).sort("stop_index")
    floor = dict(zip([row["seconds"] for row in rows], legacy["truth"].to_list(), strict=True))
    assert (floor[-30], floor[-90], floor[359]) == (-1, -2, 5)
    assert legacy["late_6"].to_list() == resolved["late_6"].to_list()

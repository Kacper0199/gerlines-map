from datetime import date, timedelta

import numpy as np
import polars as pl
import pytest

from gerlines_weather.cells import COUNTS, THRESHOLDS
from gerlines_weather.curves import (
    PLACEBO_SHIFT,
    daily,
    decide,
    estimate,
    timetable_change_days,
)
from gerlines_weather.model import MIN_DAYS
from gerlines_weather.sources import CODE

FIRST = date(2026, 1, 1)
SCHEMA = {
    "service_date": pl.Date,
    "stratum": pl.Int16,
    "land": pl.Int8,
    "group": pl.Int8,
    "variable": pl.Int8,
    "bin": pl.Int8,
    **dict.fromkeys(COUNTS, pl.Int32),
}


def _row(day: int, cell: tuple[int, int], counts: tuple[int, int], stratum: int = 0) -> dict:
    (variable, bin_index), (observed, late) = cell, counts
    row = {
        "service_date": FIRST + timedelta(days=day),
        "stratum": stratum,
        "land": 3,
        "group": 1,
        "variable": variable,
        "bin": bin_index,
        "planned": observed + 10,
        "cancelled": 10,
        "observed": observed,
        "school": 0,
    }
    for t in THRESHOLDS:
        row[f"ge{t}"] = observed if t == 0 else (late if t >= 6 else observed // 2)
    return row


def _synthetic(days: int, effect: float, *, short_bin_days: int = 3) -> dict[int, pl.DataFrame]:
    rng = np.random.default_rng(5)
    gust = CODE["gust"]
    frames = {}
    for shift, size in ((0, effect), (PLACEBO_SHIFT, 0.0)):
        rows = []
        for day in range(days):
            stratum = day % 3
            harsh = (day // 10) % 2 == 0
            for bin_index, share in ((0, 0.1), (3, 0.1 + size)):
                if bin_index == 3 and not harsh:
                    continue
                observed = 600
                late = int(rng.binomial(observed, share))
                rows.append(_row(day, (gust, bin_index), (observed, late), stratum))
            if day < short_bin_days:
                rows.append(_row(day, (gust, 4), (2000, 300), stratum))
        frames[shift] = pl.DataFrame(rows, schema=SCHEMA)
    return frames


def _loader(frames: dict[int, pl.DataFrame]):
    def load(shift: int, group: int, code: int) -> pl.DataFrame:
        return frames[shift].filter((pl.col("group") == group) & (pl.col("variable") == code))

    return load


def _days(count: int) -> list[date]:
    return [FIRST + timedelta(days=offset) for offset in range(count)]


def _gust_rows(frame: pl.DataFrame, scope: str = "DE") -> dict[int, dict]:
    part = frame.filter(
        (pl.col("scope") == scope)
        & (pl.col("variable") == "gust")
        & (pl.col("group") == "regional")
    )
    return {row["bin"]: row for row in part.iter_rows(named=True)}


def test_a_clear_harsh_bin_is_allowed_and_carries_every_interval():
    frame = estimate(_loader(_synthetic(40, 0.15)), _days(40), (30, 1, 7))
    rows = _gust_rows(frame)
    harsh = rows[3]
    assert harsh["primary"]
    assert harsh["shown"]
    assert harsh["diff_late6_adjusted"] == pytest.approx(0.15, abs=0.03)
    assert harsh["diff_late6_adjusted_nw_low"] > 0
    assert harsh["diff_late6_adjusted_block_low"] > 0
    assert harsh["paired_diff_late6_adjusted_nw_low"] > 0
    assert harsh["placebo_diff_late6_adjusted"] == pytest.approx(0.0, abs=0.03)
    assert harsh["holm_p"] < 0.05
    assert harsh["effective_seasons"] == pytest.approx(1.0)
    assert harsh["gates_failed"] == "robustness"
    assert not harsh["allowed"]
    assert harsh["days"] == 20
    assert harsh["kish_days"] == pytest.approx(20.0)
    assert harsh["spells"] == 2
    assert harsh["episodes"] == 2
    assert harsh["effective_episodes"] == pytest.approx(2.0)
    assert harsh["valid_draws"] == 1.0


def test_bins_under_the_minimum_days_are_missing_but_keep_their_counts():
    frame = estimate(_loader(_synthetic(40, 0.15)), _days(40), (10, 1, 7))
    short = _gust_rows(frame)[4]
    assert short["observed"] == 6000
    assert short["days"] == 3 < MIN_DAYS
    assert not short["shown"]
    assert short["diff_late6_adjusted"] is None
    assert not short["allowed"]


def test_no_effect_is_not_allowed():
    frame = estimate(_loader(_synthetic(40, 0.0)), _days(40), (10, 1, 7))
    assert not _gust_rows(frame)[3]["allowed"]


def test_rerun_with_the_same_seed_is_identical():
    frames = _synthetic(25, 0.1)
    first = estimate(_loader(frames), _days(25), (8, 3, 7))
    second = estimate(_loader(frames), _days(25), (8, 3, 7))
    assert first.equals(second)


def test_holm_runs_over_every_primary_row_and_names_failed_gates():
    frame = pl.DataFrame(
        {
            "primary": [True, True, False, True, True, True],
            "shown": [True, True, True, False, True, True],
            "days": [30] * 6,
            "kish_days": [25.0, 25.0, 25.0, 25.0, 12.0, 25.0],
            "effective_episodes": [3.0, 3.0, 3.0, 3.0, 3.0, 1.0],
            "diff_late6_adjusted_nw_p": [0.01, 0.02, 0.001, 0.001, 0.0001, 0.001],
            "diff_late6_adjusted_nw_low": [0.1] * 6,
            "diff_late6_adjusted_block_low": [0.1] * 6,
            "paired_diff_late6_adjusted_nw_low": [0.1, -0.1, 0.1, 0.1, 0.1, 0.1],
            "paired_diff_late6_adjusted_block_low": [0.1] * 6,
        }
    )
    decided = decide(frame)
    holm_p = decided["holm_p"].to_list()
    assert holm_p[2] is None
    assert [holm_p[i] for i in (0, 1, 3, 4, 5)] == pytest.approx([0.03, 0.04, 1.0, 0.0005, 0.004])
    assert decided["allowed"].to_list() == [True, False, False, False, False, False]
    assert decided["gates_failed"].to_list() == [
        "",
        "placebo_newey_west",
        None,
        "shown holm",
        "effective_days",
        "effective_episodes",
    ]


def test_one_episode_fails_the_episode_gate():
    frames = _synthetic(40, 0.15)
    frames = {
        shift: frame.filter(
            (pl.col("bin") != 3) | (pl.col("service_date") < FIRST + timedelta(days=20))
        )
        for shift, frame in frames.items()
    }
    harsh = _gust_rows(estimate(_loader(frames), _days(40), (10, 1, 7)))[3]
    assert harsh["episodes"] == 1
    assert harsh["effective_episodes"] == pytest.approx(1.0)
    assert "effective_episodes" in harsh["gates_failed"]
    assert not harsh["allowed"]


def test_timetable_change_window_and_daily_flag():
    window = timetable_change_days()
    assert window[0] == date(2025, 12, 11)
    assert window[-1] == date(2025, 12, 17)
    rows = [
        {**_row(0, (0, 5), (100, 10)), "service_date": date(2025, 12, 14)},
        {**_row(0, (0, 5), (100, 10)), "service_date": date(2025, 12, 20)},
    ]
    days = daily(pl.DataFrame(rows, schema=SCHEMA).lazy())
    assert days["timetable_change"].to_list() == [True, False]
    assert days["late6_share"].to_list() == pytest.approx([0.1, 0.1])

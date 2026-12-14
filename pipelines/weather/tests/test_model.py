from datetime import date, timedelta

import numpy as np
import polars as pl
import pytest

from gerlines_weather.cells import COUNTS, THRESHOLDS
from gerlines_weather.model import (
    GERMANY,
    METRICS,
    CurveRows,
    _adjusted,
    all_metrics,
    bootstrap,
    curve_metrics,
    day_influence,
    day_weights,
    episodes,
    grouped_median,
    holm,
    interval,
    kish,
    newey_west_se,
    spells,
    to_slice,
)
from gerlines_weather.strata import STRATA

LATE6 = METRICS.index("late6_adjusted")
LATE6_RAW = METRICS.index("late6_unadjusted")
DIFF6 = METRICS.index("diff_late6_adjusted")
MEDIAN_ADJ = METRICS.index("median_min_adjusted")


def test_grouped_median_interpolates_inside_the_minute():
    survival = np.array([1.0, 0.8, 0.4, 0.1, 0.0])
    assert grouped_median(survival, (0, 1, 2, 3, 4)) == pytest.approx(0.5 + 0.3 / 0.4)


def test_grouped_median_spreads_mass_over_a_wide_step():
    survival = np.array([1.0, 0.6, 0.4])
    assert grouped_median(survival, (0, 20, 30)) == pytest.approx(19.5 + 10 * 0.1 / 0.2)


def test_grouped_median_is_missing_outside_the_thresholds():
    assert np.isnan(grouped_median(np.full(len(THRESHOLDS), 0.9)))
    assert np.isnan(grouped_median(np.array([0.4, *[0.0] * (len(THRESHOLDS) - 1)])))


def _confounded(effects: np.ndarray, base: np.ndarray, mix: np.ndarray, size: float = 1e5):
    weights = mix * size
    outcomes = (weights * (base[:, None] + effects[None, :]))[None]
    return weights, outcomes


def test_adjusted_recovers_bin_effects_that_the_raw_shares_confound():
    base = np.array([0.10, 0.30, 0.50])
    effects = np.array([0.0, 0.05, 0.10])
    mix = np.array([[0.8, 0.15, 0.05], [0.3, 0.4, 0.3], [0.05, 0.15, 0.8]])
    weights, outcomes = _confounded(effects, base, mix)
    adjusted = _adjusted(weights, outcomes, reference=0)[:, 0]
    np.testing.assert_allclose(adjusted - adjusted[0], effects, atol=1e-9)
    raw = outcomes[0].sum(axis=0) / weights.sum(axis=0)
    assert raw[2] - raw[0] > 0.3


def test_adjusted_equals_raw_without_calendar_contrast():
    weights = np.array([[100.0, 300.0, 50.0]])
    outcomes = np.array([[[10.0, 90.0, 40.0]]])
    raw = outcomes[0, 0] / weights[0]
    np.testing.assert_allclose(_adjusted(weights, outcomes, 0)[:, 0], raw)


def test_a_bin_sharing_no_stratum_with_the_reference_stays_missing():
    weights = np.array([[100.0, 100.0, 0.0], [0.0, 0.0, 100.0]])
    outcomes = (weights * 0.2)[None]
    adjusted = _adjusted(weights, outcomes, 0)[:, 0]
    assert np.isfinite(adjusted[:2]).all()
    assert np.isnan(adjusted[2])


def _sums(weights: np.ndarray, late: np.ndarray, cancel_share: float = 0.02) -> np.ndarray:
    strata, bins = weights.shape
    sums = np.zeros((len(COUNTS), strata, bins))
    sums[COUNTS.index("planned")] = weights / (1 - cancel_share)
    sums[COUNTS.index("cancelled")] = weights / (1 - cancel_share) * cancel_share
    sums[COUNTS.index("observed")] = weights
    for t in THRESHOLDS:
        share = np.clip(0.9 - 0.12 * t, 0, 1) if t < 6 else late
        sums[COUNTS.index(f"ge{t}")] = weights * share
    return sums


def test_curve_metrics_reports_levels_and_differences_to_the_reference():
    weights = np.array([[1000.0, 500.0], [500.0, 1000.0]])
    late = np.array([[0.05, 0.15], [0.1, 0.2]])
    metrics = curve_metrics(_sums(weights, late), reference=0)
    assert metrics[1, DIFF6] == pytest.approx(0.1)
    assert metrics[0, DIFF6] == 0
    assert metrics[1, LATE6_RAW] - metrics[0, LATE6_RAW] > 0.1
    assert np.isfinite(metrics[:, MEDIAN_ADJ]).all()


def _cells(days: int = 20) -> pl.DataFrame:
    rng = np.random.default_rng(7)
    rows = []
    first = date(2026, 1, 1)
    for offset in range(days):
        for land in (0, 3):
            for bin_index in range(3):
                observed = int(rng.integers(50, 150))
                late = int(observed * (0.1 + 0.05 * bin_index))
                row = {
                    "service_date": first + timedelta(days=offset),
                    "stratum": offset % 5,
                    "land": land,
                    "group": 1,
                    "variable": 1,
                    "bin": bin_index,
                    "planned": observed + 2,
                    "cancelled": 2,
                    "observed": observed,
                    "school": 0,
                }
                for t in THRESHOLDS:
                    row[f"ge{t}"] = observed if t == 0 else (late if t >= 6 else observed // 2)
                rows.append(row)
    return pl.DataFrame(rows).with_columns(
        pl.col(["land", "group", "variable", "bin"]).cast(pl.Int8),
        pl.col("stratum").cast(pl.Int16),
    )


def _parts(cells: pl.DataFrame) -> tuple[list, list]:
    days = sorted(cells["service_date"].unique().to_list())
    index = {day: i for i, day in enumerate(days)}
    return days, [to_slice(cells, index, 1, 1)]


def test_all_metrics_pools_lands_for_germany():
    cells = _cells()
    days, parts = _parts(cells)
    metrics = all_metrics(parts, np.ones(len(days)))
    germany = metrics[1, 1, GERMANY, :3, DIFF6]
    assert germany[0] == 0
    assert germany[1] == pytest.approx(0.05, abs=0.01)
    assert np.isnan(metrics[0, 1, GERMANY, 0, DIFF6])
    assert np.isnan(metrics[1, 0, GERMANY, 0, DIFF6])


def test_bootstrap_is_reproducible_with_a_seed():
    days, parts = _parts(_cells())
    first = bootstrap(parts, len(days), 3, seed=1)
    second = bootstrap(parts, len(days), 3, seed=1)
    np.testing.assert_array_equal(first, second)


def test_day_weights_draw_whole_blocks():
    rng = np.random.default_rng(0)
    single = day_weights(30, rng)
    assert single.sum() == 30
    weekly = day_weights(28, rng, block=7)
    assert weekly.sum() == 28
    assert all(len(set(weekly[i : i + 7])) == 1 for i in range(0, 28, 7))


def _curve(cells: pl.DataFrame, outcome: str, weight: str) -> tuple[CurveRows, int]:
    days = sorted(cells["service_date"].unique().to_list())
    index = {day: i for i, day in enumerate(days)}
    rows = CurveRows(
        np.array([index[d] for d in cells["service_date"].to_list()]),
        cells["land"].to_numpy().astype(np.int64) * STRATA + cells["stratum"].to_numpy(),
        cells["bin"].to_numpy().astype(np.int64),
        cells[weight].to_numpy().astype(np.float64),
        cells[outcome].to_numpy().astype(np.float64),
    )
    return rows, len(days)


def test_day_influence_gives_the_same_difference_as_the_fit():
    cells = _cells()
    rows, days = _curve(cells, "ge6", "observed")
    found = day_influence(rows, (days, 3, 0))
    _, parts = _parts(cells)
    metrics = all_metrics(parts, np.ones(days))[1, 1, GERMANY, :3, DIFF6]
    np.testing.assert_allclose(found.difference, metrics, atol=1e-9)
    assert found.per_day.shape == (days, 3)
    np.testing.assert_allclose(found.per_day.sum(axis=0)[1:], 0.0, atol=1e-6)


def test_day_influence_matches_a_leave_one_day_out_change():
    cells = _cells(days=30)
    rows, days = _curve(cells, "ge6", "observed")
    found = day_influence(rows, (days, 3, 0))
    first = min(cells["service_date"].unique().to_list())
    rest = cells.filter(pl.col("service_date") != first)
    rows_rest, days_rest = _curve(rest, "ge6", "observed")
    without = day_influence(rows_rest, (days_rest, 3, 0))
    change = found.difference - without.difference
    np.testing.assert_allclose(change[1:], found.per_day[0, 1:], atol=2e-3)


def test_newey_west_with_lag_zero_is_the_plain_sum_of_squares():
    terms = np.array([1.0, -2.0, 0.5, 0.5])
    assert newey_west_se(terms, lag=0) == pytest.approx(
        np.sqrt(((terms - terms.mean()) ** 2).sum())
    )
    together = np.array([1.0, 1.0, -1.0, -1.0, 1.0, 1.0, -1.0, -1.0])
    assert newey_west_se(together, lag=1) > newey_west_se(together, lag=0)


def test_interval_puts_p_at_005_on_its_end():
    low, high, p = interval(2.0, 1.0, 1000)
    assert low > 0
    _, _, at_end = interval(1.0, 1.0 / ((high - 2.0) / 1.0), 1000)
    assert at_end == pytest.approx(0.05, abs=1e-9)
    assert p < 0.05


def test_holm_steps_down_and_keeps_order():
    assert holm([0.01, 0.04, 0.03]) == pytest.approx([0.03, 0.06, 0.06])


def test_spells_and_kish():
    days = [
        date(2026, 1, 1),
        date(2026, 1, 2),
        date(2026, 1, 5),
        date(2026, 1, 7),
        date(2026, 1, 8),
    ]
    assert spells(days) == 3
    assert kish(np.array([10.0, 10.0, 10.0])) == pytest.approx(3.0)
    assert kish(np.array([100.0, 1.0])) < 1.1


def test_episodes_merge_days_at_most_seven_days_apart():
    per_day = {
        date(2026, 1, 1): 10.0,
        date(2026, 1, 8): 10.0,
        date(2026, 1, 16): 30.0,
        date(2026, 3, 1): 30.0,
    }
    assert episodes(per_day) == [20.0, 30.0, 30.0]
    assert kish(np.array(episodes(per_day))) == pytest.approx(80.0**2 / (400 + 900 + 900))
    assert episodes({}) == []

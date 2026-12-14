import math
from datetime import date, timedelta

import numpy as np
import polars as pl
import pytest

from gerlines_predict.scorer import engine, intervals
from gerlines_predict.scorer.scores import Model


def reviewer_newey_west(x: np.ndarray, lag: int) -> float:
    c = x.size
    d = x - x.mean()
    s = d @ d / c
    for k in range(1, lag + 1):
        s += 2 * (1 - k / (lag + 1)) * (d[k:] @ d[:-k]) / c
    return math.sqrt(s / c)


def test_pseudo_values_of_a_mean_are_the_daily_values():
    rng = np.random.default_rng(3)
    daily = 1.9 + rng.normal(0, 0.06, 30)
    sums = np.column_stack([np.full(30, 1000.0), daily * 1000])
    estimate = sums[:, 1].sum() / sums[:, 0].sum()
    loo = intervals.without_each_day(sums)
    pseudo = intervals.pseudo_values(estimate, loo[:, 1] / loo[:, 0])
    assert pseudo == pytest.approx(daily)
    low, high = intervals.newey_west(estimate, loo[:, 1] / loo[:, 0], 0.95)
    half = intervals.fixed_b_quantile(0.95, 4 / 30) * reviewer_newey_west(daily, 3)
    assert (low, high) == pytest.approx((estimate - half, estimate + half))


PUBLISHED_975 = {0.02: 2.018, 0.04: 2.072, 0.06: 2.125, 0.1: 2.235, 0.14: 2.355, 0.2: 2.553}


def test_fixed_b_quantiles_match_the_published_table_and_invert_to_p_values():
    for b, published in PUBLISHED_975.items():
        assert intervals.fixed_b_quantile(0.95, b) == pytest.approx(published, abs=0.02)
    assert intervals.fixed_b_quantile(0.95, 0.0) == pytest.approx(1.95996, abs=1e-5)
    assert intervals.fixed_b(20) == 0.2
    for b in (0.01, 0.1, 0.2, 0.5, 1.0):
        quantiles = intervals.fixed_b_quantiles(b)
        assert quantiles == sorted(quantiles)
        for level in (0.3, 0.5, 0.9, 0.95, 0.993, 0.999, 0.9999):
            p = intervals.fixed_b_p(intervals.fixed_b_quantile(level, b), b)
            assert p == pytest.approx(1 - level, rel=1e-6, abs=1e-9)
    assert intervals.critical_value(0.95, 30, lag=0) == pytest.approx(2.045, abs=0.001)


def test_block_weights_draw_whole_windows_of_consecutive_days():
    weights = intervals.block_weights(30, 200, 11)
    assert weights.shape == (200, 30)
    assert (weights.sum(axis=1) == 30).all()
    assert intervals.block_weights(30, 200, 11) is weights


def test_a_two_sided_p_value_matches_the_interval():
    rng = np.random.default_rng(5)
    loo = 0.1 + rng.normal(0, 0.01, 25)
    estimate = 0.1
    low, high = intervals.newey_west(estimate, loo, 0.95)
    p = intervals.newey_west_p(estimate, loo)
    assert (p < 0.05) == (low > 0 or high < 0)


def test_day_clusters_decide_by_newey_west_and_print_the_block_view():
    rng = np.random.default_rng(9)
    size = 6_000
    truth = rng.integers(-2, 20, size)
    first = date(2026, 9, 1)
    frame = pl.DataFrame(
        {
            "service_date": [first + timedelta(days=int(d)) for d in rng.integers(0, 28, size)],
            "trip_id": [f"t{i}" for i in range(size)],
            "truth": truth,
            "good": truth + rng.integers(-1, 2, size),
            "bad": truth + rng.integers(-4, 5, size),
        }
    )
    block = engine.Block("b", (Model("good"), Model("bad")), ("good", "bad"), ("bad",), ((),))
    cell = engine.evaluate(frame, block, engine.Options(replicates=200, min_pairs=100))["slices"][
        "all"
    ][0]
    assert cell["status"]["intervals"] == intervals.DECISION
    value, low, high = cell["differences"]["good"]["bad"]["mae"]
    assert low < value < high < 0
    second = cell["differences_second"]["good"]["bad"]["mae"]
    assert second[0] < value < second[1]
    assert set(cell["scores_second"]["good"]) >= {"mae", "median_error"}
    few = engine.evaluate(
        frame.filter(pl.col("service_date") < first + timedelta(days=10)),
        block,
        engine.Options(replicates=50, min_pairs=100),
    )["slices"]["all"][0]
    assert few["status"]["intervals"] == engine.BELOW
    assert few["differences"]["good"]["bad"]["mae"][1] is None

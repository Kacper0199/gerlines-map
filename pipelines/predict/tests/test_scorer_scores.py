from datetime import date, timedelta

import numpy as np
import polars as pl
import pytest

from gerlines_predict.scorer import bootstrap, engine, scores
from gerlines_predict.scorer.scores import Model

RNG_SEED = 20261112


def scored(frame: pl.DataFrame, model: Model, tick: int = 60) -> dict[str, float]:
    stats = scores.statistics(model, tick)
    sums = frame.select(expr.sum().alias(name) for name, expr in stats.items())
    totals = {name: np.array([float(sums[name][0])]) for name in sums.columns}
    return {name: float(value[0]) for name, value in scores.scores(model, totals, tick).items()}


def chance_frame(rng, size: int, truth_p: np.ndarray, forecast: np.ndarray) -> pl.DataFrame:
    outcome = (rng.random(size) < truth_p).astype(np.int8)
    return pl.DataFrame(
        {"truth": np.zeros(size, dtype=np.int64), "late_6": outcome, "m_p6": forecast}
    )


def test_a_perfect_forecast_scores_best():
    truth = np.arange(-3, 40, dtype=np.int64)
    frame = pl.DataFrame(
        {
            "truth": truth,
            "m": truth,
            "m_q50": truth,
            "m_q80": truth,
            "late_6": (truth >= 6).astype(np.int8),
            "m_p6": (truth >= 6).astype(np.float64),
        }
    )
    model = Model("m", quantiles=(50, 80), thresholds=(6,))
    perfect = scored(frame, model)
    worse = scored(
        frame.with_columns(
            (pl.col("m") + 1).alias("m"),
            (pl.col("m_q50") - 1).alias("m_q50"),
            (pl.col("m_q80") + 2).alias("m_q80"),
            (1 - pl.col("m_p6")).alias("m_p6"),
        ),
        model,
    )
    assert perfect["mae"] == 0
    assert perfect["pinball_q50"] == 0
    assert perfect["pinball_q80"] == 0
    assert perfect["brier_p6"] == 0
    assert perfect["logloss_p6"] == pytest.approx(-np.log(1 - scores.LOG_FLOOR))
    for name in ("mae", "pinball_q50", "pinball_q80", "brier_p6", "logloss_p6"):
        assert worse[name] > perfect[name]


@pytest.mark.parametrize("distortion", [0.6, 0.8, 1.25, 1.6])
def test_brier_and_log_score_are_proper_on_simulated_data(distortion):
    rng = np.random.default_rng(RNG_SEED)
    size = 200_000
    p = rng.beta(2, 3, size)
    honest = chance_frame(rng, size, p, p)
    logit = np.log(p / (1 - p)) * distortion
    bent = honest.with_columns(pl.Series("m_p6", 1 / (1 + np.exp(-logit))))
    model = Model("m", point=False, thresholds=(6,))
    a, b = scored(honest, model), scored(bent, model)
    assert a["brier_p6"] < b["brier_p6"]
    assert a["logloss_p6"] < b["logloss_p6"]


@pytest.mark.parametrize("level", [10, 50, 80, 90])
def test_pinball_is_minimised_by_the_true_quantile(level):
    rng = np.random.default_rng(RNG_SEED + level)
    truth = np.round(rng.gamma(1.5, 3.0, 100_000)).astype(np.int64)
    true_q = int(np.quantile(truth, level / 100, method="inverted_cdf"))
    losses = {}
    for shift in (-3, -1, 0, 1, 3):
        frame = pl.DataFrame({"truth": truth, f"m_q{level}": np.full(truth.size, true_q + shift)})
        losses[shift] = scored(frame, Model("m", point=False, quantiles=(level,)))[
            f"pinball_q{level}"
        ]
    assert min(losses, key=losses.get) == 0


def test_brier_decomposition_adds_up_and_vanishes_within_constant_bins():
    rng = np.random.default_rng(RNG_SEED)
    size = 50_000
    p = rng.random(size)
    frame = chance_frame(rng, size, p, p)
    model = Model("m", point=False, thresholds=(6,))
    out = scored(frame, model)
    total = (
        out["reliability_p6"] - out["resolution_p6"] + out["uncertainty_p6"] + out["within_bin_p6"]
    )
    assert total == pytest.approx(out["brier_p6"], abs=1e-12)
    centres = (np.floor(p * 10) + 0.5) / 10
    binned = scored(frame.with_columns(pl.Series("m_p6", centres)), model)
    assert abs(binned["within_bin_p6"]) < 1e-9
    assert binned["reliability_p6"] < 0.001


def test_wis_and_central_cover_from_symmetric_quantiles():
    frame = pl.DataFrame(
        {
            "truth": [0, 5, 10],
            "m": [4, 4, 4],
            "m_q10": [1, 1, 1],
            "m_q50": [4, 4, 4],
            "m_q90": [8, 8, 8],
        }
    )
    out = scored(frame, Model("m", quantiles=(10, 50, 90)))
    pin = {
        10: np.mean([0.9 * 1, 0.1 * 4, 0.1 * 9]),
        50: np.mean([0.5 * 4, 0.5 * 1, 0.5 * 6]),
        90: np.mean([0.1 * 8, 0.1 * 3, 0.9 * 2]),
    }
    assert out["wis"] == pytest.approx((pin[10] + pin[50] + pin[90]) / 1.5)
    assert out["cover_c10"] == pytest.approx(1 / 3)
    assert out["width_q90"] == pytest.approx(4.0)


def test_seconds_ticks_report_minutes():
    frame = pl.DataFrame({"truth": [90, 30], "m": [60, 60]})
    out = scored(frame, Model("m"), tick=1)
    assert out["mae"] == pytest.approx(0.5)
    assert out["within2"] == 1.0


def test_bootstrap_draws_reproduce_the_legacy_sampler():
    sums = np.array([[1, 2], [3, 4], [5, 6]], dtype=np.int64)
    drawn = bootstrap.draws(sums, replicates=4, seed=7)
    for replicate in range(4):
        rows = (
            pl.DataFrame({"a": [1, 3, 5], "b": [2, 4, 6]})
            .sample(n=3, with_replacement=True, seed=7 + replicate)
            .sum()
        )
        assert drawn[replicate].tolist() == [rows["a"][0], rows["b"][0]]
    assert bootstrap.cut(2000, 0.95) == (50, 1949)


def calibration_frame(size: int, days: int, bend: float, seed: int) -> pl.DataFrame:
    rng = np.random.default_rng(seed)
    p = rng.uniform(0.02, 0.98, size)
    outcome = (rng.random(size) < p).astype(np.int8)
    logit = np.log(p / (1 - p)) * bend
    forecast = 1 / (1 + np.exp(-logit))
    first = date(2026, 9, 1)
    return pl.DataFrame(
        {
            "service_date": [first + timedelta(days=int(d)) for d in rng.integers(0, days, size)],
            "trip_id": [f"t{i}" for i in range(size)],
            "truth": np.zeros(size, dtype=np.int64),
            "late_6": outcome,
            "m": np.zeros(size, dtype=np.int64),
            "m_p6": forecast,
        }
    )


@pytest.mark.parametrize(
    ("bend", "verdict"), [(1.0, "calibrated"), (1.6, "miscalibrated"), (0.6, "miscalibrated")]
)
def test_miscalibration_is_reported_at_twenty_thousand_pairs_over_thirty_days(bend, verdict):
    frame = calibration_frame(20_000, 30, bend, RNG_SEED)
    block = engine.Block("b", (Model("m", thresholds=(6,)),), ("m",), slices=((),))
    options = engine.Options(replicates=400, min_pairs=1000, min_bin=500)
    cell = engine.evaluate(frame, block, options)["slices"]["all"][0]
    table = cell["calibration"]["m"]["p6"]
    assert table["verdict"] == verdict
    assert table["shown_bins"] >= 8
    assert bool(table["flagged_bins"]) == (verdict == "miscalibrated")


def test_minimum_samples_hide_scores_and_keep_counts():
    frame = calibration_frame(300, 10, 1.0, RNG_SEED)
    block = engine.Block("b", (Model("m", thresholds=(6,)),), ("m",), slices=((),))
    cell = engine.evaluate(frame, block, engine.Options(replicates=50, min_pairs=400))["slices"][
        "all"
    ][0]
    assert cell["point_pairs"] == 300
    assert cell["rows"] == 300
    assert cell["status"]["point"] == engine.BELOW
    assert cell["status"]["p6"] == engine.BELOW
    assert cell["scores"]["m"] == {}
    assert cell["calibration"] == {}


def test_paired_differences_and_intervals_by_day():
    rng = np.random.default_rng(RNG_SEED)
    size = 6_000
    truth = rng.integers(-2, 20, size)
    first = date(2026, 9, 1)
    frame = pl.DataFrame(
        {
            "service_date": [first + timedelta(days=int(d)) for d in rng.integers(0, 20, size)],
            "trip_id": [f"t{i % 900}" for i in range(size)],
            "truth": truth,
            "good": truth + rng.integers(-1, 2, size),
            "bad": truth + rng.integers(-4, 5, size),
        }
    )
    block = engine.Block(
        "b", (Model("good"), Model("bad")), ("good", "bad"), ("bad",), slices=((),)
    )
    cell = engine.evaluate(frame, block, engine.Options(replicates=300, min_pairs=100))["slices"][
        "all"
    ][0]
    value, low, high = cell["differences"]["good"]["bad"]["mae"]
    assert value < 0
    assert low <= value <= high < 0
    assert cell["clusters"] == 20
    skill = cell["skill"]["good"]["bad"]["mae"]
    assert skill[0] == pytest.approx(
        1 - cell["scores"]["good"]["mae"][0] / cell["scores"]["bad"]["mae"][0]
    )
    assert cell["scores"]["good"]["median_abs_error"][0] in (0.0, 1.0)
    assert cell["scores"]["good"]["median_error"][1] is not None


@pytest.mark.parametrize(
    ("df", "p", "exact"),
    [(4, 0.9975, 5.5976), (9, 0.975, 2.2622), (29, 0.9975, 3.0381), (100, 0.9975, 2.8707)],
)
def test_t_quantiles_match_the_tables(df, p, exact):
    assert engine.t_quantile(p, df) == pytest.approx(exact, abs=0.03 if df < 9 else 2e-4)


@pytest.mark.parametrize(
    ("df", "p", "exact"),
    [
        (1, 0.975, 12.706204736174698),
        (2, 0.975, 4.302652729749464),
        (3, 0.975, 3.182446305284263),
        (3, 0.995, 5.840909309733349),
        (1, 0.025, -12.706204736174698),
    ],
)
def test_t_quantiles_below_four_degrees_are_exact(df, p, exact):
    assert engine.t_quantile(p, df) == pytest.approx(exact, rel=1e-9)


def test_one_day_falls_back_to_wilson_intervals():
    frame = calibration_frame(5_000, 1, 1.0, RNG_SEED)
    block = engine.Block("b", (Model("m", thresholds=(6,)),), ("m",), slices=((),))
    options = engine.Options(replicates=20, min_pairs=1000, min_bin=200)
    table = engine.evaluate(frame, block, options)["slices"]["all"][0]["calibration"]["m"]["p6"]
    assert {row["gap_basis"] for row in table["bins"] if row["status"] == "ok"} == {"wilson"}


def test_no_log_loss_comparison_against_a_hard_event():
    frame = calibration_frame(5_000, 25, 1.0, RNG_SEED).with_columns(
        pl.col("m").alias("hard"), (pl.col("m_p6") > 0.5).cast(pl.Float64).alias("hard_p6")
    )
    block = engine.Block(
        "b",
        (Model("m", point=False, thresholds=(6,)), Model("hard", point=False, thresholds=(6,))),
        ("m", "hard"),
        ("hard",),
        slices=((),),
        hard_events=("hard",),
    )
    cell = engine.evaluate(frame, block, engine.Options(replicates=20, min_pairs=100))["slices"][
        "all"
    ][0]
    assert "brier_p6" in cell["differences"]["m"]["hard"]
    assert "logloss_p6" not in cell["differences"]["m"]["hard"]
    assert "logloss_p6" not in cell["skill"]["m"]["hard"]
    assert "logloss_p6" in cell["scores"]["hard"]


def test_null_labels_form_an_unknown_cell_and_empty_slices_are_missing(examples_of):
    from gerlines_predict.scorer import questions, references, run  # noqa: PLC0415

    frame = examples_of(
        30,
        feed_delay_s=[None] * 10 + [400] * 20,
        feed_known_at=[None] * 10 + [examples_of(1)["feed_known_at"][0]] * 20,
        source=None,
    )
    scored = questions.resolve(frame).with_columns(
        *references.persistence(frame, 60, (6, 16)), *references.feed(frame, 60, (6, 16))
    )
    block = engine.Block(
        "b", (Model("b0"),), ("b0",), slices=(("land",), ("feed_band",), ("source",))
    )
    out = engine.evaluate(scored, block, engine.Options(replicates=10, min_pairs=5))
    assert [(c["cell"]["land"], c["point_pairs"]) for c in out["slices"]["land"]] == [
        ("unknown", 30)
    ]
    assert [(c["cell"]["feed_band"], c["point_pairs"]) for c in out["slices"]["feed_band"]] == [
        ("6_15", 20),
        ("unknown", 10),
    ]
    empty = engine.evaluate(scored.head(0), block, engine.Options(replicates=10, min_pairs=5))
    assert empty["empty_slices"] == ["land", "feed_band", "source"]
    text = run.markdown({"point": empty, "chances": empty}, ["b0"])
    assert "Missing: no rows in this slice." in text


def test_a_skill_against_a_zero_score_is_undefined_and_the_writer_names_any_infinity():
    from gerlines_predict.scorer import manifest  # noqa: PLC0415

    assert engine.skill_estimate(1.0, 0.0) is None
    assert engine.skill_reason(0.0, None, None) == engine.SKILL_UNDEFINED
    assert engine.skill_reason(2.0, np.array([1.0, 0.0, 2.0]), None) == engine.SKILL_NO_INTERVAL
    assert engine.skill_reason(2.0, np.array([1.0, 2.0]), np.array([0.5])) is None
    assert engine.combined(np.array([1.0]), np.array([0.0]), "skill") is None
    document = {
        "blocks": {"point": {"slices": {"band": [{"cell": {"band": "1_5"}, "x": [1.0, -np.inf]}]}}}
    }
    with pytest.raises(manifest.NonFiniteError, match=r"slices\.band\[1_5\]\.x\[1\]"):
        manifest.dumps(document)
    with pytest.raises(manifest.NonFiniteError, match="nan"):
        manifest.dumps({"nan": float("nan")})

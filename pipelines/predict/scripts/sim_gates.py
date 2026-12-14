"""How often the gates of docs/forecasting.md section 10 pass, on simulated data, through the
scorer's own engine and gate functions.

Calibration: chances uniform on 0.05 to 0.85 over 30 days,
outcomes drawn from the chance plus a day effect (independent or AR(1), sd 3 points) plus a
shift. Beats the reference: daily paired MAE differences with AR(1) day effects, a reference MAE
of 1.9 and the rule of the cell ``all`` (Newey-West upper end below zero and skill of 2 % or
more). What may be shown: windows (28 days of 12,000
pairs, lag-1 0.4 on the day effects, categories hsr, reg and sbahn, 1 to 150 minutes ahead), with
the display slice; counts how often the gate passes and how many display cells it shows. Usage:
``sim_gates.py calibration <pairs> <runs>``, ``sim_gates.py beats <runs>`` or
``sim_gates.py display <runs>``.
"""

import math
import sys
from datetime import UTC, date, datetime, time, timedelta

import numpy as np
import polars as pl

from gerlines_predict.scorer import engine, gates, intervals, multiplicity
from gerlines_predict.scorer.scores import Model

DAYS = 30
FIRST = date(2026, 9, 1)
DATES = pl.Series([FIRST + timedelta(days=i) for i in range(DAYS)])


def ar1(rng, n, rho, sd):
    u = np.empty(n)
    u[0] = rng.normal(0, sd)
    for i in range(1, n):
        u[i] = rho * u[i - 1] + rng.normal(0, sd * math.sqrt(1 - rho * rho))
    return u


def calibration_frame(rng, size, rho, sd, shift):
    p = rng.uniform(0.05, 0.85, size)
    day = rng.integers(0, DAYS, size)
    effect = ar1(rng, DAYS, rho, sd) if sd > 0 else np.zeros(DAYS)
    q = np.clip(p + shift + effect[day], 0.0, 1.0)
    return pl.DataFrame(
        {
            "service_date": DATES.gather(day),
            "trip_id": pl.Series(np.arange(size)).cast(pl.String),
            "truth": np.zeros(size, dtype=np.int64),
            "late_6": (rng.random(size) < q).astype(np.int8),
            "m": np.zeros(size, dtype=np.int64),
            "m_p6": p,
        }
    )


def calibration(size: int, runs: int) -> None:
    block = engine.Block("b", (Model("m", point=False, thresholds=(6,)),), ("m",), slices=((),))
    options = engine.Options(replicates=20, min_pairs=1000)
    print(f"calibration gate, {size:,} pairs over {DAYS} days, {runs} runs")
    print("case | pass | fail | not enough data | verdict says miscalibrated")
    for name, rho, sd, shift in (
        ("calibrated, no day effect", 0.0, 0.0, 0.0),
        ("calibrated, independent day effects sd 3 points", 0.0, 0.03, 0.0),
        ("calibrated, AR(1) 0.4 day effects", 0.4, 0.03, 0.0),
        ("calibrated, AR(1) 0.8 day effects", 0.8, 0.03, 0.0),
        ("off by 2 points, AR(1) 0.4", 0.4, 0.03, 0.02),
        ("off by 5 points, AR(1) 0.4", 0.4, 0.03, 0.05),
    ):
        rng = np.random.default_rng(sum(map(ord, name)) + size)
        tally = {gates.PASSED: 0, gates.FAILED: 0, gates.NOT_ENOUGH: 0, "verdict": 0}
        for _ in range(runs):
            out = engine.evaluate(calibration_frame(rng, size, rho, sd, shift), block, options)
            table = out["slices"]["all"][0]["calibration"]["m"]["p6"]
            tally[gates.calibration_cell(table)["result"]] += 1
            tally["verdict"] += table["verdict"] == "miscalibrated"
        shares = [
            100 * tally[key] / runs
            for key in (gates.PASSED, gates.FAILED, gates.NOT_ENOUGH, "verdict")
        ]
        print(f"{name} | " + " | ".join(f"{share:.0f} %" for share in shares))


def beats(runs: int) -> None:
    reference = 1.9
    sd = 0.03
    print(
        f"beats gate, cell all: daily MAE difference sd {sd}, reference MAE {reference}, "
        f"{runs} runs"
    )
    print("days | lag-1 | true skill | passes")
    for days in (28, 56):
        for rho in (0.0, 0.4, 0.8):
            for skill in (0.0, 0.02, 0.05):
                rng = np.random.default_rng(days * 100 + int(rho * 10) + int(skill * 1000))
                passed = 0
                for _ in range(runs):
                    daily = -skill * reference + ar1(rng, days, rho, sd)
                    sums = np.column_stack([np.full(days, 1000.0), daily * 1000])
                    estimate = sums[:, 1].sum() / sums[:, 0].sum()
                    loo = intervals.without_each_day(sums)
                    _, high = intervals.newey_west(estimate, loo[:, 1] / loo[:, 0], 0.95)
                    passed += high < 0 and -estimate / reference >= gates.MIN_SKILL
                print(f"{days} | {rho:.1f} | {100 * skill:.0f} % | {100 * passed / runs:.1f} %")


def rounded_mae(sd: float) -> float:
    steps = np.arange(-60, 61)
    cdf = np.vectorize(lambda x: 0.5 * (1 + math.erf(x / (sd * math.sqrt(2)))))
    return float((np.abs(steps) * (cdf(steps + 0.5) - cdf(steps - 0.5))).sum())


def factor(ratio: float, sd: float = 2.4) -> float:
    """The error scale that gives a rounded MAE ``ratio`` times the reference's."""
    low, high = 0.5, 1.2
    for _ in range(60):
        middle = (low + high) / 2
        if rounded_mae(sd * middle) / rounded_mae(sd) < ratio:
            low = middle
        else:
            high = middle
    return (low + high) / 2


DISPLAY_DAYS = 28
PER_DAY = 12_000
START = date(2026, 9, 7)


def display_frame(rng, k_all: float, k_long: float, rho: float = 0.4) -> pl.DataFrame:
    n = DISPLAY_DAYS * PER_DAY
    day = np.repeat(np.arange(DISPLAY_DAYS), PER_DAY)
    common = np.exp(ar1(rng, DISPLAY_DAYS, rho, 0.15))[day]
    noise = np.exp(ar1(rng, DISPLAY_DAYS, rho, 0.015))[day]
    category = rng.choice(["hsr", "reg", "sbahn"], n)
    scale = 2.4 * common
    k = np.where(category == "hsr", k_long, k_all) * noise
    truth = np.round(rng.normal(2, 4, n)).astype(np.int64)
    midnight = np.array(
        [
            int(datetime.combine(START + timedelta(days=d), time(0), tzinfo=UTC).timestamp() * 1000)
            for d in range(DISPLAY_DAYS)
        ]
    )
    as_ms = midnight[day] + rng.integers(300, 1300, n) * 60_000
    planned = as_ms + rng.integers(1, 150, n) * 60_000
    stamp = pl.Datetime("ms", "UTC")
    return pl.DataFrame(
        {
            "service_date": pl.Series(
                [START + timedelta(days=d) for d in range(DISPLAY_DAYS)]
            ).gather(day),
            "trip_id": pl.Series(np.arange(n) // 5).cast(pl.String),
            "truth": truth,
            "r": truth + np.round(rng.normal(0, 1, n) * scale).astype(np.int64),
            "m": truth + np.round(rng.normal(0, 1, n) * scale * k).astype(np.int64),
            "category": category,
            "as_of": pl.Series(as_ms).cast(stamp),
            "scheduled_arrival": pl.Series(planned).cast(stamp),
            "feed_delay_s": rng.choice([-60, 120, 600, 1200], n).astype(np.int32),
            "source": ["x"] * n,
        }
    )


def display(runs: int) -> None:
    slices_ = ((), *[(name,) for name in multiplicity.PRIMARY_SLICES], gates.DISPLAY_SLICE)
    block = engine.Block(
        "point", (Model("m"), Model("r")), ("m", "r"), ("r",), slices_, point_only=True
    )
    window = gates.Window(
        tuple(START + timedelta(days=i) for i in range(DISPLAY_DAYS)), held_out_month="2026-05"
    )
    print(f"what a gate shows: {DISPLAY_DAYS} days x {PER_DAY:,} pairs, lag-1 0.4, {runs} runs")
    print(
        "case | gate pass / fail / not enough | failing runs showing a cell "
        "| shown cells per passing run | shown cells by category group"
    )
    cases = (
        ("equal", 1.0, 1.0),
        ("4 % better everywhere", factor(0.96), factor(0.96)),
        ("8 % better only on long-distance trains", 1.0, factor(0.92)),
    )
    for name, k_all, k_long in cases:
        rng = np.random.default_rng(sum(map(ord, name)))
        results = {gates.PASSED: 0, gates.FAILED: 0, gates.NOT_ENOUGH: 0}
        leaking = 0
        shown: dict[int, int] = {}
        groups: dict[str, int] = {}
        for _ in range(runs):
            report = engine.evaluate(
                display_frame(rng, k_all, k_long), block, engine.Options(replicates=100)
            )
            multiplicity.annotate(report)
            gate = gates.beats(report, gates.Comparison("m", "r", "point"), window)
            results[gate["result"]] += 1
            if gate["result"] != gates.PASSED:
                leaking += bool(gate["shown_cells"])
            else:
                shown[len(gate["shown_cells"])] = shown.get(len(gate["shown_cells"]), 0) + 1
                for cell in gate["shown_cells"]:
                    group = cell.split(",")[0].removeprefix("category_group=")
                    groups[group] = groups.get(group, 0) + 1
        counts = " / ".join(
            str(results[key]) for key in (gates.PASSED, gates.FAILED, gates.NOT_ENOUGH)
        )
        print(
            f"{name} | {counts} | {leaking} | {dict(sorted(shown.items()))} "
            f"| {dict(sorted(groups.items()))}"
        )


if __name__ == "__main__":
    if sys.argv[1] == "calibration":
        calibration(int(sys.argv[2]), int(sys.argv[3]))
    elif sys.argv[1] == "display":
        display(int(sys.argv[2]))
    else:
        beats(int(sys.argv[2]))

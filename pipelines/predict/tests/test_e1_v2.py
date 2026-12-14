import itertools
import json
from dataclasses import replace
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path

import numpy as np
import polars as pl
import pytest

from gerlines_predict.e1 import (
    bydelay,
    curve_reader,
    curve_vectors,
    curves,
    keys,
    pava,
    protocol,
    walkforward,
)
from gerlines_predict.e1.sample import Sample

FIXTURE = Path(__file__).parent / "fixtures" / "e1-v2"
CATEGORIES = ["hsr", "reg", "sbahn", "rfast", "ld", "sbahn", "bus"]
AHEAD = [5, 10, 25, 45, 90, 180]
FEED = [-1200, -60, 0, 60, 120, 300, 480, 900, 1500, 4200]
PLAN = protocol.Protocol(
    name="test",
    sample="synthetic",
    first_day=date(2025, 7, 5),
    last_day=date(2025, 8, 10),
    fit_weeks=1,
    gap_days=2,
    window_mondays=(date(2025, 7, 14), date(2025, 7, 21)),
    held_out_month="2025-08",
    month_mondays=(date(2025, 8, 4),),
    runs=(("feed", "late"), ("feed", "void"), ("b0", "late")),
)


def day_frame(examples_of, day: date, count: int, seed: int) -> pl.DataFrame:
    rng = np.random.default_rng(seed)
    as_of = datetime.combine(day, time(8), UTC)
    planned = [as_of + timedelta(minutes=AHEAD[i % len(AHEAD)]) for i in range(count)]
    feed = [FEED[i % len(FEED)] for i in range(count)]
    error = [int(rng.integers(-3, 9 + abs(f) // 300)) * 60 for f in feed]
    final = [f + e for f, e in zip(feed, error, strict=True)]
    cancelled = [bool(rng.random() < 0.05) for _ in range(count)]
    arrival = [p + timedelta(seconds=s) for p, s in zip(planned, final, strict=True)]
    berlin = [day + timedelta(days=1) if i % 9 == 0 else day for i in range(count)]
    return examples_of(
        count,
        service_date=day,
        service_date_berlin=berlin,
        trip_id=[f"{day}-t{i % 15}" for i in range(count)],
        stop_index=list(range(count)),
        category=[CATEGORIES[i % len(CATEGORIES)] for i in range(count)],
        as_of=as_of,
        scheduled_arrival=planned,
        feed_delay_s=feed,
        feed_known_at=as_of - timedelta(seconds=30),
        final_delay_s=[None if c else v for c, v in zip(cancelled, final, strict=True)],
        final_arrival=[None if c else v for c, v in zip(cancelled, arrival, strict=True)],
        cancelled=cancelled,
        cancelled_known_at=[as_of + timedelta(minutes=1) if c else None for c in cancelled],
        final_known_at=[a + timedelta(minutes=1) for a in arrival],
        current_delay_s=[f - 60 for f in feed],
        current_known_at=as_of - timedelta(minutes=2),
        crawl_gap=False,
        feed_cancelled=False,
    )


def write_sample(tmp_path, examples_of, first: date, last: date, count: int = 140) -> Sample:
    folder = tmp_path / "sample"
    (folder / "examples").mkdir(parents=True)
    days = [first + timedelta(days=i) for i in range((last - first).days + 1)]
    for index, day in enumerate(days):
        day_frame(examples_of, day, count, index).write_parquet(
            folder / "examples" / f"{day.isoformat()}.parquet"
        )
    document = {
        "dataset": "synthetic",
        "source": {"id": "synthetic", "licence": "none", "credit": "none"},
        "days": [{"service_date": d.isoformat()} for d in days],
        "crawl_gaps": {
            "model_days_left_out": {},
            "model_whole_weeks": [d.isoformat() for d in days],
            "model_rule": {"rule": "synthetic"},
        },
    }
    (folder / "manifest.json").write_text(json.dumps(document))
    return Sample.read(folder)


def isotonic_reference(values: list[float], weights: list[float]) -> list[float]:
    blocks = [[v, w, 1] for v, w in zip(values, weights, strict=True)]
    changed = True
    while changed:
        changed = False
        for i in range(len(blocks) - 1):
            if blocks[i][0] > blocks[i + 1][0] + 1e-15:
                v0, w0, n0 = blocks[i]
                v1, w1, n1 = blocks[i + 1]
                blocks[i : i + 2] = [[(v0 * w0 + v1 * w1) / (w0 + w1), w0 + w1, n0 + n1]]
                changed = True
                break
    return [v for v, _, n in blocks for _ in range(n)]


def test_pooled_shares_are_the_weighted_isotonic_regression():
    rng = np.random.default_rng(1)
    for _ in range(200):
        size = int(rng.integers(1, 12))
        bottom = rng.integers(1, 50, size).tolist()
        top = [int(rng.integers(0, b + 1)) for b in bottom]
        pooled = pava.pooled_shares(top, bottom)
        fitted = [t / b for t, b, positions in pooled for _ in positions]
        assert fitted == sorted(fitted)
        expected = isotonic_reference([t / b for t, b in zip(top, bottom, strict=True)], bottom)
        assert fitted == pytest.approx(expected, abs=1e-12)
        assert sum(t for t, _, _ in pooled) == sum(top)


def pinball(values: list[int], histograms: list[np.ndarray]) -> int:
    total = 0
    for value, histogram in zip(values, histograms, strict=True):
        for y, count in enumerate(histogram):
            d = y - value
            total += int(count) * (4 * d if d >= 0 else -d)
    return total


def test_pooled_quantiles_minimise_the_pinball_loss_under_monotonicity():
    rng = np.random.default_rng(2)
    for _ in range(60):
        size = int(rng.integers(1, 5))
        histograms = [rng.integers(0, 4, 6) for _ in range(size)]
        for histogram in histograms:
            histogram[int(rng.integers(0, 6))] += 1
        pooled = pava.pooled_quantiles(histograms)
        fitted = [q for q, _, positions in pooled for _ in positions]
        assert fitted == sorted(fitted)
        best = min(
            pinball(list(c), histograms)
            for c in itertools.combinations_with_replacement(range(6), size)
        )
        assert pinball(fitted, histograms) == best
        for q, histogram, _ in pooled:
            assert q == pava.lower_quantile(histogram)


def test_the_weeks_interval_uses_the_exact_t_for_two_weeks():
    top = np.array([1.0, 3.0, 2.0, 6.0])
    bottom = np.array([10.0, 10.0, 10.0, 10.0])
    weeks = np.array(["a", "a", "b", "b"])
    mean, low, high = bydelay.weeks_interval(top, bottom, weeks)
    values = [0.2, 0.4]
    half = 12.706204736174698 * np.std(values, ddof=1) / np.sqrt(2)
    assert mean == pytest.approx(0.3)
    assert (low, high) == pytest.approx((0.3 - half, 0.3 + half), rel=1e-9)


def test_thin_keys_are_joined_until_each_block_holds_the_minimum():
    rng = np.random.default_rng(3)
    for _ in range(100):
        runs = rng.integers(0, 30, int(rng.integers(1, 20))).tolist()
        blocks = pava.join_thin(runs, 20)
        assert [i for block in blocks for i in block] == list(range(len(runs)))
        assert all(block == list(range(block[0], block[-1] + 1)) for block in blocks)
        if len(blocks) > 1:
            assert all(sum(runs[i] for i in block) >= 20 for block in blocks)
    assert pava.join_thin([30, 5, 30, 4, 50], 20) == [[0, 1], [2, 3], [4]]


def fitted_table(tmp_path, examples_of, shards: int = 1, name: str = "t") -> Path:
    sample = write_sample(tmp_path / name, examples_of, date(2025, 7, 5), date(2025, 7, 13))
    days = sample.model_days[1:]
    table, report = curves.fitted(
        protocol.files_with_previous(sample, days), days, sample.description(), shards
    )
    folder = tmp_path / name / "table"
    curves.write(table, folder)
    (folder / "fit.json").write_text(curves.canonical(report))
    return folder


def test_two_fits_write_the_same_bytes_and_every_curve_rises(tmp_path, examples_of):
    one = fitted_table(tmp_path, examples_of, shards=1, name="one")
    two = fitted_table(tmp_path, examples_of, shards=3, name="two")
    for name in (curves.HEADER, curves.BODY, "fit.json"):
        first = (one / name).read_bytes()
        second = (two / name).read_bytes()
        if name == curves.HEADER:
            first = json.dumps({**json.loads(first), "fit": None}).encode()
            second = json.dumps({**json.loads(second), "fit": None}).encode()
        assert first == second
    stored = curves.read(one)
    for name in curves.CHANCES:
        values = stored.values[name]
        for row in values:
            present = row[~np.isnan(row)]
            assert np.all(np.diff(present) >= 0)
    assert np.all(np.diff(stored.values["bound"], axis=1) >= 0)
    header = stored.header
    assert header["fit"]["inputs"][0]["name"] == "2025-07-05.parquet"


def test_the_fit_reads_the_first_hours_from_the_file_before(tmp_path, examples_of):
    sample = write_sample(tmp_path, examples_of, date(2025, 7, 5), date(2025, 7, 7))
    day = date(2025, 7, 6)
    alone, _ = curves.fitted(sample.files([day]), [day], sample.description(), 1)
    both, _ = curves.fitted(
        protocol.files_with_previous(sample, [day]), [day], sample.description(), 1
    )
    total = alone.counts.observed[: keys.BUCKET_ROWS].sum()
    more = both.counts.observed[: keys.BUCKET_ROWS].sum()
    assert more > total


def test_the_reader_answers_as_its_lookup_inside_and_outside_the_keys(tmp_path, examples_of):
    folder = fitted_table(tmp_path, examples_of)
    stored = curves.read(folder)
    for rule in (curve_reader.LATE, curve_reader.VOID):
        read = curve_reader.CurveReader(stored, rule)
        frame = day_frame(examples_of, date(2025, 7, 20), 300, 9)
        frame = frame.with_columns(
            (pl.col("feed_delay_s") * pl.Series(np.random.default_rng(4).integers(-3, 4, 300)))
            .cast(pl.Int32)
            .alias("feed_delay_s")
        )
        got = curve_reader.answers(read, frame)
        for row, answer in zip(frame.iter_rows(named=True), got.iter_rows(named=True), strict=True):
            minutes = (row["scheduled_arrival"] - row["as_of"]).total_seconds() / 60
            expected = read.answer(row["category"], minutes, row["feed_delay_s"])
            assert answer["bound"] == expected.bound
            assert answer["p6"] == expected.p6
            assert answer["p16"] == expected.p16
            assert answer["level"] == expected.level
    read = curve_reader.CurveReader(stored)
    far = read.answer("reg", 20, 95 * 60)
    end = read.answer("reg", 20, 60 * 60)
    assert far.key == end.key == curves.KEY_HIGH
    assert far.bound == end.bound + 35
    assert far.p6 == end.p6
    low = read.answer("sbahn", 3, -40 * 60)
    edge = read.answer("sbahn", 3, -15 * 60)
    assert low.bound == edge.bound - 25
    assert low.p16 == edge.p16


def test_the_synthetic_table_reaches_every_branch_and_matches_the_committed_vectors(tmp_path):
    table = curve_vectors.synthetic()
    curves.write(table, tmp_path / "t")
    stored = curves.read(tmp_path / "t")
    reached = curve_vectors.reach(stored, curve_vectors.queries())
    assert all(count > 0 for count in reached.values()), reached
    thin = curves.cell_row(*curve_vectors.THIN_CELL)
    assert int(stored.answer[thin]) == curve_vectors.THIN_CELL[1]
    committed = curves.read(FIXTURE)
    assert committed.header["body"]["sha256"] == stored.header["body"]["sha256"]
    curve_vectors.write(tmp_path / "t", tmp_path / "v.json.gz")
    assert (tmp_path / "v.json.gz").read_bytes() == (FIXTURE / "vectors.json.gz").read_bytes()


def test_the_format_refuses_a_changed_body_and_a_falling_curve(tmp_path):
    table = curve_vectors.synthetic()
    curves.write(table, tmp_path / "t")
    body = bytearray((tmp_path / "t" / curves.BODY).read_bytes())
    body[-1] ^= 1
    (tmp_path / "t" / curves.BODY).write_bytes(bytes(body))
    with pytest.raises(curves.TableError, match="sha256"):
        curves.read(tmp_path / "t")
    falling = replace(table, bound=table.bound.copy())
    falling.bound[7, 40] = falling.bound[7, 39] - 1
    curves.write(falling, tmp_path / "f")
    with pytest.raises(curves.TableError, match="bound falls"):
        curves.read(tmp_path / "f")


def test_the_walkforward_scores_whole_berlin_weeks_pools_and_renders_again(tmp_path, examples_of):
    sample = write_sample(tmp_path, examples_of, PLAN.first_day, PLAN.last_day, count=120)
    options = walkforward.Options(shards=1, fit_shards=1, replicates=20, plan=PLAN)
    first = tmp_path / "first"
    hashes = walkforward.run_part(sample, "window", first, options)
    assert set(hashes["pooled"]) == {"feed-late", "feed-void", "b0-late"}
    fold = first / "folds" / "test-2025-07-14" / "feed-late"
    week = json.loads((fold / "manifest.json").read_text())
    assert week["window"]["days_missing_first_hour"] == []
    assert week["counts"]["days_scored"] == [
        (date(2025, 7, 14) + timedelta(days=d)).isoformat() for d in range(7)
    ]
    assert week["counts"]["service_day"]["moved"] > 0
    assert week["inputs"][0]["name"] == "2025-07-13.parquet"
    pooled = json.loads((first / "pooled" / "feed-late" / "manifest.json").read_text())
    assert pooled["rules"]["cancelled_stop"] == "late"
    assert len(pooled["counts"]["days_scored"]) == 14
    decisive = json.loads((first / "pooled" / "feed-late" / "decisive.json").read_text())
    questions = {
        gate["question"] for gate in decisive["gates"] if gate["gate"] == "beats_reference"
    }
    assert questions == {
        "chance of 6 minutes",
        "chance of 16 minutes",
        "bound, pinball loss at 0.8 alone (no WIS)",
    }
    assert all(gate["result"] != "pass" for gate in decisive["gates"])
    assert all(
        gate["result"] == "fail" for gate in decisive["gates"] if gate["gate"] == "beats_reference"
    )
    void = json.loads((first / "pooled" / "feed-void" / "report.json").read_text())["blocks"]
    late = json.loads((first / "pooled" / "feed-late" / "report.json").read_text())["blocks"]
    assert (
        void["chances"]["slices"]["all"][0]["late_6_pairs"]
        < (late["chances"]["slices"]["all"][0]["late_6_pairs"])
    )
    again = tmp_path / "again"
    rebuilt = walkforward.run_part(sample, "window", again, replace(options, from_sums=first))
    assert rebuilt["pooled"] == hashes["pooled"]
    for key, files in hashes["folds"].items():
        assert rebuilt["folds"][key]["report.json"] == files["report.json"]
    context = walkforward.context_of(sample, "window", first, options)
    bydelay.run(sample, context, tmp_path / "keyed")
    keyed = json.loads((tmp_path / "keyed" / "bydelay-window.json").read_text())["report"]
    for rule, blocks in (("late", late), ("void", void)):
        scored = blocks["chances"]["slices"]["all"][0]["scores"]
        for t in (6, 16):
            mine = keyed["all"][f"p{t}_{rule}"]
            assert mine["brier_e1"][0] == pytest.approx(scored["e1"][f"brier_p{t}"][0], abs=1e-12)
            assert mine["brier_ref"][0] == pytest.approx(
                scored["e1_bucket"][f"brier_p{t}"][0], abs=1e-12
            )
    point = late["point"]["slices"]["all"][0]["scores"]
    assert keyed["all"]["cover_e1"][0] == pytest.approx(point["e1"]["cover_q80"][0], abs=1e-12)
    assert keyed["all"]["pinball_e1"][0] == pytest.approx(point["e1"]["pinball_q80"][0], abs=1e-9)


def test_the_month_part_reads_its_gates_with_the_month_as_held_out(tmp_path, examples_of):
    sample = write_sample(tmp_path, examples_of, PLAN.first_day, PLAN.last_day, count=80)
    options = walkforward.Options(
        shards=1, fit_shards=1, replicates=20, plan=PLAN, labels=("feed-late",)
    )
    walkforward.run_part(sample, "month", tmp_path / "m", options)
    decisive = json.loads((tmp_path / "m" / "pooled" / "feed-late" / "decisive.json").read_text())
    assert decisive["held_out_month"] is None
    beats = [gate for gate in decisive["gates"] if gate["gate"] == "beats_reference"]
    assert all(walkforward.NO_MONTH in gate["reasons"] for gate in beats)
    assert all("reading_with_the_month_as_held_out" in gate for gate in beats)
    with pytest.raises(ValueError, match="its own folder"):
        walkforward.run_part(sample, "window", tmp_path / "m", options)

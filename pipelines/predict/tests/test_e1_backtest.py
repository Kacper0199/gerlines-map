import json
from datetime import UTC, date, datetime, time, timedelta

import numpy as np
import polars as pl
import pytest

from gerlines_predict.e1 import backtest, fit, keys, reader, table
from gerlines_predict.e1.producer import E1Producer, Served
from gerlines_predict.e1.sample import Sample
from gerlines_predict.scorer import gates, knowntime, run
from gerlines_predict.scorer.engine import Options

MONDAY = date(2025, 11, 3)
CATEGORIES = ["hsr", "reg", "sbahn", "rfast", "ld", "sbahn"]
AHEAD = [5, 10, 25, 45, 90, 180]
FEED = [-60, 0, 120, 300, 480, 900, 1500]


def day_frame(examples_of, day: date, count: int, seed: int) -> pl.DataFrame:
    rng = np.random.default_rng(seed)
    as_of = datetime.combine(day, time(8), UTC)
    planned = [as_of + timedelta(minutes=AHEAD[i % len(AHEAD)]) for i in range(count)]
    feed = [FEED[i % len(FEED)] for i in range(count)]
    error = rng.integers(-3, 9, count) * 60
    final = [f + int(e) for f, e in zip(feed, error, strict=True)]
    arrival = [p + timedelta(seconds=s) for p, s in zip(planned, final, strict=True)]
    return examples_of(
        count,
        service_date=day,
        service_date_berlin=day,
        trip_id=[f"{day}-t{i % 12}" for i in range(count)],
        stop_index=list(range(count)),
        category=[CATEGORIES[i % len(CATEGORIES)] for i in range(count)],
        as_of=as_of,
        scheduled_arrival=planned,
        feed_delay_s=feed,
        feed_known_at=as_of - timedelta(seconds=30),
        final_delay_s=final,
        final_arrival=arrival,
        final_known_at=[a + timedelta(minutes=1) for a in arrival],
        current_delay_s=[f - 60 for f in feed],
        current_known_at=as_of - timedelta(minutes=2),
        crawl_gap=False,
        feed_cancelled=False,
    )


def write_sample(tmp_path, examples_of, weeks: int = 3, count: int = 120, left_out=()) -> Sample:
    folder = tmp_path / "sample"
    (folder / "examples").mkdir(parents=True)
    days = [MONDAY + timedelta(days=i) for i in range(7 * weeks)]
    for index, day in enumerate(days):
        day_frame(examples_of, day, count, index).write_parquet(
            folder / "examples" / f"{day.isoformat()}.parquet"
        )
    whole = [
        d.isoformat()
        for d in days
        if not any(
            (left - timedelta(days=left.weekday())) == (d - timedelta(days=d.weekday()))
            for left in left_out
        )
    ]
    document = {
        "dataset": "synthetic",
        "source": {"id": "synthetic", "licence": "none", "credit": "none"},
        "days": [{"service_date": d.isoformat()} for d in days],
        "crawl_gaps": {
            "model_days_left_out": {d.isoformat(): ["test"] for d in left_out},
            "model_whole_weeks": whole,
            "model_rule": {"rule": "synthetic"},
        },
    }
    (folder / "manifest.json").write_text(json.dumps(document))
    return Sample.read(folder)


def test_folds_test_whole_weeks_and_fit_up_to_two_days_before(tmp_path, examples_of):
    sample = write_sample(
        tmp_path, examples_of, weeks=4, count=6, left_out=(MONDAY + timedelta(days=13),)
    )
    folds = sample.folds()
    assert [f.test_days[0] for f in folds] == [MONDAY + timedelta(days=d) for d in (14, 21)]
    assert folds[0].fit_days[-1] == MONDAY + timedelta(days=12)
    assert folds[1].fit_days[-1] == MONDAY + timedelta(days=19)
    assert MONDAY + timedelta(days=13) not in folds[1].fit_days
    assert len(folds[1].fit_days) == 19


def test_the_fit_keeps_the_rows_the_scorer_scores(tmp_path, examples_of):
    day = MONDAY
    base = day_frame(examples_of, day, 12, 1)
    as_of = base["as_of"][0]
    edits = {
        0: {"crawl_gap": True},
        1: {"final_arrival": as_of - timedelta(minutes=1)},
        2: {"feed_delay_s": None, "feed_known_at": None},
        3: {"final_delay_s": None, "final_arrival": None},
        4: {"cancelled": True, "final_delay_s": None, "final_arrival": None},
        5: {
            "cancelled": True,
            "cancelled_known_at": as_of - timedelta(minutes=5),
            "final_delay_s": None,
            "final_arrival": None,
        },
        6: {"service_date_berlin": day + timedelta(days=1)},
        7: {"feed_cancelled": True, "feed_delay_s": None},
        9: {"final_known_at": fit.built_at(day) + timedelta(milliseconds=1)},
    }
    rows = base.to_dicts()
    for index, change in edits.items():
        rows[index].update(change)
    frame = pl.DataFrame(rows, schema=base.schema)
    frame.write_parquet(tmp_path / "d.parquet")
    sums = fit.accumulate([tmp_path / "d.parquet"], [day], shards=2)
    assert sums.counts == {
        "read": 11,
        "other_day": 1,
        "crawl_gap": 1,
        "not_open": 2,
        "feed_missing": 2,
        "unobserved": 1,
        "after_build": 1,
        "observed": 3,
        "cancelled": 1,
    }
    used = frame.filter(pl.col("stop_index").is_in([4, 8, 10, 11]))
    assert sums.latest_outcome == used["final_known_at"].max()
    histogram, runs = fit.merged(sums)
    assert int(histogram["count"].sum()) == 4
    assert (
        int(runs["bucket"]["runs"].sum())
        == used.select(pl.struct("trip_id", keys.bucket_expr()).n_unique()).item()
    )


def test_a_feed_value_known_after_as_of_stops_the_fit(tmp_path, examples_of):
    frame = day_frame(examples_of, MONDAY, 12, 1).with_columns(
        pl.when(pl.col("stop_index") == 3)
        .then(pl.col("as_of") + timedelta(milliseconds=1))
        .otherwise(pl.col("feed_known_at"))
        .alias("feed_known_at")
    )
    frame.write_parquet(tmp_path / "d.parquet")
    with pytest.raises(knowntime.KnownTimeError, match="feed_known_at"):
        fit.accumulate([tmp_path / "d.parquet"], [MONDAY])


def test_two_fits_of_one_window_write_the_same_bytes(tmp_path, examples_of):
    sample = write_sample(tmp_path, examples_of, weeks=1, count=60)
    days = sample.model_days
    first = backtest.fit_table(sample, days, tmp_path / "one", shards=1)
    second = backtest.fit_table(sample, days, tmp_path / "two", shards=3)
    assert first == second
    fitted, header = table.read(tmp_path / "one")
    assert header["fit"]["days"] == [d.isoformat() for d in days]
    assert header["fit"]["counts"]["observed"] == int(fitted.observed[: keys.BUCKET_ROWS].sum())


def test_a_table_known_after_a_forecast_stops_the_scorer(tmp_path, examples_of):
    sample = write_sample(tmp_path, examples_of, weeks=1, count=60)
    backtest.fit_table(sample, sample.model_days, tmp_path / "t", shards=1)
    producer = E1Producer([Served(tmp_path / "t", (MONDAY,))])
    frame = day_frame(examples_of, MONDAY, 30, 3)
    setup = run.Setup(options=Options(min_pairs=1), models=("e1", "feed"), producers=(producer,))
    with pytest.raises(knowntime.KnownTimeError, match="e1_known_at"):
        run.accumulate([(MONDAY, lambda: [frame])], setup)


def test_the_window_counts_the_gap_from_the_first_day_an_artefact_serves():
    days = tuple(MONDAY + timedelta(days=i) for i in range(28))
    last = {"e1_1": MONDAY - timedelta(days=2), "e1_2": MONDAY + timedelta(days=12)}
    served = {"e1_1": MONDAY, "e1_2": MONDAY + timedelta(days=14)}
    window = gates.Window(days, last, {}, None, served)
    assert not any("starts" in reason for reason in gates.window_reasons(window))
    late = gates.Window(days, last, {}, None, {**served, "e1_2": MONDAY + timedelta(days=13)})
    assert any("e1_2" in reason for reason in gates.window_reasons(late))
    assert any("e1_2" in reason for reason in gates.window_reasons(gates.Window(days, last)))


def test_the_backtest_scores_each_fold_pools_them_and_renders_again_from_sums(
    tmp_path, examples_of
):
    sample = write_sample(tmp_path, examples_of, weeks=3, count=120)
    options = backtest.Options(shards=1, fit_shards=1, replicates=20)
    first = tmp_path / "first"
    hashes = backtest.run_backtest(sample, first, options)
    assert set(hashes["folds"]) == {
        f"test-{MONDAY + timedelta(days=d)}/{s}" for d in (7, 14) for s in ("feed", "b0")
    }
    pooled = json.loads((first / "pooled" / "feed" / "report.json").read_text())["blocks"]
    manifest = json.loads((first / "pooled" / "feed" / "manifest.json").read_text())
    assert {"e1_1", "e1_2"} <= set(manifest["artefacts"])
    assert manifest["counts"]["days_scored"] == [
        (MONDAY + timedelta(days=d)).isoformat() for d in range(7, 21)
    ]
    folds = [
        json.loads(
            (
                first / "folds" / f"test-{MONDAY + timedelta(days=d)}" / "feed" / "report.json"
            ).read_text()
        )["blocks"]
        for d in (7, 14)
    ]
    pairs = [block["point"]["slices"]["all"][0]["point_pairs"] for block in folds]
    assert pooled["point"]["slices"]["all"][0]["point_pairs"] == sum(pairs)
    e1_gates = [g for g in pooled["gates"] if g["model"] == "e1"]
    assert e1_gates
    assert all(g["result"] == gates.FAILED for g in e1_gates if g["gate"] == "beats_reference")
    reasons = {r for g in e1_gates for r in g.get("reasons", [])}
    assert any("not at least 28" in r for r in reasons)
    assert not any("days after e1" in r for r in reasons)
    assert "e1" in pooled["point"]["models"]
    assert "feed_bound" in pooled["point"]["references"]
    assert "e1_bucket" in pooled["chances"]["references"]
    overall = pooled["chances"]["slices"]["all"][0]
    assert overall["differences"]["e1"]["e1_bucket"]["brier_p6"][0] is not None
    bound = pooled["point"]["slices"]["all"][0]["differences"]["e1"]["e1_bucket"]
    assert bound["pinball_q80"][0] is not None
    assert any(
        g["reference"] == "e1_bucket" for g in pooled["gates"] if g["gate"] == "beats_reference"
    )
    from gerlines_predict.e1 import diagnose  # noqa: PLC0415

    report, _ = diagnose.diagnose(sample, lambda fold: backtest.table_folder(first, fold.fit_days))
    pooled_all = pooled["point"]["slices"]["all"][0]
    assert report["daily"]["all"]["pooled"] == pytest.approx(
        pooled_all["scores"]["e1"]["cover_q80"][0], abs=1e-12
    )
    chances_all = pooled["chances"]["slices"]["all"][0]
    assert report["floor_bias"]["brier_held"] == pytest.approx(
        chances_all["scores"]["e1"]["brier_p6"][0], abs=1e-8
    )
    assert report["floor_bias"]["pairs"] == chances_all["late_6_pairs"]
    again = tmp_path / "again"
    rebuilt = backtest.run_backtest(sample, again, options, from_sums=first)
    for key, files in hashes["folds"].items():
        assert rebuilt["folds"][key]["report.json"] == files["report.json"]
        assert rebuilt["folds"][key]["report.md"] == files["report.md"]
    assert rebuilt["pooled"] == hashes["pooled"]


def test_the_producer_answers_as_the_reader(tmp_path, examples_of):
    sample = write_sample(tmp_path, examples_of, weeks=1, count=60)
    backtest.fit_table(sample, sample.model_days, tmp_path / "t", shards=1)
    fitted, _ = table.read(tmp_path / "t")
    later = MONDAY + timedelta(days=9)
    producer = E1Producer([Served(tmp_path / "t", (later,))])
    frame = day_frame(examples_of, later, 40, 5)
    out = producer.forecasts(frame, 60)
    read = reader.Reader(fitted)
    for row, answer in zip(frame.iter_rows(named=True), out.iter_rows(named=True), strict=True):
        minutes = (row["scheduled_arrival"] - row["as_of"]).total_seconds() / 60
        expected = read.answer(row["category"], minutes, row["feed_delay_s"])
        assert answer["e1_q80"] == expected.bound
        assert answer["e1_p6"] == expected.p6
        assert answer["e1_p16"] == expected.p16
        assert answer["e1"] == keys.whole_minutes(row["feed_delay_s"])
    with pytest.raises(ValueError, match="no E1 table serves"):
        producer.forecasts(day_frame(examples_of, MONDAY, 5, 6), 60)


def test_the_commands_fit_answer_and_write_vectors(tmp_path, examples_of, capsys):
    from gerlines_predict import cli  # noqa: PLC0415

    sample = write_sample(tmp_path, examples_of, weeks=1, count=60)
    out = tmp_path / "table"
    first, last = MONDAY.isoformat(), (MONDAY + timedelta(days=6)).isoformat()
    command = ["e1", "fit", "--sample", str(sample.folder), "--first", first, "--last", last]
    assert cli.main([*command, "--out", str(out), "--shards", "1"]) == 0
    capsys.readouterr()
    ask = ["e1", "answer", "--table", str(out), "--category", "reg", "--minutes-ahead", "25"]
    assert cli.main([*ask, "--feed-delay-s", "240"]) == 0
    answer = json.loads(capsys.readouterr().out)
    fitted, _ = table.read(out)
    assert answer == reader.Reader(fitted).answer("reg", 25, 240).__dict__
    vectors_out = tmp_path / "v.json.gz"
    assert (
        cli.main(["e1", "vectors", "--table", str(out), "--out", str(vectors_out), "--count", "50"])
        == 0
    )
    assert vectors_out.stat().st_size > 0


def test_the_pooled_reports_rebuilt_from_sums_ignore_the_code_read_when_they_render(
    tmp_path, examples_of, monkeypatch
):
    from gerlines_predict.scorer import manifest as scorer_manifest  # noqa: PLC0415

    real = scorer_manifest.code_version
    calls = iter(range(10_000))

    def flickering() -> dict:
        return {**real(), "package_files_changed": next(calls) % 2 == 0}

    monkeypatch.setattr(scorer_manifest, "code_version", flickering)
    sample = write_sample(tmp_path, examples_of, weeks=3, count=60)
    options = backtest.Options(shards=1, fit_shards=1, replicates=20)
    first = backtest.run_backtest(sample, tmp_path / "first", options)
    again = backtest.run_backtest(sample, tmp_path / "again", options, from_sums=tmp_path / "first")
    assert again["pooled"] == first["pooled"]
    written = json.loads((tmp_path / "first" / "pooled" / "b0" / "manifest.json").read_text())
    assert written["sums"]["code"] == backtest.POOLED_CODE
    rendered = json.loads((tmp_path / "again" / "pooled" / "b0" / backtest.RENDERED_BY).read_text())
    assert rendered["sources"] == backtest.sources()
    assert "scorer/run.py" in rendered["sources"]["files"]
    assert "e1/backtest.py" in rendered["sources"]["files"]
    assert "package_files_changed" in rendered["code"]
    assert backtest.RENDERED_BY not in again["pooled"]["b0"]

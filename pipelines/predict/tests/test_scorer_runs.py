import argparse
import gzip
import json
from datetime import UTC, datetime, timedelta

import numpy as np
import polars as pl
import pytest

from gerlines_predict import cli
from gerlines_predict import shadow as legacy
from gerlines_predict.scorer import cli as scorer_cli
from gerlines_predict.scorer import engine, examples, knowntime, references, run, scores, shadow
from gerlines_predict.scorer import sums as scorer_sums

START = datetime(2026, 11, 7, 7, 0, tzinfo=UTC)
CATEGORIES = ["hsr", "ld", "night", "rfast", "reg", "sbahn"]


def iso(moment: datetime) -> str:
    return moment.isoformat().replace("+00:00", "Z")


@pytest.fixture
def replay(tmp_path, table_writer):
    write_table = table_writer
    """A synthetic replay: 60 trips of two sources at three instants, five stops ahead each."""
    rng = np.random.default_rng(7)
    lines = []
    finals = [
        "trip_instance_id,stop_index,source_id,scheduled_arrival,final_arrival,final_quality,"
        "cancelled"
    ]
    for t in range(60):
        trip = f"trip{t:02d}"
        source = legacy.SOURCES[t % 2]
        category = ["reg", "sbahn", "rfast"][t % 3]
        delays = np.cumsum(rng.integers(-40, 120, 9)).tolist()
        for stop in range(1, 9):
            planned = START + timedelta(minutes=8 * stop)
            for truth_source in legacy.SOURCES:
                shift = 0 if truth_source == source else int(rng.integers(-60, 60))
                arrival = planned + timedelta(seconds=delays[stop] + shift)
                quality, cancelled = "live", "f"
                if stop == 6 and t % 10 == 0:
                    quality, cancelled = "", "t"
                stamp = arrival.strftime("%Y-%m-%d %H:%M:%S+00") if cancelled == "f" else ""
                finals.append(
                    f"{trip},{stop},{truth_source},{planned:%Y-%m-%d %H:%M:%S+00},{stamp},"
                    f"{quality},{cancelled}"
                )
        for k, at in enumerate(START + timedelta(minutes=8 * i) for i in (0, 1, 2)):
            current = delays[k]
            lines.append(
                [
                    "t",
                    iso(at),
                    trip,
                    "2026-11-07",
                    category,
                    str(1000 + t),
                    source,
                    k,
                    current,
                    5,
                    None,
                    "RB",
                ]
            )
            for ahead, stop in enumerate(range(k + 1, k + 6), start=1):
                feed = delays[stop] + int(rng.integers(-90, 90)) if stop % 4 else None
                b1 = current // 60 + int(rng.integers(0, 3))
                upper = b1 + int(rng.integers(0, 4))
                card = feed // 60 if feed is not None else b1
                card_upper = card + upper - b1
                lines.append(
                    [
                        "s",
                        iso(at),
                        trip,
                        stop,
                        ahead,
                        iso(START + timedelta(minutes=8 * stop)),
                        feed,
                        "explicit" if stop % 2 else "propagated",
                        8000100 + stop,
                        b1,
                        upper,
                        "train",
                        25,
                        card,
                        card_upper,
                        "feed_plus_spread" if feed is not None else "b1",
                    ]
                )
    details = tmp_path / "details.jsonl.gz"
    with gzip.open(details, "wt", encoding="utf-8") as out:
        for line in lines:
            out.write(json.dumps(line) + "\n")
    finals_path = tmp_path / "finals.csv"
    finals_path.write_text("\n".join(finals) + "\n")
    table = write_table(
        tmp_path / "table.json.gz",
        {
            "train": [],
            "stop": [],
            "category": [(("reg", 0, 8000000, 1, 0), 900, 0, 2)],
        },
        trained_to="2026-10",
    )
    return details, finals_path, table


def artefacts_of(table, climatology=None) -> shadow.Artefacts:
    return shadow.Artefacts(climatology, references.ServedTable.read(table))


def test_the_profile_reproduces_every_legacy_score_field(replay):
    details, finals, table = replay
    expected = legacy.score_tables(details, finals, replicates=40)
    options = engine.Options(cluster="trip_id", replicates=40, min_pairs=1, min_clusters=2)
    report, counts = shadow.run(details, finals, options, artefacts=artefacts_of(table))
    result = shadow.compare(expected, shadow.legacy_view(report))
    assert result["mismatches"] == []
    assert result["compared"] > 300
    assert counts["voids"]["void_point"]["cancelled"] > 0


def test_cancelled_stops_count_as_late_by_default(replay):
    details, finals, table = replay
    options = engine.Options(cluster="trip_id", replicates=10, min_pairs=1, min_clusters=2)
    late, _ = shadow.run(details, finals, options, artefacts=artefacts_of(table))
    void, _ = shadow.run(
        details, finals, options, shadow.questions.CancelledRule.VOID, artefacts_of(table)
    )
    count = late["chances"]["slices"]["all"][0]["late_6_pairs"]
    assert count > void["chances"]["slices"]["all"][0]["late_6_pairs"]


def test_a_rerun_writes_identical_bytes(replay, tmp_path):
    details, finals, table = replay
    hashes = []
    for name in ("first", "second"):
        out = tmp_path / name
        cli.main(
            [
                "score-shadow",
                "--details",
                str(details),
                "--finals",
                str(finals),
                "--table",
                str(table),
                "--out",
                str(out),
                "--replicates",
                "30",
                "--min-pairs",
                "5",
                "--min-clusters",
                "2",
            ]
        )
        hashes.append({p.name: p.read_bytes() for p in sorted(out.iterdir())})
    assert hashes[0] == hashes[1]
    manifest = json.loads(hashes[0]["manifest.json"])
    assert manifest["bootstrap"] == {
        "cluster": "trip_id",
        "level": 0.95,
        "replicates": 30,
        "seed": 20261108,
    }
    assert [entry["name"] for entry in manifest["inputs"]] == ["details.jsonl.gz", "finals.csv"]


def test_the_examples_command_fails_on_a_seeded_leak(tmp_path, examples_of):
    clean = examples_of(30, service_date=START.date())
    leaked = clean.with_columns(
        pl.when(pl.col("stop_index") == 5)
        .then(pl.col("as_of") + timedelta(seconds=1))
        .otherwise(pl.col("current_known_at"))
        .alias("current_known_at")
    )
    clean.write_parquet(tmp_path / "clean.parquet")
    leaked.write_parquet(tmp_path / "leaked.parquet")
    args = ["--out", str(tmp_path / "out"), "--replicates", "10", "--min-pairs", "5"]
    assert cli.main(["score", "--examples", str(tmp_path / "clean.parquet"), *args]) == 0
    report = json.loads((tmp_path / "out" / "report.json").read_text())["blocks"]
    overall = report["point"]["slices"]["all"][0]
    assert overall["point_pairs"] == 30
    assert overall["scores"]["feed"]["mae"][0] == pytest.approx(0.0)
    assert report["chances"]["slices"]["all"][0]["scores"]["feed"]["brier_p6"][0] == 0.0
    with pytest.raises(knowntime.KnownTimeError, match="current_known_at"):
        cli.main(["score", "--examples", str(tmp_path / "leaked.parquet"), *args])


def test_the_examples_command_skips_named_days(tmp_path, examples_of):
    day = START.replace(month=12, day=25)
    frame = pl.concat(
        [
            examples_of(20, service_date=START.date()),
            examples_of(20, service_date=day.date(), stop_index=list(range(20, 40))),
        ]
    )
    frame.write_parquet(tmp_path / "two.parquet")
    out = tmp_path / "out"
    cli.main(
        [
            "score",
            "--examples",
            str(tmp_path / "two.parquet"),
            "--out",
            str(out),
            "--replicates",
            "10",
            "--min-pairs",
            "5",
        ]
    )
    manifest = json.loads((out / "manifest.json").read_text())
    assert manifest["counts"]["days_scored"] == ["2026-11-07"]
    excluded = {entry["day"]: entry["reasons"] for entry in manifest["window"]["excluded_days"]}
    assert excluded["2026-12-25"] == ["christmas_new_year_weeks", "public_holiday:christmas_day"]
    assert excluded["2026-12-13"] == ["timetable_change_week:2026-12-13"]
    assert len(excluded) == 8 + 2
    assert manifest["rules"]["cancelled_stop"] == "late"
    assert manifest["rules"]["log_loss_floor"] == scores.LOG_FLOOR
    assert manifest["rules"]["calibration_bins"] == scores.BINS
    assert manifest["rules"]["calibration_tolerance"] == engine.Options.tolerance


def test_the_shadow_profile_checks_values_table_and_climatology(replay, tmp_path, table_writer):
    details, finals, table = replay
    options = engine.Options(cluster="trip_id", replicates=10, min_pairs=1, min_clusters=2)
    _, counts = shadow.run(details, finals, options, artefacts=artefacts_of(table))
    assert counts["known_time"]["artefacts_checked"] == 1
    assert counts["known_time"]["columns"]["feed_known_at"]["proves_nothing"]
    assert counts["leak_alarm"]["thresholds"] == knowntime.LEAK_THRESHOLDS
    frame, _ = shadow.to_examples(details, finals)
    leaked = frame.with_columns(
        pl.when(pl.col("stop_index") == 3)
        .then(pl.col("as_of") + timedelta(seconds=1))
        .otherwise(pl.col("feed_known_at"))
        .alias("feed_known_at")
    )
    with pytest.raises(knowntime.KnownTimeError, match="feed_known_at"):
        shadow.check_known_time(leaked, artefacts_of(table))
    late_table = table_writer(
        tmp_path / "late.json.gz",
        {"train": [], "stop": [], "category": [(("reg", 0, 8000000, 1, 0), 900, 0, 2)]},
        trained_to="2026-11",
    )
    with pytest.raises(knowntime.KnownTimeError, match="b1_table"):
        shadow.run(details, finals, options, artefacts=artefacts_of(late_table))
    counts_frame = references.Climatology.counts(
        pl.DataFrame(
            {
                "category": ["reg"] * 3,
                "scheduled_arrival": [START] * 3,
                "final_delay_s": [0, 60, 400],
                "cancelled": [False] * 3,
            }
        ).lazy()
    ).collect()
    late_climatology = references.Climatology.fit(
        counts_frame,
        (START.date(), START.date()),
        references.ClimatologySpec(),
        START + timedelta(days=1),
    )
    with pytest.raises(knowntime.KnownTimeError, match="climatology"):
        shadow.run(details, finals, options, artefacts=artefacts_of(table, late_climatology))
    with pytest.raises(ValueError, match="served table"):
        shadow.run(details, finals, options)


def converted_day(root, day_frames, final_s: int = 90):
    stops, trips = day_frames
    month = root / "2026-10"
    (month / "stops").mkdir(parents=True)
    (month / "trips").mkdir(parents=True)
    finals = stops.with_columns(
        (pl.col("scheduled_arrival") + pl.duration(seconds=final_s)).alias("final_arrival")
    )
    finals.write_parquet(month / "stops" / "2026-10-05.parquet")
    trips.write_parquet(month / "trips" / "2026-10-05.parquet")
    return root


def test_the_climatology_records_its_rule_and_latest_arrival(tmp_path, day_frames):
    root = converted_day(tmp_path / "piebro", day_frames)
    args = argparse.Namespace(
        climatology=["2026-10-05", "2026-10-05"], converted=root, cancelled="late"
    )
    fitted, files = scorer_cli.climatology_of(args, "void")
    assert fitted.spec.rule == "void"
    assert len(files) == 2
    assert fitted.known_at == datetime(2026, 10, 5, 6, 31, 30, tzinfo=UTC)
    setup = scorer_cli.run.Setup(options=engine.Options(), climatology=fitted)
    assert scorer_cli.artefact_entries(setup, None)["climatology"]["cancelled_rule"] == "void"


def test_score_piebro_fits_the_climatology_with_the_rule_of_its_examples(monkeypatch, tmp_path):
    seen = {}

    def stop(args, rule=None):
        seen["rule"] = rule
        raise SystemExit(0)

    monkeypatch.setattr(scorer_cli, "setup_of", stop)
    with pytest.raises(SystemExit):
        cli.main(
            [
                "score-piebro",
                "--converted",
                str(tmp_path),
                "--first",
                "2026-10-05",
                "--last",
                "2026-10-05",
                "--out",
                str(tmp_path / "out"),
                "--cancelled",
                "late",
            ]
        )
    assert seen["rule"] == "void"


def test_the_examples_command_refuses_duplicates(tmp_path, examples_of):
    frame = examples_of(10, service_date=START.date())
    frame.write_parquet(tmp_path / "day.parquet")
    copy = tmp_path / "copy.parquet"
    copy.write_bytes((tmp_path / "day.parquet").read_bytes())
    args = ["--out", str(tmp_path / "out"), "--replicates", "10", "--min-pairs", "5"]
    with pytest.raises(examples.ExampleError, match="same file"):
        cli.main(["score", "--examples", str(tmp_path / "day.parquet"), str(copy), *args])
    pl.concat([frame, frame.head(2)]).write_parquet(tmp_path / "twice.parquet")
    with pytest.raises(examples.ExampleError, match="repeat a key"):
        cli.main(["score", "--examples", str(tmp_path / "twice.parquet"), *args])


def test_the_examples_command_refuses_copied_feed_times_and_reports_the_alarm(
    tmp_path, examples_of
):
    frame = examples_of(10, service_date=START.date())
    frame.with_columns(pl.col("as_of").alias("feed_known_at")).write_parquet(tmp_path / "c.parquet")
    args = ["--out", str(tmp_path / "out"), "--replicates", "10", "--min-pairs", "5"]
    with pytest.raises(examples.ExampleError, match="every feed_known_at equals as_of"):
        cli.main(["score", "--examples", str(tmp_path / "c.parquet"), *args])
    frame.write_parquet(tmp_path / "ok.parquet")
    cli.main(["score", "--examples", str(tmp_path / "ok.parquet"), *args])
    report = json.loads((tmp_path / "out" / "report.json").read_text())
    assert report["leak_alarm"]["thresholds"] == knowntime.LEAK_THRESHOLDS
    manifest = json.loads((tmp_path / "out" / "manifest.json").read_text())
    assert not manifest["counts"]["known_time"]["feed_known_at"]["proves_nothing"]
    assert "## Leak alarm" in (tmp_path / "out" / "report.md").read_text()


def test_shards_of_a_day_give_the_same_report(tmp_path, examples_of):
    rng = np.random.default_rng(8)
    frames = []
    for offset in range(3):
        size = 300
        frames.append(
            examples_of(
                size,
                service_date=START.date() + timedelta(days=offset),
                trip_id=[f"d{offset}t{i % 41}" for i in range(size)],
                as_of=START + timedelta(days=offset),
                feed_known_at=START + timedelta(days=offset, seconds=-30),
                current_known_at=START + timedelta(days=offset, seconds=-60),
                scheduled_arrival=[
                    START + timedelta(days=offset, minutes=10 + i % 50) for i in range(size)
                ],
                final_arrival=[
                    START + timedelta(days=offset, minutes=12 + i % 50) for i in range(size)
                ],
                final_delay_s=[int(v) for v in rng.integers(-60, 900, size)],
                feed_delay_s=[int(v) for v in rng.integers(-60, 900, size)],
            )
        )
    pl.concat(frames).write_parquet(tmp_path / "days.parquet")
    outputs = {}
    for shards in ("1", "4"):
        out = tmp_path / f"shards-{shards}"
        cli.main(
            [
                "score",
                "--examples",
                str(tmp_path / "days.parquet"),
                "--out",
                str(out),
                "--shards",
                shards,
                "--replicates",
                "20",
                "--min-pairs",
                "5",
                "--models",
                "feed,b0",
            ]
        )
        outputs[shards] = [(out / name).read_bytes() for name in ("report.json", "report.md")]
    assert outputs["1"] == outputs["4"]


def test_the_detectable_effect_comes_from_an_earlier_window(tmp_path, examples_of):
    rng = np.random.default_rng(4)
    days = []
    for offset in range(21):
        size = 40
        days.append(
            examples_of(
                size,
                service_date=START.date() + timedelta(days=offset),
                as_of=START + timedelta(days=offset),
                feed_known_at=START + timedelta(days=offset, seconds=-30),
                current_known_at=START + timedelta(days=offset, seconds=-60),
                scheduled_arrival=[
                    START + timedelta(days=offset, minutes=10 + i % 50) for i in range(size)
                ],
                final_arrival=[
                    START + timedelta(days=offset, minutes=12 + i % 50) for i in range(size)
                ],
                final_delay_s=[int(v) for v in rng.integers(0, 900, size)],
                feed_delay_s=[int(v) for v in rng.integers(0, 900, size)],
            )
        )
    pl.concat(days).write_parquet(tmp_path / "window.parquet")
    args = ["--replicates", "20", "--min-pairs", "5", "--models", "feed,b0", "--shards", "1"]
    first = tmp_path / "first"
    cli.main(["score", "--examples", str(tmp_path / "window.parquet"), "--out", str(first), *args])
    manifest = json.loads((first / "manifest.json").read_text())
    assert manifest["smallest_detectable_effect"]["status"].startswith("not computed")
    second = tmp_path / "second"
    cli.main(
        [
            "score",
            "--examples",
            str(tmp_path / "window.parquet"),
            "--out",
            str(second),
            "--prior-report",
            str(first / "report.json"),
            *args,
        ]
    )
    detectable = json.loads((second / "manifest.json").read_text())["smallest_detectable_effect"]
    assert detectable["planned_days"] == 21
    found = [e for e in detectable["effects"] if e["cell"] == "all" and e["score"] == "mae"]
    assert found
    assert found[0]["smallest_detectable_difference"] > 0


def bracket_examples(examples_of, count: int = 40) -> pl.DataFrame:
    half = count // 2
    return examples_of(
        count,
        service_date=START.date(),
        as_of=START,
        feed_known_at=START - timedelta(seconds=30),
        current_known_at=START - timedelta(seconds=60),
        scheduled_arrival=[START + timedelta(minutes=10 + i) for i in range(count)],
        final_arrival=[START + timedelta(minutes=12 + i) for i in range(count)],
        final_known_at=[START + timedelta(minutes=-1 if i < half else 5) for i in range(count)],
        feed_delay_s=[300 if i < half else 120 for i in range(count)],
        final_delay_s=[300 if i < half else 420 for i in range(count)],
    )


def test_every_feed_report_prints_both_sides_of_the_bracket(tmp_path, examples_of):
    bracket_examples(examples_of).write_parquet(tmp_path / "day.parquet")
    out = tmp_path / "out"
    args = ["--out", str(out), "--replicates", "10", "--min-pairs", "5"]
    assert cli.main(["score", "--examples", str(tmp_path / "day.parquet"), *args]) == 0
    bracket = json.loads((out / "report.json").read_text())["feed_bracket"]
    overall = bracket["rows"][0]
    assert overall["bucket"] == "all"
    assert (overall["all"]["pairs"], overall["all"]["mae"][0]) == (40, pytest.approx(2.5))
    assert (overall["after_as_of"]["pairs"], overall["after_as_of"]["mae"][0]) == (20, 5.0)
    assert (overall["known_by_as_of"]["pairs"], overall["known_by_as_of"]["mae"][0]) == (20, 0.0)
    assert overall["unknown"]["pairs"] == 0
    assert bracket["ends"] == ["all", "after_as_of"]
    near = next(row for row in bracket["rows"] if row["bucket"] == "0_15")
    assert near["all"]["pairs"] == near["known_by_as_of"]["pairs"] == 6
    text = (out / "report.md").read_text()
    assert "## Feed bracket" in text
    assert "| all | 40 | 2.50 | 100.0 % | 20 | 5.00 | 100.0 % | 20 | 0.00 | 100.0 % | 0 |" in text
    examples_of(10, service_date=START.date()).write_parquet(tmp_path / "plain.parquet")
    assert cli.main(["score", "--examples", str(tmp_path / "plain.parquet"), *args]) == 0
    assert "carry no final_known_at" in (out / "report.md").read_text()


def test_feed_or_plan_scores_every_open_question_and_gives_the_coverage(tmp_path, examples_of):
    count = 40
    frame = bracket_examples(examples_of, count).with_columns(
        pl.when(pl.col("stop_index") % 4 == 0)
        .then(pl.lit(None, dtype=pl.Int32))
        .otherwise(pl.col("feed_delay_s"))
        .alias("feed_delay_s")
    )
    frame.write_parquet(tmp_path / "day.parquet")
    out = tmp_path / "out"
    args = ["--out", str(out), "--replicates", "10", "--min-pairs", "5"]
    assert cli.main(["score", "--examples", str(tmp_path / "day.parquet"), *args]) == 0
    report = json.loads((out / "report.json").read_text())["blocks"]
    coverage = report["feed_coverage"]["slices"]["all"][0]
    assert coverage["point_pairs"] == count
    assert coverage["answered"] == {"feed_or_plan": count, "feed": 30}
    assert coverage["answers"] == {"feed": 30}
    assert "trips" not in coverage
    assert coverage["feed_coverage"] == pytest.approx(0.75)
    planned = frame.filter(pl.col("feed_delay_s").is_null())
    expected = (
        frame.select(
            (pl.col("feed_delay_s").fill_null(0) // 60 - pl.col("final_delay_s") // 60).abs()
        )
        .to_series()
        .mean()
    )
    assert coverage["scores"]["feed_or_plan"]["mae"][0] == pytest.approx(expected)
    assert planned.height == 10
    assert report["point"]["slices"]["all"][0]["point_pairs"] == 30
    assert report["point"]["slices"]["all"][0]["feed_coverage"] == pytest.approx(0.75)
    chances = report["feed_coverage_chances"]["slices"]["all"][0]
    assert chances["answers"] == {"feed_p6": 30}
    assert chances["answered_chances"] == {"feed_or_plan": {"p6": 40, "p16": 40}}
    assert chances["feed_coverage"] == pytest.approx(0.75)
    assert report["chances"]["slices"]["all"][0]["feed_coverage"] == pytest.approx(0.75)
    assert "every open question" in report["feed_coverage"]["example_set"]
    assert "(feed)" in report["point"]["example_set"]
    manifest = json.loads((out / "manifest.json").read_text())
    assert manifest["counts"]["plan_stands_in"] == 10
    text = (out / "report.md").read_text()
    assert "## Example sets" in text
    assert "## Feed or plan on every open question by all" in text
    assert expected == pytest.approx(135 / 40)
    plan_mae = coverage["scores"]["feed_or_plan"]["mae"][0]
    assert f"| all | 40 | 1 | {plan_mae:.2f} | 2.50 | 75.0 % |" in text
    written = frame.with_columns(
        pl.col("feed_delay_s").fill_null(0).alias("feed_or_plan_delay_s"),
        pl.col("feed_delay_s").is_null().alias("feed_from_plan"),
    )
    written.write_parquet(tmp_path / "written.parquet")
    again = tmp_path / "again"
    args[1] = str(again)
    assert cli.main(["score", "--examples", str(tmp_path / "written.parquet"), *args]) == 0
    assert (again / "report.json").read_bytes() == (out / "report.json").read_bytes()
    wrong = written.with_columns(pl.lit(60, dtype=pl.Int32).alias("feed_or_plan_delay_s"))
    wrong.write_parquet(tmp_path / "wrong.parquet")
    with pytest.raises(examples.ExampleError, match="disagree"):
        cli.main(["score", "--examples", str(tmp_path / "wrong.parquet"), *args])


def day_rows(examples_of, utc: int, berlin: int, count: int, first: int, **columns):
    start = START + timedelta(days=utc)
    return examples_of(
        count,
        service_date=START.date() + timedelta(days=utc),
        service_date_berlin=START.date() + timedelta(days=berlin),
        stop_index=list(range(first, first + count)),
        as_of=start,
        feed_known_at=start - timedelta(seconds=30),
        current_known_at=start - timedelta(seconds=60),
        scheduled_arrival=[start + timedelta(minutes=10 + i % 40) for i in range(count)],
        final_arrival=[start + timedelta(minutes=12 + i % 40) for i in range(count)],
        **columns,
    )


def test_intervals_cluster_by_the_berlin_service_date(tmp_path, examples_of):
    pl.concat(
        [
            day_rows(examples_of, 0, 0, 20, 0),
            day_rows(examples_of, 0, 1, 10, 20),
            day_rows(examples_of, 1, 1, 20, 0),
            day_rows(examples_of, 1, 2, 5, 20),
        ]
    ).write_parquet(tmp_path / "days.parquet")
    out = tmp_path / "out"
    args = ["--out", str(out), "--replicates", "10", "--min-pairs", "5", "--shards", "1"]
    assert cli.main(["score", "--examples", str(tmp_path / "days.parquet"), *args]) == 0
    manifest = json.loads((out / "manifest.json").read_text())
    assert manifest["counts"]["days_scored"] == ["2026-11-07", "2026-11-08"]
    assert manifest["counts"]["examples"] == 50
    assert manifest["counts"]["service_day"] == {
        "berlin": 50,
        "as_written": 0,
        "moved": 10,
        "outside": 5,
    }
    assert manifest["window"]["service_day_column"] == "service_date_berlin"
    assert manifest["window"]["days_missing_first_hour"] == ["2026-11-07"]
    assert manifest["rules"]["service_day"] == run.SERVICE_DAY_RULE
    weekdays = json.loads((out / "report.json").read_text())["blocks"]["point"]["slices"]["weekday"]
    assert {row["cell"]["weekday"]: row["point_pairs"] for row in weekdays} == {
        "sat": 20,
        "sun": 30,
    }


def test_examples_in_a_crawl_gap_are_a_slice_and_can_be_left_out(tmp_path, examples_of):
    gaps = [i % 5 == 0 for i in range(40)]
    bracket_examples(examples_of).with_columns(
        pl.Series("crawl_gap", gaps, dtype=pl.Boolean)
    ).write_parquet(tmp_path / "day.parquet")
    counts = {}
    for name, extra in (("kept", []), ("left", ["--exclude-crawl-gaps"])):
        out = tmp_path / name
        args = ["--out", str(out), "--replicates", "10", "--min-pairs", "5", *extra]
        assert cli.main(["score", "--examples", str(tmp_path / "day.parquet"), *args]) == 0
        manifest = json.loads((out / "manifest.json").read_text())
        report = json.loads((out / "report.json").read_text())["blocks"]
        counts[name] = (
            manifest["counts"]["crawl_gap"],
            manifest["counts"]["open_questions"],
            {
                row["cell"]["crawl_gap"]: row["point_pairs"]
                for row in report["point"]["slices"]["crawl_gap"]
            },
            manifest["rules"]["exclude_crawl_gaps"],
        )
    assert counts["kept"] == (
        {"in_gap": 8, "unknown": 0, "excluded": 0},
        40,
        {"no_gap": 32, "in_gap": 8},
        False,
    )
    assert counts["left"] == ({"in_gap": 8, "unknown": 0, "excluded": 8}, 32, {"no_gap": 32}, True)


def exact_feed_days(examples_of, days: int = 3, count: int = 12) -> pl.DataFrame:
    """The feed equals the final on every row (it scores 0), persistence does not."""
    return pl.concat(
        [
            day_rows(
                examples_of,
                offset,
                offset,
                count,
                0,
                feed_delay_s=[60 * (i % 4) for i in range(count)],
                final_delay_s=[60 * (i % 4) for i in range(count)],
                current_delay_s=[60 * (i % 3) + 60 * offset for i in range(count)],
            ).drop("service_date_berlin")
            for offset in range(days)
        ]
    )


def test_skill_against_a_reference_that_scores_zero_is_null_with_its_reason(tmp_path, examples_of):
    exact_feed_days(examples_of).write_parquet(tmp_path / "days.parquet")
    out = tmp_path / "out"
    args = ["--out", str(out), "--replicates", "20", "--min-pairs", "1", "--min-clusters", "3"]
    command = ["score", "--examples", str(tmp_path / "days.parquet"), "--models", "feed,b0"]
    assert cli.main([*command, *args, "--shards", "1"]) == 0
    overall = json.loads((out / "report.json").read_text())["blocks"]["point"]["slices"]["all"][0]
    assert overall["scores"]["feed"]["mae"][0] == 0.0
    assert overall["skill"]["b0"]["feed"]["mae"] == [None, None, None]
    assert "b0" not in overall["skill_second"]
    assert "scores 0" in overall["skill_missing"]["b0"]["feed"]["mae"]
    assert overall["skill"]["feed"]["b0"]["mae"][0] == 1.0
    assert (
        "point by all, all: skill of b0 against feed (mae): the reference scores 0"
        in (out / "report.md").read_text()
    )


def test_a_run_writes_its_sums_first_and_renders_again_from_them(tmp_path, examples_of):
    exact_feed_days(examples_of).write_parquet(tmp_path / "days.parquet")
    command = ["score", "--examples", str(tmp_path / "days.parquet"), "--models", "feed,b0"]
    common = ["--replicates", "20", "--min-pairs", "1", "--min-clusters", "3"]
    first, second = tmp_path / "first", tmp_path / "second"
    assert cli.main([*command, *common, "--out", str(first)]) == 0
    assert (first / "sums" / "point" / "sums" / "all.parquet").exists()
    again = [*command, *common, "--out", str(second), "--from-sums", str(first / "sums")]
    assert cli.main(again) == 0
    for name in ("report.json", "report.md"):
        assert (second / name).read_bytes() == (first / name).read_bytes()
    manifests = [json.loads((out / "manifest.json").read_text()) for out in (first, second)]
    assert manifests[0]["sums"] == {"rendered_from": "examples", "written_to": "sums"}
    assert manifests[1]["sums"]["rendered_from"] == "sums"
    assert manifests[1]["counts"] == manifests[0]["counts"]
    with pytest.raises(scorer_sums.SumsError, match=r"arguments\.cancelled"):
        cli.main([*again, "--cancelled", "void"])


def test_a_run_prints_the_examples_left_out_for_gaps_and_needs_the_mark(tmp_path, examples_of):
    frame = bracket_examples(examples_of)
    frame.with_columns(
        pl.Series("crawl_gap", [i < 3 for i in range(frame.height)], dtype=pl.Boolean)
    ).write_parquet(tmp_path / "marked.parquet")
    out = tmp_path / "out"
    args = ["--out", str(out), "--replicates", "10", "--min-pairs", "5", "--exclude-crawl-gaps"]
    assert cli.main(["score", "--examples", str(tmp_path / "marked.parquet"), *args]) == 0
    assert (
        "Crawl gaps: 3 of 40 examples have as_of in a gap of the crawl, 3 of them left out "
        "(--exclude-crawl-gaps); 0 carry no crawl_gap mark."
    ) in (out / "report.md").read_text()
    frame.write_parquet(tmp_path / "unmarked.parquet")
    with pytest.raises(examples.ExampleError, match="needs the column crawl_gap, and no example"):
        cli.main(["score", "--examples", str(tmp_path / "unmarked.parquet"), *args])


@pytest.mark.parametrize(
    ("corrupt", "message"),
    [
        (pl.col("feed.abs") + 1_000_000, r"point/sums/all\.parquet, column feed\.abs: changed"),
        (
            pl.col("feed.abs").cast(pl.Float64) * float("inf"),
            r"point/sums/all\.parquet, column feed\.abs: Float64, not Int64, 1 values not finite",
        ),
    ],
)
def test_from_sums_refuses_a_changed_or_infinite_sum(tmp_path, examples_of, corrupt, message):
    exact_feed_days(examples_of, days=1).write_parquet(tmp_path / "day.parquet")
    command = ["score", "--examples", str(tmp_path / "day.parquet"), "--models", "feed,b0"]
    common = ["--replicates", "10", "--min-pairs", "1"]
    first = tmp_path / "first"
    assert cli.main([*command, *common, "--out", str(first)]) == 0
    target = first / "sums" / "point" / "sums" / "all.parquet"
    pl.read_parquet(target).with_columns(corrupt.alias("feed.abs")).write_parquet(target)
    again = [
        *command,
        *common,
        "--out",
        str(tmp_path / "again"),
        "--from-sums",
        str(first / "sums"),
    ]
    with pytest.raises(scorer_sums.SumsError, match=message):
        cli.main(again)

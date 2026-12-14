"""Command line of E1: ``gerlines-predict e1 fit | backtest | diagnose | vectors | answer`` for
version 1, and ``fit-v2 | walkforward | bydelay | vectors-v2 | answer-v2`` for version 2."""

import argparse
import json
import time
from datetime import date
from pathlib import Path

from gerlines_predict.e1 import (
    backtest,
    bydelay,
    curve_reader,
    curve_vectors,
    curves,
    diagnose,
    fit,
    protocol,
    reader,
    summary,
    table,
    vectors,
    walkforward,
)
from gerlines_predict.e1.sample import Sample
from gerlines_predict.scorer import calendar

DEFAULT_OUT = Path("data/predict/e1")


def add_commands(commands) -> None:
    e1 = commands.add_parser("e1", help="E1, the table of the feed's error (WP-16.3a)")
    sub = e1.add_subparsers(dest="e1_command", required=True)
    fitting = sub.add_parser("fit", help="fit a table on the sample's model days of a window")
    fitting.add_argument("--sample", type=Path, required=True, help="the forecast-history sample")
    fitting.add_argument("--first", required=True, help="first Berlin service day, YYYY-MM-DD")
    fitting.add_argument("--last", required=True, help="last Berlin service day, YYYY-MM-DD")
    fitting.add_argument("--out", type=Path, help="table folder (default data/predict/e1/<window>)")
    fitting.add_argument("--shards", type=int, default=fit.SHARDS, help="passes per day (memory)")
    testing = sub.add_parser("backtest", help="walk-forward folds by whole weeks, scored")
    testing.add_argument("--sample", type=Path, required=True)
    testing.add_argument("--out", type=Path, required=True, help="folder for tables and reports")
    testing.add_argument("--shards", type=int, default=8, help="scorer passes per day (memory)")
    testing.add_argument("--sets", default=",".join(backtest.REFERENCE_SETS))
    testing.add_argument("--replicates", type=int, help="bootstrap draws (default the scorer's)")
    testing.add_argument(
        "--from-sums",
        type=Path,
        help="an earlier backtest folder: render every report again from its sums",
    )
    testing.add_argument("--drift", action="store_true", help="also measure the drift figure")
    checking = sub.add_parser(
        "diagnose", help="coverage and calibration by feed delay, the running maximum's bias"
    )
    checking.add_argument("--sample", type=Path, required=True)
    checking.add_argument("--backtest", type=Path, required=True, help="a backtest folder")
    checking.add_argument("--out", type=Path, required=True, help="folder for the report")
    making = sub.add_parser("vectors", help="seeded query vectors with the reader's answers")
    making.add_argument(
        "--table", type=Path, help="table folder (default: write the synthetic one)"
    )
    making.add_argument("--synthetic", type=Path, help="write the synthetic table to this folder")
    making.add_argument("--out", type=Path, required=True, help="the vectors file (.json)")
    making.add_argument("--count", type=int, default=vectors.COUNT)
    making.add_argument("--seed", type=int, default=vectors.SEED)
    asking = sub.add_parser("answer", help="answer one query from a table")
    asking.add_argument("--table", type=Path, required=True)
    asking.add_argument("--category", required=True, help="category code or group name")
    asking.add_argument("--minutes-ahead", type=float, required=True)
    asking.add_argument("--feed-delay-s", type=int, required=True)
    asking.add_argument("--cancelled", choices=[reader.LATE, reader.VOID], default=reader.LATE)
    add_v2_commands(sub)


def add_v2_commands(sub) -> None:
    fitting = sub.add_parser("fit-v2", help="fit a version 2 table on the model days of a window")
    fitting.add_argument("--sample", type=Path, required=True)
    fitting.add_argument("--first", required=True, help="first Berlin service day, YYYY-MM-DD")
    fitting.add_argument("--last", required=True, help="last Berlin service day, YYYY-MM-DD")
    fitting.add_argument("--out", type=Path, required=True, help="table folder")
    fitting.add_argument("--shards", type=int, default=fit.SHARDS, help="passes per day (memory)")
    walking = sub.add_parser("walkforward", help="version 2 under its protocol, scored")
    walking.add_argument("--sample", type=Path, required=True)
    walking.add_argument("--part", choices=walkforward.PARTS, required=True)
    walking.add_argument("--out", type=Path, required=True, help="folder for tables and reports")
    walking.add_argument("--shards", type=int, default=8, help="scorer passes per day (memory)")
    walking.add_argument("--fit-shards", type=int, default=fit.SHARDS)
    walking.add_argument("--runs", help="comma-separated runs (default: the protocol's)")
    walking.add_argument("--replicates", type=int, help="bootstrap draws (default the scorer's)")
    walking.add_argument("--prior-report", type=Path, help="an earlier report, detectable effects")
    walking.add_argument("--from-sums", type=Path, help="render again from an earlier folder")
    keyed = sub.add_parser("bydelay", help="calibration and coverage by the feed's delay, v2")
    keyed.add_argument("--sample", type=Path, required=True)
    keyed.add_argument("--part", choices=walkforward.PARTS, required=True)
    keyed.add_argument("--tables", type=Path, required=True, help="a walkforward folder")
    keyed.add_argument("--out", type=Path, required=True)
    making = sub.add_parser("vectors-v2", help="seeded vectors for format version 2")
    making.add_argument("--table", type=Path, help="table folder (default: the synthetic one)")
    making.add_argument("--synthetic", type=Path, help="write the synthetic table to this folder")
    making.add_argument("--out", type=Path, required=True)
    making.add_argument("--count", type=int, default=curve_vectors.COUNT)
    making.add_argument("--seed", type=int, default=curve_vectors.SEED)
    asking = sub.add_parser("answer-v2", help="answer one query from a version 2 table")
    asking.add_argument("--table", type=Path, required=True)
    asking.add_argument("--category", required=True, help="category code or group name")
    asking.add_argument("--minutes-ahead", type=float, required=True)
    asking.add_argument("--feed-delay-s", type=int, required=True)
    asking.add_argument(
        "--cancelled", choices=[curve_reader.LATE, curve_reader.VOID], default=curve_reader.LATE
    )


def fit_command(args: argparse.Namespace) -> int:
    started = time.monotonic()
    sample = Sample.read(args.sample)
    first, last = date.fromisoformat(args.first), date.fromisoformat(args.last)
    days = [day for day in sample.model_days if first <= day <= last]
    if not days:
        msg = f"the sample has no model day from {first} to {last}"
        raise SystemExit(msg)
    out = args.out or DEFAULT_OUT / f"{days[0].isoformat()}_{days[-1].isoformat()}"
    hashes = backtest.fit_table(sample, days, out, args.shards, fit.stderr_log(started))
    print(json.dumps({"out": str(out), "days": len(days), "sha256": hashes}, indent=1))
    return 0


def backtest_command(args: argparse.Namespace) -> int:
    started = time.monotonic()
    log = fit.stderr_log(started)
    sample = Sample.read(args.sample)
    options = backtest.Options(
        shards=args.shards,
        replicates=args.replicates,
        sets=tuple(name for name in args.sets.split(",") if name),
    )
    hashes = backtest.run_backtest(sample, args.out, options, log, args.from_sums)
    folds = sample.folds()
    tables_root = args.out if args.from_sums is None else args.from_sums
    fits = {}
    for fold in folds:
        folder = backtest.table_folder(tables_root, fold.fit_days)
        report = json.loads((folder / "fit.json").read_text(encoding="utf-8"))
        fits[folder.name] = {**report, "days": [d.isoformat() for d in fold.fit_days]}
    document = summary.collect(args.out, [fold.name for fold in folds], options.sets)
    document["fits"] = {
        name: {
            "keys": report["keys"],
            "shares": report["shares"],
            "raw_breaks": report["raw_breaks"],
        }
        for name, report in fits.items()
    }
    document["folds_plan"] = [
        {
            "name": fold.name,
            "test": [d.isoformat() for d in fold.test_days],
            "fit_first": fold.fit_days[0].isoformat(),
            "fit_last": fold.fit_days[-1].isoformat(),
            "fit_days": len(fold.fit_days),
        }
        for fold in folds
    ]
    tail = summary.keys_lines(fits)
    last_name = backtest.table_folder(tables_root, folds[-1].fit_days).name
    tail += summary.shares_lines(fits[last_name]["shares"], last_name)
    tail += summary.breaks_lines(fits[last_name]["raw_breaks"], last_name)
    if args.drift:
        drift = backtest.drift(sample)
        document["drift"] = drift
        tail += summary.drift_lines(drift)
    text = summary.markdown(document, {"tail": tail})
    (args.out / "backtest.json").write_text(table.canonical(document), encoding="utf-8")
    (args.out / "backtest.md").write_text(text, encoding="utf-8")
    hashes["summary"] = {
        name: table.sha256_of(args.out / name) for name in ("backtest.json", "backtest.md")
    }
    (args.out / "hashes.json").write_text(table.canonical(hashes), encoding="utf-8")
    log("done")
    print(json.dumps(hashes["summary"], indent=1))
    return 0


def diagnose_command(args: argparse.Namespace) -> int:
    started = time.monotonic()
    sample = Sample.read(args.sample)
    report, frame = diagnose.diagnose(
        sample,
        lambda fold: backtest.table_folder(args.backtest, fold.fit_days),
        fit.stderr_log(started),
    )
    args.out.mkdir(parents=True, exist_ok=True)
    frame.write_parquet(args.out / "diagnose.parquet")
    (args.out / "diagnose.json").write_text(table.canonical(report), encoding="utf-8")
    (args.out / "diagnose.md").write_text(summary.diagnose_lines(report), encoding="utf-8")
    print(json.dumps({"out": str(args.out), "floor_bias": report["floor_bias"]}, indent=1))
    return 0


def vectors_command(args: argparse.Namespace) -> int:
    folder = args.table
    if folder is None:
        if args.synthetic is None:
            msg = "vectors needs --table or --synthetic"
            raise SystemExit(msg)
        table.write(vectors.synthetic(args.seed), args.synthetic)
        folder = args.synthetic
    result = vectors.write(folder, args.out, args.count, args.seed)
    print(json.dumps({"out": str(args.out), **result}))
    return 0


def answer_command(args: argparse.Namespace) -> int:
    fitted, _ = table.read(args.table)
    answer = reader.Reader(fitted, args.cancelled).answer(
        args.category, args.minutes_ahead, args.feed_delay_s
    )
    print(json.dumps(answer.__dict__, indent=1))
    return 0


def fit_v2_command(args: argparse.Namespace) -> int:
    started = time.monotonic()
    sample = Sample.read(args.sample)
    first, last = date.fromisoformat(args.first), date.fromisoformat(args.last)
    named = set(calendar.excluded(first, last))
    days = [day for day in sample.model_days if first <= day <= last and day not in named]
    if not days:
        msg = f"the sample has no fit day from {first} to {last}"
        raise SystemExit(msg)
    files = protocol.files_with_previous(sample, days)
    fitted, report = curves.fitted(
        files, days, sample.description(), args.shards, fit.stderr_log(started)
    )
    hashes = curves.write(fitted, args.out)
    (args.out / "fit.json").write_text(curves.canonical(report), encoding="utf-8")
    hashes["fit.json"] = curves.sha256_of(args.out / "fit.json")
    print(json.dumps({"out": str(args.out), "days": len(days), "sha256": hashes}, indent=1))
    return 0


def walkforward_command(args: argparse.Namespace) -> int:
    started = time.monotonic()
    sample = Sample.read(args.sample)
    labels = tuple(name for name in args.runs.split(",") if name) if args.runs else ()
    options = walkforward.Options(
        shards=args.shards,
        fit_shards=args.fit_shards,
        replicates=args.replicates,
        prior_report=args.prior_report,
        labels=labels,
        from_sums=args.from_sums,
    )
    hashes = walkforward.run_part(sample, args.part, args.out, options, fit.stderr_log(started))
    print(json.dumps(hashes["pooled"], indent=1))
    return 0


def bydelay_command(args: argparse.Namespace) -> int:
    started = time.monotonic()
    sample = Sample.read(args.sample)
    context = walkforward.context_of(sample, args.part, args.tables, walkforward.Options())
    report = bydelay.run(sample, context, args.out, fit.stderr_log(started))
    print(json.dumps({"out": str(args.out), "sha256": report}, indent=1))
    return 0


def vectors_v2_command(args: argparse.Namespace) -> int:
    folder = args.table
    if folder is None:
        if args.synthetic is None:
            msg = "vectors-v2 needs --table or --synthetic"
            raise SystemExit(msg)
        curves.write(curve_vectors.synthetic(args.seed), args.synthetic)
        folder = args.synthetic
    result = curve_vectors.write(folder, args.out, args.count, args.seed)
    print(json.dumps({"out": str(args.out), **result}))
    return 0


def answer_v2_command(args: argparse.Namespace) -> int:
    read = curve_reader.CurveReader(curves.read(args.table), args.cancelled)
    answer = read.answer(args.category, args.minutes_ahead, args.feed_delay_s)
    print(json.dumps(answer.__dict__, indent=1))
    return 0


def dispatch(args: argparse.Namespace) -> int | None:
    if args.command != "e1":
        return None
    commands = {
        "fit": fit_command,
        "backtest": backtest_command,
        "vectors": vectors_command,
        "diagnose": diagnose_command,
        "answer": answer_command,
        "fit-v2": fit_v2_command,
        "walkforward": walkforward_command,
        "bydelay": bydelay_command,
        "vectors-v2": vectors_v2_command,
        "answer-v2": answer_v2_command,
    }
    return commands[args.e1_command](args)

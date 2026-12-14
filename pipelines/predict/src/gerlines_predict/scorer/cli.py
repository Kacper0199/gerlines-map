"""Command line of the scorer: ``gerlines-predict score``, ``score-piebro``, ``score-shadow``."""

import argparse
import json
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field, replace
from datetime import date, timedelta
from pathlib import Path

import polars as pl

from gerlines_predict import shadow as legacy_shadow
from gerlines_predict.scorer import (
    calendar,
    engine,
    examples,
    knowntime,
    manifest,
    multiplicity,
    piebro,
    power,
    questions,
    references,
    run,
    scores,
    shadow,
    sums,
)

DEFAULT_MODELS = {"score": "feed", "score-piebro": "b0,b1,clim"}


def add_common(parser: argparse.ArgumentParser, models: str | None) -> None:
    parser.add_argument("--out", type=Path, required=True, help="folder for report and manifest")
    parser.add_argument("--unit", choices=sorted(questions.TICK_SECONDS), default="minutes")
    parser.add_argument(
        "--cancelled",
        choices=[rule.value for rule in questions.CancelledRule],
        default=questions.DEFAULT_RULE.value,
        help="how a cancelled stop counts for the chances (default: late, the traveller's view)",
    )
    parser.add_argument("--replicates", type=int, default=engine.Options.replicates)
    parser.add_argument("--seed", type=int, default=engine.Options.seed)
    parser.add_argument("--min-pairs", type=int, default=engine.Options.min_pairs)
    parser.add_argument("--min-clusters", type=int, default=engine.Options.min_clusters)
    parser.add_argument("--min-bin", type=int, default=engine.Options.min_bin)
    parser.add_argument("--table", type=Path, help="served B1 table (.json.gz): b1, card")
    parser.add_argument(
        "--held-out-month", help="the month untouched by any choice (YYYY-MM), for the gates"
    )
    parser.add_argument(
        "--prior-report",
        type=Path,
        help="an earlier window's report.json, for the detectable effect",
    )
    parser.add_argument("--converted", type=Path, help="data/backfill/piebro")
    if models is not None:
        parser.add_argument(
            "--from-sums",
            type=Path,
            help="render from the sums an earlier run of the same command wrote (<out>/sums)",
        )
    parser.add_argument(
        "--climatology", nargs=2, metavar=("FIRST", "LAST"), help="fit days of the climatology"
    )
    if models is not None:
        parser.add_argument("--models", default=models, help="comma-separated model names")


def add_commands(commands) -> None:
    generic = commands.add_parser("score", help="score examples (Parquet) against references")
    generic.add_argument("--examples", type=Path, nargs="+", required=True)
    generic.add_argument("--keep-named-days", action="store_true", help="score excluded days")
    generic.add_argument("--shards", type=int, default=8, help="passes per day, by trip (memory)")
    generic.add_argument(
        "--exclude-crawl-gaps",
        action="store_true",
        help="leave out examples whose as_of falls in a gap of the crawl (crawl_gap), counted",
    )
    add_common(generic, DEFAULT_MODELS["score"])
    window = commands.add_parser("score-piebro", help="score whole converted piebro days")
    window.add_argument("--first", required=True, help="first service day, YYYY-MM-DD")
    window.add_argument("--last", required=True, help="last service day, YYYY-MM-DD")
    window.add_argument("--shards", type=int, default=8, help="passes per day (memory)")
    window.add_argument("--keep-named-days", action="store_true", help="score excluded days")
    add_common(window, DEFAULT_MODELS["score-piebro"])
    live = commands.add_parser("score-shadow", help="the live shadow check as a scorer profile")
    live.add_argument("--details", type=Path, required=True, help="shadow_details.ts output")
    live.add_argument("--finals", type=Path, required=True, help="stop_event finals (CSV)")
    live.add_argument(
        "--legacy",
        action="store_true",
        help="compare field by field with the frozen score tables of the shadow check",
    )
    live.add_argument("--document", type=Path, help="docs/predictions.md to compare rows with")
    add_common(live, None)


def options_of(args: argparse.Namespace, cluster: str = "service_date") -> engine.Options:
    return engine.Options(
        unit=args.unit,
        cluster=cluster,
        replicates=args.replicates,
        seed=args.seed,
        min_pairs=args.min_pairs,
        min_clusters=args.min_clusters,
        min_bin=args.min_bin,
    )


def days_between(first: date, last: date) -> list[date]:
    return list(calendar.days(first, last))


PIEBRO_CLIMATOLOGY_RULE = questions.CancelledRule.VOID
PIEBRO_COPIED = (
    ("current_known_at", "the piebro adapter sets it to as_of, the actual departure it is made of"),
)
LEAK_SCHEMA = {"bucket": pl.String, "pairs": pl.Int64, "equal": pl.Int64}


def climatology_of(
    args: argparse.Namespace, rule: str | None = None
) -> tuple[references.Climatology | None, list[Path]]:
    """The climatology fitted with ``rule`` (default: the run's cancelled-stop rule)."""
    if not args.climatology:
        return None, []
    if args.converted is None:
        msg = "--climatology needs --converted"
        raise SystemExit(msg)
    first, last = (date.fromisoformat(day) for day in args.climatology)
    files = [piebro.day_files(args.converted, day.isoformat()) for day in days_between(first, last)]
    parts, latest = [], []
    for stops, trips in files:
        outcomes = piebro.outcomes(stops, trips)
        parts.append(references.Climatology.counts(outcomes).collect())
        latest.append(references.Climatology.latest_arrival(outcomes))
    known = [moment for moment in latest if moment is not None]
    if not known:
        msg = "the climatology's days hold no final arrival, so its known time is unknown"
        raise SystemExit(msg)
    spec = references.ClimatologySpec(rule=rule or args.cancelled)
    fitted = references.Climatology.fit(pl.concat(parts), (first, last), spec, max(known))
    return fitted, [path for pair in files for path in pair]


def artefact_entries(setup: run.Setup, table_path: Path | None) -> dict:
    out = {}
    if setup.table is not None and table_path is not None:
        out["b1_table"] = {
            **manifest.file_entry(table_path),
            "trained_from": setup.table.meta["trainedFrom"],
            "trained_to": setup.table.meta["trainedTo"],
            "known_at": setup.table.known_at.isoformat(),
        }
    if setup.climatology is not None:
        out["climatology"] = {
            "first_day": setup.climatology.first_day.isoformat(),
            "last_day": setup.climatology.last_day.isoformat(),
            "known_at": setup.climatology.known_at.isoformat(),
            "min_count": setup.climatology.spec.min_count,
            "cancelled_rule": setup.climatology.spec.rule,
            "cells": setup.climatology.table.height,
        }
    for artefact in (a for producer in setup.producers for a in producer.artefacts):
        out[artefact.name] = artefact.entry
    return out


def setup_of(
    args: argparse.Namespace, climatology_rule: str | None = None
) -> tuple[run.Setup, list[Path]]:
    """The run's setup and the files its climatology was fitted on."""
    table = references.ServedTable.read(args.table) if args.table else None
    climatology, files = climatology_of(args, climatology_rule)
    models = tuple(name for name in args.models.split(",") if name)
    setup = run.Setup(
        options=options_of(args),
        rule=questions.CancelledRule(args.cancelled),
        held_out_month=getattr(args, "held_out_month", None),
        models=models,
        table=table,
        climatology=climatology,
    )
    return setup, files


def window_entry(first: date, last: date, excluded: dict, keep: bool) -> dict:
    return {
        "first_day": first.isoformat(),
        "last_day": last.isoformat(),
        "named_days": manifest.excluded_days(calendar.named_days(first, last)),
        "excluded_days": [] if keep else manifest.excluded_days(excluded),
        "exclusion_reasons": [] if keep else list(calendar.REASONS),
    }


def rules_entry(args: argparse.Namespace) -> dict:
    """Every fixed value a result depends on, from the constants that define it."""
    return {
        "unit": args.unit,
        "cancelled_stop": args.cancelled,
        "cancelled_stop_default": questions.DEFAULT_RULE.value,
        "thresholds_minutes": list(questions.THRESHOLDS_MIN),
        "min_pairs": args.min_pairs,
        "min_clusters": args.min_clusters,
        "min_bin": args.min_bin,
        "calibration_family_level": engine.Options.family,
        "calibration_bins": scores.BINS,
        "calibration_tolerance": engine.Options.tolerance,
        "log_loss_floor": scores.LOG_FLOOR,
        "fixed_point": scores.FIXED,
        "interval_level": engine.Options.level,
        "median_clip_minutes": engine.Options.median_clip_minutes,
        "leak_alarm_thresholds": knowntime.LEAK_THRESHOLDS,
        "leak_alarm_late_seconds": knowntime.LEAK_LATE_SECONDS,
        "leak_alarm_min_pairs": knowntime.LEAK_MIN_PAIRS,
        "service_day": run.SERVICE_DAY_RULE,
        "exclude_crawl_gaps": getattr(args, "exclude_crawl_gaps", False),
    }


@dataclass(frozen=True)
class Outcome:
    profile: str
    report: dict
    tally: run.Tally
    inputs: list[Path]
    window: dict
    code: dict
    detectable: dict
    sums: dict = field(default_factory=dict)


def finish(args: argparse.Namespace, outcome: Outcome, setup: run.Setup) -> dict:
    tally = outcome.tally
    document = manifest.build(
        outcome.profile,
        outcome.inputs,
        {
            "artefacts": artefact_entries(setup, args.table),
            "window": outcome.window,
            "rules": rules_entry(args),
            "bootstrap": {
                "replicates": args.replicates,
                "seed": args.seed,
                "cluster": setup.options.cluster,
                "level": setup.options.level,
            },
            "counts": {
                "days_scored": tally.days,
                "examples": tally.examples,
                "open_questions": tally.open_questions,
                "resolved_before_as_of": tally.resolved_before_as_of,
                "plan_stands_in": tally.plan_stands_in,
                "service_day": tally.service_day,
                "crawl_gap": tally.crawl_gap,
                "voids": tally.voids,
                "known_values_checked": tally.values_checked,
                "known_time": knowntime.verdicts(tally.known_time, dict(setup.copied_known_times)),
            },
            "smallest_detectable_effect": outcome.detectable,
            "sums": outcome.sums,
        },
        outcome.code,
    )
    alarm = knowntime.leak_alarm(
        pl.concat(tally.leaks) if tally.leaks else pl.DataFrame(schema=LEAK_SCHEMA)
    )
    notes = [run.gap_line(tally, setup.exclude_crawl_gaps)] if outcome.profile == "examples" else []
    markdown = run.markdown(outcome.report, setup.models, alarm, notes)
    hashes = manifest.write(
        args.out,
        {
            "multiplicity": multiplicity.line(
                {
                    name: block["multiplicity"]
                    for name, block in outcome.report.items()
                    if isinstance(block, dict)
                }
            ),
            "conventions": run.conventions(),
            "leak_alarm": alarm,
            "feed_bracket": run.feed_bracket(outcome.report),
            "blocks": outcome.report,
        },
        document,
        {"report.md": markdown},
    )
    print(json.dumps({"out": str(args.out), "sha256": hashes}, indent=1))
    return hashes


def carries(paths: list[Path], column: str) -> bool:
    """Whether some example has a value in ``column`` (a column of nulls carries nothing)."""
    lazy = pl.scan_parquet(paths)
    if column not in lazy.collect_schema():
        return False
    return bool(lazy.select(pl.col(column).is_not_null().any()).collect().item())


def service_days(paths: list[Path]) -> list[date]:
    return (
        pl.scan_parquet(paths)
        .select(pl.col("service_date").cast(pl.Date).unique())
        .collect()["service_date"]
        .sort()
        .to_list()
    )


def examples_days(
    paths: list[Path], days: list[date], shards: int = 1
) -> Iterable[tuple[date, Callable]]:
    """One service day at a time, read with the day as a filter so files are not loaded whole,
    and split into ``shards`` parts by a hash of the trip, so a day of millions of examples never
    sits in memory at once. Every sum is additive and a trip stays in one part, so the tables
    equal those of the unsplit day; the day stays the cluster of the intervals."""
    for day in days:

        def parts(day: date = day) -> Iterable[pl.DataFrame]:
            lazy = pl.scan_parquet(paths).filter(pl.col("service_date").cast(pl.Date) == day)
            examples.check_precision(lazy)
            for shard in range(shards):
                part = lazy
                if shards > 1:
                    part = lazy.filter(pl.col("trip_id").hash(seed=0) % shards == shard)
                frame = examples.conform(part).collect()
                examples.check_keys(frame)
                examples.check_unique(frame)
                yield frame

        yield day, parts


NOT_IN_FINGERPRINT = {"out", "from_sums", "shards", "prior_report"}


def summed(
    args: argparse.Namespace,
    inputs: list[Path],
    days: Iterable[tuple[date, Callable[[], Iterable[pl.DataFrame]]]],
    setup: run.Setup,
    log: Callable[[str], None],
) -> tuple[dict, run.Tally, dict]:
    """The rendered report, the counts and the manifest's ``sums`` entry. The sums are written
    to ``<out>/sums`` before anything is rendered; with ``--from-sums`` they are read back from
    an earlier run of the same command on the same files instead of the examples."""
    arguments = {
        key: value for key, value in sorted(vars(args).items()) if key not in NOT_IN_FINGERPRINT
    }
    print_ = {"arguments": arguments, "inputs": [manifest.file_entry(path) for path in inputs]}
    if args.from_sums is not None:
        parts, tally = sums.load(args.from_sums, print_)
        entry = {"rendered_from": "sums", "sums_code": sums.code_of(args.from_sums)}
    else:
        parts, tally = run.accumulate(days, setup, log)
        sums.save(args.out / "sums", parts, tally, print_, manifest.code_version())
        log(f"sums written to {args.out / 'sums'}; a failed rendering reruns with --from-sums")
        entry = {"rendered_from": "examples", "written_to": "sums"}
    return run.render(parts, setup, tally), tally, entry


def score_command(args: argparse.Namespace, producers: tuple[run.Producer, ...] = ()) -> int:
    """``score``; ``producers`` adds models from outside the scorer, whose artefact files are
    inputs of the run."""
    started = time.monotonic()
    code = manifest.code_version()
    examples.check_files(args.examples, manifest.sha256)
    setup, climatology_files = setup_of(args)
    setup = replace(setup, producers=producers)
    produced = [path for p in producers for a in p.artefacts for path in a.files]
    days = service_days(args.examples)
    if not days:
        msg = "the examples hold no service day"
        raise examples.ExampleError(msg)
    first, last = days[0], days[-1]
    excluded = calendar.excluded(first, last)
    kept = [day for day in days if args.keep_named_days or day not in excluded]
    berlin = carries(args.examples, "service_date_berlin")
    if args.exclude_crawl_gaps and not carries(args.examples, "crawl_gap"):
        msg = "--exclude-crawl-gaps needs the column crawl_gap, and no example carries a value"
        raise examples.ExampleError(msg)
    setup = replace(setup, service_days=frozenset(kept), exclude_crawl_gaps=args.exclude_crawl_gaps)
    detectable = power.smallest_detectable(args.prior_report, len(kept))
    inputs = [*args.examples, *climatology_files, *produced]
    report, tally, entry = summed(
        args,
        inputs,
        examples_days(args.examples, days if berlin else kept, args.shards),
        setup,
        run.stderr_log(started),
    )
    window = window_entry(first, last, excluded, args.keep_named_days)
    window["service_day_column"] = "service_date_berlin" if berlin else "service_date"
    if berlin:
        held = set(days)
        window["days_missing_first_hour"] = [
            day.isoformat() for day in kept if day - timedelta(days=1) not in held
        ]
    finish(args, Outcome("examples", report, tally, inputs, window, code, detectable, entry), setup)
    return 0


def piebro_days(
    args: argparse.Namespace, days: list[date]
) -> Iterable[tuple[date, Callable[[], Iterable[pl.DataFrame]]]]:
    for day in days:
        stops, trips = piebro.day_files(args.converted, day.isoformat())

        def shards(stops: Path = stops, trips: Path = trips) -> Iterable[pl.DataFrame]:
            for shard in range(args.shards):
                yield piebro.day_examples(stops, trips, shard, args.shards)

        yield day, shards


def piebro_command(args: argparse.Namespace) -> int:
    if args.converted is None:
        msg = "score-piebro needs --converted"
        raise SystemExit(msg)
    started = time.monotonic()
    code = manifest.code_version()
    setup, climatology_files = setup_of(args, PIEBRO_CLIMATOLOGY_RULE)
    setup = replace(setup, copied_known_times=PIEBRO_COPIED)
    first, last = date.fromisoformat(args.first), date.fromisoformat(args.last)
    excluded = calendar.excluded(first, last)
    days = [d for d in days_between(first, last) if args.keep_named_days or d not in excluded]
    detectable = power.smallest_detectable(args.prior_report, len(days))
    inputs = [path for day in days for path in piebro.day_files(args.converted, day.isoformat())]
    inputs += climatology_files
    report, tally, entry = summed(
        args, inputs, piebro_days(args, days), setup, run.stderr_log(started)
    )
    window = window_entry(first, last, excluded, args.keep_named_days)
    outcome = Outcome("piebro", report, tally, inputs, window, code, detectable, entry)
    finish(args, outcome, setup)
    return 0


def shadow_command(args: argparse.Namespace) -> int:
    if args.table is None:
        msg = "score-shadow needs --table, the served table the driver used"
        raise SystemExit(msg)
    started = time.monotonic()
    code = manifest.code_version()
    args.models = "b0,b1,feed,card,feed_spread" + (",clim" if args.climatology else "")
    options = engine.Options(
        unit="minutes",
        cluster="trip_id",
        replicates=args.replicates,
        seed=args.seed,
        min_pairs=args.min_pairs,
        min_clusters=args.min_clusters,
        min_bin=args.min_bin,
    )
    climatology, climatology_files = climatology_of(args)
    table = references.ServedTable.read(args.table) if args.table else None
    report, counts = shadow.run(
        args.details,
        args.finals,
        options,
        questions.CancelledRule(args.cancelled),
        shadow.Artefacts(climatology, table),
    )
    view = shadow.legacy_view(report)
    rendered = shadow.markdown(view, report)
    checks: dict = {}
    if args.legacy:
        reference = legacy_shadow.score_tables(args.details, args.finals, args.replicates)
        checks["legacy"] = shadow.compare(reference, view)
    if args.document:
        checks["document"] = shadow.printed(args.document.read_text(), rendered)
    checks["parity"] = counts.pop("parity")
    checks["leak_alarm"] = counts.pop("leak_alarm")
    setup = run.Setup(options=options, table=table, climatology=climatology)
    document = manifest.build(
        "shadow",
        [args.details, args.finals, *climatology_files],
        {
            "artefacts": artefact_entries(setup, args.table),
            "window": {
                "first_day": counts["first_day"],
                "last_day": counts["last_day"],
                "instants": counts["instants"],
                "excluded_days": [],
            },
            "rules": rules_entry(args),
            "bootstrap": {
                "replicates": args.replicates,
                "seed": args.seed,
                "cluster": "trip_id",
                "level": options.level,
            },
            "counts": counts,
        },
        code,
    )
    hashes = manifest.write(
        args.out,
        {
            "multiplicity": multiplicity.line(
                {name: block["multiplicity"] for name, block in report.items()}
            ),
            "conventions": run.conventions(),
            "blocks": report,
            "legacy_view": view,
            "checks": checks,
        },
        document,
        {"shadow.md": rendered},
    )
    summary = {
        name: {k: v for k, v in check.items() if k not in {"mismatches", "missing"}}
        for name, check in checks.items()
    }
    summary["counts"] = counts
    print(json.dumps({"out": str(args.out), "checks": summary, "sha256": hashes}, indent=1))
    print(f"[{time.monotonic() - started:7.1f} s] done", flush=True)
    return 0


def dispatch(args: argparse.Namespace) -> int | None:
    if args.command == "score":
        return score_command(args)
    if args.command == "score-piebro":
        return piebro_command(args)
    if args.command == "score-shadow":
        return shadow_command(args)
    return None

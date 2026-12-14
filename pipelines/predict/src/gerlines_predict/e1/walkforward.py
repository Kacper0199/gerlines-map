"""The walk-forward backtest of E1 version 2 under its protocol (:mod:`e1.protocol`).

Per test week two tables are fitted on the same fit days and files (the day before the first fit
day included): E1 version 2 (format version 2, :mod:`curves`) and version 1's table, whose bucket
rows are the reference ``e1_bucket`` (D-096). Each week is scored by the scorer once per run of
the protocol (a reference set and a cancelled-stop rule), from the week's files and the file of
the day before it, with the scored service days restricted to the week (so its Monday keeps its
first hours and the day before is not scored). The pooled report of a run is rendered from the
weeks' sums with the scorer's own functions, gates included. The gate window's runs declare the
untouched month; the month's own runs are a separate part, scored once at the end.

The bound has no WIS (E1 serves no median or central interval), so the scorer prints no range
gate for it; :func:`decisive` judges it with the scorer's ``gates.beats`` on pinball loss alone and
says so.
"""

import argparse
import json
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from datetime import date, timedelta
from pathlib import Path

from gerlines_predict.e1 import backtest, curves, fit, protocol, table
from gerlines_predict.e1.producer import (
    BUCKET_NAME,
    CurveProducer,
    E1Producer,
    FeedBound,
    Served,
)
from gerlines_predict.e1.sample import Fold, Sample
from gerlines_predict.scorer import calendar, engine, examples, gates, manifest, power, run
from gerlines_predict.scorer import cli as scorer_cli
from gerlines_predict.scorer import sums as scorer_sums

E1_FOLDER = "e1"
REFERENCE_FOLDER = "reference"
NO_MONTH = "no month declared as untouched by any choice"
PARTS = ("window", "month")


@dataclass(frozen=True)
class Options:
    """How a part runs: scorer and fit shards (memory only), bootstrap draws, the earlier report
    for the detectable effects, the protocol, the runs (default the protocol's) and an earlier
    folder to render again from its sums."""

    shards: int = 8
    fit_shards: int = fit.SHARDS
    replicates: int | None = None
    prior_report: Path | None = None
    plan: protocol.Protocol = protocol.V2
    labels: tuple[str, ...] = ()
    from_sums: Path | None = None

    def runs(self) -> list[str]:
        return list(self.labels or [label_of(s, r) for s, r in self.plan.runs])


def label_of(set_name: str, rule: str) -> str:
    return f"{set_name}-{rule}"


def split(label: str) -> tuple[str, str]:
    set_name, rule = label.rsplit("-", 1)
    return set_name, rule


def table_folder(root: Path, fold: Fold) -> Path:
    return root / "tables" / f"{fold.fit_days[0].isoformat()}_{fold.fit_days[-1].isoformat()}"


def fit_fold(
    sample: Sample,
    fold: Fold,
    root: Path,
    shards: int = fit.SHARDS,
    log: Callable[[str], None] = lambda _line: None,
) -> dict:
    """Fits E1 version 2 and the version 1 reference table of a fold; returns their sha256."""
    files = protocol.files_with_previous(sample, fold.fit_days)
    folder = table_folder(root, fold)
    days = sorted(fold.fit_days)
    hashes: dict[str, dict] = {}
    reference, report = fit.fit(files, days, sample.description(), shards, log)
    target = folder / REFERENCE_FOLDER
    hashes[REFERENCE_FOLDER] = table.write(reference, target)
    (target / "fit.json").write_text(
        table.canonical(backtest.diagnostics(reference, report)), encoding="utf-8"
    )
    fitted, report = curves.fitted(files, days, sample.description(), shards, log)
    target = folder / E1_FOLDER
    hashes[E1_FOLDER] = curves.write(fitted, target)
    (target / "fit.json").write_text(curves.canonical(report), encoding="utf-8")
    for name in (REFERENCE_FOLDER, E1_FOLDER):
        hashes[name]["fit.json"] = table.sha256_of(folder / name / "fit.json")
    return hashes


def producers(label: str, folds: Sequence[Fold], root: Path) -> tuple:
    set_name, rule = split(label)
    models = backtest.REFERENCE_SETS[set_name]
    e1 = [Served(table_folder(root, fold) / E1_FOLDER, fold.test_days) for fold in folds]
    made: list = [CurveProducer(e1, rule)]
    if "feed_bound" in models:
        made.append(FeedBound())
    if BUCKET_NAME in models:
        reference = [
            Served(table_folder(root, fold) / REFERENCE_FOLDER, fold.test_days) for fold in folds
        ]
        made.append(E1Producer(reference, rule, name=BUCKET_NAME, bucket_only=True))
    return tuple(made)


@dataclass(frozen=True)
class Run:
    """One scorer run: its label, the held-out month it declares and its minimum of days."""

    label: str
    held_out_month: str | None
    min_clusters: int | None


def argv_of(files: Sequence[Path], spec: Run, out: Path, options: Options) -> list[str]:
    label, held_out_month, min_clusters = spec.label, spec.held_out_month, spec.min_clusters
    set_name, rule = split(label)
    argv = [
        "score",
        "--examples",
        *map(str, files),
        "--out",
        str(out),
        "--models",
        ",".join(backtest.REFERENCE_SETS[set_name]),
        "--cancelled",
        rule,
        "--exclude-crawl-gaps",
        "--shards",
        str(options.shards),
    ]
    if held_out_month is not None:
        argv += ["--held-out-month", held_out_month]
    if min_clusters is not None:
        argv += ["--min-clusters", str(min_clusters)]
    if options.replicates is not None:
        argv += ["--replicates", str(options.replicates)]
    if options.prior_report is not None:
        argv += ["--prior-report", str(options.prior_report)]
    return argv


def score_week(args: argparse.Namespace, made: tuple, days: Sequence[date]) -> dict:
    """The scorer's ``score`` with the scored service days restricted to ``days``: the files may
    hold the day before them, whose rows of these Berlin days are scored and whose own are not."""
    started = time.monotonic()
    code = manifest.code_version()
    examples.check_files(args.examples, manifest.sha256)
    setup, climatology_files = scorer_cli.setup_of(args)
    setup = replace(setup, producers=made)
    produced = [path for p in made for a in p.artefacts for path in a.files]
    held = scorer_cli.service_days(args.examples)
    first, last = min(days), max(days)
    excluded = calendar.excluded(first, last)
    kept = [day for day in sorted(days) if day not in excluded]
    if not scorer_cli.carries(args.examples, "service_date_berlin"):
        msg = "the week needs service_date_berlin to keep only its own days"
        raise examples.ExampleError(msg)
    if args.exclude_crawl_gaps and not scorer_cli.carries(args.examples, "crawl_gap"):
        msg = "--exclude-crawl-gaps needs the column crawl_gap, and no example carries a value"
        raise examples.ExampleError(msg)
    setup = replace(setup, service_days=frozenset(kept), exclude_crawl_gaps=args.exclude_crawl_gaps)
    detectable = power.smallest_detectable(args.prior_report, len(kept))
    inputs = [*args.examples, *climatology_files, *produced]
    report, tally, entry = scorer_cli.summed(
        args,
        inputs,
        scorer_cli.examples_days(args.examples, held, args.shards),
        setup,
        run.stderr_log(started),
    )
    window = scorer_cli.window_entry(first, last, excluded, keep=False)
    window["service_day_column"] = "service_date_berlin"
    present = set(held)
    window["days_missing_first_hour"] = [
        day.isoformat() for day in kept if day - timedelta(days=1) not in present
    ]
    window["scored_days_restricted_to"] = [day.isoformat() for day in kept]
    outcome = scorer_cli.Outcome("examples", report, tally, inputs, window, code, detectable, entry)
    return scorer_cli.finish(args, outcome, setup)


def parse(argv: list[str]) -> argparse.Namespace:
    return backtest.parse(argv)


@dataclass(frozen=True)
class Context:
    """A part of the protocol: the sample, its folds, the folder the tables and sums are read
    from (``root``), the folder reports go to (``out``), the held-out month and the options."""

    sample: Sample
    folds: tuple[Fold, ...]
    root: Path
    out: Path
    held_out_month: str | None
    options: Options

    def fold_out(self, base: Path, fold: Fold, label: str) -> Path:
        return base / "folds" / fold.name / label

    def week_command(
        self, fold: Fold, label: str, base: Path, from_sums: Path | None = None
    ) -> tuple[argparse.Namespace, tuple]:
        files = protocol.files_with_previous(self.sample, fold.test_days)
        target = self.fold_out(base, fold, label)
        spec = Run(label, self.held_out_month, self.options.plan.fold_min_clusters)
        argv = argv_of(files, spec, target, self.options)
        if from_sums is not None:
            argv += ["--from-sums", str(from_sums)]
        return parse(argv), producers(label, [fold], self.root)


class BoundOnPinball(gates.Comparison):
    """The range comparison on pinball loss at 0.8 alone (E1 has no WIS)."""

    def scores(self) -> list[str]:
        return ["pinball_q80"]


def reading(gate: dict, ignored: tuple[str, ...]) -> str:
    """A beats gate's result with the window reasons in ``ignored`` set aside."""
    rest = [reason for reason in gate.get("reasons", []) if reason not in ignored]
    if rest:
        return gates.FAILED
    return gates.worst([cell["result"] for cell in gate["cells"].values()])


def summary_of(gate: dict) -> dict:
    out = {
        key: gate.get(key)
        for key in ("gate", "model", "reference", "question", "chance", "scores", "result")
    }
    out["reasons"] = gate.get("reasons", [])
    cells = gate.get("cells", {})
    out["cells_result"] = {key: entry["result"] for key, entry in cells.items()}
    every = cells.get("all", {})
    out["all"] = every.get("scores", every)
    return out


def decisive(report: dict, setup: run.Setup, tally: run.Tally, held_out: bool) -> dict:
    """The gates this protocol decides on: E1 against the bucket-only table on Brier 6 and 16 as
    printed, the calibration of E1's chances as printed, and the bound on pinball loss alone. On
    the untouched month (``held_out`` false) each beats gate is also read with the reason about a
    declared month set aside, as the protocol says."""
    window = run.window_of(setup, tally)
    chosen = [
        gate
        for gate in report["gates"]
        if gate["model"] == "e1"
        and (gate["gate"] == "calibration" or gate.get("reference") == BUCKET_NAME)
    ]
    if BUCKET_NAME in report["point"]["references"]:
        chosen.append(
            gates.beats(report["point"], BoundOnPinball("e1", BUCKET_NAME, "range"), window)
        )
    out = []
    for gate in chosen:
        entry = summary_of(gate)
        if gate["gate"] == "beats_reference":
            entry["question"] = (
                "bound, pinball loss at 0.8 alone (no WIS)"
                if gate.get("question") == "range"
                else f"chance of {gate['scores'][0].split('_p')[-1]} minutes"
            )
            if not held_out:
                entry["reading_with_the_month_as_held_out"] = reading(gate, (NO_MONTH,))
        out.append(entry)
    return {"held_out_month": setup.held_out_month, "gates": out}


def pooled(context: Context, label: str) -> dict:
    """The pooled report of a run from its weeks' sums (verified as the scorer verifies
    ``--from-sums``), and the decisive gates beside it."""
    parts_list, tallies, sources, missing, codes = [], [], [], set(), {}
    for fold in context.folds:
        args, made = context.week_command(fold, label, context.root)
        target = context.fold_out(context.root, fold, label)
        fingerprint = backtest.fingerprint(args, backtest.inputs_of(args, made))
        parts, tally = scorer_sums.load(target / "sums", fingerprint)
        codes[fold.name] = scorer_sums.code_of(target / "sums")
        parts_list.append(parts)
        tallies.append(tally)
        sources.append(
            {
                "fold": fold.name,
                "sums_fingerprint_sha256": manifest.sha256(target / "sums" / "fingerprint.json"),
            }
        )
        fold_manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
        missing |= set(fold_manifest["window"].get("days_missing_first_hour", []))
    combined = {
        block: engine.combine([parts[block] for parts in parts_list]) for block in parts_list[0]
    }
    tally = backtest.merge(tallies)
    days = sorted(day for fold in context.folds for day in fold.test_days)
    files = sorted(
        {
            path
            for fold in context.folds
            for path in protocol.files_with_previous(context.sample, fold.test_days)
        }
    )
    out = context.out / "pooled" / label
    args = parse(argv_of(files, Run(label, context.held_out_month, None), out, context.options))
    made = producers(label, context.folds, context.root)
    setup, _ = scorer_cli.setup_of(args)
    setup = replace(setup, producers=made, service_days=frozenset(days), exclude_crawl_gaps=True)
    report = run.render(combined, setup, tally)
    first, last = days[0], days[-1]
    window = scorer_cli.window_entry(first, last, calendar.excluded(first, last), keep=False)
    window["service_day_column"] = "service_date_berlin"
    window["days_missing_first_hour"] = sorted(missing)
    window["folds"] = [
        {
            "test": [fold.test_days[0].isoformat(), fold.test_days[-1].isoformat()],
            "fit": [fold.fit_days[0].isoformat(), fold.fit_days[-1].isoformat()],
            "fit_days": len(fold.fit_days),
        }
        for fold in context.folds
    ]
    outcome = scorer_cli.Outcome(
        "examples",
        report,
        tally,
        backtest.inputs_of(args, made),
        window,
        backtest.sums_code(codes),
        power.smallest_detectable(args.prior_report, len(days)),
        {"rendered_from": "the sums of the folds", "code": backtest.POOLED_CODE, "folds": sources},
    )
    hashes = scorer_cli.finish(args, outcome, setup)
    backtest.write_rendered_by(out)
    document = decisive(report, setup, tally, context.held_out_month is not None)
    (out / "decisive.json").write_text(table.canonical(document), encoding="utf-8")
    hashes["decisive.json"] = table.sha256_of(out / "decisive.json")
    return hashes


def context_of(sample: Sample, part: str, out: Path, options: Options) -> Context:
    plan, from_sums = options.plan, options.from_sums
    problems = plan.check(sample)
    if problems:
        msg = "the sample breaks the protocol: " + "; ".join(problems)
        raise ValueError(msg)
    if part not in PARTS:
        msg = f"unknown part {part!r}"
        raise ValueError(msg)
    folds = tuple(plan.window(sample) if part == "window" else plan.month(sample))
    held = plan.held_out_month if part == "window" else None
    root = out if from_sums is None else from_sums
    return Context(sample, folds, root, out, held, options)


def run_part(
    sample: Sample,
    part: str,
    out: Path,
    options: Options,
    log: Callable[[str], None] = lambda _line: None,
) -> dict:
    """Fits every week's tables (unless rendering from an earlier folder's sums), scores every
    week and run, and renders the pooled reports with their decisive gates."""
    others = [name for name in PARTS if name != part and (out / f"hashes-{name}.json").exists()]
    if others:
        msg = f"{out} holds the part {others[0]}; each part needs its own folder"
        raise ValueError(msg)
    context = context_of(sample, part, out, options)
    from_sums = options.from_sums
    names = options.runs()
    hashes: dict = {"part": part, "tables": {}, "folds": {}, "pooled": {}}
    if from_sums is None:
        for fold in context.folds:
            hashes["tables"][table_folder(out, fold).name] = fit_fold(
                sample, fold, out, options.fit_shards, log
            )
            log(f"{fold.name}: tables fitted on {len(fold.fit_days)} days")
    for fold in context.folds:
        for label in names:
            sums_of = (
                None if from_sums is None else context.fold_out(from_sums, fold, label) / "sums"
            )
            args, made = context.week_command(fold, label, out, sums_of)
            score_week(args, made, fold.test_days)
            target = context.fold_out(out, fold, label)
            hashes["folds"][f"{fold.name}/{label}"] = {
                name: manifest.sha256(target / name)
                for name in ("manifest.json", "report.json", "report.md")
            }
            log(f"{fold.name} {label}: scored")
    for label in names:
        hashes["pooled"][label] = pooled(context, label)
        log(f"pooled {label}: rendered")
    hashes["plan"] = [
        {
            "name": fold.name,
            "test": [d.isoformat() for d in fold.test_days],
            "fit_first": fold.fit_days[0].isoformat(),
            "fit_last": fold.fit_days[-1].isoformat(),
            "fit_days": len(fold.fit_days),
        }
        for fold in context.folds
    ]
    (out / f"hashes-{part}.json").write_text(table.canonical(hashes), encoding="utf-8")
    return hashes

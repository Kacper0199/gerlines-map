"""Walk-forward backtest of E1 on the forecast-history sample, scored by the scorer.

For each fold (a whole test week, :meth:`Sample.folds`) a table is fitted on the model days up to
two days before the week and the scorer scores the week with E1 as an external producer, once per
reference set: ``feed`` (E1 against the reference that matters, ``e1_bucket``: the same tables
answered by their bucket rows only, the feed plus one error table per minutes-ahead bucket (D-096);
and for context the feed as a value and as a hard event, feed or plan, and the feed read as its
own bound) and ``b0`` (E1 against persistence of the current delay, on the rows
where the train has passed a stop). Each fold run writes its sums first; the pooled report of a
set is rendered from the sums of its folds (they cover disjoint days, so the pooled sums are their
sum) with the scorer's own functions, gates included.
"""

import argparse
import hashlib
import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from datetime import date
from pathlib import Path

import numpy as np

from gerlines_predict.e1 import fit, keys, reader, table
from gerlines_predict.e1.producer import BUCKET_NAME, E1Producer, FeedBound, Served
from gerlines_predict.e1.sample import Fold, Sample
from gerlines_predict.scorer import calendar, engine, knowntime, manifest, power, run
from gerlines_predict.scorer import cli as scorer_cli
from gerlines_predict.scorer import sums as scorer_sums

REFERENCE_SETS = {
    "feed": ("e1", "feed", "feed_or_plan", "feed_bound", "e1_bucket"),
    "b0": ("e1", "b0"),
}
FOLD_MIN_CLUSTERS = 7
POOLED_CODE = (
    "the code that wrote the folds' sums (their code.json): the report is a function of those "
    "sums, so a rebuild from them writes the same bytes whatever git shows at that moment; the "
    "code that rendered this report, with a digest of the scorer's and E1's source files, is in "
    "rendered_by.json beside it, outside the hashed files"
)
RENDERED_BY = "rendered_by.json"
SOURCE_FOLDERS = ("scorer", "e1")


@dataclass(frozen=True)
class Options:
    shards: int = 8
    fit_shards: int = fit.SHARDS
    fold_min_clusters: int = FOLD_MIN_CLUSTERS
    replicates: int | None = None
    sets: tuple[str, ...] = tuple(REFERENCE_SETS)


def table_folder(out: Path, days: Sequence[date]) -> Path:
    return out / "tables" / f"{min(days).isoformat()}_{max(days).isoformat()}"


def diagnostics(fitted: table.Table, report: dict) -> dict:
    """What the fit report holds: shares per group, row counts, which level answers each key
    (by keys and by the questions behind them) and where the raw table falls across a band
    edge."""
    answer = fitted.answer
    levels = [level for level, *_ in keys.row_keys()]
    leaves = range(keys.BUCKET_ROWS + keys.GROUP_ROWS, keys.ROWS)
    by_level = dict.fromkeys(keys.LEVELS, 0)
    weighted = dict.fromkeys(keys.LEVELS, 0)
    rows = []
    for row in range(keys.ROWS):
        level, group, bucket, band = keys.row_keys()[row]
        rows.append(
            {
                "row": row,
                "level": keys.LEVELS[level],
                "group": None if group == keys.NONE else keys.GROUPS[group],
                "bucket": keys.BUCKETS[bucket],
                "band": None if band == keys.NONE else keys.BANDS[band],
                "runs": int(fitted.runs[row]),
                "observed": int(fitted.observed[row]),
                "cancelled": int(fitted.cancelled[row]),
                "answered_by": keys.LEVELS[levels[answer[row]]],
            }
        )
    for row in leaves:
        name = keys.LEVELS[levels[answer[row]]]
        by_level[name] += 1
        weighted[name] += int(fitted.observed[row] + fitted.cancelled[row])
    total = sum(weighted.values())
    return {
        **report,
        "keys": {
            "leaf_keys": len(leaves),
            "answered_by": by_level,
            "questions_answered_by": weighted,
            "question_shares": {k: v / total for k, v in weighted.items()} if total else {},
        },
        "raw_breaks": reader.Reader(fitted).raw_breaks(),
        "rows": rows,
    }


def fit_table(
    sample: Sample,
    days: Sequence[date],
    folder: Path,
    shards: int = fit.SHARDS,
    log: Callable[[str], None] = lambda _line: None,
) -> dict:
    """Fits the table of ``days``, writes it and its fit report to ``folder``; returns the
    sha256 of the files."""
    fitted, report = fit.fit(
        sample.files(sorted(days)), sorted(days), sample.description(), shards, log
    )
    hashes = table.write(fitted, folder)
    text = table.canonical(diagnostics(fitted, report))
    (folder / "fit.json").write_text(text, encoding="utf-8")
    hashes["fit.json"] = table.sha256_of(folder / "fit.json")
    return hashes


def score_argv(
    files: Sequence[Path], set_name: str, out: Path, options: Options, min_clusters: int | None
) -> list[str]:
    argv = [
        "score",
        "--examples",
        *map(str, files),
        "--out",
        str(out),
        "--models",
        ",".join(REFERENCE_SETS[set_name]),
        "--exclude-crawl-gaps",
        "--shards",
        str(options.shards),
    ]
    if min_clusters is not None:
        argv += ["--min-clusters", str(min_clusters)]
    if options.replicates is not None:
        argv += ["--replicates", str(options.replicates)]
    return argv


def parse(argv: list[str]) -> argparse.Namespace:
    from gerlines_predict.cli import build_parser  # noqa: PLC0415

    return build_parser().parse_args(argv)


def producers(set_name: str, served: list[Served]) -> tuple:
    made: list = [E1Producer(served)]
    if "feed_bound" in REFERENCE_SETS[set_name]:
        made.append(FeedBound())
    if BUCKET_NAME in REFERENCE_SETS[set_name]:
        made.append(E1Producer(served, name=BUCKET_NAME, bucket_only=True))
    return tuple(made)


@dataclass(frozen=True)
class Context:
    """A backtest: the sample, the folder its tables and sums are read from (``root``), the
    folder its reports go to (``out``) and the options."""

    sample: Sample
    root: Path
    out: Path
    options: Options

    def fold_out(self, base: Path, fold: Fold, set_name: str) -> Path:
        return base / "folds" / fold.name / set_name

    def served(self, folds: Sequence[Fold]) -> list[Served]:
        return [Served(table_folder(self.root, fold.fit_days), fold.test_days) for fold in folds]

    def fold_command(
        self, fold: Fold, set_name: str, base: Path, from_sums: Path | None = None
    ) -> tuple[argparse.Namespace, tuple]:
        files = self.sample.files(fold.test_days)
        target = self.fold_out(base, fold, set_name)
        argv = score_argv(files, set_name, target, self.options, self.options.fold_min_clusters)
        if from_sums is not None:
            argv += ["--from-sums", str(from_sums)]
        return parse(argv), producers(set_name, self.served([fold]))


def fingerprint(args: argparse.Namespace, inputs: Sequence[Path]) -> dict:
    """What the scorer pins its sums to (``scorer.cli.summed``): the arguments and the inputs."""
    arguments = {
        key: value
        for key, value in sorted(vars(args).items())
        if key not in scorer_cli.NOT_IN_FINGERPRINT
    }
    return {"arguments": arguments, "inputs": [manifest.file_entry(path) for path in inputs]}


def inputs_of(args: argparse.Namespace, made: tuple) -> list[Path]:
    return [*args.examples, *(path for p in made for a in p.artefacts for path in a.files)]


def merge(tallies: Sequence[run.Tally]) -> run.Tally:
    out = run.Tally()
    for tally in tallies:
        out.examples += tally.examples
        out.open_questions += tally.open_questions
        out.resolved_before_as_of += tally.resolved_before_as_of
        out.values_checked += tally.values_checked
        out.plan_stands_in += tally.plan_stands_in
        out.add_voids(tally.voids)
        out.known_time = knowntime.add(out.known_time, tally.known_time)
        out.leaks += tally.leaks
        for key, value in tally.service_day.items():
            out.service_day[key] += value
        for key, value in tally.crawl_gap.items():
            out.crawl_gap[key] += value
        out.seen_days |= set(tally.seen_days)
    out.days = sorted(out.seen_days)
    return out


def sources() -> dict:
    """The sha256 of every source file of the scorer and of E1, and one digest over them."""
    root = Path(__file__).resolve().parents[1]
    files = {
        f"{folder}/{path.name}": table.sha256_of(path)
        for folder in SOURCE_FOLDERS
        for path in sorted((root / folder).glob("*.py"))
    }
    joined = "".join(f"{name} {digest}\n" for name, digest in sorted(files.items()))
    return {"files": files, "sha256": hashlib.sha256(joined.encode()).hexdigest()}


def write_rendered_by(folder: Path) -> None:
    """Records the code that rendered the report in ``folder``, outside its hashed files."""
    document = {"code": manifest.code_version(), "sources": sources()}
    (folder / RENDERED_BY).write_text(table.canonical(document), encoding="utf-8")


def sums_code(codes: dict[str, dict]) -> dict:
    """The code version of the folds' sums: one entry when they agree, else each fold's."""
    values = list(codes.values())
    if values and all(value == values[0] for value in values):
        return values[0]
    return {"folds": dict(sorted(codes.items()))}


def pooled(context: Context, folds: Sequence[Fold], set_name: str) -> dict:
    """The pooled report of a set, rendered from the sums its fold runs wrote under the
    context's ``root`` (verified as the scorer verifies ``--from-sums``), into ``out``."""
    parts_list, tallies, sources, missing_first_hour, codes = [], [], [], set(), {}
    for fold in folds:
        args, made = context.fold_command(fold, set_name, context.root)
        target = context.fold_out(context.root, fold, set_name)
        parts, tally = scorer_sums.load(target / "sums", fingerprint(args, inputs_of(args, made)))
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
        missing_first_hour |= set(fold_manifest["window"].get("days_missing_first_hour", []))
    combined = {
        block: engine.combine([parts[block] for parts in parts_list]) for block in parts_list[0]
    }
    tally = merge(tallies)
    days = sorted(day for fold in folds for day in fold.test_days)
    out = context.out / "pooled" / set_name
    args = parse(score_argv(context.sample.files(days), set_name, out, context.options, None))
    made = producers(set_name, context.served(folds))
    setup, _ = scorer_cli.setup_of(args)
    setup = replace(setup, producers=made, service_days=frozenset(days), exclude_crawl_gaps=True)
    report = run.render(combined, setup, tally)
    first, last = days[0], days[-1]
    window = scorer_cli.window_entry(first, last, calendar.excluded(first, last), keep=False)
    window["service_day_column"] = "service_date_berlin"
    window["days_missing_first_hour"] = sorted(missing_first_hour)
    window["folds"] = [
        {
            "test": [fold.test_days[0].isoformat(), fold.test_days[-1].isoformat()],
            "fit": [fold.fit_days[0].isoformat(), fold.fit_days[-1].isoformat()],
            "fit_days": len(fold.fit_days),
        }
        for fold in folds
    ]
    outcome = scorer_cli.Outcome(
        "examples",
        report,
        tally,
        inputs_of(args, made),
        window,
        sums_code(codes),
        power.smallest_detectable(None, len(days)),
        {"rendered_from": "the sums of the folds", "code": POOLED_CODE, "folds": sources},
    )
    hashes = scorer_cli.finish(args, outcome, setup)
    write_rendered_by(out)
    return hashes


def run_backtest(
    sample: Sample,
    out: Path,
    options: Options,
    log: Callable[[str], None] = lambda _line: None,
    from_sums: Path | None = None,
) -> dict:
    """Fits every fold's table (unless rendering from the sums of an earlier backtest folder
    ``from_sums``), scores every fold and set, and renders the pooled reports."""
    folds = sample.folds()
    context = Context(sample, out if from_sums is None else from_sums, out, options)
    hashes: dict = {"tables": {}, "folds": {}, "pooled": {}}
    if from_sums is None:
        for fold in folds:
            folder = table_folder(out, fold.fit_days)
            hashes["tables"][folder.name] = fit_table(
                sample, fold.fit_days, folder, options.fit_shards, log
            )
            log(f"{fold.name}: table fitted on {len(fold.fit_days)} days")
    for fold in folds:
        for set_name in options.sets:
            sums_of = (
                None if from_sums is None else context.fold_out(from_sums, fold, set_name) / "sums"
            )
            args, made = context.fold_command(fold, set_name, out, sums_of)
            scorer_cli.score_command(args, made)
            target = context.fold_out(out, fold, set_name)
            hashes["folds"][f"{fold.name}/{set_name}"] = {
                name: manifest.sha256(target / name)
                for name in ("manifest.json", "report.json", "report.md")
            }
            log(f"{fold.name} {set_name}: scored")
    for set_name in options.sets:
        hashes["pooled"][set_name] = pooled(context, folds, set_name)
        log(f"pooled {set_name}: rendered")
    return hashes


def drift(sample: Sample, shards: int = fit.SHARDS) -> dict:
    """How far the error distribution moves from the first whole week to the last: per bucket
    and per group and bucket, the largest gap between the two survival functions on the grid
    (Kolmogorov-Smirnov), the 0.8 offsets of both weeks and the share of the last week's errors
    at or under the first week's offset (what the first week's bound covers a month later)."""
    weeks = sample.whole_weeks
    first, last = weeks[0], weeks[-1]
    fitted = {}
    for label, days in (("first", first), ("last", last)):
        fitted[label], _ = fit.fit(sample.files(days), list(days), sample.description(), shards)
    readers = {label: reader.Reader(t) for label, t in fitted.items()}
    rows = []
    for row in range(keys.BUCKET_ROWS + keys.GROUP_ROWS):
        level, group, bucket, _ = keys.row_keys()[row]
        a, b = fitted["first"], fitted["last"]
        if not a.observed[row] or not b.observed[row]:
            continue
        sa = a.ge[row] / a.observed[row]
        sb = b.ge[row] / b.observed[row]
        offset_a = readers["first"].offset(row)
        covered = 1 - (
            readers["last"].at_or_above(row, offset_a + 1) / b.observed[row]
            if offset_a + 1 <= keys.GRID_HIGH
            else 0.0
        )
        rows.append(
            {
                "level": keys.LEVELS[level],
                "group": None if group == keys.NONE else keys.GROUPS[group],
                "bucket": keys.BUCKETS[bucket],
                "observed_first": int(a.observed[row]),
                "observed_last": int(b.observed[row]),
                "ks": float(np.max(np.abs(sa - sb))),
                "offset_first": offset_a,
                "offset_last": readers["last"].offset(row),
                "last_week_covered_by_first_offset": covered,
                "cancelled_share_first": float(
                    a.cancelled[row] / (a.observed[row] + a.cancelled[row])
                ),
                "cancelled_share_last": float(
                    b.cancelled[row] / (b.observed[row] + b.cancelled[row])
                ),
            }
        )
    return {
        "first_week": [first[0].isoformat(), first[-1].isoformat()],
        "last_week": [last[0].isoformat(), last[-1].isoformat()],
        "rows": rows,
    }

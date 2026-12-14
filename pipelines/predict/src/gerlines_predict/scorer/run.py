"""A scoring run over whole service days: examples in, report and manifest out.

Days stream one at a time (and in shards of runs inside a day), so memory is bounded by one
shard. Each shard passes the known-time check against its own rows and every artefact before it
is scored; a violation stops the run. Two blocks: ``point`` (Q1m: point, quantile and interval
scores where every required model answers and the stop was observed) and ``chances`` (Q1 at 6
and 16 minutes where every chance model answers).
"""

import sys
import time
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime
from pathlib import Path
from typing import Protocol

import polars as pl

from gerlines_predict.scorer import (
    engine,
    examples,
    gates,
    intervals,
    knowntime,
    multiplicity,
    questions,
    references,
    slices,
)
from gerlines_predict.scorer.scores import LOG_FLOOR, Model

THRESHOLDS = questions.THRESHOLDS_MIN
CLIM_QUANTILES = (10, 50, 80, 90)


@dataclass(frozen=True)
class ProducedArtefact:
    """A fitted artefact behind an external producer: its fit days, the first scored day it
    serves (the gate's distance is counted from there), its known time and manifest entry."""

    name: str
    first_day: date
    last_day: date
    first_served: date
    known_at: datetime
    entry: dict
    files: tuple[Path, ...] = ()


class Producer(Protocol):
    """A model outside the scorer (WP-16.3a): its columns come from the outcome-free frame, and
    ``known_columns`` maps each per-row known time it writes to a value column, which the
    known-time rule checks like the feed's. One with a true ``reference`` attribute is also a
    reference of its blocks."""

    model: Model
    known_columns: Mapping[str, str]
    artefacts: tuple[ProducedArtefact, ...]

    def forecasts(self, visible: pl.DataFrame, tick: int) -> pl.DataFrame: ...


@dataclass(frozen=True)
class Setup:
    options: engine.Options
    rule: questions.CancelledRule = questions.DEFAULT_RULE
    models: tuple[str, ...] = ("feed", "b0")
    table: references.ServedTable | None = None
    climatology: references.Climatology | None = None
    slices: tuple[tuple[str, ...], ...] = slices.DEFAULT_SLICES
    copied_known_times: tuple[tuple[str, str], ...] = ()
    held_out_month: str | None = None
    service_days: frozenset[date] | None = None
    exclude_crawl_gaps: bool = False
    producers: tuple[Producer, ...] = ()


@dataclass
class Tally:
    days: list[str] = field(default_factory=list)
    examples: int = 0
    open_questions: int = 0
    resolved_before_as_of: int = 0
    voids: dict[str, dict[str, int]] = field(default_factory=dict)
    values_checked: int = 0
    known_time: dict = field(default_factory=dict)
    leaks: list[pl.DataFrame] = field(default_factory=list)
    plan_stands_in: int = 0
    service_day: dict[str, int] = field(
        default_factory=lambda: {"berlin": 0, "as_written": 0, "moved": 0, "outside": 0}
    )
    crawl_gap: dict[str, int] = field(
        default_factory=lambda: {"in_gap": 0, "unknown": 0, "excluded": 0}
    )
    seen_days: set[str] = field(default_factory=set)

    def add_voids(self, counts: dict[str, dict[str, int]]) -> None:
        for kind, reasons in counts.items():
            mine = self.voids.setdefault(kind, {})
            for reason, count in reasons.items():
                mine[reason] = mine.get(reason, 0) + count


def model_specs(names: Sequence[str], producers: Sequence[Producer] = ()) -> dict[str, Model]:
    specs = {
        "feed": Model("feed", thresholds=THRESHOLDS),
        "feed_or_plan": Model("feed_or_plan", thresholds=THRESHOLDS),
        "b0": Model("b0", thresholds=THRESHOLDS),
        "b1": Model("b1", quantiles=(80,)),
        "card": Model("card", quantiles=(80,)),
        "feed_spread": Model("feed_spread", quantiles=(80,)),
        "clim": Model("clim", quantiles=CLIM_QUANTILES, thresholds=THRESHOLDS),
    } | {producer.model.name: producer.model for producer in producers}
    unknown = [name for name in names if name not in specs]
    if unknown:
        msg = f"unknown models: {', '.join(unknown)}"
        raise ValueError(msg)
    return {name: specs[name] for name in names}


REFERENCE_ORDER = ("feed", "feed_or_plan", "card", "b0", "clim", "b1")
COVERAGE = ("feed_coverage", "feed_coverage_chances")


def point_set(required: Sequence[str]) -> str:
    return (
        "open questions with an observed final where every model of the block answers "
        f"({', '.join(required)}); every difference is paired on these rows"
    )


def chance_set(required: Sequence[str]) -> str:
    return (
        f"open questions where every chance model answers ({', '.join(required)}); a cancelled "
        "stop counts by the cancelled-stop rule; every difference is paired on these rows"
    )


def coverage_blocks(slices_: tuple[tuple[str, ...], ...]) -> dict[str, engine.Block]:
    """Every open question, scored with the feed or the plan, with the count of those where the
    feed has a value (its coverage per cell); the point block also scores the feed on those. No
    difference is computed, as the two answer different rows, and no medians or trip counts."""
    late = f"late_{THRESHOLDS[0]}"
    return {
        "feed_coverage": engine.Block(
            "feed_coverage",
            (Model("feed_or_plan"), Model("feed")),
            ("feed_or_plan",),
            (),
            slices_,
            point_only=True,
            example_set=(
                "every open question with an observed final: feed or plan on all of them, the "
                "feed on those where it has a value (its coverage)"
            ),
            answer_counts=(("feed", "truth"),),
            details=False,
        ),
        "feed_coverage_chances": engine.Block(
            "feed_coverage_chances",
            (Model("feed_or_plan", point=False, thresholds=THRESHOLDS),),
            ("feed_or_plan",),
            (),
            slices_,
            hard_events=("feed_or_plan",),
            presence=(f"feed_or_plan_p{THRESHOLDS[0]}",),
            example_set=(
                "every open question: feed or plan on all of them; the feed's coverage is the "
                f"share where it has a chance of {THRESHOLDS[0]} minutes"
            ),
            answer_counts=((f"feed_p{THRESHOLDS[0]}", late),),
            details=False,
        ),
    }


def blocks(setup: Setup) -> dict[str, engine.Block]:
    specs = model_specs(setup.models, setup.producers)
    point = tuple(replace(model, thresholds=()) for model in specs.values())
    chance = tuple(
        replace(model, point=True, quantiles=()) for model in specs.values() if model.thresholds
    )
    references_ = tuple(name for name in REFERENCE_ORDER if name in specs) + tuple(
        p.model.name for p in setup.producers if getattr(p, "reference", False)
    )
    chance_refs = tuple(name for name in references_ if name in {m.name for m in chance})
    out = {
        "point": engine.Block(
            "point",
            point,
            tuple(m.name for m in point),
            references_,
            setup.slices,
            point_only=True,
            example_set=point_set([m.name for m in point]),
        ),
        "chances": engine.Block(
            "chances",
            tuple(replace(m, point=False) for m in chance),
            tuple(m.name for m in chance),
            chance_refs,
            setup.slices,
            hard_events=tuple(m.name for m in chance if m.name in references.HARD_EVENTS),
            presence=tuple(f"{m.name}_p{THRESHOLDS[0]}" for m in chance),
            example_set=chance_set([m.name for m in chance]),
        ),
    }
    if "feed" in specs:
        out |= coverage_blocks(setup.slices)
    return out


def artefacts(setup: Setup) -> dict:
    out = {}
    if setup.table is not None:
        out["b1_table"] = setup.table.known_at
    if setup.climatology is not None:
        out["climatology"] = setup.climatology.known_at
    return out


def scoring_frame(frame: pl.DataFrame, setup: Setup) -> pl.DataFrame:
    unit = setup.options.unit
    tick = questions.tick_of(unit)
    resolved = questions.resolve(frame, unit, setup.rule)
    visible = examples.without_outcomes(resolved)
    columns: list[pl.Expr | pl.Series] = [
        *references.persistence(visible, tick, THRESHOLDS),
        *references.feed(visible, tick, THRESHOLDS, setup.rule),
        *references.feed_or_plan(visible, tick, THRESHOLDS, setup.rule),
    ]
    out = resolved.with_columns(columns)
    if setup.table is not None:
        out = pl.concat([out, setup.table.lookup(visible, tick)], how="horizontal")
        out = out.with_columns(references.spread_models())
    if setup.climatology is not None:
        out = pl.concat([out, setup.climatology.apply(visible, tick)], how="horizontal")
    for producer in setup.producers:
        out = out.hstack(producer.forecasts(visible, tick))
    return out


SERVICE_DAY_RULE = (
    "service_date_berlin where the examples give it, else service_date as written; it is the "
    "cluster of the intervals, the day of the named-day exclusions and of the weekday slice"
)


def service_day(frame: pl.DataFrame, setup: Setup, tally: Tally) -> pl.DataFrame:
    """The frame on the scorer's service day (``SERVICE_DAY_RULE``), without rows of a day the
    run does not score (a named day, or a Berlin day whose own date the examples do not hold);
    the rows on each kind of date and the rows left out are counted."""
    berlin = pl.col("service_date_berlin")
    marked = frame.with_columns(
        (berlin.is_not_null() & (berlin != pl.col("service_date"))).alias("_moved"),
        pl.coalesce(berlin, pl.col("service_date")).alias("service_date"),
    )
    kept = marked
    if setup.service_days is not None:
        kept = marked.filter(pl.col("service_date").is_in(sorted(setup.service_days)))
    counts = kept.select(
        berlin.is_not_null().sum().alias("berlin"),
        berlin.is_null().sum().alias("as_written"),
        pl.col("_moved").sum().alias("moved"),
    ).row(0, named=True)
    counts["outside"] = marked.height - kept.height
    for key, value in counts.items():
        tally.service_day[key] += value
    return kept.drop("_moved")


def crawl_gaps(frame: pl.DataFrame, setup: Setup, tally: Tally) -> pl.DataFrame:
    """Counts the examples whose ``as_of`` falls in a gap of the crawl (and those not marked);
    with ``exclude_crawl_gaps`` they are left out of the scores and counted."""
    gap = pl.col("crawl_gap")
    counts = frame.select(
        gap.fill_null(value=False).sum().alias("in_gap"), gap.is_null().sum().alias("unknown")
    ).row(0, named=True)
    tally.crawl_gap["in_gap"] += counts["in_gap"]
    tally.crawl_gap["unknown"] += counts["unknown"]
    if not setup.exclude_crawl_gaps:
        return frame
    kept = frame.filter(~gap.fill_null(value=False))
    tally.crawl_gap["excluded"] += frame.height - kept.height
    return kept


def score(
    days: Iterable[tuple[date, Callable[[], Iterable[pl.DataFrame]]]],
    setup: Setup,
    log: Callable[[str], None] = lambda _line: None,
) -> tuple[dict, Tally]:
    """The report and counts of a run: :func:`accumulate`, then :func:`render`."""
    parts, tally = accumulate(days, setup, log)
    return render(parts, setup, tally), tally


def accumulate(
    days: Iterable[tuple[date, Callable[[], Iterable[pl.DataFrame]]]],
    setup: Setup,
    log: Callable[[str], None] = lambda _line: None,
) -> tuple[dict[str, engine.Partial], Tally]:
    """Streams the days' example shards through the known-time check into each block's sums. A
    shard is first put on the scorer's service day; ``examples`` counts the rows of the scored
    days, which are the open questions, those resolved before ``as_of`` and those left out as in
    a gap of the crawl."""
    plan = blocks(setup)
    known = artefacts(setup)
    parts: dict[str, list[engine.Partial]] = {name: [] for name in plan}
    tally = Tally()
    for day, shards in days:
        for read in shards():
            frame = service_day(read, setup, tally)
            del read
            checked = knowntime.check(frame, known)
            if knowntime.copies_feed_time(frame):
                msg = (
                    f"{day}: every feed_known_at equals as_of; the contract needs the time the "
                    "feed's value was observed"
                )
                raise examples.ExampleError(msg)
            examples.check_feed_or_plan(frame)
            tally.known_time = knowntime.add(tally.known_time, checked)
            tally.values_checked += checked["values_checked"]
            tally.examples += frame.height
            tally.seen_days.update(d.isoformat() for d in frame["service_date"].unique())
            frame = crawl_gaps(frame, setup, tally)
            scored = scoring_frame(frame, setup)
            for producer in setup.producers:
                produced = knowntime.check(scored, {}, producer.known_columns)
                tally.known_time = knowntime.add(tally.known_time, produced)
                tally.values_checked += produced["values_checked"]
            tally.leaks.append(knowntime.leak_counts(scored))
            tally.open_questions += scored.height
            tally.plan_stands_in += scored.select(references.plan_stands_in().sum()).item()
            tally.resolved_before_as_of += frame.height - scored.height
            tally.add_voids(questions.void_counts(scored))
            for name, block in plan.items():
                parts[name].append(engine.partial(scored, block, setup.options))
            del scored
        tally.days = sorted(tally.seen_days)
        tally.leaks = [pl.concat(tally.leaks)] if tally.leaks else []
        for name, collected in parts.items():
            parts[name] = [engine.combine(collected)]
        log(f"{day}: scored")
    log(gap_line(tally, setup.exclude_crawl_gaps))
    return {name: collected[0] for name, collected in parts.items()}, tally


def render(parts: dict[str, engine.Partial], setup: Setup, tally: Tally) -> dict:
    """The tables, comparisons and gates of every block from its sums."""
    report = {
        name: engine.tables(parts[name], block, setup.options)
        for name, block in blocks(setup).items()
    }
    for block in report.values():
        multiplicity.annotate(block)
    annotate_coverage(report)
    report["gates"] = run_gates(report, setup, tally)
    return report


def share(top: int, bottom: int) -> float | None:
    return top / bottom if bottom else None


def coverage_of(report: dict) -> dict[str, dict[str, dict[tuple, float | None]]]:
    """The feed's coverage per block kind, slice and cell: the share of the cell's open questions
    (with an observed final, for points) where the feed has a value."""
    out: dict[str, dict[str, dict[tuple, float | None]]] = {"point": {}, "chances": {}}
    late = f"late_{THRESHOLDS[0]}_pairs"
    for kind, name in zip(("point", "chances"), COVERAGE, strict=True):
        for slice_name, rows in report.get(name, {}).get("slices", {}).items():
            cells = out[kind].setdefault(slice_name, {})
            for row in rows:
                key = tuple(row["cell"].values())
                if kind == "point":
                    cells[key] = share(row["answers"]["feed"], row["point_pairs"])
                else:
                    cells[key] = share(row["answers"][f"feed_p{THRESHOLDS[0]}"], row[late])
    return out


def annotate_coverage(report: dict) -> None:
    """Writes the feed's coverage beside every feed score: into each row of the coverage blocks
    and of the point and chance blocks that score the feed (the cell's share, from the coverage
    block, whatever the block's own rows are)."""
    if not all(name in report for name in COVERAGE):
        return
    coverage = coverage_of(report)
    for kind, names in (("point", ("point", COVERAGE[0])), ("chances", ("chances", COVERAGE[1]))):
        for name in names:
            block = report[name]
            if "feed" not in block["models"] and name not in COVERAGE:
                continue
            for slice_name, rows in block["slices"].items():
                cells = coverage[kind].get(slice_name, {})
                for row in rows:
                    row["feed_coverage"] = cells.get(tuple(row["cell"].values()))


def window_of(setup: Setup, tally: "Tally") -> gates.Window:
    last: dict[str, date] = {}
    first: dict[str, date] = {}
    if setup.table is not None:
        first["b1_table"] = gates.month_bounds(setup.table.meta["trainedFrom"])[0]
        last["b1_table"] = gates.month_bounds(setup.table.meta["trainedTo"])[1]
    if setup.climatology is not None:
        first["climatology"] = setup.climatology.first_day
        last["climatology"] = setup.climatology.last_day
    served = {}
    for artefact in (a for producer in setup.producers for a in producer.artefacts):
        first[artefact.name] = artefact.first_day
        last[artefact.name] = artefact.last_day
        served[artefact.name] = artefact.first_served
    return gates.Window(
        tuple(date.fromisoformat(day) for day in tally.days),
        last,
        first,
        setup.held_out_month,
        served,
    )


def run_gates(report: dict, setup: Setup, tally: "Tally") -> list[dict]:
    """Every gate the run can judge: calibration of each chance model, and each required model
    against each reference for points, ranges (where both carry them) and chances."""
    window = window_of(setup, tally)
    out = []
    point = report["point"]
    everything = point["slices"].get("all", [])
    for model in point["required"]:
        for reference in (r for r in point["references"] if r != model):
            shared = (
                everything[0]["differences"].get(model, {}).get(reference, {}) if everything else {}
            )
            out.extend(
                gates.beats(point, gates.Comparison(model, reference, question), window)
                for question in ("point", "range")
                if all(score in shared for score in gates.DECISION_SCORES[question])
            )
    chances = report["chances"]
    for threshold in THRESHOLDS:
        for model in chances["required"]:
            out.append(gates.calibration(chances, model, threshold))
            out.extend(
                gates.beats(
                    chances, gates.Comparison(model, reference, "chance", threshold), window
                )
                for reference in chances["references"]
                if reference != model
            )
    return out


def conventions_line() -> str:
    return (
        "Intervals: a Newey-West interval across service days (Bartlett lag 3, fixed-b critical "
        "values at b = 4 / days) decides; a bootstrap of 7-day blocks is the second view "
        "(report.json, *_second). Both are too narrow when days are strongly correlated "
        "(docs/forecasting.md section 10)."
    )


def conventions() -> dict:
    """What a reader needs to read the scores: units, the log-loss floor, the hard events."""
    return {
        "intervals": {
            "decides": intervals.DECISION,
            "second_view": intervals.SECOND,
            "where": "[value, low, high] in scores, differences and skill; *_second hold the view",
            "trip_clusters": "the shadow profile resamples independent trips instead",
            "coverage": (
                "95 % with independent days, but too narrow when days are correlated: about 91 % "
                "at lag-1 0.4 and 70 % at 0.8 over 30 days (docs/forecasting.md 10)"
            ),
        },
        "point_and_range_unit": "minutes",
        "log_loss": "lower is better; forecasts clipped to the floor and one minus it",
        "log_loss_floor": LOG_FLOOR,
        "hard_event_models": list(references.HARD_EVENTS),
        "hard_events": (
            "B0, the feed and feed or plan give chances of 0 or 1, so their log loss is set by "
            "the floor; "
            "no log-loss difference or skill is reported or gated against them"
        ),
    }


MINUTES_ORDER = slices.DIMENSIONS["minutes_bin"].order
BRACKET_SIDES = ("known_by_as_of", "after_as_of", slices.UNKNOWN)
BRACKET_NOTE = (
    "The feed is scored against IRIS's last word. Over all pairs, a stop whose final was "
    "received by as_of counts the feed's own last value as a hit (error 0 by construction); over "
    "the pairs whose final came later, the pairs are selected on a later change. Neither alone is "
    "the feed's error: report both."
)


def bracket_side(row: dict | None, chance: dict | None) -> dict:
    point_ok = row is not None and row["status"]["point"] == "ok"
    chance_ok = chance is not None and chance["status"].get(f"p{THRESHOLDS[0]}") == "ok"
    return {
        "pairs": 0 if row is None else row["point_pairs"],
        "mae": row["scores"]["feed"].get("mae") if point_ok else None,
        f"late_{THRESHOLDS[0]}_pairs": 0
        if chance is None
        else chance[f"late_{THRESHOLDS[0]}_pairs"],
        f"brier_p{THRESHOLDS[0]}": (
            chance["scores"]["feed"].get(f"brier_p{THRESHOLDS[0]}") if chance_ok else None
        ),
        "feed_coverage": None if row is None else row.get("feed_coverage"),
    }


def by_cell(rows: list[dict]) -> dict[tuple, dict]:
    return {tuple(row["cell"].values()): row for row in rows}


def feed_bracket(report: dict) -> dict | None:
    """The feed's error on both sides of the bracket, per minutes-ahead bucket and
    overall: on all pairs, on pairs whose final was received by ``as_of`` and on pairs whose
    final came later, with pair counts; ``None`` when the run does not score the feed."""
    point, chances = report["point"], report.get("chances", {"slices": {}, "models": []})
    names = ("all", "minutes_bin", "final_known", "minutes_bin+final_known")
    if "feed" not in point["models"] or any(name not in point["slices"] for name in names):
        return None
    has_chance = "feed" in chances["models"]
    point_rows = {name: by_cell(point["slices"][name]) for name in names}
    chance_rows = {name: by_cell(chances["slices"].get(name, [])) for name in names}
    buckets = [("all", ()), *((label, (label,)) for label in MINUTES_ORDER)]
    rows = []
    for bucket, key in buckets:
        whole, split = (
            ("all", "final_known") if not key else ("minutes_bin", "minutes_bin+final_known")
        )
        entry = {
            "bucket": bucket,
            "all": bracket_side(
                point_rows[whole].get(key), chance_rows[whole].get(key) if has_chance else None
            ),
        }
        for side in BRACKET_SIDES:
            entry[side] = bracket_side(
                point_rows[split].get((*key, side)),
                chance_rows[split].get((*key, side)) if has_chance else None,
            )
        rows.append(entry)
    return {
        "note": BRACKET_NOTE,
        "ends": ["all", "after_as_of"],
        "rows": rows,
    }


def bracket_lines(bracket: dict | None) -> list[str]:
    if bracket is None:
        return []
    lines = ["## Feed bracket", "", BRACKET_NOTE, ""]
    total = bracket["rows"][0]
    if total["all"]["pairs"] and total[slices.UNKNOWN]["pairs"] == total["all"]["pairs"]:
        return [
            *lines,
            "Missing: the examples carry no final_known_at, so the two sides cannot be told apart.",
            "",
        ]
    head = ["minutes ahead"]
    for side in ("all pairs", "final later", "final by as_of"):
        head += [f"pairs, {side}", f"MAE feed, {side}", f"feed coverage, {side}"]
    head.append("pairs, final time missing")
    lines += ["| " + " | ".join(head) + " |", "|" + " --- |" * len(head)]
    for row in bracket["rows"]:
        cells = [row["bucket"]]
        for side in ("all", "after_as_of", "known_by_as_of"):
            part = row[side]
            cells += [f"{part['pairs']:,}", mae_shown(part), coverage_shown(part)]
        cells.append(f"{row[slices.UNKNOWN]['pairs']:,}")
        lines.append("| " + " | ".join(cells) + " |")
    return [*lines, ""]


def coverage_shown(holder: dict) -> str:
    value = holder.get("feed_coverage")
    return "missing" if value is None else f"{100 * value:.1f} %"


def mae_shown(side: dict) -> str:
    if side["pairs"] and side["mae"] is None:
        return "below minimum"
    return shown(side["mae"])


def stderr_log(started: float) -> Callable[[str], None]:
    def log(line: str) -> None:
        print(f"[{time.monotonic() - started:7.1f} s] {line}", file=sys.stderr, flush=True)

    return log


def gate_lines(results: list[dict]) -> list[str]:
    if not results:
        return []
    lines = [
        "## Gates",
        "",
        "The calibration verdict in the tables is reported, never gated on; these gates decide. "
        "A gate that fails shows nothing; one that passes shows only the display cells (category "
        "group by minutes ahead) that pass on their own, with Holm's correction across them.",
        "",
        "| gate | model | against | question | result | display cells shown | reasons |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for gate in results:
        against = gate.get("reference", "")
        question = gate.get("question", gate.get("chance", ""))
        reasons = "; ".join(gate.get("reasons", [])) or "none"
        lines.append(
            f"| {gate['gate']} | {gate['model']} | {against} | {question} | {gate['result']} "
            f"| {len(gate['shown_cells'])} of {len(gate['display_cells'])} | {reasons} |"
        )
    return [*lines, ""]


def alarm_lines(alarm: dict) -> list[str]:
    lines = [
        "## Leak alarm",
        "",
        "Share of open questions whose final is 6 minutes or more late and whose feed value "
        "equals the final to the second, flagged above the bucket's threshold (twice the share "
        f"of a clean sample plus 2 points) from {alarm['min_pairs']} rows.",
        "",
        "| minutes ahead | late rows | equal | share | threshold | flagged |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for bucket in alarm["buckets"]:
        share = "missing" if bucket["share"] is None else f"{100 * bucket['share']:.1f}"
        flagged = "yes" if bucket["flagged"] else "no"
        lines.append(
            f"| {bucket['bucket']} | {bucket['late_pairs']:,} "
            f"| {bucket['feed_equals_final']:,} | {share} | {100 * bucket['threshold']:.0f} "
            f"| {flagged} |"
        )
    return [*lines, ""]


POINT_TITLES = {"point": "Point and range", "feed_coverage": "Feed or plan on every open question"}
CHANCE_TITLES = {
    "chances": "Chances of 6 and 16 minutes",
    "feed_coverage_chances": "Chances of feed or plan on every open question",
}


def missing_lines(report: dict) -> list[str]:
    """Every value a cell could not compute, with its reason (today: skills against a reference
    that scores 0)."""
    lines = []
    for block_name, block in report.items():
        if not isinstance(block, dict):
            continue
        for slice_name, rows in block.get("slices", {}).items():
            for row in rows:
                for model, against in row.get("skill_missing", {}).items():
                    for reference, scores_ in against.items():
                        by_reason: dict[str, list[str]] = {}
                        for score, reason in scores_.items():
                            by_reason.setdefault(reason, []).append(score)
                        lines += [
                            f"- {block_name} by {slice_name}, {label(row)}: skill of {model} "
                            f"against {reference} ({', '.join(names)}): {reason}."
                            for reason, names in by_reason.items()
                        ]
    if not lines:
        return []
    return ["## Values not computed", "", *lines, ""]


def example_set_lines(report: dict) -> list[str]:
    lines = ["## Example sets", ""]
    lines += [
        f"- {name}: {block['example_set']}."
        for name, block in report.items()
        if isinstance(block, dict) and block.get("example_set")
    ]
    return [*lines, ""]


def gap_line(tally: Tally, excluding: bool) -> str:
    """How many examples of the scored days fell in a gap of the crawl (the producer's per-row
    ``crawl_gap``), how many were left out, and how many carry no mark."""
    gaps = tally.crawl_gap
    left = (
        f"{gaps['excluded']:,} of them left out (--exclude-crawl-gaps)"
        if excluding
        else "none left out (no --exclude-crawl-gaps)"
    )
    return (
        f"Crawl gaps: {gaps['in_gap']:,} of {tally.examples:,} examples have as_of in a gap of the "
        f"crawl, {left}; {gaps['unknown']:,} carry no crawl_gap mark."
    )


def markdown(
    report: dict, models: Sequence[str], alarm: dict | None = None, notes: Sequence[str] = ()
) -> str:
    """The point and chance tables of a run, cell by cell, missing cells shown as such, with the
    feed's coverage beside every feed score and the example set of every block."""
    counts = {
        name: block.get("multiplicity", {})
        for name, block in report.items()
        if isinstance(block, dict)
    }
    lines: list[str] = [multiplicity.line(counts), "", conventions_line(), ""]
    lines += [line for note in notes for line in (note, "")]
    lines += example_set_lines(report)
    lines += alarm_lines(alarm) if alarm else []
    lines += bracket_lines(feed_bracket(report))
    lines += gate_lines(report.get("gates", []))
    lines += missing_lines(report)
    for name, title in POINT_TITLES.items():
        if name in report:
            shown_models = report[name]["models"] if name != "point" else list(models)
            lines += point_lines(title, report[name], shown_models)
    for name, title in CHANCE_TITLES.items():
        if name in report:
            shown_models = report[name]["models"] if name != "chances" else list(models)
            lines += chance_lines(title, report[name], shown_models)
    return "\n".join(lines)


def point_lines(title: str, block: dict, models: Sequence[str]) -> list[str]:
    lines: list[str] = []
    with_coverage = "feed" in models
    for name, rows in block["slices"].items():
        heading = f"## {title} by {name}"
        if not rows:
            lines += [heading, "", "Missing: no rows in this slice.", ""]
            continue
        covered = [m for m in models if has(rows, m, "cover_q80")]
        head = ["cell", "pairs", "days", *(f"MAE {m}" for m in models)]
        head += ["feed coverage"] if with_coverage else []
        head += [f"p80 cover {m}" for m in covered]
        lines += [heading, "", "| " + " | ".join(head) + " |", "|" + " --- |" * len(head)]
        lines += [point_row(row, models, covered, with_coverage) for row in rows]
        lines.append("")
    return lines


def chance_lines(title: str, block: dict, models: Sequence[str]) -> list[str]:
    lines: list[str] = []
    for name, rows in block["slices"].items():
        heading = f"## {title} by {name}"
        if not rows:
            lines += [heading, "", "Missing: no rows in this slice.", ""]
            continue
        chance = [m for m in models if has(rows, m, "brier_p6")]
        if not chance:
            continue
        head = ["cell", "pairs", "days"]
        for m in chance:
            head += [f"Brier 6 {m}", f"Brier 16 {m}", f"calibration 6 {m}"]
        with_coverage = "feed" in chance or any("feed_coverage" in row for row in rows)
        head += ["feed coverage"] if with_coverage else []
        lines += [heading, "", "| " + " | ".join(head) + " |", "|" + " --- |" * len(head)]
        lines += [chance_row(row, chance, with_coverage) for row in rows]
        lines.append("")
    return lines


def has(rows: list[dict], model: str, score: str) -> bool:
    return any(score in row["scores"].get(model, {}) for row in rows)


def label(row: dict) -> str:
    return ", ".join(row["cell"].values()) or "all"


def shown(triple: list | None, digits: int = 2, scale: float = 1.0) -> str:
    if triple is None or triple[0] is None:
        return "missing"
    text = f"{triple[0] * scale:.{digits}f}"
    if triple[1] is not None:
        text += f" ({triple[1] * scale:.{digits}f} to {triple[2] * scale:.{digits}f})"
    return text


def point_row(row: dict, models: Sequence[str], covered: Sequence[str], coverage: bool) -> str:
    cells = [label(row), f"{row['point_pairs']:,}", str(row["clusters"])]
    ok = row["status"]["point"] == "ok"
    below = "below minimum"
    cells += [shown(row["scores"].get(m, {}).get("mae")) if ok else below for m in models]
    cells += [coverage_shown(row)] if coverage else []
    cells += [
        shown(row["scores"].get(m, {}).get("cover_q80"), 1, 100) if ok else below for m in covered
    ]
    return "| " + " | ".join(cells) + " |"


def chance_row(row: dict, models: Sequence[str], coverage: bool) -> str:
    cells = [label(row), f"{row.get('late_6_pairs', 0):,}", str(row["clusters"])]
    if row["status"].get("p6") != "ok":
        cells += ["below minimum"] * (3 * len(models))
    else:
        for m in models:
            scores = row["scores"].get(m, {})
            table = row["calibration"].get(m, {}).get("p6", {})
            verdict = table.get("verdict", "missing")
            if table.get("max_gap") is not None:
                verdict += f", largest gap {100 * table['max_gap']:.1f} points"
            cells += [shown(scores.get("brier_p6"), 4), shown(scores.get("brier_p16"), 4), verdict]
    cells += [coverage_shown(row)] if coverage else []
    return "| " + " | ".join(cells) + " |"

"""The live shadow check as a scorer profile.

Input is what ``scripts/shadow_details.ts`` wrote (the serving code's answers at replay instants)
and the finals export of ``stop_event``. The adapter turns them into examples: ``as_of`` is the
instant, the current delay and the feed's forecast are known at it (history mode builds the
detail from rows observed by then), B1 and the card are the API's own values. Finals that are not
live, and stops without a final, stay as voids; a stop cancelled after the instant counts for Q1
by the cancelled-stop switch and voids Q1m, as the existing check left it out.

Blocks mirror the tables of ``gerlines_predict.shadow``: ``common`` (B0, B1 and the feed all
answer; differences resampled by trip instance, as the check did), ``answered`` (the card
answers), ``seconds`` and ``other_source`` (sensitivity), and ``scored`` (coverage of answers).
:func:`legacy_view` maps the scorer's tables onto the check's JSON keys so the two compare field
by field; :func:`markdown` renders them in the layout of docs/predictions.md.
"""

import gzip
import json
from collections.abc import Iterator
from dataclasses import dataclass, replace
from pathlib import Path

import polars as pl

from gerlines_predict import shadow as legacy
from gerlines_predict.report import bin_text
from gerlines_predict.scorer import (
    engine,
    examples,
    knowntime,
    multiplicity,
    questions,
    references,
)
from gerlines_predict.scorer.scores import Model

SOURCES = legacy.SOURCES
EXTRA = (
    "prediction",
    "b1_min",
    "b1_upper_min",
    "b1_level",
    "b1_runs",
    "card_min",
    "card_upper_min",
    "basis",
)
SLICES = (
    (),
    ("ahead_bin",),
    ("minutes_bin",),
    ("category",),
    ("band",),
    ("source",),
    ("prediction",),
    ("category", "horizon_group"),
    ("hour",),
    ("feed_band",),
    ("category_group",),
)
CARD_SLICES = ((), ("ahead_bin",), ("ahead_bin", "basis"), ("minutes_bin",))
MIN_PAIRS = 30
COPIED = tuple(
    (
        column,
        "the driver writes the instant as the known time; history mode reads no row observed "
        "later, but the check cannot see that",
    )
    for column in ("feed_known_at", "current_known_at")
)
LEGACY_MODELS = ("b0", "b1", "feed", "card")
LEGACY_ROUNDING = questions.FLOOR


CHUNK_LINES = 50_000


def read_details(path: Path) -> tuple[pl.DataFrame, pl.DataFrame]:
    """The train and stop rows of a driver output, as ``shadow.read_details`` reads them, built
    ``CHUNK_LINES`` lines at a time so the parsed lines never all exist at once."""
    width = len(legacy.STOP_COLUMNS)
    trips: list[pl.DataFrame] = []
    stops: list[pl.DataFrame] = []
    pending: dict[str, list[list]] = {"t": [], "s": []}

    def flush() -> None:
        if pending["t"]:
            trips.append(legacy.frame(pending["t"], legacy.TRIP_COLUMNS))
        if pending["s"]:
            stops.append(legacy.frame(pending["s"], legacy.STOP_COLUMNS))
        pending["t"], pending["s"] = [], []

    with gzip.open(path, "rt", encoding="utf-8") as lines:
        for count, line in enumerate(lines, start=1):
            row = json.loads(line)
            if row[0] == "t":
                pending["t"].append(row[1:])
            else:
                pending["s"].append(row[1:] + [None] * (width - len(row) + 1))
            if count % CHUNK_LINES == 0:
                flush()
    flush()
    return pl.concat(trips), pl.concat(stops)


def read_finals(path: Path) -> pl.DataFrame:
    """Every final of the export: the delay of live, uncancelled arrivals, the cancellation flag,
    and nothing for the rest (voids)."""
    raw = pl.read_csv(path, schema_overrides={"stop_index": pl.Int32}, try_parse_dates=False)
    times = {
        name: pl.col(name).str.to_datetime("%Y-%m-%d %H:%M:%S%#z", time_zone="UTC", time_unit="ms")
        for name in ("scheduled_arrival", "final_arrival")
    }
    cancelled = pl.col("cancelled") == "t"
    live = (
        (pl.col("final_quality") == "live")
        & ~cancelled
        & times["final_arrival"].is_not_null()
        & times["scheduled_arrival"].is_not_null()
    )
    return raw.select(
        pl.col("trip_instance_id").alias("trip"),
        "stop_index",
        pl.col("source_id").alias("final_source"),
        pl.when(live).then(times["final_arrival"]).alias("final_arrival"),
        pl.when(live)
        .then((times["final_arrival"] - times["scheduled_arrival"]).dt.total_seconds())
        .cast(pl.Int32)
        .alias("final_delay_s"),
        cancelled.alias("cancelled"),
    )


def to_examples(details: Path, finals: Path, truth: str = "same") -> tuple[pl.DataFrame, int]:
    """Examples of every served stop ahead with a known current delay, joined to the final of
    the card's source (``same``) or of the other source (``other``), and the number of stops left
    out because they have no planned arrival (void, no question to resolve)."""
    trips, stops = read_details(details)
    rows = stops.join(
        trips.select(
            "at", "trip", "service_date", "category", "train_number", "source", "from_delay_s"
        ),
        on=["at", "trip"],
        how="inner",
    ).filter(pl.col("from_delay_s").is_not_null())
    other = (
        pl.when(pl.col("source") == SOURCES[0])
        .then(pl.lit(SOURCES[1]))
        .otherwise(pl.lit(SOURCES[0]))
    )
    rows = rows.with_columns(
        (other if truth == "other" else pl.col("source")).alias("final_source")
    )
    joined = rows.join(read_finals(finals), on=["trip", "stop_index", "final_source"], how="left")
    if truth == "other":
        joined = joined.filter(pl.col("final_delay_s").is_not_null() | pl.col("cancelled"))
    frame = joined.select(
        pl.col("service_date").str.to_date(),
        pl.col("trip").alias("trip_id"),
        "stop_index",
        "category",
        pl.col("at").alias("as_of"),
        "scheduled_arrival",
        "feed_delay_s",
        pl.when(pl.col("feed_delay_s").is_not_null()).then(pl.col("at")).alias("feed_known_at"),
        "final_delay_s",
        "final_arrival",
        pl.col("cancelled").fill_null(value=False),
        pl.lit(None, dtype=examples.UTC_MS).alias("cancelled_known_at"),
        "eva",
        "train_number",
        "ahead",
        pl.col("from_delay_s").alias("current_delay_s"),
        pl.col("at").alias("current_known_at"),
        "source",
        pl.lit(None, dtype=pl.String).alias("land"),
        "prediction",
        pl.col("b1").alias("b1_min"),
        pl.col("b1_upper").alias("b1_upper_min"),
        pl.col("level").alias("b1_level"),
        pl.col("runs").alias("b1_runs"),
        pl.col("card").alias("card_min"),
        pl.col("card_upper").alias("card_upper_min"),
        "basis",
    )
    unplanned = frame.filter(pl.col("scheduled_arrival").is_null()).height
    out = examples.conform(
        frame.filter(pl.col("scheduled_arrival").is_not_null()), keep=EXTRA
    ).collect()
    examples.check_keys(out)
    return out.sort("as_of", "trip_id", "stop_index"), unplanned


def scoring_frame(
    frame: pl.DataFrame,
    unit: str,
    rule: questions.CancelledRule,
    climatology: references.Climatology | None = None,
) -> pl.DataFrame:
    """Open questions with every model's forecast columns."""
    tick = questions.tick_of(unit)
    thresholds = questions.THRESHOLDS_MIN
    resolved = questions.resolve(frame, unit, rule, rounding=LEGACY_ROUNDING)
    visible = examples.without_outcomes(resolved)
    scale = 60 // tick
    served = [
        (pl.col("b1_min").cast(pl.Int64) * scale).alias("b1"),
        (pl.col("b1_upper_min").cast(pl.Int64) * scale).alias("b1_q80"),
        (pl.col("card_min").cast(pl.Int64) * scale).alias("card"),
        (pl.col("card_upper_min").cast(pl.Int64) * scale).alias("card_q80"),
    ]
    out = resolved.with_columns(
        *references.persistence(visible, tick, thresholds, LEGACY_ROUNDING),
        *references.feed(visible, tick, thresholds, rounding=LEGACY_ROUNDING),
        *served,
    ).with_columns(*references.spread_models())
    if climatology is not None:
        out = pl.concat([out, climatology.apply(visible, tick)], how="horizontal")
    return out


def models(with_climatology: bool) -> tuple[Model, ...]:
    thresholds = questions.THRESHOLDS_MIN
    out = (
        Model("b0", thresholds=thresholds),
        Model("b1", quantiles=(80,)),
        Model("feed", thresholds=thresholds),
        Model("card", quantiles=(80,)),
        Model("feed_spread", quantiles=(80,)),
    )
    if with_climatology:
        out = (*out, Model("clim", quantiles=(10, 50, 80, 90), thresholds=thresholds))
    return out


def blocks(with_climatology: bool) -> dict[str, engine.Block]:
    full = models(with_climatology)
    every = tuple(replace(model, thresholds=()) for model in full)
    names = tuple(model.name for model in every)
    point_only = tuple(Model(model.name) for model in every[:4])
    chance_models = tuple(replace(model, quantiles=()) for model in full if model.thresholds)
    chance_names = tuple(model.name for model in chance_models)
    sensitivity = ((), ("ahead_bin",))
    return {
        "scored": engine.Block("scored", point_only, ("b0",), (), sensitivity, (), True),
        "common": engine.Block(
            "common", every, names, ("b0", "b1", "feed"), SLICES, (("ahead_bin",),), True
        ),
        "answered": engine.Block(
            "answered", every[:5], ("card", "b0"), ("b0",), CARD_SLICES, (), True
        ),
        "seconds": engine.Block("seconds", every[:5], names[:5], (), sensitivity, (), True),
        "other_source": engine.Block(
            "other_source", every[:5], names[:5], (), sensitivity, (), True
        ),
        "chances": engine.Block(
            "chances",
            chance_models,
            chance_names,
            chance_names,
            ((), ("ahead_bin",), ("minutes_bin",), ("category",)),
            ((), ("ahead_bin",)),
            hard_events=tuple(n for n in chance_names if n in references.HARD_EVENTS),
        ),
    }


@dataclass(frozen=True)
class Artefacts:
    climatology: references.Climatology | None = None
    table: references.ServedTable | None = None


def check_known_time(frame: pl.DataFrame, artefacts: Artefacts) -> dict:
    """The known-time check of the profile's examples against the served table and the
    climatology; raises :class:`knowntime.KnownTimeError` on a leak."""
    known = {}
    if artefacts.table is not None:
        known["b1_table"] = artefacts.table.known_at
    if artefacts.climatology is not None:
        known["climatology"] = artefacts.climatology.known_at
    return knowntime.check(frame, known)


def run(
    details: Path,
    finals: Path,
    options: engine.Options,
    rule: questions.CancelledRule = questions.DEFAULT_RULE,
    artefacts: Artefacts | None = None,
) -> tuple[dict, dict]:
    """The profile's tables per block, and the counts for the manifest: the known-time check of
    the examples against the served table and the climatology (a leak raises), and the parity of
    the Python lookup with the API's values."""
    if artefacts is None or artefacts.table is None:
        msg = "the shadow profile needs the served table the driver used (--table)"
        raise ValueError(msg)
    climatology, table = artefacts.climatology, artefacts.table
    same, unplanned = to_examples(details, finals)
    checked = check_known_time(same, artefacts)
    plan = blocks(climatology is not None)
    seconds_options = engine.Options(**{**options.__dict__, "unit": "seconds"})
    minutes = scoring_frame(same, "minutes", rule, climatology)
    out = {
        name: engine.evaluate(minutes, plan[name], options)
        for name in ("scored", "common", "answered", "chances")
    }
    counts = {
        "examples": same.height,
        "void_no_planned_arrival": unplanned,
        "open_questions": minutes.height,
        "resolved_before_as_of": same.height - minutes.height,
        "voids": questions.void_counts(minutes),
        "instants": same["as_of"].n_unique(),
        "first_day": str(same["service_date"].min()),
        "last_day": str(same["service_date"].max()),
        "trips": same["trip_id"].n_unique(),
    }
    counts["known_time"] = {**checked, "columns": knowntime.verdicts(checked, dict(COPIED))}
    counts["leak_alarm"] = knowntime.leak_alarm(knowntime.leak_counts(minutes))
    counts["parity"] = parity(same, table)
    del minutes
    seconds = scoring_frame(same, "seconds", rule)
    out["seconds"] = engine.evaluate(seconds, plan["seconds"], seconds_options)
    del seconds, same
    other, _ = to_examples(details, finals, "other")
    check_known_time(other, artefacts)
    counts["examples_other_source"] = other.height
    out["other_source"] = engine.evaluate(
        scoring_frame(other, "minutes", rule), plan["other_source"], options
    )
    for block in out.values():
        multiplicity.annotate(block)
    return out, counts


def parity(frame: pl.DataFrame, table: references.ServedTable) -> dict:
    """The Python lookup of the served table against the API's own values in the driver output,
    stop by stop (feature parity: one example through both builders)."""
    python = table.lookup(examples.without_outcomes(frame), 60)
    pairs = {
        "b1": ("b1_min", "b1"),
        "b1_q80": ("b1_upper_min", "b1_q80"),
        "b1_level": ("b1_level", "b1_level"),
        "card": ("card_min", "card"),
        "card_q80": ("card_upper_min", "card_q80"),
        "basis": ("basis", "basis"),
    }
    out = {"rows": frame.height}
    for name, (api, mine) in pairs.items():
        left = frame[api]
        right = python[mine]
        both_null = left.is_null() & right.is_null()
        equal = (left.cast(pl.String) == right.cast(pl.String)).fill_null(value=False)
        out[name] = {
            "equal": int((equal | both_null).sum()),
            "differ": int((~(equal | both_null)).sum()),
            "api_only": int((left.is_not_null() & right.is_null()).sum()),
            "python_only": int((left.is_null() & right.is_not_null()).sum()),
        }
    return out


def cells(report: dict, block: str, slice_: str) -> list[dict]:
    return report[block]["slices"][slice_]


def value(cell: dict, model: str, score: str) -> float | None:
    triple = cell["scores"].get(model, {}).get(score)
    return None if triple is None else triple[0]


def legacy_row(cell: dict, keys: dict) -> dict:
    """A cell in the shape of ``shadow.summarise``."""
    row = {**keys, "pairs": cell["point_pairs"], "trips": cell["trips"]}
    for model in LEGACY_MODELS:
        if model not in cell["scores"]:
            continue
        row |= {
            f"mae_{model}": value(cell, model, "mae"),
            f"bias_{model}": value(cell, model, "mean_error"),
            f"within2_{model}": value(cell, model, "within2"),
            f"within5_{model}": value(cell, model, "within5"),
        }
    row |= {
        "p80_cover": value(cell, "b1", "cover_q80"),
        "feed_p80_cover": value(cell, "feed_spread", "cover_q80"),
        "p80_width": value(cell, "b1", "width_q80"),
    }
    if "card" in cell["scores"]:
        row |= {
            "card_p80_cover": value(cell, "card", "cover_q80"),
            "card_p80_width": value(cell, "card", "width_q80"),
        }
    return row


def legacy_rows(report: dict, block: str, slice_: tuple[str, ...]) -> list[dict]:
    name = "+".join(slice_) if slice_ else "all"
    return [
        legacy_row(cell, {dim: cell["cell"][dim] for dim in slice_})
        for cell in cells(report, block, name)
        if cell["status"]["point"] == "ok"
    ]


def difference_rows(report: dict, block: str, model: str, reference: str) -> list[dict]:
    rows = []
    for cell in cells(report, block, "ahead_bin"):
        triple = cell["differences"].get(model, {}).get(reference, {}).get("mae")
        if triple is None:
            continue
        rows.append(
            {
                "ahead_bin": cell["cell"]["ahead_bin"],
                "difference": triple[0],
                "low": triple[1],
                "high": triple[2],
                "trips": cell["clusters"],
            }
        )
    return rows


def legacy_view(report: dict) -> dict:
    """The scorer's tables under the JSON keys of ``gerlines_predict.shadow.run``."""
    common_all = cells(report, "common", "all")[0]
    by_basis = cells(report, "answered", "ahead_bin+basis")
    shares = {}
    for cell in by_basis:
        entry = shares.setdefault(cell["cell"]["ahead_bin"], {"pairs": 0, "anchored": 0})
        entry["pairs"] += cell["point_pairs"]
        if cell["cell"]["basis"] == legacy.ANCHORED:
            entry["anchored"] += cell["point_pairs"]
    scored_bins = cells(report, "scored", "ahead_bin")
    return {
        "scored_pairs": cells(report, "scored", "all")[0]["point_pairs"],
        "common_pairs": common_all["point_pairs"],
        "common_trips": common_all["trips"],
        "coverage": [
            {
                "ahead_bin": cell["cell"]["ahead_bin"],
                "pairs": cell["point_pairs"],
                "b1_share": cell["answered"]["b1"] / cell["point_pairs"],
                "feed_share": cell["answered"]["feed"] / cell["point_pairs"],
            }
            for cell in scored_bins
        ],
        "tables": {
            name: legacy_rows(report, "common", (name,))
            for name in ("ahead_bin", "minutes_bin", "category", "band", "source", "prediction")
        },
        "category_horizon": legacy_rows(report, "common", ("category", "horizon_group")),
        "seconds": legacy_rows(report, "seconds", ("ahead_bin",)),
        "other_source_truth": legacy_rows(report, "other_source", ("ahead_bin",)),
        "b1_minus_feed": difference_rows(report, "common", "b1", "feed"),
        "b1_minus_b0": difference_rows(report, "common", "b1", "b0"),
        "card": {
            "scored": legacy_rows(report, "answered", ("ahead_bin",)),
            "by_basis": legacy_rows(report, "answered", ("ahead_bin", "basis")),
            "basis_share": [
                {
                    "ahead_bin": label,
                    "pairs": entry["pairs"],
                    legacy.ANCHORED: entry["anchored"] / entry["pairs"],
                }
                for label, entry in shares.items()
            ],
            "card_minus_feed": difference_rows(report, "common", "card", "feed"),
            "card_minus_b1": difference_rows(report, "common", "card", "b1"),
        },
    }


def walk(expected, actual, path: str = "") -> Iterator[tuple[str, object, object]]:
    if isinstance(expected, dict):
        for key, item in expected.items():
            yield from walk(
                item, actual.get(key) if isinstance(actual, dict) else None, f"{path}.{key}"
            )
    elif isinstance(expected, list):
        yield from walk_list(expected, actual, path)
    else:
        yield (path, expected, actual)


def row_key(row: dict) -> tuple:
    names = (
        "ahead_bin",
        "minutes_bin",
        "category",
        "band",
        "source",
        "prediction",
        "horizon_group",
        "basis",
    )
    return tuple((name, row[name]) for name in names if name in row)


def walk_list(expected: list, actual, path: str) -> Iterator[tuple[str, object, object]]:
    if expected and isinstance(expected[0], dict):
        mine = {row_key(row): row for row in (actual or [])}
        for row in expected:
            key = row_key(row)
            label = ",".join(f"{v}" for _, v in key)
            yield from walk(row, mine.get(key), f"{path}[{label}]")
    else:
        yield (path, expected, actual)


def compare(legacy_report: dict, view: dict, tolerance: float = 1e-9) -> dict:
    """Field by field: the legacy check's score tables against the scorer's view. A legacy row
    under the profile's minimum of pairs is counted as withheld, not compared."""
    keys = (
        "scored_pairs",
        "common_pairs",
        "common_trips",
        "coverage",
        "tables",
        "category_horizon",
        "seconds",
        "other_source_truth",
        "b1_minus_feed",
        "b1_minus_b0",
        "card",
    )
    compared = equal = withheld = 0
    mismatches = []
    for path, expected, actual in walk({k: legacy_report[k] for k in keys}, view):
        if actual is None and "]" in path and below_minimum(legacy_report, path):
            withheld += 1
            continue
        compared += 1
        if same_value(expected, actual, tolerance):
            equal += 1
        else:
            mismatches.append({"path": path, "legacy": expected, "scorer": actual})
    return {
        "compared": compared,
        "equal": equal,
        "withheld": withheld,
        "mismatches": mismatches[:50],
        "mismatch_count": len(mismatches),
    }


def below_minimum(report: dict, path: str) -> bool:
    for name, item in walk_rows(report):
        if path.startswith(name) and item.get("pairs", MIN_PAIRS) < MIN_PAIRS:
            return True
    return False


def walk_rows(report: dict, prefix: str = "") -> Iterator[tuple[str, dict]]:
    for key, item in report.items():
        here = f"{prefix}.{key}"
        if isinstance(item, dict):
            yield from walk_rows(item, here)
        elif isinstance(item, list) and item and isinstance(item[0], dict):
            for row in item:
                label = ",".join(f"{v}" for _, v in row_key(row))
                yield (f"{here}[{label}]", row)


def same_value(expected, actual, tolerance: float) -> bool:
    if isinstance(expected, bool) or isinstance(actual, bool):
        return expected == actual
    if isinstance(expected, int | float) and isinstance(actual, int | float):
        return abs(expected - actual) <= tolerance * max(1.0, abs(expected))
    return expected == actual


def number(value: float | None, digits: int = 2, sign: bool = False) -> str:
    if value is None:
        return "n/a"
    return f"{value:+.{digits}f}" if sign else f"{value:.{digits}f}"


def percent(value: float | None) -> str:
    """A share in percent with one decimal; all of them as 100, as the check's tables print."""
    if value is None:
        return "n/a"
    return "100" if value == 1 else f"{100 * value:.1f}"


def interval_text(row: dict | None) -> str:
    if row is None:
        return "n/a"
    return (
        f"{number(row['difference'], sign=True)} ({number(row['low'], sign=True)} to "
        f"{number(row['high'], sign=True)})"
    )


def markdown(view: dict, report: dict) -> str:
    """The shadow check's tables in the layout of docs/predictions.md."""
    lines: list[str] = []
    ahead = view["tables"]["ahead_bin"]
    lines += [
        "| stops ahead | pairs | trips | MAE B0 | MAE B1 | MAE feed | within 2 B0 | within 2 B1 "
        "| within 2 feed | within 5 B0 | within 5 B1 | within 5 feed | B1 p80 cover |",
        "|" + " --- |" * 13,
    ]
    lines += [
        "| "
        + " | ".join(
            [
                bin_text(row["ahead_bin"]),
                f"{row['pairs']:,}",
                f"{row['trips']:,}",
                *(number(row[f"mae_{m}"]) for m in ("b0", "b1", "feed")),
                *(percent(row[f"within2_{m}"]) for m in ("b0", "b1", "feed")),
                *(percent(row[f"within5_{m}"]) for m in ("b0", "b1", "feed")),
                percent(row["p80_cover"]),
            ]
        )
        + " |"
        for row in ahead
    ]
    feed = {row["ahead_bin"]: row for row in view["b1_minus_feed"]}
    b0 = {row["ahead_bin"]: row for row in view["b1_minus_b0"]}
    lines += [
        "",
        "| stops ahead | B1 minus feed, 95 % | B1 minus B0, 95 % | p80 minus median "
        "| feed plus that spread, cover |",
        "|" + " --- |" * 5,
    ]
    lines += [
        f"| {bin_text(row['ahead_bin'])} | {interval_text(feed.get(row['ahead_bin']))} "
        f"| {interval_text(b0.get(row['ahead_bin']))} | {number(row['p80_width'])} "
        f"| {percent(row['feed_p80_cover'])} |"
        for row in ahead
    ]
    lines += [
        "",
        "| minutes ahead | pairs | MAE B0 | MAE B1 | MAE feed | B1 p80 cover |",
        "|" + " --- |" * 6,
    ]
    lines += [
        f"| {bin_text(row['minutes_bin'])} | {row['pairs']:,} | {number(row['mae_b0'])} "
        f"| {number(row['mae_b1'])} | {number(row['mae_feed'])} | {percent(row['p80_cover'])} |"
        for row in view["tables"]["minutes_bin"]
    ]
    lines += ["", *category_table(report), "", *card_table(view)]
    return "\n".join(lines) + "\n"


def category_table(report: dict) -> list[str]:
    groups = ("1", "2_3", "4_10", "11_30")
    lines = ["| category | 1 | 2 to 3 | 4 to 10 | 11 to 30 |", "|" + " --- |" * 5]
    trips = {
        cell["cell"]["category"]: cell["trips"] for cell in cells(report, "common", "category")
    }
    by_key = {
        (cell["cell"]["category"], cell["cell"]["horizon_group"]): cell
        for cell in cells(report, "common", "category+horizon_group")
    }
    for category in sorted(trips, key=lambda c: engine.slices.sort_key("category", c)):
        name = f"{category} ({trips[category]} trips)" if trips[category] < 1000 else category
        parts = []
        for group in groups:
            cell = by_key.get((category, group))
            if cell is None:
                parts.append("none")
            elif cell["status"]["point"] != "ok":
                parts.append(f"{cell['point_pairs']} pairs")
            else:
                parts.append(
                    f"{cell['point_pairs']:,}: "
                    + " ".join(number(value(cell, m, "mae")) for m in ("b0", "b1", "feed"))
                    + f", {percent(value(cell, 'b1', 'cover_q80'))}"
                )
        lines.append(f"| {name} | " + " | ".join(parts) + " |")
    return lines


def card_table(view: dict) -> list[str]:
    lines = [
        "| stops ahead | pairs | MAE card | MAE feed | MAE B1 | card minus B1, 95 % "
        "| card bound cover | B1 p80 cover | bound minus expected |",
        "|" + " --- |" * 9,
    ]
    minus = {row["ahead_bin"]: row for row in view["card"]["card_minus_b1"]}
    lines += [
        f"| {bin_text(row['ahead_bin'])} | {row['pairs']:,} | {number(row['mae_card'])} "
        f"| {number(row['mae_feed'])} | {number(row['mae_b1'])} "
        f"| {interval_text(minus.get(row['ahead_bin']))} | {percent(row['card_p80_cover'])} "
        f"| {percent(row['p80_cover'])} | {number(row['card_p80_width'])} |"
        for row in view["tables"]["ahead_bin"]
    ]
    return lines


def printed(document: str, rendered: str) -> dict:
    """Which rendered table rows appear verbatim in the document."""
    rows = [line for line in rendered.splitlines() if line.startswith("| ") and "---" not in line]
    present = set(document.splitlines())
    missing = [line for line in rows if line not in present]
    return {"rows": len(rows), "found": len(rows) - len(missing), "missing": missing}

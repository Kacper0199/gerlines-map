"""The punctuality outlook of a station or a line: the chance that an observed arrival is under
6 minutes late per weekday, hour and category group, and the range of the day's share, from the
26 weeks before the forecast week; scored week by week under the protocol's gates
(docs/forecasting.md, section 15), and the served artefact in shards.
"""

from datetime import date, timedelta
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_predict.outlook import artefact, lines, protocol, stats
from gerlines_predict.scorer import gates as scorer_gates

FORMAT = "gerlines-punctuality-outlook"
KINDS = ("station", "line")
CELL = ("entity", "group", "weekday", "hour")
BINS = 10
STATION_SHARDS = 64
LINE_SHARDS = 16
COUNTS = ("n_obs", "n_lt3", "n_lt6", "n_lt16", "n_lt60", "n_cancelled")


def calendar_frame(first: date, last: date) -> pl.DataFrame:
    days = protocol.days(first, last)
    return pl.DataFrame(
        {
            "day": days,
            "weekday": [protocol.weekday_index(day) for day in days],
            "day_type": [protocol.day_type(day) for day in days],
        },
        schema={"day": pl.Date, "weekday": pl.UInt8, "day_type": pl.Enum(list(protocol.DAY_TYPES))},
    )


def compact(out: Path) -> None:
    """Rewrites the day counts once with one row per day, entity, group and hour, each Berlin day
    in the file of its own month (pass 1 files a day after midnight under its service month, and a
    line under each origin station): ``station_day`` and ``line_day``."""
    mapping = pl.scan_parquet(out / lines.ORIGINS)
    for kind, folder in (("station", "station_hour"), ("line", "line_hour")):
        files = sorted((out / folder).glob("*.parquet"))
        for index, path in enumerate(files):
            target = out / f"{kind}_day" / path.name
            if target.exists():
                continue
            year, month = map(int, path.stem.split("-"))
            source = pl.scan_parquet(files[max(index - 1, 0) : index + 1])
            if kind == "station":
                source = source.rename({"eva": "entity"})
            else:
                source = source.join(mapping, on=["line_name", "origin_eva"], how="inner").rename(
                    {"line_id": "entity"}
                )
            frame = (
                source.filter(
                    (pl.col("day").dt.year() == year) & (pl.col("day").dt.month() == month)
                )
                .group_by("day", "entity", "group", "hour")
                .agg(pl.col(COUNTS).sum())
                .filter(pl.col("n_obs") > 0)
                .with_columns(pl.col("entity").cast(pl.Int32))
                .sort("day", "entity", "group", "hour")
                .collect()
            )
            target.parent.mkdir(parents=True, exist_ok=True)
            frame.write_parquet(target, compression="zstd")


def cell_days(out: Path, kind: str) -> pl.LazyFrame:
    """The compacted day counts of a kind: the entity is the EVA of a station or the id of a
    line."""
    return pl.scan_parquet(out / f"{kind}_day" / "*.parquet")


def window_of(frame: pl.LazyFrame, first: date, last: date) -> pl.LazyFrame:
    """Observed arrivals (``n``) and those under 6 minutes late (``k``) per day, entity, group and
    hour of the window, with the day's weekday and weekday type."""
    return (
        frame.filter(pl.col("day").is_between(first, last))
        .with_columns(
            pl.col("n_obs").cast(pl.Int32).alias("n"),
            pl.col("n_lt6").cast(pl.Int32).alias("k"),
            pl.col("group").cast(pl.Enum(list(protocol.GROUPS))),
        )
        .join(calendar_frame(first, last).lazy(), on="day")
    )


def fit_window(week: date) -> tuple[date, date]:
    """The 26 weeks that end on the Saturday before the forecast week's Monday."""
    last = week - timedelta(days=2)
    return last - timedelta(days=7 * protocol.PUNCTUALITY_FIT_WEEKS - 1), last


def shrunk(k: pl.Expr, n: pl.Expr, parent: pl.Expr, pseudo: int) -> pl.Expr:
    return (k + pseudo * parent) / (n + pseudo)


def sums(cell: pl.DataFrame, keys: list[str], suffix: str) -> pl.DataFrame:
    return cell.group_by(keys).agg(
        pl.col("n").sum().alias(f"n{suffix}"), pl.col("k").sum().alias(f"k{suffix}")
    )


def day_ranges(days: pl.LazyFrame, cell: pl.DataFrame) -> pl.DataFrame:
    """The order-statistic range of the daily share of the cells that qualify for one: at least
    12 days, and 8 or more observed arrivals on at least half of them."""
    low_share, high_share = protocol.RANGE_SHARE
    qualifying = cell.filter(
        (pl.col("days") >= protocol.RANGE_MIN_DAYS) & (2 * pl.col("big_days") >= pl.col("days"))
    ).select(CELL)
    shares = (
        days.join(qualifying.lazy(), on=list(CELL), how="semi")
        .group_by(CELL)
        .agg((pl.col("k") / pl.col("n")).sort().alias("shares"), pl.len().alias("count"))
        .collect(engine="streaming")
    )
    low_rank = ((pl.col("count") + 1) * low_share).floor().cast(pl.Int64)
    high_rank = ((pl.col("count") + 1) * high_share).ceil().cast(pl.Int64)
    valid = (low_rank >= 1) & (high_rank <= pl.col("count"))
    return shares.select(
        *CELL,
        pl.when(valid).then(pl.col("shares").list.get(low_rank - 1, null_on_oob=True)).alias("low"),
        pl.when(valid)
        .then(pl.col("shares").list.get(high_rank - 1, null_on_oob=True))
        .alias("high"),
    )


def fit(days: pl.LazyFrame, pseudo_counts: tuple[int, ...], ranges: bool = True) -> pl.DataFrame:
    """The cells of one fit window: counts, the references ``usual`` and ``flat``, the chance
    ``p<K>`` per pseudo-count, whether the cell is served, and its day range."""
    big = pl.col("n") >= protocol.RANGE_MIN_MEDIAN_ARRIVALS
    cell = (
        days.group_by(*CELL, "day_type")
        .agg(
            pl.col("n").sum().cast(pl.Int64),
            pl.col("k").sum().cast(pl.Int64),
            pl.len().alias("days"),
            big.sum().alias("big_days"),
        )
        .collect(engine="streaming")
    )
    typed = sums(cell, ["entity", "group", "day_type", "hour"], "_t")
    entity = sums(cell, ["entity", "group"], "_e")
    network = sums(cell, ["group", "day_type", "hour"], "_g")
    joined = (
        cell.join(typed, on=["entity", "group", "day_type", "hour"])
        .join(entity, on=["entity", "group"])
        .join(network, on=["group", "day_type", "hour"])
        .with_columns(
            (pl.col("k_g") / pl.col("n_g")).alias("usual"),
            (pl.col("k_e") / pl.col("n_e")).alias("flat"),
        )
    )
    for pseudo in pseudo_counts:
        entity_rate = shrunk(pl.col("k_e"), pl.col("n_e"), pl.col("usual"), pseudo)
        typed_rate = shrunk(pl.col("k_t"), pl.col("n_t"), entity_rate, pseudo)
        joined = joined.with_columns(
            shrunk(pl.col("k"), pl.col("n"), typed_rate, pseudo).alias(f"p{pseudo}")
        )
    served = (pl.col("n") >= protocol.PUNCTUALITY_MIN_ARRIVALS) & (
        pl.col("days") >= protocol.PUNCTUALITY_MIN_DAYS
    )
    joined = joined.with_columns(served.alias("served"))
    if ranges:
        joined = joined.join(day_ranges(days, cell), on=list(CELL), how="left")
    return joined


def brier(p: pl.Expr) -> pl.Expr:
    return pl.col("k") * (1 - p) ** 2 + (pl.col("n") - pl.col("k")) * p**2


def score_week(
    test: pl.LazyFrame, cells: pl.DataFrame, pseudo_counts: tuple[int, ...]
) -> dict[str, pl.DataFrame]:
    """Day sums of one forecast week against one fit: per group the Brier sums of each
    pseudo-count and of both references, per calibration bin the excess, and the range count."""
    chances = [f"p{pseudo}" for pseudo in pseudo_counts]
    columns = [*CELL, "usual", "flat", *chances] + (
        ["low", "high"] if "low" in cells.columns else []
    )
    rows = test.select("day", *CELL, "n", "k").collect()
    joined = rows.join(cells.filter(pl.col("served")).select(columns), on=list(CELL), how="inner")
    sums = joined.group_by("day", "group").agg(
        pl.col("n").sum(),
        pl.col("k").sum(),
        *(brier(pl.col(name)).sum().alias(f"brier_{name}") for name in chances),
        brier(pl.col("usual")).sum().alias("brier_usual"),
        brier(pl.col("flat")).sum().alias("brier_flat"),
    )
    out = {"sums": sums, "all": rows.group_by("day").agg(pl.col("n").sum().alias("n_all"))}
    if len(chances) == 1:
        chance = pl.col(chances[0])
        out["bins"] = (
            joined.with_columns(
                (chance * BINS).floor().clip(0, BINS - 1).cast(pl.Int8).alias("bin")
            )
            .group_by("day", "group", "bin")
            .agg(pl.col("n").sum(), (pl.col("k") - pl.col("n") * chance).sum().alias("excess"))
        )
    if "low" in joined.columns:
        share = pl.col("k") / pl.col("n")
        ranged = joined.filter(pl.col("low").is_not_null())
        out["ranges"] = ranged.group_by("day", "group").agg(
            pl.len().alias("cells"),
            ((share >= pl.col("low")) & (share <= pl.col("high"))).sum().alias("inside"),
        )
    return out


def weeks(first: date, last: date) -> list[date]:
    return [first + timedelta(days=7 * index) for index in range(((last - first).days + 1) // 7)]


def walk(
    out: Path, kind: str, window: tuple[date, date], pseudo_counts: tuple[int, ...]
) -> dict[str, pl.DataFrame]:
    """Every week of the window scored against the fit of the 26 weeks before it."""
    frame = cell_days(out, kind)
    parts: dict[str, list[pl.DataFrame]] = {}
    for week in weeks(*window):
        cells = fit(
            window_of(frame, *fit_window(week)), pseudo_counts, ranges=len(pseudo_counts) == 1
        )
        scored = score_week(window_of(frame, week, week + timedelta(days=6)), cells, pseudo_counts)
        for name, part in scored.items():
            parts.setdefault(name, []).append(part)
    return {name: pl.concat(frames) for name, frames in parts.items()}


def daily(frame: pl.DataFrame, *columns: str) -> dict[str, np.ndarray]:
    summed = frame.group_by("day").agg(pl.col(list(columns)).sum()).sort("day")
    return {name: summed[name].to_numpy().astype(np.float64) for name in columns}


def calibration(bins: pl.DataFrame) -> dict:
    total = float(bins["n"].sum())
    entries, judged = [], 0.0
    for index in range(BINS):
        own = bins.filter(pl.col("bin") == index)
        if own.is_empty():
            continue
        sums = daily(own, "n", "excess")
        gap = stats.ratio_interval(sums["excess"], sums["n"])
        entry = {
            "bin": index,
            "arrivals": int(sums["n"].sum()),
            "days": int(sums["n"].size),
            "gap": gap,
            "result": None,
        }
        if (
            entry["arrivals"] >= scorer_gates.CALIBRATION_MIN_PAIRS
            and entry["days"] >= scorer_gates.CALIBRATION_MIN_DAYS
        ):
            judged += entry["arrivals"]
            verdict = scorer_gates.bin_result(gap["value"], gap["low"], gap["high"])
            entry["result"] = {
                scorer_gates.PASSED: stats.PASSED,
                scorer_gates.FAILED: stats.FAILED,
            }.get(verdict, stats.NOT_ENOUGH)
        entries.append(entry)
    share = judged / total if total else 0.0
    results = [entry["result"] for entry in entries if entry["result"] is not None]
    result = (
        stats.NOT_ENOUGH if share < scorer_gates.CALIBRATION_JUDGED_SHARE else stats.worst(results)
    )
    return {"result": result, "judged_share": share, "bins": entries}


def judge(
    scored: dict[str, pl.DataFrame],
    pseudo: int,
    group: str | None = None,
    min_days: int = protocol.MIN_CLUSTERS,
) -> dict:
    """The gates of one display cell (a category group) or of all groups together."""
    pick = (
        (lambda frame: frame)
        if group is None
        else (lambda frame: frame.filter(pl.col("group") == group))
    )
    sums = pick(scored["sums"])
    if sums.is_empty():
        return {"arrivals": 0, "gates": {}}
    name = f"brier_p{pseudo}"
    series = daily(sums, "n", "k", name, "brier_usual", "brier_flat")
    total = float(series["n"].sum())
    against_usual = stats.ratio_interval(series[name] - series["brier_usual"], series["n"])
    against_flat = stats.ratio_interval(series[name] - series["brier_flat"], series["n"])
    model, usual, flat = (
        float(series[key].sum()) / total for key in (name, "brier_usual", "brier_flat")
    )
    gain = 1 - model / usual
    beats_usual = stats.below_zero(against_usual, min_days)
    if beats_usual == stats.PASSED and gain < protocol.MIN_SKILL:
        beats_usual = stats.FAILED
    ranges = pick(scored["ranges"])
    covered = daily(ranges, "inside", "cells")
    coverage = stats.ratio_interval(covered["inside"], covered["cells"])
    in_band = stats.inside(
        coverage, protocol.RANGE_COVERAGE, protocol.RANGE_COVERAGE_INTERVAL, min_days
    )
    calibrated = calibration(pick(scored["bins"]))
    return {
        "arrivals": int(total),
        "days": int(series["n"].size),
        "on_time_share": float(series["k"].sum()) / total,
        "brier": model,
        "brier_usual": usual,
        "brier_flat": flat,
        "skill_against_usual": gain,
        "skill_against_flat": 1 - model / flat,
        "against_usual": against_usual,
        "against_flat": against_flat,
        "range_coverage": coverage,
        "range_cell_days": int(covered["cells"].sum()),
        "calibration": calibrated,
        "gates": {
            "beats_usual_rate": beats_usual,
            "beats_flat_rate": stats.below_zero(against_flat, min_days),
            "calibration": calibrated["result"],
            "day_range_coverage": in_band,
        },
    }


def choose_pseudo(out: Path, kind: str) -> dict:
    """The pseudo-count with the lowest Brier score in a walk-forward over the design window
    (its weeks that have 26 weeks before them)."""
    first, last = protocol.PUNCTUALITY_DESIGN
    start = first + timedelta(days=7 * protocol.PUNCTUALITY_FIT_WEEKS)
    scored = walk(out, kind, (start, last), protocol.PUNCTUALITY_K_GRID)
    sums = scored["sums"]
    total = float(sums["n"].sum())
    scores = {
        pseudo: float(sums[f"brier_p{pseudo}"].sum()) / total
        for pseudo in protocol.PUNCTUALITY_K_GRID
    }
    best = min(scores, key=lambda pseudo: (scores[pseudo], pseudo))
    return {
        "window": [start.isoformat(), last.isoformat()],
        "brier_by_pseudo_count": {str(pseudo): value for pseudo, value in scores.items()},
        "brier_usual": float(sums["brier_usual"].sum()) / total,
        "brier_flat": float(sums["brier_flat"].sum()) / total,
        "chosen": best,
    }


def station_names(converted_inputs: Path, out: Path) -> pl.DataFrame:
    """EVA to the station's name, from the newest raw piebro month (CC BY 4.0)."""
    path = out / "station_names.parquet"
    if path.exists():
        return pl.read_parquet(path)
    newest = max(converted_inputs.glob("data-*.parquet"))
    names = (
        pl.scan_parquet(newest)
        .select(pl.col("eva").cast(pl.Int32), "station_name")
        .drop_nulls()
        .group_by("eva")
        .agg(pl.col("station_name").mode().sort().first())
        .sort("eva")
        .collect()
    )
    names.write_parquet(path)
    return names


def entity_documents(
    cells: pl.DataFrame, bands: pl.DataFrame, shown_groups: set[str]
) -> dict[int, dict]:
    """Per entity the served document: per shown category group the flat rate, the delay bands
    and the grid ``[weekday, hour, p, arrivals, days, low, high]``."""
    served = cells.filter(pl.col("served") & pl.col("group").is_in(sorted(shown_groups))).sort(
        *CELL
    )
    band_rows = {(row["entity"], row["group"]): row for row in bands.iter_rows(named=True)}
    documents: dict[int, dict] = {}
    for (entity, group), part in served.group_by(["entity", "group"], maintain_order=True):
        grid = [
            [
                int(row["weekday"]),
                int(row["hour"]),
                stats.rounded(row["chance"], 3),
                int(row["n"]),
                int(row["days"]),
                stats.rounded(row["low"], 3),
                stats.rounded(row["high"], 3),
            ]
            for row in part.iter_rows(named=True)
        ]
        first = part.row(0, named=True)
        own = band_rows.get((entity, group))
        observed = own["n_obs"] if own else 0
        documents.setdefault(int(entity), {"groups": []})["groups"].append(
            {
                "group": group,
                "arrivals": int(first["n_e"]),
                "share": stats.rounded(first["flat"], 3),
                "bands": None
                if not observed
                else {
                    "under3": stats.rounded(own["n_lt3"] / observed, 3),
                    "under6": stats.rounded(own["n_lt6"] / observed, 3),
                    "under16": stats.rounded(own["n_lt16"] / observed, 3),
                    "under60": stats.rounded(own["n_lt60"] / observed, 3),
                    "cancelled": stats.rounded(
                        own["n_cancelled"] / (observed + own["n_cancelled"]), 3
                    ),
                },
                "cells": grid,
            }
        )
    return documents


def serve_kind(
    out: Path, target: Path, kind: str, choice: tuple[int, set[str]], names: dict[int, str]
) -> dict:
    """Fits the served window (the 26 weeks to the last piebro day) and writes the shards."""
    pseudo, shown_groups = choice
    first, last = fit_window(protocol.PIEBRO_LAST + timedelta(days=2))
    frame = cell_days(out, kind)
    window = window_of(frame, first, last)
    cells = fit(window, (pseudo,)).rename({f"p{pseudo}": "chance"})
    bands = window.group_by("entity", "group").agg(pl.col(COUNTS).sum()).collect(engine="streaming")
    documents = entity_documents(cells, bands, shown_groups)
    shards = STATION_SHARDS if kind == "station" else LINE_SHARDS
    line_rows = {}
    if kind == "line":
        line_rows = {
            row["line_id"]: row for row in pl.read_parquet(out / lines.FILE).iter_rows(named=True)
        }
    by_shard: dict[int, dict[str, dict]] = {index: {} for index in range(shards)}
    index_rows = []
    for entity, groups in sorted(documents.items()):
        shard = entity % shards
        if kind == "station":
            key = str(entity)
            document = {"eva": entity, "name": names.get(entity), **groups}
            index_rows.append(entity)
        else:
            row = line_rows[entity]
            key = row["key"]
            ends = [names[row[end]] for end in ("end_a", "end_b") if names.get(row[end])]
            document = {"key": key, "name": row["line_name"], "ends": ends, **groups}
            index_rows.append(
                {
                    "key": key,
                    "name": row["line_name"],
                    "group": row["group"],
                    "ends": ends,
                    "busiestEva": row["busiest_eva"],
                    "stations": row["stations"],
                    "shard": shard,
                }
            )
        by_shard[shard][key] = document
    files = []
    for shard, entities in by_shard.items():
        relative = f"punctuality-outlook/v1/{kind}/{shard:02d}.json"
        written = artefact.write_served(
            target, relative, {"kind": kind, "shard": shard, "entities": entities}
        )
        files.append({"path": relative, "sha256": written["sha256"], "bytes": written["bytes"]})
    return {
        "shards": shards,
        "files": files,
        "entities": len(documents),
        "window": {"firstDay": first.isoformat(), "lastDay": last.isoformat()},
        "pseudoCount": pseudo,
        "shownGroups": sorted(shown_groups),
        "index": index_rows,
    }


def write_document(
    out: Path, target: Path, served_kinds: dict[str, tuple[int, set[str]]], report: Path
) -> dict:
    """The served index and its shards for the kinds and the groups each may show."""
    names = dict(station_names(Path("data/inputs/piebro/2026-11-08"), out).iter_rows())
    kinds = {
        kind: serve_kind(out, target, kind, choice, names) for kind, choice in served_kinds.items()
    }
    document = {
        "format": FORMAT,
        "formatVersion": 1,
        "model": {"id": "punctuality-outlook", "version": 1},
        "cellColumns": ["weekday", "hour", "chance", "arrivals", "days", "low", "high"],
        "minimum": {
            "arrivals": protocol.PUNCTUALITY_MIN_ARRIVALS,
            "days": protocol.PUNCTUALITY_MIN_DAYS,
            "rangeDays": protocol.RANGE_MIN_DAYS,
            "rangeMedianArrivals": protocol.RANGE_MIN_MEDIAN_ARRIVALS,
        },
        "kinds": kinds,
        "inputs": [artefact.file_entry(report, "punctuality/" + report.name)],
    }
    return artefact.write_served(
        target, "punctuality-outlook/v1/punctuality-outlook.json", document
    )


def run(args) -> dict:
    out: Path = args.out
    folder = out / "punctuality"
    if not (out / lines.FILE).exists():
        lines.build(out)
    compact(out)
    if args.preview:
        every = {kind: (protocol.PUNCTUALITY_PSEUDO[kind], set(protocol.GROUPS)) for kind in KINDS}
        return write_document(out, args.target, every, folder / "report-test.json")
    if args.design:
        report = {kind: choose_pseudo(out, kind) for kind in KINDS}
        artefact.write_json(folder / "report-design.json", report)
        return {kind: report[kind]["chosen"] for kind in KINDS}
    report: dict = {"protocol": "docs/forecasting.md section 15", "kinds": {}}
    served_kinds = {}
    for kind in KINDS:
        pseudo = protocol.PUNCTUALITY_PSEUDO[kind]
        scored = walk(out, kind, protocol.PUNCTUALITY_TEST, (pseudo,))
        block: dict = {
            "pseudo_count": pseudo,
            "served_share_of_arrivals": float(scored["sums"]["n"].sum())
            / float(scored["all"]["n_all"].sum()),
            "test": {
                "all": judge(scored, pseudo),
                **{group: judge(scored, pseudo, group) for group in protocol.GROUPS},
            },
        }
        if args.untouched:
            late = walk(out, kind, protocol.UNTOUCHED, (pseudo,))
            block["untouched"] = {
                "all": judge(late, pseudo, None, 28),
                **{group: judge(late, pseudo, group, 28) for group in protocol.GROUPS},
            }
        family = block["test"]["all"]["gates"]
        passed = all(value == stats.PASSED for value in family.values())
        shown = set()
        for group in protocol.GROUPS:
            gates = dict(block["test"][group]["gates"])
            if args.untouched:
                untouched = block["untouched"][group]
                ok = (
                    untouched["arrivals"] > 0
                    and untouched["against_usual"]["value"] < 0
                    and untouched["against_flat"]["value"] < 0
                    and untouched["gates"]["calibration"] != stats.FAILED
                    and untouched["gates"]["day_range_coverage"] != stats.FAILED
                )
                gates["untouched"] = stats.PASSED if ok else stats.FAILED
            block["test"][group]["display_gates"] = gates
            if passed and gates and all(value == stats.PASSED for value in gates.values()):
                shown.add(group)
        block["family_passed"] = passed
        block["shown_groups"] = sorted(shown)
        report["kinds"][kind] = block
        served_kinds[kind] = (pseudo, shown)
    name = "report.json" if args.untouched else "report-test.json"
    artefact.write_json(folder / name, report)
    result = {
        "report": str(folder / name),
        "shown": {kind: sorted(shown) for kind, (_, shown) in served_kinds.items()},
    }
    if args.untouched and args.target is not None:
        result["artefact"] = write_document(out, args.target, served_kinds, folder / name)
    return result

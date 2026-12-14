"""Transfer success (question Q2 as a table): the chance that a departure leaves at least
``W`` minutes after an arrival at the same station, by planned slack, category group pair and
station size, scored under the protocol's gates, and the served artefact.

Input: ``transfer_day`` (``cells.build_transfers``). A pair with a cancelled leg did not hold; a
pair with a missing final is void and is counted, never scored.
"""

import json
from datetime import date
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_predict.outlook import artefact, protocol, sizes, stats
from gerlines_predict.scorer import gates as scorer_gates

FORMAT = "gerlines-transfer-success"
KEY = ("from_group", "to_group", "size")
BINS = 10


def band_of(slack: pl.Expr) -> pl.Expr:
    band = pl.lit(None, dtype=pl.UInt8)
    for index, (low, high) in enumerate(protocol.TRANSFER_BANDS):
        band = (
            pl.when(slack.is_between(low, high)).then(pl.lit(index, dtype=pl.UInt8)).otherwise(band)
        )
    return band


def load(out: Path, needs: int = protocol.TRANSFER_NEEDS_MIN) -> pl.DataFrame:
    """Scored pairs per day and key: ``pairs`` and those that held with ``needs`` minutes."""
    held = (pl.col("state") == "gap") & (pl.col("gap") >= needs)
    return (
        pl.scan_parquet(out / "transfer_day" / "*.parquet")
        .filter(pl.col("state") != "void")
        .group_by("day", *KEY, "slack")
        .agg(
            pl.col("pairs").sum().cast(pl.Int64).alias("n"),
            (pl.col("pairs") * held).sum().cast(pl.Int64).alias("k"),
        )
        .with_columns(band_of(pl.col("slack")).alias("band"))
        .collect(engine="streaming")
        .sort("day", *KEY, "slack")
    )


def isotonic(values: list[float], weights: list[float]) -> list[float]:
    """Weighted non-decreasing least-squares fit (pool adjacent violators)."""
    blocks: list[list[float]] = []
    for value, weight in zip(values, weights, strict=True):
        blocks.append([value * weight, weight, 1])
        while len(blocks) > 1 and blocks[-2][0] * blocks[-1][1] > blocks[-1][0] * blocks[-2][1]:
            top, bottom, count = blocks.pop()
            blocks[-1][0] += top
            blocks[-1][1] += bottom
            blocks[-1][2] += count
    fitted: list[float] = []
    for top, bottom, count in blocks:
        fitted.extend([top / bottom] * int(count))
    return fitted


def fit(pairs: pl.DataFrame, first: date, last: date) -> tuple[pl.DataFrame, pl.DataFrame]:
    """Method T0 on the days of the window: the table of chances per key and slack minute, and the
    reference rate per slack band."""
    window = pairs.filter(pl.col("day").is_between(first, last))
    pseudo = protocol.TRANSFER_PSEUDO
    by_slack = window.group_by("slack").agg(
        pl.col("n").sum().alias("n0"), pl.col("k").sum().alias("k0")
    )
    by_pair = window.group_by("from_group", "to_group", "slack").agg(
        pl.col("n").sum().alias("n1"), pl.col("k").sum().alias("k1")
    )
    cells = (
        window.group_by(*KEY, "slack")
        .agg(pl.col("n").sum(), pl.col("k").sum())
        .join(by_pair, on=["from_group", "to_group", "slack"])
        .join(by_slack, on="slack")
        .with_columns((pl.col("k0") / pl.col("n0")).alias("p0"))
        .with_columns(
            ((pl.col("k1") + pseudo * pl.col("p0")) / (pl.col("n1") + pseudo)).alias("p1")
        )
        .with_columns(((pl.col("k") + pseudo * pl.col("p1")) / (pl.col("n") + pseudo)).alias("raw"))
        .sort(*KEY, "slack")
    )
    fitted = []
    for _, group in cells.group_by(KEY, maintain_order=True):
        chance = isotonic(group["raw"].to_list(), [float(n) + pseudo for n in group["n"].to_list()])
        fitted.append(
            group.select(*KEY, "slack", "n", "k").with_columns(pl.Series("chance", chance))
        )
    table = pl.concat(fitted)
    reference = (
        window.group_by("band")
        .agg((pl.col("k").sum() / pl.col("n").sum()).alias("reference"))
        .sort("band")
    )
    return table, reference


def scored(
    pairs: pl.DataFrame, table: pl.DataFrame, reference: pl.DataFrame, first: date, last: date
) -> pl.DataFrame:
    """The window's pairs with the table's chance and the reference rate; a key the table does not
    hold has no forecast and is left out (counted by the caller)."""
    window = pairs.filter(pl.col("day").is_between(first, last))
    joined = window.join(table.select(*KEY, "slack", "chance"), on=[*KEY, "slack"], how="inner")
    joined = joined.join(reference, on="band", how="inner")
    brier = lambda p: pl.col("k") * (1 - p) ** 2 + (pl.col("n") - pl.col("k")) * p**2  # noqa: E731
    return joined.with_columns(
        brier(pl.col("chance")).alias("brier"),
        brier(pl.col("reference")).alias("brier_reference"),
        (pl.col("k") - pl.col("n") * pl.col("chance")).alias("excess"),
        (pl.col("n") * pl.col("chance")).alias("expected"),
    )


def by_day(rows: pl.DataFrame, *columns: str) -> dict[str, np.ndarray]:
    daily = rows.group_by("day").agg(pl.col(list(columns)).sum()).sort("day")
    return {name: daily[name].to_numpy().astype(np.float64) for name in columns}


def gap_cell(rows: pl.DataFrame) -> dict:
    """Observed minus mean chance of a set of pairs, with its interval across days."""
    sums = by_day(rows, "n", "k", "excess", "expected")
    total = float(sums["n"].sum())
    if total == 0:
        return {"pairs": 0, "days": 0}
    gap = stats.ratio_interval(sums["excess"], sums["n"])
    return {
        "pairs": int(total),
        "days": int(sums["n"].size),
        "observed": float(sums["k"].sum()) / total,
        "chance": float(sums["expected"].sum()) / total,
        "gap": gap,
    }


def reliability_result(cell: dict) -> str:
    if cell["pairs"] < protocol.TRANSFER_MIN_PAIRS or cell["days"] < protocol.TRANSFER_MIN_DAYS:
        return stats.NOT_ENOUGH
    gap = cell["gap"]
    if gap["low"] is None:
        return stats.NOT_ENOUGH
    bound = protocol.TRANSFER_GAP_INTERVAL
    if abs(gap["value"]) > protocol.TRANSFER_MAX_GAP:
        return stats.FAILED
    return stats.PASSED if gap["low"] >= -bound and gap["high"] <= bound else stats.NOT_ENOUGH


def calibration(rows: pl.DataFrame) -> dict:
    """Section 10's calibration gate on ten equal-width bins of the chance."""
    binned = rows.with_columns(
        (pl.col("chance") * BINS).floor().clip(0, BINS - 1).cast(pl.Int8).alias("bin")
    )
    total = float(rows["n"].sum())
    bins, judged = [], 0.0
    for index in range(BINS):
        cell = gap_cell(binned.filter(pl.col("bin") == index))
        if not cell["pairs"]:
            continue
        entry = {"bin": index, **cell, "result": None}
        if (
            cell["pairs"] >= scorer_gates.CALIBRATION_MIN_PAIRS
            and cell["days"] >= scorer_gates.CALIBRATION_MIN_DAYS
        ):
            judged += cell["pairs"]
            gap = cell["gap"]
            entry["result"] = _three(scorer_gates.bin_result(gap["value"], gap["low"], gap["high"]))
        bins.append(entry)
    share = judged / total if total else 0.0
    results = [entry["result"] for entry in bins if entry["result"] is not None]
    result = (
        stats.NOT_ENOUGH if share < scorer_gates.CALIBRATION_JUDGED_SHARE else stats.worst(results)
    )
    return {"result": result, "judged_share": share, "bins": bins}


def _three(result: str) -> str:
    return {scorer_gates.PASSED: stats.PASSED, scorer_gates.FAILED: stats.FAILED}.get(
        result, stats.NOT_ENOUGH
    )


def score(rows: pl.DataFrame) -> dict:
    sums = by_day(rows, "n", "brier", "brier_reference")
    total = float(sums["n"].sum())
    difference = stats.ratio_interval(sums["brier"] - sums["brier_reference"], sums["n"])
    bands = []
    for index, (low, high) in enumerate(protocol.TRANSFER_BANDS):
        cell = gap_cell(rows.filter(pl.col("band") == index))
        bands.append(
            {
                "band": [low, high],
                **cell,
                "result": reliability_result(cell) if cell["pairs"] else stats.NOT_ENOUGH,
            }
        )
    cells = []
    for key, group in rows.group_by(*KEY, "band", maintain_order=True):
        cell = gap_cell(group)
        cells.append(
            {
                "from": key[0],
                "to": key[1],
                "size": key[2],
                "band": int(key[3]),
                "pairs": cell["pairs"],
                "days": cell["days"],
                "gap": cell["gap"]["value"] if cell["pairs"] else None,
                "shown": cell["pairs"] >= protocol.TRANSFER_MIN_PAIRS
                and cell["days"] >= protocol.TRANSFER_MIN_DAYS
                and abs(cell["gap"]["value"]) <= protocol.TRANSFER_MAX_GAP,
            }
        )
    brier, brier_reference = (
        float(sums["brier"].sum()) / total,
        float(sums["brier_reference"].sum()) / total,
    )
    return {
        "pairs": int(total),
        "days": int(sums["n"].size),
        "brier": brier,
        "brier_reference": brier_reference,
        "skill": 1 - brier / brier_reference,
        "difference": difference,
        "bands": bands,
        "calibration": calibration(rows),
        "cells": sorted(
            cells, key=lambda cell: (cell["from"], cell["to"], cell["size"], cell["band"])
        ),
        "gates": {
            "reliability_by_slack_band": stats.worst([band["result"] for band in bands]),
            "beats_slack_band_rate": stats.below_zero(difference),
        },
    }


def reported_needs(out: Path, first: date, last: date) -> list[dict]:
    """The share that held per slack band for each reported ``W`` (a description)."""
    rows = []
    for needs in protocol.TRANSFER_REPORTED_NEEDS:
        window = load(out, needs).filter(pl.col("day").is_between(first, last))
        shares = (
            window.group_by("band")
            .agg((pl.col("k").sum() / pl.col("n").sum()).alias("held"))
            .sort("band")
        )
        rows.append(
            {
                "needs_minutes": needs,
                "held_by_band": [stats.rounded(v) for v in shares["held"].to_list()],
            }
        )
    return rows


def served(
    out: Path, table: pl.DataFrame, shown: set[tuple[str, str, str, int]], last: date
) -> dict:
    """The served document: per key the chance per slack minute where its band may be shown, and
    per band the realised gap's distribution over the fit window."""
    first = protocol.PIEBRO_FIRST
    low, high = protocol.TRANSFER_GAP
    raw = (
        pl.scan_parquet(out / "transfer_day" / "*.parquet")
        .filter(pl.col("day").is_between(first, last) & (pl.col("state") != "void"))
        .with_columns(band_of(pl.col("slack")).alias("band"))
        .group_by(*KEY, "band", "state", "gap")
        .agg(pl.col("pairs").sum())
        .collect()
    )
    cells = []
    for key, group in table.sort(*KEY, "slack").group_by(KEY, maintain_order=True):
        by_slack = dict(
            zip(
                group["slack"].to_list(),
                zip(group["chance"].to_list(), group["n"].to_list(), strict=True),
                strict=True,
            )
        )
        own = raw.filter(
            (pl.col("from_group") == key[0])
            & (pl.col("to_group") == key[1])
            & (pl.col("size") == key[2])
        )
        bands = []
        chances: list[float | None] = []
        counts: list[int] = []
        for index, (band_low, band_high) in enumerate(protocol.TRANSFER_BANDS):
            visible = (*key, index) in shown
            for slack in range(band_low, band_high + 1):
                chance, n = by_slack.get(slack, (None, 0))
                chances.append(stats.rounded(chance) if visible and chance is not None else None)
                counts.append(int(n))
            in_band = own.filter(pl.col("band") == index)
            cancelled = int(in_band.filter(pl.col("state") == "cancelled")["pairs"].sum())
            gaps = dict(in_band.filter(pl.col("state") == "gap").select("gap", "pairs").iter_rows())
            histogram = [int(gaps.get(minute, 0)) for minute in range(low, high + 1)]
            bands.append(
                {
                    "slack": [band_low, band_high],
                    "shown": visible,
                    "pairs": cancelled + sum(histogram) if visible else None,
                    "cancelled": cancelled if visible else None,
                    "gap": histogram if visible else None,
                }
            )
        cells.append(
            {
                "from": key[0],
                "to": key[1],
                "size": key[2],
                "chance": chances,
                "pairs": counts,
                "bands": bands,
            }
        )
    return {"cells": cells}


def mean_gap(cells: list[dict], keys: set[tuple]) -> float:
    """The mean distance between chance and observed share over the display cells ``keys``."""
    gaps = [abs(cell["gap"]) for cell in cells if cell_key(cell) in keys]
    return sum(gaps) / len(gaps)


def cell_key(cell: dict) -> tuple[str, str, str, int]:
    return (cell["from"], cell["to"], cell["size"], cell["band"])


def without_size_share(out: Path) -> float:
    """The share of the archive's pairs at stations without a size class, which were left out."""
    notes = [
        entry
        for path in sorted((out / "archive" / "months").glob("*.json"))
        for entry in json.loads(path.read_text())
        if entry["member"] is not None
    ]
    outside = sum(entry["pairs_at_stations_without_a_size"] for entry in notes)
    return outside / sum(entry["pairs"] for entry in notes)


def two_tests(out: Path, archive: dict, piebro: dict, shown: set[tuple]) -> dict:
    """What stands beside the cells: how far the chances lay from the outcome on both tests, and how
    many cells passed on the archive and failed the later summer."""
    on_archive = {cell_key(cell) for cell in archive["test"]["cells"] if cell["shown"]}
    on_piebro = {cell_key(cell) for cell in piebro["cells"] if cell["shown"]}
    return {
        "cells": len(archive["test"]["cells"]),
        "shown": len(shown),
        "passedOnArchive": len(on_archive),
        "failedLater": len(on_archive - on_piebro),
        "archiveMeanGap": stats.rounded(mean_gap(archive["test"]["cells"], shown)),
        "laterMeanGap": stats.rounded(mean_gap(piebro["cells"], shown)),
        "archiveWithoutSize": stats.rounded(without_size_share(out), 3),
    }


def run(args) -> dict:
    out: Path = args.out
    folder = out / "transfer"
    pairs = load(out)
    fit_first, fit_last = protocol.TRANSFER_FIT
    table, reference = fit(pairs, fit_first, fit_last)
    test = score(scored(pairs, table, reference, *protocol.TRANSFER_TEST))
    report = {
        "protocol": "docs/forecasting.md section 15",
        "needs_minutes": protocol.TRANSFER_NEEDS_MIN,
        "fit": {
            "first": fit_first.isoformat(),
            "last": fit_last.isoformat(),
            "pairs": int(table["n"].sum()),
        },
        "reference_by_band": [stats.rounded(v) for v in reference["reference"].to_list()],
        "test": test,
        "reported_needs_fit_window": reported_needs(out, fit_first, fit_last),
    }
    gates = dict(test["gates"])
    gates["calibration"] = test["calibration"]["result"]
    if args.untouched:
        late_table, late_reference = fit(pairs, fit_first, protocol.TRANSFER_UNTOUCHED_FIT_LAST)
        untouched = score(scored(pairs, late_table, late_reference, *protocol.UNTOUCHED))
        report["untouched"] = untouched
        gates["untouched"] = stats.worst(
            [
                untouched["gates"]["reliability_by_slack_band"],
                stats.PASSED if untouched["difference"]["value"] < 0 else stats.FAILED,
            ]
        )
    report["waived"] = sorted(set(args.waive) & set(gates))
    set_aside = set(report["waived"])
    inputs = []
    on_archive = None
    archive = None
    second_path = out / "second" / "report.json"
    if second_path.exists():
        archive = json.loads(second_path.read_text())["transfer"]
        gates.update({f"archive_{gate}": value for gate, value in archive["gates"].items()})
        on_archive = {tuple(cell) for cell in archive["shown_cells"]}
        set_aside.add("calibration")
        report["calibration_decided_on"] = "the archive test of the second protocol"
        inputs.append(artefact.file_entry(second_path, "second/report.json"))
    report["gates"] = gates
    family = all(value == stats.PASSED for name, value in gates.items() if name not in set_aside)
    shown = {
        (cell["from"], cell["to"], cell["size"], cell["band"])
        for cell in test["cells"]
        if family and cell["shown"]
    }
    if on_archive is not None:
        shown &= on_archive
    report["shown_cells"] = len(shown)
    name = "report.json" if args.untouched else "report-test.json"
    artefact.write_json(folder / name, report)
    result = {"report": str(folder / name), "gates": gates, "shown_cells": len(shown)}
    if args.untouched and args.target is not None:
        final_table, _ = fit(pairs, fit_first, protocol.PIEBRO_LAST)
        station_sizes = sizes.read_sizes(out)
        low, medium, large = protocol.SIZE_CUTS
        document = {
            "format": FORMAT,
            "formatVersion": 1,
            "model": {"id": "transfer-success", "version": 1},
            "needsMinutes": protocol.TRANSFER_NEEDS_MIN,
            "slack": list(protocol.TRANSFER_SLACK),
            "gapGrid": list(protocol.TRANSFER_GAP),
            "window": {
                "firstDay": fit_first.isoformat(),
                "lastDay": protocol.PIEBRO_LAST.isoformat(),
            },
            "groups": list(protocol.GROUPS),
            "sizes": [
                {"id": "small", "arrivalsPerDay": [0, low]},
                {"id": "medium", "arrivalsPerDay": [low, medium]},
                {"id": "large", "arrivalsPerDay": [medium, large]},
                {"id": "hub", "arrivalsPerDay": [large, None]},
            ],
            "stations": {
                size: station_sizes.filter(pl.col("size") == size)["eva"].to_list()
                for size in protocol.SIZE_CLASSES[1:]
            },
            "gates": gates,
            "tests": two_tests(out, archive, test, shown) if archive and shown else None,
            **served(out, final_table, shown, protocol.PIEBRO_LAST),
            "inputs": [artefact.file_entry(folder / name, "transfer/" + name), *inputs],
        }
        result["artefact"] = artefact.write_served(
            args.target, "transfer-success/v1/transfer-success.json", document
        )
    return result

"""The second protocol (docs/forecasting.md, section 15.8): transfers, durations read at the third
train, and a line's day ahead with a pooled fan, each fitted on the archive's 2024 and judged on
its 2025, every station (``archive.build``). Constants in ``protocol`` under "The second
protocol", frozen before this module and the pass it reads existed.
"""

import json
from datetime import date
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_predict.outlook import (
    artefact,
    durations,
    lineday,
    lines,
    protocol,
    stats,
    transfers,
)
from gerlines_predict.outlook.walk import QUANTILES, walk

MEDIAN = QUANTILES.index(0.5)
Q05, Q10, Q25, Q75, Q90, Q95 = (QUANTILES.index(q) for q in (0.05, 0.10, 0.25, 0.75, 0.90, 0.95))
BANDS = ((1, 1), (2, 3))
STATION_PARTS = 4
MIN_LINES_A_DAY = 20


def missing_days(root: Path) -> set[date]:
    """The days of the archive pass without a member, and the thin ones."""
    found = set(protocol.ARCHIVE_THIN_DAYS)
    for note in sorted((root / "months").glob("*.json")):
        for entry in json.loads(note.read_text()):
            if entry["member"] is None:
                found.add(date.fromisoformat(entry["day"]))
    return found


def judge_transfers(out: Path) -> dict:
    """Method T0 fitted on the archive's 2024 and judged on its 2025 under the frozen gates."""
    root = out / "archive"
    pairs = transfers.load(root).filter(~pl.col("day").is_in(sorted(missing_days(root))))
    table, reference = transfers.fit(pairs, *protocol.TRANSFER_ARCHIVE_FIT)
    test = transfers.score(
        transfers.scored(pairs, table, reference, *protocol.TRANSFER_ARCHIVE_TEST)
    )
    gates = dict(test["gates"])
    gates["calibration"] = test["calibration"]["result"]
    earlier = json.loads((out / "transfer" / "report.json").read_text())
    key = lambda cell: (cell["from"], cell["to"], cell["size"], cell["band"])  # noqa: E731
    on_piebro = {key(cell) for cell in earlier["test"]["cells"] if cell["shown"]}
    on_archive = {key(cell) for cell in test["cells"] if cell["shown"]}
    passed = all(value == stats.PASSED for value in gates.values())
    return {
        "fit": [day.isoformat() for day in protocol.TRANSFER_ARCHIVE_FIT],
        "fit_pairs": int(table["n"].sum()),
        "test": test,
        "gates": gates,
        "passed": passed,
        "cells_on_archive": len(on_archive),
        "cells_on_piebro": len(on_piebro),
        "shown_cells": sorted(on_archive & on_piebro) if passed else [],
    }


def eligible_stations(out: Path, plan: list[int]) -> list[int]:
    """Stations outside the plan stations with enough observed rail arrivals a day in 2024."""
    first, last = protocol.ARCHIVE_FIT
    span = (last - first).days + 1
    busy = (
        pl.scan_parquet(out / "archive" / "station_hour" / "*.parquet")
        .filter(pl.col("day").is_between(first, last) & ~pl.col("eva").is_in(plan))
        .group_by("eva")
        .agg((pl.col("n_obs").sum() / span).alias("per_day"))
        .filter(pl.col("per_day") >= protocol.THIRD_MIN_ARRIVALS_PER_DAY)
        .collect()
    )
    return sorted(busy["eva"].to_list())


def class_filter(name: str) -> pl.Expr:
    cause = pl.col("cause").cast(pl.String)
    return cause.str.starts_with(name + ".") if name in durations.FAMILIES else cause == name


def third_runs(passages: pl.DataFrame, name: str) -> pl.DataFrame:
    """The runs of one class with the moment their third train passed and the minutes that
    remained from then to the last train."""
    gap_us = protocol.EPISODE_GAP_MIN * durations.MINUTE_US
    ordered = passages.unique(["eva", "trip", "at"]).sort("eva", "at")
    opened = (pl.col("at").dt.epoch("us").diff().over("eva") > gap_us).fill_null(value=True)
    chained = ordered.with_columns(opened.cum_sum().over("eva").alias("episode"))
    third = pl.col("at").sort().get(protocol.THIRD_TRAIN - 1, null_on_oob=True)
    return (
        chained.group_by("eva", "episode")
        .agg(
            pl.col("at").min().alias("start"),
            pl.col("at").max().alias("end"),
            third.alias("third"),
            pl.col("trip").n_unique().alias("trains"),
        )
        .filter(pl.col("trains") >= protocol.THIRD_TRAIN)
        .with_columns(
            (pl.col("end") - pl.col("third")).dt.total_minutes().cast(pl.Int32).alias("remaining"),
            pl.col("third").dt.convert_time_zone(protocol.BERLIN).dt.date().alias("day"),
            pl.lit(name).alias("class"),
        )
        .drop("episode")
    )


def third_reading(runs: pl.DataFrame) -> dict:
    remaining = np.sort(runs["remaining"].to_numpy())
    names = ("p50", "p75", "p90")
    return {
        "runs": int(remaining.size),
        "within60": stats.rounded(float((remaining <= protocol.THIRD_WITHIN).mean()), 3),
        "remaining": {
            name: int(np.quantile(remaining, share, method="lower"))
            for name, share in zip(names, protocol.THIRD_REMAINING_QUANTILES, strict=True)
        },
    }


def judge_third(out: Path, plan: list[int]) -> dict:
    """The reading at the third train, fitted on 2024 and judged on 2025 at stations the first
    protocol never read."""
    root = out / "archive"
    evas = eligible_stations(out, plan)
    bad = missing_days(root)
    names = durations.class_names(out)
    found: dict[str, list[pl.DataFrame]] = {name: [] for name in names}
    for part in range(STATION_PARTS):
        read = (
            pl.scan_parquet(root / "passages" / "*.parquet")
            .filter(pl.col("eva").is_in(evas[part::STATION_PARTS]))
            .select(
                "eva",
                pl.col("trip_key").cast(pl.Int64).alias("trip"),
                pl.col("cause").cast(pl.Categorical),
                "at",
            )
            .collect(engine="streaming")
        )
        for name in names:
            own = read.filter(class_filter(name)).select("eva", "trip", "at")
            found[name].append(durations.drop_touching(third_runs(own, name), bad))
        del read
    within = (pl.col("remaining") <= protocol.THIRD_WITHIN).cast(pl.Float64)
    report: dict = {"stations": len(evas), "classes": {}}
    kept = []
    for name in names:
        runs = pl.concat(found[name]).sort("eva", "start")
        fit = durations.in_window(runs, protocol.ARCHIVE_FIT)
        test = durations.in_window(runs, protocol.ARCHIVE_TEST)
        block: dict = {
            "fit_runs": fit.height,
            "test_runs": test.height,
            "test_days": test["day"].n_unique(),
        }
        enough = (
            fit.height >= protocol.THIRD_MIN_RUNS
            and test.height >= protocol.THIRD_MIN_RUNS
            and block["test_days"] >= protocol.THIRD_MIN_DAYS
        )
        result = stats.NOT_ENOUGH
        if enough:
            chance = float(fit.select(within.mean()).item())
            daily = (
                test.group_by("day")
                .agg(within.sum().alias("ended"), pl.len().alias("n"))
                .sort("day")
            )
            counts = daily["n"].to_numpy().astype(np.float64)
            gap = stats.ratio_interval(daily["ended"].to_numpy() - chance * counts, counts)
            bound = protocol.THIRD_GAP_INTERVAL
            if abs(gap["value"]) > protocol.THIRD_MAX_GAP:
                result = stats.FAILED
            elif gap["low"] is not None and gap["low"] >= -bound and gap["high"] <= bound:
                result = stats.PASSED
            block.update({"chance_2024": chance, "share_2025": chance + gap["value"], "gap": gap})
            kept.append(runs.select("class", "day", "remaining"))
            block["reading"] = third_reading(pl.concat([fit, test]))
        block["result"] = result
        report["classes"][name] = block
    every = pl.concat(kept)
    causes = every.filter(~pl.col("class").is_in(durations.FAMILIES))
    fit = durations.in_window(causes, protocol.ARCHIVE_FIT)
    test = durations.in_window(causes, protocol.ARCHIVE_TEST)
    pooled = float(fit.select(within.mean()).item())
    by_class = fit.group_by("class").agg(within.mean().alias("chance"))
    scored = test.join(by_class, on="class").with_columns(within.alias("ended"))
    scored = scored.with_columns(
        ((pl.col("chance") - pl.col("ended")) ** 2).alias("brier"),
        ((pooled - pl.col("ended")) ** 2).alias("brier_pooled"),
    )
    daily = (
        scored.group_by("day")
        .agg(pl.col("brier", "brier_pooled").sum(), pl.len().alias("n"))
        .sort("day")
    )
    difference = stats.ratio_interval(
        (daily["brier"] - daily["brier_pooled"]).to_numpy(),
        daily["n"].to_numpy().astype(np.float64),
    )
    report["beats_pooled_chance"] = {
        "pooled_chance": pooled,
        "runs": scored.height,
        "brier": float(scored["brier"].mean()),
        "brier_pooled": float(scored["brier_pooled"].mean()),
        "difference": difference,
        "result": stats.below_zero(difference),
    }
    family = report["beats_pooled_chance"]["result"] == stats.PASSED
    report["shown"] = [
        name
        for name, block in report["classes"].items()
        if family and block["result"] == stats.PASSED
    ]
    return report


def interval_scores(fans: np.ndarray, actual: np.ndarray) -> np.ndarray:
    """The weighted interval score of each row of ``fans`` (the seven quantiles) for ``actual``."""
    total = 0.5 * np.abs(actual - fans[:, MEDIAN])
    for low, high, alpha in ((Q25, Q75, 0.5), (Q10, Q90, 0.2), (Q05, Q95, 0.1)):
        width = fans[:, high] - fans[:, low]
        under = np.maximum(fans[:, low] - actual, 0.0)
        over = np.maximum(actual - fans[:, high], 0.0)
        total += alpha / 2 * (width + 2 / alpha * (under + over))
    return total / 3.5


def logit(values: np.ndarray) -> np.ndarray:
    clipped = np.clip(values, 0.005, 0.995)
    return np.log(clipped / (1 - clipped))


def expit(values: np.ndarray) -> np.ndarray:
    return 1 / (1 + np.exp(-values))


RECORD_SCHEMA = {
    "line": pl.Int32,
    "horizon": pl.Int8,
    "origin": pl.Int32,
    "target": pl.Int32,
    "centre": pl.Float64,
    "naive": pl.Float64,
    "actual": pl.Float64,
}


def line_records(series: dict[int, dict[date, float]], origin: date) -> pl.DataFrame:
    """Every forecast centre of every line as one frame: day numbers from ``origin``, the centres
    of the model and of the seasonal naive forecast on the logit scale, and the outcome."""
    frames = []
    for line_id, shares in sorted(series.items()):
        rows = [
            (
                line_id,
                made.horizon,
                (made.origin - origin).days,
                (made.target - origin).days,
                made.centre,
                made.naive_centre,
                made.actual,
            )
            for made in walk(shares, protocol.LINE_V2_HORIZONS)
            if made.centre is not None and made.naive_centre is not None
        ]
        if rows:
            frames.append(pl.DataFrame(rows, schema=RECORD_SCHEMA, orient="row"))
    return pl.concat(frames) if frames else pl.DataFrame(schema=RECORD_SCHEMA)


def pooled_fans(records: pl.DataFrame) -> pl.DataFrame:
    """Per origin day and horizon the pooled error quantiles of the model and of the naive
    forecast: the errors of every line whose target day lies in the pool days up to the origin."""
    known = records.filter(pl.col("actual").is_not_null()).with_columns(
        (
            pl.Series(logit(records.filter(pl.col("actual").is_not_null())["actual"].to_numpy()))
        ).alias("z")
    )
    rows = []
    for (horizon,), part in known.group_by(["horizon"], maintain_order=True):
        targets = part["target"].to_numpy()
        model = part["z"].to_numpy() - part["centre"].to_numpy()
        naive = part["z"].to_numpy() - part["naive"].to_numpy()
        order = np.argsort(targets, kind="stable")
        targets, model, naive = targets[order], model[order], naive[order]
        for origin in np.unique(records.filter(pl.col("horizon") == horizon)["origin"].to_numpy()):
            low = np.searchsorted(targets, origin - protocol.LINE_V2_POOL_DAYS, side="right")
            high = np.searchsorted(targets, origin, side="right")
            if high - low < protocol.LINE_V2_MIN_ERRORS:
                continue
            rows.append(
                (
                    int(horizon),
                    int(origin),
                    np.quantile(model[low:high], QUANTILES).tolist(),
                    np.quantile(naive[low:high], QUANTILES).tolist(),
                )
            )
    return pl.DataFrame(
        rows,
        schema={
            "horizon": pl.Int8,
            "origin": pl.Int32,
            "model_q": pl.List(pl.Float64),
            "naive_q": pl.List(pl.Float64),
        },
        orient="row",
    )


def line_day_sums(
    records: pl.DataFrame, window: tuple[int, int]
) -> dict[tuple[int, int], list[float]]:
    """Per horizon and target day the sums over lines that ``lineday.judge`` reads."""
    scored = records.filter(
        pl.col("actual").is_not_null() & pl.col("target").is_between(*window)
    ).join(pooled_fans(records), on=["horizon", "origin"], how="inner")
    if scored.is_empty():
        return {}
    actual = scored["actual"].to_numpy()
    model = expit(
        scored["centre"].to_numpy()[:, None]
        + scored["model_q"].list.to_array(len(QUANTILES)).to_numpy()
    )
    naive = expit(
        scored["naive"].to_numpy()[:, None]
        + scored["naive_q"].list.to_array(len(QUANTILES)).to_numpy()
    )
    frame = scored.select("horizon", "target").with_columns(
        pl.Series("ae_model", np.abs(model[:, MEDIAN] - actual)),
        pl.Series("ae_naive", np.abs(naive[:, MEDIAN] - actual)),
        pl.Series("wis_model", interval_scores(model, actual)),
        pl.Series("wis_naive", interval_scores(naive, actual)),
        pl.Series(
            "hit80", ((model[:, Q10] <= actual) & (actual <= model[:, Q90])).astype(np.float64)
        ),
        pl.Series(
            "hit50", ((model[:, Q25] <= actual) & (actual <= model[:, Q75])).astype(np.float64)
        ),
    )
    names = ("ae_model", "ae_naive", "wis_model", "wis_naive", "hit80", "hit50")
    daily = frame.group_by("horizon", "target").agg(pl.len().alias("n"), pl.col(names).sum())
    return {
        (row["horizon"], row["target"]): [float(row["n"]), *(float(row[name]) for name in names)]
        for row in daily.iter_rows(named=True)
    }


def line_series(
    day_counts: pl.LazyFrame, first: date, last: date, skip: set[date]
) -> dict[str, dict[int, dict[date, float]]]:
    """Per kind and line the share on time of each day with enough observed arrivals."""
    rows = (
        day_counts.filter(pl.col("day").is_between(first, last))
        .group_by("line_id", "group", "day")
        .agg(pl.col("n_obs").sum(), pl.col("n_lt6").sum())
        .filter(pl.col("n_obs") >= protocol.LINE_MIN_ARRIVALS)
        .collect(engine="streaming")
    )
    main = (
        rows.group_by("line_id", "group").agg(pl.col("n_obs").sum()).sort("n_obs", descending=True)
    )
    main = main.unique("line_id", keep="first").select("line_id", "group")
    found: dict[str, dict[int, dict[date, float]]] = {group: {} for group in protocol.GROUPS}
    for line_id, group, day, observed, on_time in rows.join(
        main, on=["line_id", "group"]
    ).iter_rows():
        if day not in skip:
            found[group].setdefault(line_id, {})[day] = on_time / observed
    return found


def judge_lines(
    found: dict[str, dict[int, dict[date, float]]],
    origin: date,
    window: tuple[date, date],
    min_days: int,
) -> dict:
    """The gates of version 2 per kind and horizon band on a window."""
    span = ((window[0] - origin).days, (window[1] - origin).days)
    cells = {}
    for group, series in found.items():
        if not series:
            continue
        sums = line_day_sums(line_records(series, origin), span)
        for band in BANDS:
            cells[f"{group}:{band[0]}-{band[1]}"] = {
                "lines": len(series),
                **lineday.judge(sums, band, min_days),
            }
    return cells


def line_days(root: Path) -> pl.LazyFrame:
    """The observed arrivals of each line per day, kind and hour row of ``line_hour``, keyed by the
    line's id; the caller sums them per day."""
    if not (root / lines.FILE).exists():
        lines.build(root)
    return (
        pl.scan_parquet(root / "line_hour" / "*.parquet")
        .select("day", "line_name", "origin_eva", "group", "n_obs", "n_lt6")
        .join(pl.scan_parquet(root / lines.ORIGINS), on=["line_name", "origin_eva"], how="inner")
        .select("line_id", "group", "day", "n_obs", "n_lt6")
    )


def archive_line_days(out: Path) -> pl.LazyFrame:
    return line_days(out / "archive")


def run(args) -> dict:
    out: Path = args.out
    folder = out / "second"
    plan = pl.read_csv(args.plan_stations, columns=["eva"])["eva"].unique().sort().to_list()
    skip = missing_days(out / "archive")
    report: dict = {"protocol": "docs/forecasting.md section 15.8"}
    report["transfer"] = judge_transfers(out)
    report["third_train"] = judge_third(out, plan)
    first = protocol.ARCHIVE_FIT[0]
    archive_lines = line_series(archive_line_days(out), first, protocol.ARCHIVE_TEST[1], skip)
    report["line_v2"] = {
        "archive_2025": judge_lines(
            archive_lines, first, protocol.ARCHIVE_TEST, protocol.MIN_CLUSTERS
        )
    }
    passed = {
        key
        for key, cell in report["line_v2"]["archive_2025"].items()
        if cell.get("gates") and all(value == stats.PASSED for value in cell["gates"].values())
    }
    report["line_v2"]["passed_on_archive"] = sorted(passed)
    if passed:
        piebro = line_series(line_days(out), protocol.PIEBRO_FIRST, protocol.PIEBRO_LAST, set())
        late = judge_lines(piebro, protocol.PIEBRO_FIRST, protocol.UNTOUCHED, 28)
        seen = judge_lines(
            piebro, protocol.PIEBRO_FIRST, protocol.NETWORK_TEST_PIEBRO, protocol.MIN_CLUSTERS
        )
        report["line_v2"]["piebro_untouched_weeks"] = {key: late.get(key) for key in sorted(passed)}
        report["line_v2"]["piebro_test_window_seen_with_version_1"] = {
            key: seen.get(key) for key in sorted(passed)
        }
        report["line_v2"]["confirmed"] = sorted(
            key
            for key in passed
            if late.get(key, {}).get("days")
            and late[key]["mae_difference"]["value"] < 0
            and late[key]["wis_difference"]["value"] < 0
        )
    artefact.write_json(folder / "report.json", report)
    return {
        "report": str(folder / "report.json"),
        "transfer": {
            "gates": report["transfer"]["gates"],
            "shown_cells": len(report["transfer"]["shown_cells"]),
        },
        "third_train": {
            "stations": report["third_train"]["stations"],
            "shown": report["third_train"]["shown"],
            "family": report["third_train"]["beats_pooled_chance"]["result"],
        },
        "line_v2": {
            "passed_on_archive": sorted(passed),
            "confirmed": report["line_v2"].get("confirmed"),
        },
    }

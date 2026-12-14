"""Calibration inside each feed-delay range, the bound's coverage and the paired differences of
E1 version 2 against the bucket-only table, from integer sums over the scorer's pairs.

The rows are the scorer's chance pairs of each test week of a protocol part (Berlin service days of
the week, from its files and the file before it, not in a crawl gap, open at ``as_of``, the feed
has a delay value, observed or cancelled after ``as_of``), answered by the week's two tables. Under
the late rule every pair counts (a cancelled stop is late); under DB's rule only observed stops.
Chances and Brier terms enter as fixed point (``FIXED``, as the scorer's), pinball losses as
integers times 100, so the sums are integers and the pooled Brier scores equal the scorer's.
Intervals: the scorer's Newey-West interval across days (delete-one-day values, fixed-b), and, for
the headline differences, the test weeks as clusters (a t quantile on weeks minus one degrees of
freedom).
"""

import math
from collections.abc import Callable, Sequence
from datetime import date
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_predict.e1 import (
    curve_reader,
    curves,
    diagnose,
    keys,
    protocol,
    reader,
    table,
    walkforward,
)
from gerlines_predict.e1.sample import Fold, Sample
from gerlines_predict.scorer import intervals, questions
from gerlines_predict.scorer.scores import FIXED

LEVEL = 0.95
SHARDS = 4
MODELS = ("e1", "ref")
RULES = ("late", "void")
GROUP_KEYS = ("fold", "day", "group", "bucket", "range", "after")


def answered(frame: pl.DataFrame, readers: dict[tuple[str, str], object]) -> pl.DataFrame:
    """The pairs with every model's answers under both rules."""
    columns = []
    for (model, rule), read in readers.items():
        answer = curve_reader.answers if model == "e1" else reader.answers
        got = answer(read, frame)
        suffix = f"{model}_{rule}"
        columns += [
            got["p6"].alias(f"p6_{suffix}"),
            got["p16"].alias(f"p16_{suffix}"),
        ]
        if rule == "late":
            columns.append(got["bound"].alias(f"bound_{model}"))
    return frame.hstack(columns)


def sums_of(rows: pl.DataFrame) -> pl.DataFrame:
    observed = pl.col("truth").is_not_null()
    terms = []
    for model in MODELS:
        for rule in RULES:
            for t in (6, 16):
                p = pl.col(f"p{t}_{model}_{rule}")
                y = pl.col(f"y{t}") if rule == "late" else pl.col(f"y{t}").filter(observed)
                q = p if rule == "late" else p.filter(observed)
                terms += [
                    (q * FIXED).round().cast(pl.Int64).sum().alias(f"f{t}_{model}_{rule}"),
                    ((q - y) ** 2 * FIXED)
                    .round()
                    .cast(pl.Int64)
                    .sum()
                    .alias(f"b{t}_{model}_{rule}"),
                ]
        bound = pl.col(f"bound_{model}")
        d = (pl.col("truth") - bound).filter(observed)
        terms += [
            (pl.col("truth") <= bound).filter(observed).sum().cast(pl.Int64).alias(f"cov_{model}"),
            pl.when(d >= 0)
            .then(80 * d)
            .otherwise(-20 * d)
            .sum()
            .cast(pl.Int64)
            .alias(f"pin_{model}"),
        ]
    return rows.group_by(*GROUP_KEYS).agg(
        pl.len().cast(pl.Int64).alias("n"),
        observed.sum().cast(pl.Int64).alias("n_obs"),
        pl.col("y6").sum().cast(pl.Int64).alias("y6"),
        pl.col("y16").sum().cast(pl.Int64).alias("y16"),
        pl.col("y6").filter(observed).sum().cast(pl.Int64).alias("y6_obs"),
        pl.col("y16").filter(observed).sum().cast(pl.Int64).alias("y16_obs"),
        *terms,
    )


def fold_sums(sample: Sample, fold: Fold, folder: Path) -> pl.DataFrame:
    stored = curves.read(folder / walkforward.E1_FOLDER)
    reference, _ = table.read(folder / walkforward.REFERENCE_FOLDER)
    readers = {}
    for rule in RULES:
        readers[("e1", rule)] = curve_reader.CurveReader(stored, rule)
        readers[("ref", rule)] = reader.Reader(reference, rule, bucket_only=True)
    parts = []
    for path in protocol.files_with_previous(sample, fold.test_days):
        for shard in range(SHARDS):
            frame = pairs(path, fold.test_days, shard)
            if not frame.height:
                continue
            rows = answered(frame, readers).with_columns(
                diagnose.range_expr(pl.col("f")).alias("range"),
                pl.lit(fold.name).alias("fold"),
            )
            parts.append(sums_of(rows))
    return pl.concat(parts)


def pairs(path: Path, days: Sequence[date], shard: int) -> pl.DataFrame:
    day = pl.coalesce(pl.col("service_date_berlin"), pl.col("service_date"))
    cancelled = pl.col("cancelled").fill_null(value=False)
    f = keys.feed_minutes_expr()
    return (
        pl.scan_parquet(path)
        .select(diagnose.COLUMNS)
        .filter(pl.col("trip_id").hash(seed=0) % SHARDS == shard)
        .filter(day.is_in(sorted(days)))
        .filter(~pl.col("crawl_gap").fill_null(value=False))
        .filter(questions.is_open())
        .filter(pl.col("feed_delay_s").is_not_null())
        .filter(cancelled | pl.col("final_delay_s").is_not_null())
        .select(
            day.alias("day"),
            pl.col("category"),
            pl.col("scheduled_arrival"),
            pl.col("as_of"),
            pl.col("feed_delay_s"),
            keys.group_expr().alias("group"),
            keys.bucket_expr().alias("bucket"),
            f.alias("f"),
            (pl.col("final_known_at") > pl.col("as_of")).alias("after"),
            pl.when(cancelled)
            .then(pl.lit(None, dtype=pl.Int64))
            .otherwise(questions.whole(pl.col("final_delay_s"), 60))
            .alias("truth"),
            (cancelled | (pl.col("final_delay_s") >= 360)).cast(pl.Float64).alias("y6"),
            (cancelled | (pl.col("final_delay_s") >= 960)).cast(pl.Float64).alias("y16"),
        )
        .collect()
    )


def ratio_interval(
    top: np.ndarray, bottom: np.ndarray, scale: float = 1.0
) -> tuple[float | None, float | None, float | None]:
    """A pooled ratio of day sums (date order) and its Newey-West interval across days."""
    total_top, total_bottom = float(top.sum()), float(bottom.sum())
    if total_bottom <= 0:
        return (None, None, None)
    estimate = total_top / total_bottom
    rest = total_bottom - bottom
    if np.any(rest <= 0):
        return (estimate * scale, None, None)
    low, high = intervals.newey_west(estimate, (total_top - top) / rest, LEVEL)
    if low is None:
        return (estimate * scale, None, None)
    return (estimate * scale, low * scale, high * scale)


def weeks_interval(
    top: np.ndarray, bottom: np.ndarray, weeks: np.ndarray, scale: float = 1.0
) -> tuple[float | None, float | None, float | None]:
    """The mean of the weekly ratios and a t interval on weeks minus one degrees of freedom."""
    values = []
    for week in np.unique(weeks):
        mine = weeks == week
        if bottom[mine].sum() > 0:
            values.append(float(top[mine].sum()) / float(bottom[mine].sum()))
    if len(values) < 2:
        return (None, None, None)
    mean = float(np.mean(values))
    half = intervals.t_quantile(0.975, len(values) - 1) * float(np.std(values, ddof=1))
    half /= math.sqrt(len(values))
    return (mean * scale, (mean - half) * scale, (mean + half) * scale)


def by_day(frame: pl.DataFrame, columns: Sequence[str]) -> pl.DataFrame:
    return frame.group_by("day", "fold").agg([pl.col(c).sum() for c in columns]).sort("day")


def cell(frame: pl.DataFrame) -> dict:
    """Every figure of one cell (a filtered frame of sums)."""
    sums = [c for c in frame.columns if c not in GROUP_KEYS]
    daily = by_day(frame, sums)
    get = {name: daily[name].to_numpy().astype(np.float64) for name in sums}
    weeks = daily["fold"].to_numpy()
    out: dict = {"pairs": int(get["n"].sum()), "observed": int(get["n_obs"].sum())}
    out["days"] = daily.height
    for rule in RULES:
        n = get["n"] if rule == "late" else get["n_obs"]
        for t in (6, 16):
            y = get[f"y{t}"] if rule == "late" else get[f"y{t}_obs"]
            entry = {"observed_share": ratio_interval(y, n)}
            for model in MODELS:
                f = get[f"f{t}_{model}_{rule}"] / FIXED
                entry[f"mean_{model}"] = ratio_interval(f, n)
                entry[f"gap_{model}"] = ratio_interval(y - f, n)
                entry[f"brier_{model}"] = ratio_interval(get[f"b{t}_{model}_{rule}"] / FIXED, n)
            difference = (get[f"b{t}_e1_{rule}"] - get[f"b{t}_ref_{rule}"]) / FIXED
            entry["brier_difference"] = ratio_interval(difference, n)
            entry["brier_difference_weeks"] = weeks_interval(difference, n, weeks)
            out[f"p{t}_{rule}"] = entry
    for model in MODELS:
        out[f"cover_{model}"] = ratio_interval(get[f"cov_{model}"], get["n_obs"])
        out[f"pinball_{model}"] = ratio_interval(get[f"pin_{model}"] / 100, get["n_obs"])
    pinball = (get["pin_e1"] - get["pin_ref"]) / 100
    out["pinball_difference"] = ratio_interval(pinball, get["n_obs"])
    out["pinball_difference_weeks"] = weeks_interval(pinball, get["n_obs"], weeks)
    return out


def report(frame: pl.DataFrame) -> dict:
    out: dict = {"all": cell(frame), "after_as_of": cell(frame.filter(pl.col("after")))}
    named = {
        "group": lambda v: "none" if v is None else keys.GROUPS[v],
        "bucket": lambda v: keys.BUCKETS[v],
    }
    out["range"] = {
        label: cell(frame.filter(pl.col("range") == label))
        for label in diagnose.RANGE_ORDER
        if frame.filter(pl.col("range") == label).height
    }
    for name in ("group", "bucket"):
        out[name] = {}
        out[f"{name}+range"] = {}
        for value in sorted(frame[name].unique().to_list(), key=lambda v: (v is None, v)):
            mine = pl.col(name).is_null() if value is None else pl.col(name) == value
            part = frame.filter(mine)
            out[name][named[name](value)] = cell(part)
            for label in diagnose.RANGE_ORDER:
                inner = part.filter(pl.col("range") == label)
                if inner.height:
                    out[f"{name}+range"][f"{named[name](value)} {label}"] = cell(inner)
    return out


def run(
    sample: Sample,
    context: walkforward.Context,
    out: Path,
    log: Callable[[str], None] = lambda _line: None,
) -> dict:
    """Sums every test week of the context's part, answered by the tables under its ``root``, and
    writes the sums and the report."""
    part = "window" if context.held_out_month is not None else "month"
    frames = []
    for fold in context.folds:
        frames.append(fold_sums(sample, fold, walkforward.table_folder(context.root, fold)))
        log(f"{fold.name}: summed")
    frame = pl.concat(frames).sort(*GROUP_KEYS, nulls_last=True)
    out.mkdir(parents=True, exist_ok=True)
    frame.write_parquet(out / f"bydelay-{part}.parquet", statistics=False)
    document = {
        "part": part,
        "folds": [fold.name for fold in context.folds],
        "report": report(frame),
    }
    (out / f"bydelay-{part}.json").write_text(table.canonical(document), encoding="utf-8")
    return {
        name: table.sha256_of(out / name)
        for name in (f"bydelay-{part}.parquet", f"bydelay-{part}.json")
    }

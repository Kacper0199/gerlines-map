"""What the backtest's scores do not show, from integer sums over the same test pairs: the bound's
coverage and the calibration gap by the feed's delay inside the bands, the bias of the reader's
running maximum, the coverage of every key, and the daily coverage behind the pooled interval.

The rows are the scorer's chance pairs of each fold (Berlin service days of the test week, read
from the test week's files only, not in a crawl gap, open at ``as_of``, the feed has a delay
value, observed or cancelled after ``as_of``; a cancelled stop counts as late), answered by the
fold's own table. "Raw" is the reader without rule 5 (the own band's value, clamped by the same
rails); "held" is the reader as served. Chances enter the sums as fixed point (``FIXED`` units
of one, as the scorer's), so every sum is an integer and a rerun writes the same bytes. The pooled
coverage here must equal the scorer's.
"""

import math
from collections.abc import Callable, Sequence
from datetime import date
from pathlib import Path

import polars as pl

from gerlines_predict.e1 import keys, reader, table
from gerlines_predict.e1.sample import Fold, Sample
from gerlines_predict.scorer import manifest, questions
from gerlines_predict.scorer.scores import FIXED

COLUMNS = (
    "service_date",
    "service_date_berlin",
    "trip_id",
    "category",
    "as_of",
    "scheduled_arrival",
    "feed_delay_s",
    "final_delay_s",
    "final_arrival",
    "cancelled",
    "cancelled_known_at",
    "final_known_at",
    "crawl_gap",
)
RANGES = (
    ("-6_or_less", -6),
    ("-5_-1", -1),
    ("0", 0),
    ("1_3", 3),
    ("4_5", 5),
    ("6_10", 10),
    ("11_15", 15),
    ("16_20", 20),
    ("21_30", 30),
)
LAST_RANGE = "over_30"
RANGE_ORDER = (*(label for label, _ in RANGES), LAST_RANGE)
T_975_TWO_DEGREES = 4.302652729749464
WEEKEND = (5, 6)
CHANGED_MIN_PAIRS = 1000
KEYS = ("fold", "day", "group", "bucket", "band", "range", "after")


def range_expr(f: pl.Expr) -> pl.Expr:
    expr = pl.lit(LAST_RANGE)
    for label, upper in reversed(RANGES):
        expr = pl.when(f <= upper).then(pl.lit(label)).otherwise(expr)
    return expr


def lookups(read: reader.Reader) -> tuple[pl.DataFrame, pl.DataFrame]:
    """Held and raw chances per group, bucket and feed minute (clamped as the reader's lookups),
    and per group, bucket and band the raw offset and the held floor."""
    groups = [*range(len(keys.GROUPS)), None]
    chances = []
    for group in groups:
        for bucket in range(len(keys.BUCKETS)):
            for f in range(reader.FEED_LOW, reader.FEED_HIGH + 1):
                row = read.row(group, bucket, keys.band_of(f))
                entry = {"group": group, "bucket": bucket, "_feed": f}
                for t in reader.THRESHOLDS:
                    raw = read.raw_chance(row, t, f)
                    entry[f"p{t}"] = read.chance(group, bucket, f, t)
                    entry[f"p{t}_raw"] = None if raw is None else reader.clamp(raw)
                chances.append(entry)
    _, bounds = read.lookups()
    schema = {"group": pl.Int32, "bucket": pl.Int32, "_feed": pl.Int64}
    return (
        pl.DataFrame(chances, schema_overrides=schema),
        bounds.rename({"_group": "group", "_bucket": "bucket", "_band": "band"}).select(
            "group", "bucket", "band", "offset", "floor"
        ),
    )


def test_pairs(path: Path, days: Sequence[date]) -> pl.LazyFrame:
    day = pl.coalesce(pl.col("service_date_berlin"), pl.col("service_date"))
    cancelled = pl.col("cancelled").fill_null(value=False)
    f = keys.feed_minutes_expr()
    return (
        pl.scan_parquet(path)
        .select(COLUMNS)
        .filter(day.is_in(sorted(days)))
        .filter(~pl.col("crawl_gap").fill_null(value=False))
        .filter(questions.is_open())
        .filter(pl.col("feed_delay_s").is_not_null())
        .filter(cancelled | pl.col("final_delay_s").is_not_null())
        .select(
            day.alias("day"),
            keys.group_expr().alias("group"),
            keys.bucket_expr().alias("bucket"),
            keys.band_expr(f).alias("band"),
            f.alias("f"),
            f.clip(reader.FEED_LOW, reader.FEED_HIGH).alias("_feed"),
            (pl.col("final_known_at") > pl.col("as_of")).alias("after"),
            cancelled.alias("cancelled"),
            pl.when(cancelled)
            .then(pl.lit(None, dtype=pl.Int64))
            .otherwise(questions.whole(pl.col("final_delay_s"), 60))
            .alias("truth"),
            (cancelled | (pl.col("final_delay_s") >= 360)).cast(pl.Float64).alias("y6"),
            (cancelled | (pl.col("final_delay_s") >= 960)).cast(pl.Float64).alias("y16"),
        )
    )


def fold_sums(sample: Sample, fold: Fold, folder: Path) -> pl.DataFrame:
    """The sums of one fold's test pairs, answered by its table in ``folder``."""
    fitted, _ = table.read(folder)
    chances, bounds = lookups(reader.Reader(fitted))
    held = pl.max_horizontal(pl.col("f") + pl.col("offset"), pl.col("floor"))
    raw = pl.col("f") + pl.col("offset")
    observed = pl.col("truth").is_not_null()
    changed = pl.col("p6") != pl.col("p6_raw")
    parts = []
    for path in sample.files(fold.test_days):
        rows = (
            test_pairs(path, fold.test_days)
            .join(chances.lazy(), on=["group", "bucket", "_feed"], how="left", nulls_equal=True)
            .join(bounds.lazy(), on=["group", "bucket", "band"], how="left", nulls_equal=True)
            .with_columns(range_expr(pl.col("f")).alias("range"))
        )
        fixed = rows.with_columns(
            *[
                (pl.col(name) * FIXED).round().cast(pl.Int64).alias(f"_{name}")
                for name in ("p6", "p6_raw", "p16", "p16_raw")
            ],
            ((pl.col("p6") - pl.col("y6")) ** 2 * FIXED).round().cast(pl.Int64).alias("_bs6"),
            ((pl.col("p6_raw") - pl.col("y6")) ** 2 * FIXED).round().cast(pl.Int64).alias("_bs6r"),
            pl.col("y6").cast(pl.Int64).alias("_y6"),
            pl.col("y16").cast(pl.Int64).alias("_y16"),
        )
        parts.append(
            fixed.group_by("day", "group", "bucket", "band", "range", "after")
            .agg(
                pl.len().cast(pl.Int64).alias("n"),
                pl.col("_y6").sum().alias("y6"),
                pl.col("_y16").sum().alias("y16"),
                pl.col("_p6").sum().alias("p6"),
                pl.col("_p6_raw").sum().alias("p6_raw"),
                pl.col("_p16").sum().alias("p16"),
                pl.col("_p16_raw").sum().alias("p16_raw"),
                pl.col("_bs6").sum().alias("bs6"),
                pl.col("_bs6r").sum().alias("bs6_raw"),
                observed.sum().cast(pl.Int64).alias("n_obs"),
                (observed & (pl.col("truth") <= held)).sum().cast(pl.Int64).alias("cov"),
                (observed & (pl.col("truth") <= raw)).sum().cast(pl.Int64).alias("cov_raw"),
                changed.sum().cast(pl.Int64).alias("changed6"),
                pl.col("_p6").filter(changed).sum().alias("p6_changed"),
                pl.col("_p6_raw").filter(changed).sum().alias("p6_raw_changed"),
                pl.col("_y6").filter(changed).sum().alias("y6_changed"),
                pl.col("_bs6").filter(changed).sum().alias("bs6_changed"),
                pl.col("_bs6r").filter(changed).sum().alias("bs6_raw_changed"),
            )
            .with_columns(pl.lit(fold.name).alias("fold"))
            .collect(engine="streaming")
        )
    return pl.concat(parts)


def share(top: float, bottom: float) -> float | None:
    return top / bottom if bottom else None


def by(frame: pl.DataFrame, columns: Sequence[str]) -> list[dict]:
    totals = frame.group_by(columns).agg(pl.exclude(*KEYS).sum()).sort(columns)
    out = []
    for row in totals.iter_rows(named=True):
        entry = {name: row[name] for name in columns}
        entry |= {
            "pairs": row["n"],
            "observed_pairs": row["n_obs"],
            "coverage": share(row["cov"], row["n_obs"]),
            "coverage_raw": share(row["cov_raw"], row["n_obs"]),
            "p6_forecast": share(row["p6"], FIXED * row["n"]),
            "p6_observed": share(row["y6"], row["n"]),
            "p16_forecast": share(row["p16"], FIXED * row["n"]),
            "p16_observed": share(row["y16"], row["n"]),
        }
        for t in (6, 16):
            forecast, seen = entry[f"p{t}_forecast"], entry[f"p{t}_observed"]
            entry[f"p{t}_gap"] = None if forecast is None else seen - forecast
        out.append(entry)
    return out


def order_ranges(rows: list[dict]) -> list[dict]:
    return sorted(rows, key=lambda r: RANGE_ORDER.index(r["range"]))


def floor_bias(frame: pl.DataFrame) -> dict:
    total = frame.select(pl.exclude(*KEYS).sum()).row(0, named=True)
    changed = total["changed6"]
    cells = (
        frame.group_by("group", "bucket", "range")
        .agg(pl.exclude(*KEYS).sum())
        .filter(pl.col("changed6") >= CHANGED_MIN_PAIRS)
        .with_columns(
            (pl.col("p6_changed") / (FIXED * pl.col("changed6"))).alias("held"),
            (pl.col("y6_changed") / pl.col("changed6")).alias("observed"),
            (pl.col("p6_raw_changed") / (FIXED * pl.col("changed6"))).alias("raw"),
        )
        .with_columns((pl.col("held") - pl.col("observed")).alias("excess"))
        .sort("excess", descending=True)
    )
    worst = cells.row(0, named=True) if cells.height else None
    return {
        "pairs": total["n"],
        "changed_pairs": changed,
        "changed_share": share(changed, total["n"]),
        "mean_raise": share(total["p6_changed"] - total["p6_raw_changed"], FIXED * changed),
        "held_on_changed": share(total["p6_changed"], FIXED * changed),
        "observed_on_changed": share(total["y6_changed"], changed),
        "raw_on_changed": share(total["p6_raw_changed"], FIXED * changed),
        "brier_held_on_changed": share(total["bs6_changed"], FIXED * changed),
        "brier_raw_on_changed": share(total["bs6_raw_changed"], FIXED * changed),
        "brier_held": share(total["bs6"], FIXED * total["n"]),
        "brier_raw": share(
            total["bs6"] - total["bs6_changed"] + total["bs6_raw_changed"], FIXED * total["n"]
        ),
        "worst_cell": None
        if worst is None
        else {
            "group": None if worst["group"] is None else keys.GROUPS[worst["group"]],
            "bucket": keys.BUCKETS[worst["bucket"]],
            "range": worst["range"],
            "changed_pairs": worst["changed6"],
            "held": worst["held"],
            "observed": worst["observed"],
            "raw": worst["raw"],
        },
        "min_changed_pairs_for_a_cell": CHANGED_MIN_PAIRS,
    }


def keys_coverage(frame: pl.DataFrame) -> dict:
    rows = by(frame.filter(pl.col("group").is_not_null()), ["group", "bucket", "band"])
    values = [r for r in rows if r["coverage"] is not None]
    lowest = min(values, key=lambda r: r["coverage"])
    highest = max(values, key=lambda r: r["coverage"])

    def named(row: dict) -> dict:
        return {
            "group": keys.GROUPS[row["group"]],
            "bucket": keys.BUCKETS[row["bucket"]],
            "band": keys.BANDS[row["band"]],
            "coverage": row["coverage"],
            "observed_pairs": row["observed_pairs"],
        }

    return {
        "keys": len(values),
        "lowest": named(lowest),
        "highest": named(highest),
        "under_80": sum(r["coverage"] < 0.8 for r in values),
        "rows": [named(r) for r in values],
    }


def daily(frame: pl.DataFrame) -> dict:
    """Daily coverage, its lag-1 autocorrelation, weekday and weekend, and the interval with the
    three test weeks as clusters (a t quantile on two degrees of freedom)."""
    out = {}
    for name, part in (("all", frame), ("after_as_of", frame.filter(pl.col("after")))):
        days = (
            part.group_by("fold", "day")
            .agg(pl.col("cov").sum(), pl.col("n_obs").sum())
            .sort("day")
            .with_columns((pl.col("cov") / pl.col("n_obs")).alias("coverage"))
        )
        series = days["coverage"].to_list()
        mean = sum(series) / len(series)
        centred = [v - mean for v in series]
        lag1 = sum(a * b for a, b in zip(centred[1:], centred[:-1], strict=True)) / sum(
            v * v for v in centred
        )
        weekend = days.filter(pl.col("day").dt.weekday().is_in([d + 1 for d in WEEKEND]))
        weekday = days.filter(~pl.col("day").dt.weekday().is_in([d + 1 for d in WEEKEND]))
        weeks = days.group_by("fold").agg(pl.col("cov").sum(), pl.col("n_obs").sum()).sort("fold")
        means = (weeks["cov"] / weeks["n_obs"]).to_list()
        centre = sum(means) / len(means)
        spread = math.sqrt(sum((m - centre) ** 2 for m in means) / (len(means) - 1))
        half = T_975_TWO_DEGREES * spread / math.sqrt(len(means))
        out[name] = {
            "days": [
                {"day": row["day"].isoformat(), "coverage": row["coverage"]}
                for row in days.iter_rows(named=True)
            ],
            "lag1_autocorrelation": lag1,
            "weekday": share(weekday["cov"].sum(), weekday["n_obs"].sum()),
            "weekend": share(weekend["cov"].sum(), weekend["n_obs"].sum()),
            "weekday_range": [min(weekday["coverage"]), max(weekday["coverage"])],
            "weekend_range": [min(weekend["coverage"]), max(weekend["coverage"])],
            "week_means": means,
            "pooled": share(days["cov"].sum(), days["n_obs"].sum()),
            "three_week_interval": [centre - half, centre + half],
            "three_week_half_width": half,
        }
    return out


def diagnose(
    sample: Sample,
    tables: Callable[[Fold], Path],
    log: Callable[[str], None] = lambda _line: None,
) -> tuple[dict, pl.DataFrame]:
    """The report and the sums it is made of."""
    parts = []
    made_from = {}
    for fold in sample.folds():
        folder = tables(fold)
        parts.append(fold_sums(sample, fold, folder))
        made_from[folder.name] = table.read(folder)[1]["body"]["sha256"]
        log(f"{fold.name}: diagnosed")
    frame = pl.concat(parts).sort(*KEYS, nulls_last=True)
    after = frame.filter(pl.col("after"))
    code = manifest.code_version()
    report = {
        "tables": made_from,
        "code": {
            key: code[key] for key in ("package", "version", "commit", "package_files_changed")
        },
        "rows": (
            "the scorer's chance pairs of each fold's test week, answered by the fold's table; "
            "coverage on observed stops, chances on observed and cancelled stops (late)"
        ),
        "by_range": {
            "all": order_ranges(by(frame, ["range"])),
            "after_as_of": order_ranges(by(after, ["range"])),
        },
        "by_bucket_and_range": sorted(
            by(frame, ["bucket", "range"]),
            key=lambda r: (r["bucket"], RANGE_ORDER.index(r["range"])),
        ),
        "floor_bias": floor_bias(frame),
        "keys_coverage": keys_coverage(frame),
        "daily": daily(frame),
    }
    for row in report["by_bucket_and_range"]:
        row["bucket"] = keys.BUCKETS[row["bucket"]]
    return report, frame

"""Fit E1 from example files, one file and one shard of trips at a time.

Which rows enter (the scorer's question rules, so the table describes the pairs it is scored on):
the row's Berlin service day is a fit day; it is not flagged ``crawl_gap``; the question was open
at ``as_of`` (:func:`questions.is_open`); the feed had a delay value (a stop the feed already
shows cancelled has none, and E1 does not answer it); and the stop was observed (an error) or
cancelled after ``as_of`` (counted beside the errors, so the chances follow the cancelled-stop
rule). Unobserved stops are void, as in the scorer. Every used feed value must have been known by
``as_of``; one known later stops the fit.

The table is built when its last day resolves, at 04:00 Europe/Berlin on the next day
(docs/forecasting.md section 3), and that is its known time: an outcome received later
(``final_known_at`` after the build, a train still running or a final IRIS changed days later) was
not known when the table was built and is left out and counted (``after_build``).

The only features are known at ``as_of`` by construction: the category, the planned arrival minus
``as_of``, and the feed's last value received by ``as_of``. The current delay is not used, so the
sample's minute rule for ``current_known_at`` does not touch E1.
"""

import sys
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from datetime import time as clock_time
from pathlib import Path
from zoneinfo import ZoneInfo

import polars as pl

from gerlines_predict.e1 import keys, table
from gerlines_predict.scorer import knowntime, manifest, questions

COLUMNS = (
    "service_date",
    "service_date_berlin",
    "trip_id",
    "category",
    "as_of",
    "scheduled_arrival",
    "feed_delay_s",
    "feed_known_at",
    "final_delay_s",
    "final_arrival",
    "cancelled",
    "cancelled_known_at",
    "final_known_at",
    "crawl_gap",
)
SHARDS = 4
BERLIN = ZoneInfo("Europe/Berlin")
RESOLVES = clock_time(4, 0)
LEVEL_KEYS = {
    "bucket": ("bucket",),
    "group_bucket": ("group", "bucket"),
    "group_bucket_band": ("group", "bucket", "band"),
}
COUNTS = (
    "read",
    "other_day",
    "crawl_gap",
    "not_open",
    "feed_missing",
    "unobserved",
    "after_build",
    "observed",
    "cancelled",
)


@dataclass
class Sums:
    histogram: list[pl.DataFrame] = field(default_factory=list)
    runs: dict[str, list[pl.DataFrame]] = field(
        default_factory=lambda: {level: [] for level in LEVEL_KEYS}
    )
    counts: dict[str, int] = field(default_factory=lambda: dict.fromkeys(COUNTS, 0))
    groups: list[pl.DataFrame] = field(default_factory=list)
    latest_outcome: datetime | None = None


def built_at(last_day: date) -> datetime:
    """When a table whose last day is ``last_day`` is built: the day resolves at 04:00
    Europe/Berlin on the next day."""
    return datetime.combine(last_day + timedelta(days=1), RESOLVES, BERLIN).astimezone(UTC)


def berlin_day() -> pl.Expr:
    return pl.coalesce(pl.col("service_date_berlin"), pl.col("service_date"))


def keyed(frame: pl.LazyFrame) -> pl.LazyFrame:
    f = keys.feed_minutes_expr()
    error = (questions.whole(pl.col("final_delay_s"), 60) - f).clip(
        keys.GRID_LOW - 1, keys.GRID_HIGH + 1
    )
    return frame.with_columns(
        keys.group_expr().alias("group"),
        keys.bucket_expr().alias("bucket"),
        keys.band_expr(f).alias("band"),
        pl.col("cancelled").fill_null(value=False).alias("cancelled"),
        pl.when(pl.col("cancelled").fill_null(value=False))
        .then(pl.lit(None, dtype=pl.Int32))
        .otherwise(error.cast(pl.Int32))
        .alias("error"),
    )


def used_rows(frame: pl.DataFrame, build: datetime) -> tuple[pl.DataFrame, dict[str, int]]:
    """The rows of one shard (already on the fit's days) a table is fitted on, and the counts of
    those left out; outcomes received after ``build`` are left out."""
    total = frame.height
    gap = frame.filter(pl.col("crawl_gap").fill_null(value=False)).height
    frame = frame.filter(~pl.col("crawl_gap").fill_null(value=False))
    opened = frame.filter(questions.is_open())
    with_feed = opened.filter(pl.col("feed_delay_s").is_not_null())
    late = with_feed.filter(
        pl.col("feed_known_at").is_null() | (pl.col("feed_known_at") > pl.col("as_of"))
    )
    if late.height:
        shown = late.select("trip_id", "as_of", "feed_known_at").head(knowntime.SHOWN).to_dicts()
        msg = f"known-time rule broken: feed_known_at after as_of or missing in {late.height} rows"
        raise knowntime.KnownTimeError(msg, shown)
    cancelled = pl.col("cancelled").fill_null(value=False)
    resolved = with_feed.filter(cancelled | pl.col("final_delay_s").is_not_null())
    if resolved.height and resolved["final_known_at"].null_count():
        msg = "an outcome without final_known_at: whether it was known at the build is unknown"
        raise knowntime.KnownTimeError(msg, [])
    used = resolved.filter(pl.col("final_known_at") <= build)
    counts = {
        "read": total,
        "crawl_gap": gap,
        "not_open": frame.height - opened.height,
        "feed_missing": opened.height - with_feed.height,
        "unobserved": with_feed.height - resolved.height,
        "after_build": resolved.height - used.height,
    }
    return used, counts


def shard_sums(frame: pl.DataFrame, sums: Sums, build: datetime) -> None:
    """Adds one shard of rows (already on the fit's days) to the sums; outcomes received after
    ``build`` are left out."""
    used, counts = used_rows(frame, build)
    rows = keyed(used.lazy()).collect()
    for name, value in counts.items():
        sums.counts[name] += value
    sums.counts["cancelled"] += int(rows["cancelled"].sum())
    sums.counts["observed"] += rows.height - int(rows["cancelled"].sum())
    sums.histogram.append(
        rows.group_by("group", "bucket", "band", "error", "cancelled").agg(
            pl.len().cast(pl.Int64).alias("count")
        )
    )
    for level, columns in LEVEL_KEYS.items():
        part = rows if level == "bucket" else rows.filter(pl.col("group").is_not_null())
        sums.runs[level].append(
            part.group_by("service_date", *columns).agg(
                pl.col("trip_id").n_unique().cast(pl.Int64).alias("runs")
            )
        )
    sums.groups.append(
        rows.group_by(pl.col("category").cast(pl.String)).agg(pl.len().cast(pl.Int64).alias("n"))
    )
    latest = rows["final_known_at"].max() if rows.height else None
    if latest is not None and (sums.latest_outcome is None or latest > sums.latest_outcome):
        sums.latest_outcome = latest


def accumulate(
    files: Sequence[Path],
    days: Sequence[date],
    shards: int = SHARDS,
    log: Callable[[str], None] = lambda _line: None,
) -> Sums:
    """Streams the files, keeping the rows whose Berlin service day is one of ``days`` and whose
    outcome was received by the build after the last of them."""
    sums = Sums()
    wanted = sorted(set(days))
    build = built_at(max(wanted))
    for path in files:
        scan = pl.scan_parquet(path).select(COLUMNS)
        on_days = scan.filter(berlin_day().is_in(wanted))
        other = scan.select(pl.len()).collect().item() - on_days.select(pl.len()).collect().item()
        sums.counts["other_day"] += other
        for shard in range(shards):
            part = on_days
            if shards > 1:
                part = on_days.filter(pl.col("trip_id").hash(seed=0) % shards == shard)
            shard_sums(part.collect(), sums, build)
        log(f"{path.name}: read")
    return sums


def merged(sums: Sums) -> tuple[pl.DataFrame, dict[str, pl.DataFrame]]:
    histogram = (
        pl.concat(sums.histogram)
        .group_by("group", "bucket", "band", "error", "cancelled")
        .agg(pl.col("count").sum())
        .sort("group", "bucket", "band", "error", "cancelled", nulls_last=True)
    )
    runs = {}
    for level, columns in LEVEL_KEYS.items():
        runs[level] = (
            pl.concat(sums.runs[level]).group_by(*columns).agg(pl.col("runs").sum()).sort(*columns)
        )
    return histogram, runs


def category_shares(sums: Sums) -> dict:
    frame = pl.concat(sums.groups).group_by("category").agg(pl.col("n").sum()).sort("category")
    total = int(frame["n"].sum())
    by_group: dict[str, int] = {}
    for row in frame.iter_rows(named=True):
        group = keys.group_of(row["category"])
        name = "none" if group is None else keys.GROUPS[group]
        by_group[name] = by_group.get(name, 0) + row["n"]
    return {
        "categories": {row["category"]: row["n"] for row in frame.iter_rows(named=True)},
        "groups": by_group,
        "group_shares": {name: n / total for name, n in sorted(by_group.items())} if total else {},
        "total": total,
    }


RULES = {
    "error": (
        "final delay minus the feed's forecast delay in force at as_of, each in whole minutes "
        "truncated toward zero"
    ),
    "rows": (
        "Berlin service day in the fit days; not flagged crawl_gap; question open at as_of; the "
        "feed had a delay value; the stop observed (an error) or cancelled after as_of (counted "
        "in cancelled); unobserved stops left out; outcomes received after the build left out "
        "(after_build)"
    ),
    "cancelled_stop": (
        "late (the scorer's default, F7 option a): the chances count a cancelled stop as late; "
        "the alternative void (DB's rule) reads ge over observed only, both from the same table"
    ),
    "feed_cancelled": "a stop the feed already shows cancelled has no feed delay: no answer",
    "runs": "distinct trips per service day behind a key; a key answers from 20 runs",
    "bound": "the lower empirical 0.8 quantile of the error added to the feed's whole minutes",
    "chances": "late by 6 and 16 minutes: final delay of 360 and 960 seconds or more",
    "monotone": (
        "the chance and the bound are the largest of the own band's value and of each lower "
        "band's value at its upper edge"
    ),
    "rails": "chances clamped to 0.5 and 99.5 %",
    "known_time": (
        "every feed value used known by as_of; the table is built and known at 04:00 "
        "Europe/Berlin on the day after its last day, when that day resolves, and uses only "
        "outcomes received by then"
    ),
}


def fit(
    files: Sequence[Path],
    days: Sequence[date],
    describe: dict,
    shards: int = SHARDS,
    log: Callable[[str], None] = lambda _line: None,
) -> tuple[table.Table, dict]:
    """The table of ``days`` from ``files`` and a fit report (shares, counts)."""
    sums = accumulate(files, days, shards, log)
    if sums.latest_outcome is None:
        msg = "no row of the fit days holds an outcome"
        raise ValueError(msg)
    histogram, runs = merged(sums)
    first, last = min(days), max(days)
    meta = {
        "model_version": f"e1-{first.isoformat()}_{last.isoformat()}",
        "fit": {
            "first_day": first.isoformat(),
            "last_day": last.isoformat(),
            "days": [day.isoformat() for day in sorted(days)],
            "service_day": "service_date_berlin (the scorer's service day)",
            "known_at": built_at(last).isoformat(),
            "latest_outcome_used": sums.latest_outcome.isoformat(),
            "counts": dict(sums.counts),
            "inputs": [manifest.file_entry(path) for path in files],
            "sample": describe,
        },
        "rules": RULES,
        "code": {
            key: value
            for key, value in manifest.code_version().items()
            if key in {"package", "version", "commit", "package_files_changed"}
        },
        "source": describe.get("source"),
    }
    fitted = table.from_counts(histogram, runs, meta)
    return fitted, {"shares": category_shares(sums), "counts": dict(sums.counts)}


def stderr_log(started: float) -> Callable[[str], None]:
    def log(line: str) -> None:
        print(f"[{time.monotonic() - started:7.1f} s] {line}", file=sys.stderr, flush=True)

    return log

"""Crawl gaps: when the Bahn-Vorhersage crawler stored nothing, and the days that makes unusable.

The archive keeps a row only when a stop's record changed, so a quiet stop and a crawler that was
down look alike from one stop. Across the whole network they do not: on a working day something
changes every few seconds. The **network clock** keeps, for every UTC minute in which any member
read so far received a row, the newest update time in that minute. At an instant ``t`` the
network's newest update is the newest one received before ``t``; ``t`` lies in a **gap** when that
update is more than ``GAP_AGE`` old. An example whose ``as_of`` lies in a gap is flagged
(``crawl_gap``): the feed value in force may be stale.

A **coverage hole** is an hour of a service day (UTC) whose rows received or stop events planned
are under ``HOLE_SHARE`` of the window's median for that hour and day type (weekday or weekend),
among hours whose median is at least ``HOLE_MIN_MEDIAN``: the crawler ran thin or stops are
missing. A day is **degraded** when at least ``DAY_GAP_SHARE`` of its examples lie in gaps or it
has a hole. The **scored days** are the whole Monday to Sunday weeks of the window without a
degraded day when they number at least ``MIN_DAYS`` (D-085's minimum of day clusters), else every
day that is not degraded, reported pooled and weekday-balanced.

The thresholds were fixed on 2026-11-12 after the first window (2025-11-03 to 2025-12-07) had
shown its two bad days (2025-11-09 and 2025-11-30) and before any later window was built. The
fallback to every good day was added after the window 2025-10-27 to 2025-12-07 had been built
with the whole-week rule alone and left 14 days, and before anything was scored on it.
"""

from collections.abc import Sequence
from datetime import date, datetime, timedelta

import polars as pl

GAP_AGE = timedelta(minutes=6)
DAY_GAP_SHARE = 0.01
HOLE_SHARE = 0.5
HOLE_MIN_MEDIAN = 1_000
MIN_DAYS = 20
WEEKEND = ("sat", "sun")
UTC_MS = pl.Datetime("ms", "UTC")
RULE = {
    "gap": (
        "an instant whose newest update anywhere in the members read (the network clock, by UTC"
        f" minute) is more than {int(GAP_AGE.total_seconds() // 60)} minutes old"
    ),
    "gap_age_minutes": int(GAP_AGE.total_seconds() // 60),
    "hole": (
        "an hour of the service day (UTC) whose rows received or stop events planned are under"
        f" {HOLE_SHARE:.0%} of the window's median for that hour and day type, among hours whose"
        f" median is at least {HOLE_MIN_MEDIAN:,}"
    ),
    "hole_share": HOLE_SHARE,
    "hole_min_median": HOLE_MIN_MEDIAN,
    "degraded_day": f"at least {DAY_GAP_SHARE:.0%} of the day's examples in gaps, or a hole",
    "day_gap_share": DAY_GAP_SHARE,
    "scored_days": (
        "the whole Monday to Sunday weeks of the window without a degraded day when they number"
        f" at least {MIN_DAYS}, else every day that is not degraded (reported pooled and"
        " weekday-balanced)"
    ),
    "min_days": MIN_DAYS,
    "fixed": (
        "2026-11-12, after the first window had shown 2025-11-09 and 2025-11-30 and before any"
        " later window was built; the fallback to every good day after the window 2025-10-27 to"
        " 2025-12-07 had left 14 whole-week days, before anything was scored on it"
    ),
}


def minutes(update_times: pl.Series) -> pl.DataFrame:
    """Per UTC minute that received rows, the newest update time in it."""
    times = update_times.drop_nulls().cast(UTC_MS)
    frame = pl.DataFrame({"update_timestamp": times})
    return frame.group_by(pl.col("update_timestamp").dt.truncate("1m").alias("minute")).agg(
        pl.col("update_timestamp").max().alias("newest")
    )


def clock(minute_tables: Sequence[pl.DataFrame]) -> pl.DataFrame:
    """The network clock of the members whose minute tables are given: ``after`` (the end of a
    minute) and ``newest`` (the newest update received before it), sorted by ``after``. A day is
    flagged with the clock of the member before it, its own and the one after it, so its flags do
    not depend on how long the window is."""
    merged = pl.concat([pl.DataFrame(schema={"minute": UTC_MS, "newest": UTC_MS}), *minute_tables])
    return (
        merged.group_by("minute")
        .agg(pl.col("newest").max())
        .sort("minute")
        .select(
            (pl.col("minute") + pl.duration(minutes=1)).alias("after"),
            pl.col("newest").cum_max().alias("newest"),
        )
        .set_sorted("after")
    )


def newest_before(table: pl.DataFrame, frame: pl.DataFrame, at: str) -> pl.Series:
    """For each instant in ``frame[at]`` (whole milliseconds), the network's newest update time
    received before it, or null when the clock knows none."""
    instants = frame.select(pl.col(at).cast(UTC_MS), pl.int_range(pl.len()).alias("row"))
    joined = instants.sort(at).join_asof(
        table, left_on=at, right_on="after", strategy="backward", check_sortedness=False
    )
    return joined.sort("row")["newest"]


def in_gap(table: pl.DataFrame, frame: pl.DataFrame, at: str = "as_of") -> pl.Series:
    """True where the instant lies in a gap (or before any update the clock knows)."""
    newest = newest_before(table, frame, at)
    age = frame[at].cast(UTC_MS) - newest
    return (newest.is_null() | (age > GAP_AGE)).alias("crawl_gap")


def runs(table: pl.DataFrame, start: datetime, end: datetime) -> list[dict]:
    """The gaps between ``start`` and ``end`` as runs of whole minutes: first and last minute in
    a gap, their count and the largest age (minutes)."""
    grid = pl.DataFrame(
        {"at": pl.datetime_range(start, end, interval="1m", time_zone="UTC", eager=True)}
    ).with_columns(pl.col("at").cast(UTC_MS))
    newest = newest_before(table, grid, "at")
    flagged = grid.with_columns(
        newest.alias("newest"),
        ((grid["at"] - newest).dt.total_seconds() / 60).alias("age"),
    ).with_columns(
        (pl.col("newest").is_null() | (pl.col("age") > GAP_AGE.total_seconds() / 60)).alias("gap")
    )
    found = (
        flagged.with_columns(
            (pl.col("gap") != pl.col("gap").shift(1)).fill_null(value=True).cum_sum().alias("run")
        )
        .filter(pl.col("gap"))
        .group_by("run", maintain_order=True)
        .agg(
            pl.col("at").min().alias("first"),
            pl.col("at").max().alias("last"),
            pl.len().alias("minutes"),
            pl.col("age").max().alias("max_age"),
        )
    )
    return [
        {
            "first": row["first"].strftime("%Y-%m-%d %H:%M"),
            "last": row["last"].strftime("%Y-%m-%d %H:%M"),
            "minutes": row["minutes"],
            "max_age_minutes": None if row["max_age"] is None else round(row["max_age"], 1),
        }
        for row in found.iter_rows(named=True)
    ]


def holes(entries: Sequence[dict]) -> dict[str, list[str]]:
    """Per service day, its coverage holes by the rule above (from the hourly counts)."""
    rows = [
        {
            "day": entry["service_date"],
            "weekend": entry["weekday"] in WEEKEND,
            "hour": hour,
            "updates": entry["counts"]["updates_by_hour"][hour],
            "planned": entry["counts"]["planned_by_hour"][hour],
        }
        for entry in entries
        for hour in range(24)
    ]
    if not rows:
        return {}
    table = pl.DataFrame(rows)
    medians = table.group_by("weekend", "hour").agg(
        pl.col("updates").median().alias("updates_median"),
        pl.col("planned").median().alias("planned_median"),
    )
    joined = table.join(medians, on=["weekend", "hour"]).sort("day", "hour")
    found: dict[str, list[str]] = {}
    for name in ("updates", "planned"):
        median = pl.col(f"{name}_median")
        low = joined.filter((median >= HOLE_MIN_MEDIAN) & (pl.col(name) < HOLE_SHARE * median))
        for day, hour, value, typical in low.select(
            "day", "hour", name, f"{name}_median"
        ).iter_rows():
            found.setdefault(day, []).append(
                f"{hour:02d} UTC {name} {value:,} (median {typical:,.0f})"
            )
    return dict(sorted(found.items()))


def degraded(entries: Sequence[dict]) -> dict[str, list[str]]:
    """The degraded days with their reasons."""
    found = {day: [f"hole: {hour}" for hour in hours] for day, hours in holes(entries).items()}
    for entry in entries:
        counts = entry["counts"]
        share = counts["examples_in_crawl_gap"] / counts["examples"] if counts["examples"] else 0.0
        if share >= DAY_GAP_SHARE:
            found.setdefault(entry["service_date"], []).insert(
                0, f"{share:.1%} of examples in crawl gaps"
            )
    return dict(sorted(found.items()))


def whole_weeks(window: Sequence[date], bad: Sequence[str]) -> list[str]:
    """The days of the whole Monday to Sunday weeks of ``window`` without a degraded day."""
    present = set(window)
    chosen = []
    for monday in sorted({day - timedelta(days=day.weekday()) for day in window}):
        week = [monday + timedelta(days=offset) for offset in range(7)]
        if all(day in present for day in week) and not any(day.isoformat() in bad for day in week):
            chosen += [day.isoformat() for day in week]
    return chosen


def scored_days(window: Sequence[date], bad: Sequence[str]) -> tuple[list[str], str]:
    """The days to score and how they were chosen: the whole weeks without a degraded day when
    they give at least ``MIN_DAYS`` (D-085's minimum of day clusters), else every day of the
    window that is not degraded, to be reported pooled and weekday-balanced."""
    weeks = whole_weeks(window, bad)
    if len(weeks) >= MIN_DAYS:
        return weeks, "whole_weeks"
    return [day.isoformat() for day in window if day.isoformat() not in bad], "days_not_degraded"


MODEL_DAY_GAP_SHARE = 0.05
MODEL_RULE = {
    "rule": (
        "examples flagged crawl_gap are left out; a whole day is left out when more than"
        f" {MODEL_DAY_GAP_SHARE:.0%} of its rows are flagged or it has a coverage hole; the whole"
        " Monday to Sunday weeks without a day left out serve any gate that asks for whole weeks"
    ),
    "day_gap_share": MODEL_DAY_GAP_SHARE,
    "decided": (
        "2026-11-13, after the gaps had been seen and before any model was"
        " scored; the 38-day basis of the quoted sentence is not rescored under it"
    ),
    "hole_condition": (
        "the decision names the 5 % share and expects 2025-11-30 to go; with the share alone that"
        " day (2.0 % flagged) would stay, so the coverage-hole condition of the degraded-day rule"
        " is kept"
    ),
}


def model_days(
    entries: Sequence[dict], window: Sequence[date]
) -> tuple[dict[str, list[str]], list[str]]:
    """The days the rule for models leaves out, with their reasons, and the whole weeks left."""
    found = {day: [f"hole: {hour}" for hour in hours] for day, hours in holes(entries).items()}
    for entry in entries:
        counts = entry["counts"]
        share = counts["examples_in_crawl_gap"] / counts["examples"] if counts["examples"] else 0.0
        if share > MODEL_DAY_GAP_SHARE:
            found.setdefault(entry["service_date"], []).insert(
                0, f"{share:.1%} of examples in crawl gaps"
            )
    left_out = dict(sorted(found.items()))
    return left_out, whole_weeks(window, list(left_out))

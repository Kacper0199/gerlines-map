"""The forecast-sample job: a window of service days from the Bahn-Vorhersage archives to one
Parquet file of as-of examples per day and a manifest.

Each day's member is read once by its byte range and hashed; the day is built in shards of trips
and written atomically. The manifest names the window, the horizons, the code version, every
member read (name, bytes, sha256) and every file written (bytes, sha256, rows) with the day's
counts. It holds no clock time and no shard count, so a rerun writes the same bytes; timings go to
standard error only.
"""

import hashlib
import json
import platform
import shutil
import subprocess
import sys
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from pathlib import Path
from time import monotonic

import polars as pl

from gerlines_backfill import __version__, bahnvorhersage, crawl_gaps, forecast_sample
from gerlines_backfill.month import BERLIN, clock_change_days

PACKAGE = Path(__file__).resolve().parents[2]
LICENCE = "ODbL-1.0"
CREDIT = "Bahn-Vorhersage, Deutsche Bahn, OpenStreetMap, Trainline, DELFI"
COMPRESSION_LEVEL = 3
ROW_GROUP_ROWS = 1_000_000
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
RULES = {
    "as_of": "planned arrival minus the horizon",
    "feed": "the event's last archive row with update_timestamp <= as_of; none without one",
    "feed_cancelled": "that row says the stop is cancelled; feed_delay_s is then null",
    "current": (
        "the trip's last stop event whose row was in force when the event's reported minute"
        " ended (event time plus one minute, the archive's precision) at or before as_of,"
        " advancing only; departure after arrival of the same stop; null when it is at or past"
        " the target; current_known_at is the later of the row's update time and that end"
    ),
    "final": (
        "the is_final row: delay and time when it has an update time and is not cancelled,"
        " else null"
    ),
    "cancelled_known_at": (
        "first update time of the unbroken run of cancelled rows ending in the final row"
    ),
    "excluded": "trips classified bus; arrival events without any row with an update time",
    "service_date": (
        "the archive's daily file: trips whose first departure is on that UTC date; one file per"
        " UTC date, and the key of duplicates in the scorer"
    ),
    "service_date_berlin": (
        "the Berlin date of the trip's first planned departure (initial_scheduled_departure,"
        " else its earliest planned time), the date piebro, the rollups and the named-day calendar"
        " use; it differs from service_date for trips leaving 23:00 to 23:59 UTC; the scorer"
        " clusters its day intervals, named-day exclusions and weekday slice on this column"
    ),
    "delays": "seconds as the archive gives them (whole minutes times 60), positive is late",
}


class WindowError(ValueError):
    """A window the sample refuses: a timetable change inside, or a day the archive lacks."""


def days(first: date, last: date) -> Iterator[date]:
    day = first
    while day <= last:
        yield day
        day += timedelta(days=1)


def timetable_change(year: int) -> date:
    """The Sunday after the second Saturday of December."""
    first = date(year, 12, 1)
    first_saturday = first + timedelta(days=(5 - first.weekday()) % 7)
    return first_saturday + timedelta(days=8)


def autumn_clock_changes(first: date, last: date) -> list[date]:
    """The days in ``first`` to ``last`` whose Berlin offset falls back during the day."""
    window = list(days(first, last))
    return [
        day
        for day in clock_change_days(window)
        if datetime.combine(day, time(0), BERLIN).utcoffset()
        > datetime.combine(day, time(23), BERLIN).utcoffset()
    ]


def check_window(first: date, last: date) -> None:
    """Refuses an empty window, one that touches a timetable change week (the Saturday before
    the change to the Saturday after it, the days the scorer flags), and one that holds an autumn
    clock change night: the change day itself or the day before it, whose late trips run through
    the repeated hour that the archive places one hour late."""
    if last < first:
        msg = f"the window ends ({last}) before it starts ({first})"
        raise WindowError(msg)
    for year in range(first.year, last.year + 1):
        change = timetable_change(year)
        start, end = change - timedelta(days=1), change + timedelta(days=6)
        if first <= end and start <= last:
            msg = f"the window {first} to {last} touches the timetable change of {change}"
            raise WindowError(msg)
    for change in autumn_clock_changes(first, last + timedelta(days=1)):
        msg = f"the window {first} to {last} holds the autumn clock change night of {change}"
        raise WindowError(msg)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as body:
        for chunk in iter(lambda: body.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def git(*args: str) -> str | None:
    try:
        done = subprocess.run(  # noqa: S603
            ["git", *args],  # noqa: S607
            cwd=PACKAGE,
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout.strip()


def code_version() -> dict:
    status = git("status", "--porcelain", "--", ".")
    return {
        "package": "gerlines-backfill",
        "version": __version__,
        "commit": git("rev-parse", "HEAD"),
        "package_files_changed": None if status is None else bool(status),
        "python": platform.python_version(),
        "polars": pl.__version__,
    }


@dataclass(frozen=True)
class Built:
    """A day whose shards are written as part files and wait for the clock of the next member."""

    member: bahnvorhersage.Member
    sha256: str
    counts: dict
    scratch: Path
    path: Path


def build_parts(
    read: bahnvorhersage.Day, horizons: Sequence[int], shards: int, path: Path
) -> Built:
    """Builds the day one shard at a time into part files beside ``path``."""
    scratch = path.with_name(f".{path.stem}.parts")
    shutil.rmtree(scratch, ignore_errors=True)
    scratch.mkdir(parents=True)
    tally = forecast_sample.Tally(horizons)
    frames = forecast_sample.parts(read.rows, read.member.day, horizons, shards, tally)
    for index, frame in enumerate(frames):
        frame.write_parquet(
            scratch / f"{index:04d}.parquet", compression="zstd", compression_level=1
        )
    return Built(read.member, read.sha256, tally.summary(), scratch, path)


def finish_day(built: Built, clock: pl.DataFrame) -> dict:
    """Flags the examples whose ``as_of`` lies in a crawl gap, streams the parts into the day file
    atomically and returns its manifest entry. A fixed row group size makes the bytes independent
    of how many parts there were."""
    names = sorted(built.scratch.glob("*.parquet"))
    rows = flagged = 0
    first = last = None
    for part in names:
        frame = pl.read_parquet(part)
        frame = frame.with_columns(crawl_gaps.in_gap(clock, frame))
        rows += frame.height
        flagged += int(frame["crawl_gap"].sum())
        if frame.height:
            low, high = frame["as_of"].min(), frame["as_of"].max()
            first = low if first is None else min(first, low)
            last = high if last is None else max(last, high)
        frame.write_parquet(part, compression="zstd", compression_level=1)
    partial = built.path.with_name(built.path.name + ".partial")
    source = pl.scan_parquet(names) if names else pl.LazyFrame(schema=forecast_sample.SCHEMA)
    source.select(list(forecast_sample.SCHEMA)).sink_parquet(
        partial,
        compression="zstd",
        compression_level=COMPRESSION_LEVEL,
        statistics=True,
        row_group_size=ROW_GROUP_ROWS,
    )
    partial.replace(built.path)
    shutil.rmtree(built.scratch)
    day = built.member.day
    path = built.path
    return {
        "service_date": day.isoformat(),
        "weekday": WEEKDAYS[day.weekday()],
        "member": {"name": built.member.name, "bytes": built.member.size, "sha256": built.sha256},
        "output": {
            "file": path.name,
            "bytes": path.stat().st_size,
            "sha256": sha256(path),
            "rows": rows,
        },
        "counts": {
            **built.counts,
            "examples_in_crawl_gap": flagged,
            "crawl_gap_share": round(flagged / rows, 6) if rows else 0.0,
        },
        "crawl_gaps": [] if first is None else crawl_gaps.runs(clock, first, last),
    }


@dataclass(frozen=True)
class Request:
    """A sample to build: the archives folder, the window, the output folder, the horizons and
    the shards per day (memory only; the output does not depend on it)."""

    inputs: Path
    first: date
    last: date
    out: Path
    horizons: Sequence[int] = forecast_sample.HORIZONS_MIN
    shards: int = 16


class Archives:
    """The members of the yearly archives under one folder, listed once per archive."""

    def __init__(self, inputs: Path) -> None:
        self.inputs = inputs
        self.listed: dict[Path, dict[date, bahnvorhersage.Member]] = {}

    def member(self, day: date) -> bahnvorhersage.Member | None:
        path = bahnvorhersage.archive_for(self.inputs, day)
        if path not in self.listed:
            self.listed[path] = bahnvorhersage.members(path) if path.exists() else {}
        return self.listed[path].get(day)


def run(request: Request, log: Callable[[str], None] = lambda _line: None) -> dict:
    """Builds every day of the window into ``out/examples/<day>.parquet`` and writes
    ``out/manifest.json``; returns the manifest. The members are read in date order, each once,
    from the day before the window to the day after it (those two only for the network clock);
    a day is written once the member after it has been read, flagged with the clock of the
    members before it, its own and after it."""
    check_window(request.first, request.last)
    code = code_version()
    window = list(days(request.first, request.last))
    archives = Archives(request.inputs)
    for day in window:
        if archives.member(day) is None:
            msg = f"{bahnvorhersage.archive_for(request.inputs, day).name} has no member for {day}"
            raise WindowError(msg)
    edges = (request.first - timedelta(days=1), request.last + timedelta(days=1))
    order = [day for day in (edges[0], *window, edges[1]) if archives.member(day) is not None]
    neighbours: dict[str, dict | None] = {
        "before": None,
        "after": None,
    }
    minute_tables: dict[date, pl.DataFrame] = {}
    entries: list[dict] = []
    waiting: Built | None = None
    started = monotonic()

    def finish(built: Built) -> None:
        day = built.member.day
        around = [
            minute_tables[d]
            for d in (day - timedelta(days=1), day, day + timedelta(days=1))
            if d in minute_tables
        ]
        entry = finish_day(built, crawl_gaps.clock(around))
        entries.append(entry)
        log(
            f"[{monotonic() - started:7.1f} s] {day}: {entry['output']['rows']:,} examples,"
            f" {entry['output']['bytes']:,} bytes, {entry['counts']['examples_in_crawl_gap']:,}"
            " in crawl gaps"
        )

    for day in order:
        member = archives.member(day)
        read = bahnvorhersage.read_day(member)
        minute_tables[day] = crawl_gaps.minutes(read.rows(["update_timestamp"])["update_timestamp"])
        current = None
        if request.first <= day <= request.last:
            path = request.out / "examples" / f"{day.isoformat()}.parquet"
            current = build_parts(read, request.horizons, request.shards, path)
        else:
            side = "before" if day < request.first else "after"
            neighbours[side] = {"name": member.name, "bytes": member.size, "sha256": read.sha256}
        del read
        if waiting is not None:
            finish(waiting)
        waiting = current
        for old in [d for d in minute_tables if d < day - timedelta(days=2)]:
            del minute_tables[old]
    if waiting is not None:
        finish(waiting)
    document = manifest(request, code, sorted(archives.listed), entries, neighbours)
    path = request.out / "manifest.json"
    path.write_text(json.dumps(document, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    return document


def manifest(
    request: Request,
    code: dict,
    archives: list[Path],
    entries: list[dict],
    neighbours: dict[str, dict | None],
) -> dict:
    weekdays = dict.fromkeys(WEEKDAYS, 0)
    for entry in entries:
        weekdays[entry["weekday"]] += 1
    holes = crawl_gaps.holes(entries)
    for entry in entries:
        entry["coverage_holes"] = holes.get(entry["service_date"], [])
    bad = crawl_gaps.degraded(entries)
    window = list(days(request.first, request.last))
    scored, chosen_by = crawl_gaps.scored_days(window, list(bad))
    model_left_out, model_weeks = crawl_gaps.model_days(entries, window)
    return {
        "dataset": "GerLines forecast-history sample (WP-16.2): the feed's arrival forecasts as of"
        " fixed minutes before each stop",
        "source": {
            "id": bahnvorhersage.SOURCE_ID,
            "licence": LICENCE,
            "credit": CREDIT,
            "archives": [
                {"name": f"{path.parent.name}/{path.name}", "bytes": path.stat().st_size}
                for path in archives
                if path.exists()
            ],
            "clock_neighbours": neighbours,
        },
        "window": {
            "first_day": request.first.isoformat(),
            "last_day": request.last.isoformat(),
            "days": len(entries),
            "weekdays": weekdays,
            "horizons_min": list(request.horizons),
        },
        "crawl_gaps": {
            "rule": crawl_gaps.RULE,
            "degraded_days": bad,
            "whole_weeks": crawl_gaps.whole_weeks(window, list(bad)),
            "scored_days": scored,
            "scored_by": chosen_by,
            "model_rule": crawl_gaps.MODEL_RULE,
            "model_days_left_out": model_left_out,
            "model_whole_weeks": model_weeks,
        },
        "rules": RULES,
        "schema": {name: str(dtype) for name, dtype in forecast_sample.SCHEMA.items()},
        "outcome_columns": list(forecast_sample.OUTCOMES),
        "code": code,
        "days": entries,
        "totals": {
            "examples": sum(entry["output"]["rows"] for entry in entries),
            "examples_in_crawl_gap": sum(
                entry["counts"]["examples_in_crawl_gap"] for entry in entries
            ),
            "bytes": sum(entry["output"]["bytes"] for entry in entries),
            "rows_read": sum(entry["counts"]["rows_read"] for entry in entries),
            "member_bytes_read": sum(entry["member"]["bytes"] for entry in entries),
        },
    }


def stderr_log(line: str) -> None:
    print(line, file=sys.stderr, flush=True)

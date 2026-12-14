"""Checks of the loaded history: gaps per site and product, value ranges, repeated stamps, the
newest value per site, and our missing counts against the counts DWD writes into each zip.

A gap is a step of the window without a value: no row, or a row whose value DWD marked missing. The
window of a product is the span most of its pinned files share (``recent``: 2025-05-11 to
2026-11-11), so a site whose file starts later shows the months before as a gap.
"""

from collections import Counter
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from itertools import pairwise
from pathlib import Path

import polars as pl
import psycopg

from gerlines_weather import fetch as fetching
from gerlines_weather.obs import (
    BY_PRODUCT,
    Product,
    read_missing_report,
    read_parameter_periods,
    read_product_file,
    window_bounds,
)

GAP_LIMIT = 0.02
STALE_DAYS = 3
WINTER = (12, 1, 2)
PLAUSIBLE: dict[str, tuple[float, float]] = {
    "temperature": (-35.0, 42.0),
    "precipitation": (0.0, 80.0),
    "gust": (0.0, 60.0),
    "snow_depth": (0.0, 400.0),
}
DWD_PARAMETER = {"temperature": "TT_TU", "precipitation": "R1", "gust": "FX_911"}


@dataclass(frozen=True, slots=True)
class Window:
    first: date
    last: date

    def steps(self, product: Product) -> int:
        days = (self.last - self.first).days + 1
        return days * 24 if product.hourly else days

    def bounds(self, product: Product) -> tuple[datetime | date, datetime | date]:
        if product.hourly:
            return (
                datetime(self.first.year, self.first.month, self.first.day, tzinfo=UTC),
                datetime(self.last.year, self.last.month, self.last.day, 23, tzinfo=UTC),
            )
        return self.first, self.last


def _span(member: str) -> tuple[date, date]:
    parts = member.removesuffix(".txt").split("_")
    return (
        datetime.strptime(parts[-3], "%Y%m%d").date(),
        datetime.strptime(parts[-2], "%Y%m%d").date(),
    )


def _files(conn: psycopg.Connection) -> pl.DataFrame:
    """The newest file row per site and product."""
    rows = conn.execute(
        """SELECT DISTINCT ON (site_id, product) site_id, product, file_id, url, sha256, member
             FROM weather_obs_file ORDER BY site_id, product, file_id DESC"""
    ).fetchall()
    return pl.DataFrame(
        rows,
        schema=["site_id", "product", "file_id", "url", "sha256", "member"],
        orient="row",
    )


def product_windows(files: pl.DataFrame) -> dict[str, Window]:
    windows = {}
    for product in BY_PRODUCT:
        members = files.filter(pl.col("product") == product)["member"].to_list()
        if members:
            (first, last), _ = Counter(_span(m) for m in members).most_common(1)[0]
            windows[product] = Window(first, last)
    return windows


def _present(conn: psycopg.Connection, windows: dict[str, Window]) -> dict[tuple[int, str], dict]:
    found: dict[tuple[int, str], dict] = {}
    hourly = [p for p in ("temperature", "precipitation", "gust") if p in windows]
    for name in hourly:
        product = BY_PRODUCT[name]
        first, last = windows[name].bounds(product)
        column = product.column
        rows = conn.execute(
            f"""SELECT site_id, count({column}), max(obs_hour) FILTER (WHERE {column} IS NOT NULL)
                  FROM weather_obs_hour
                 WHERE obs_hour BETWEEN %s AND %s AND {name}_file_id IS NOT NULL
                 GROUP BY site_id""",  # noqa: S608
            (first, last),
        ).fetchall()
        for site, count, newest in rows:
            found[(site, name)] = {"present": count, "newest": newest}
    if "snow_depth" in windows:
        first, last = windows["snow_depth"].bounds(BY_PRODUCT["snow_depth"])
        rows = conn.execute(
            """SELECT site_id, count(snow_depth_cm),
                      count(snow_depth_cm)
                        FILTER (WHERE extract(month FROM obs_date) IN (12, 1, 2)),
                      max(obs_date) FILTER (WHERE snow_depth_cm IS NOT NULL)
                 FROM weather_obs_day WHERE obs_date BETWEEN %s AND %s GROUP BY site_id""",
            (first, last),
        ).fetchall()
        for site, count, winter, newest in rows:
            found[(site, "snow_depth")] = {"present": count, "winter": winter, "newest": newest}
    return found


def _winter_days(window: Window) -> int:
    return sum(
        1
        for offset in range((window.last - window.first).days + 1)
        if (window.first + timedelta(days=offset)).month in WINTER
    )


def _longest_gap(values: pl.DataFrame, product: Product, window: Window) -> tuple[str, str, int]:
    """First and last missing step and length of the longest run without a value."""
    first, last = window.bounds(product)
    step = timedelta(hours=1) if product.hourly else timedelta(days=1)
    present = sorted(values.filter(pl.col("value").is_not_null())["at"].to_list())
    edges = [first - step, *present, last + step]
    best = (None, None, 0)
    for before, after in pairwise(edges):
        length = int((after - before) / step) - 1
        if length > best[2]:
            best = (before + step, after - step, length)
    return str(best[0]), str(best[1]), best[2]


def _reason(
    folder: Path,
    manifest: dict[str, fetching.Pinned],
    row: dict,
    window: Window,
) -> dict:
    """What the file itself says about its gaps."""
    product = BY_PRODUCT[row["product"]]
    entry = manifest.get(row["url"])
    if entry is None or entry.sha256 != row["sha256"]:
        return {"reason": "the file is no longer pinned"}
    raw = fetching.verified(folder, entry).read_bytes()
    pf = read_product_file(raw, product, row["site_id"])
    first, last = window.bounds(product)
    inside = pf.rows.filter(pl.col("at").is_between(first, last))
    gap_first, gap_last, gap_length = _longest_gap(inside, product, window)
    found: dict = {
        "file_span": [str(pf.span_first), str(pf.span_last)],
        "missing_marked": int(inside["value"].null_count()),
        "steps_absent": window.steps(product) - inside.height,
        "longest_gap": {"first": gap_first, "last": gap_last, "steps": gap_length},
    }
    reasons = []
    if (pf.span_first, pf.span_last) != (window.first, window.last):
        reasons.append(f"the file covers {pf.span_first} to {pf.span_last}")
    valued = inside.filter(pl.col("value").is_not_null())["at"]
    step = timedelta(hours=1) if product.hourly else timedelta(days=1)
    if valued.len() and valued.min() - first > step * 24:
        reasons.append(f"the site's first value in the window is at {valued.min()}")
    if valued.len() and last - valued.max() > step * 24 and product.hourly:
        reasons.append(f"the site's last value in the window is at {valued.max()}")
    periods = read_parameter_periods(raw, product.variable.column)
    if periods.listed:
        inside_periods = any(
            first <= window.first and window.last <= last for first, last in periods.spans
        )
        if not periods.spans:
            reasons.append(f"DWD lists no period of {product.variable.column} for the site")
        elif not inside_periods:
            listed = ", ".join(f"{first} to {last}" for first, last in periods.spans)
            reasons.append(f"DWD lists {product.variable.column} for the site only {listed}")
    report = read_missing_report(raw)
    if report is not None and product.name in DWD_PARAMETER:
        parameter = DWD_PARAMETER[product.name]
        spans = [s for s in report.spans if s.parameter == parameter]
        described = sorted({s.reason for s in spans if s.reason})
        if described:
            reasons.append("DWD: " + "; ".join(described))
        elif spans:
            longest = max(spans, key=lambda s: s.count)
            reasons.append(
                f"DWD lists {sum(s.count for s in spans)} missing values in {len(spans)}"
                f" stretches without a stated cause, the longest {longest.first:%Y-%m-%d %H:%M}"
                f" to {longest.last:%Y-%m-%d %H:%M} ({longest.count})"
            )
    if product.name == "snow_depth":
        months = sorted(
            set(inside.filter(pl.col("value").is_not_null())["at"].dt.month().to_list())
        )
        found["months_with_values"] = months
        if months and set(range(1, 13)) - set(months):
            reasons.append(f"snow depth reported only in months {months}")
    found["reason"] = "; ".join(reasons) if reasons else "the file states no cause"
    return found


def _hours_between(first: datetime, last: datetime) -> set[datetime]:
    count = int((last - first) / timedelta(hours=1)) + 1
    return {first + timedelta(hours=n) for n in range(max(count, 0))}


def _dwd_counts(
    folder: Path, manifest: dict[str, fetching.Pinned], files: pl.DataFrame
) -> dict[str, dict]:
    """Our missing hours of each hourly file against DWD's own lists in the same zip: the total
    (``Gesamt_Fehlwerte``) and the stretches (``Metadaten_Fehlwerte``). A value we hold inside a
    stretch DWD lists as missing would be a parsing error; missing hours outside every stretch
    are hours DWD's list leaves out. Also stamps repeated within a file."""
    per_product: dict[str, dict] = {}
    repeated: list[dict] = []
    examples: list[dict] = []
    for row in files.iter_rows(named=True):
        product = BY_PRODUCT[row["product"]]
        entry = manifest.get(row["url"])
        if entry is None:
            continue
        raw = fetching.verified(folder, entry).read_bytes()
        pf = read_product_file(raw, product, row["site_id"])
        if pf.duplicates:
            repeated.append({"site_id": row["site_id"], "product": row["product"]})
        report = read_missing_report(raw) if product.name in DWD_PARAMETER else None
        parameter = DWD_PARAMETER.get(product.name)
        if report is None or parameter not in report.totals:
            continue
        counts = per_product.setdefault(
            product.name,
            {
                "files": 0,
                "total_equal": 0,
                "values_inside_dwd_stretches": 0,
                "missing_outside_dwd_stretches": 0,
                "missing_hours": 0,
            },
        )
        start, end = window_bounds(product, pf.span_first, pf.span_last)
        held = set(pf.rows.filter(pl.col("value").is_not_null())["at"].to_list())
        missing = _hours_between(start, end) - held
        listed: set[datetime] = set()
        for span in report.spans:
            if span.parameter == parameter:
                listed |= _hours_between(span.first, span.last)
        inside = len(held & listed)
        counts["files"] += 1
        counts["total_equal"] += int(len(missing) == report.totals[parameter])
        counts["values_inside_dwd_stretches"] += inside
        counts["missing_outside_dwd_stretches"] += len(missing - listed)
        counts["missing_hours"] += len(missing)
        if inside and len(examples) < 20:
            examples.append(
                {"site_id": row["site_id"], "product": product.name, "values_inside": inside}
            )
    return {
        "missing_vs_dwd_rule": (
            "DWD's totals count one value fewer per stretch of absent rows than the hours missing,"
            " so totals are compared for information only; the check is by stretch, both ends"
            " included: values_inside_dwd_stretches must be 0"
        ),
        "missing_vs_dwd": per_product,
        "values_inside_dwd_stretches_examples": examples,
        "files_with_repeated_stamps": repeated,
    }


def _ranges(conn: psycopg.Connection) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for name, (low, high) in PLAUSIBLE.items():
        product = BY_PRODUCT[name]
        table, stamp = (
            ("weather_obs_hour", "obs_hour") if product.hourly else ("weather_obs_day", "obs_date")
        )
        column = product.column
        stats = conn.execute(
            f"""SELECT count({column}), min({column}), max({column}),
                       percentile_cont(ARRAY[0.01, 0.5, 0.99]) WITHIN GROUP (ORDER BY {column})
                  FROM {table}""",  # noqa: S608
        ).fetchone()
        outside = conn.execute(
            f"""SELECT t.site_id, w.name, w.height_m, t.{stamp}, t.{column}
                  FROM {table} t LEFT JOIN weather_site w USING (site_id)
                 WHERE t.{column} < %s OR t.{column} > %s
                 ORDER BY abs(t.{column}) DESC LIMIT 20""",  # noqa: S608
            (low, high),
        ).fetchall()
        count_outside = conn.execute(
            f"SELECT count(*) FROM {table} WHERE {column} < %s OR {column} > %s",  # noqa: S608
            (low, high),
        ).fetchone()[0]
        out[name] = {
            "values": stats[0],
            "min": stats[1],
            "max": stats[2],
            "p01_p50_p99": [round(v, 2) for v in stats[3]] if stats[3] else None,
            "plausible": [low, high],
            "outside": count_outside,
            "outside_examples": [
                {"site_id": r[0], "name": r[1], "height_m": r[2], "at": str(r[3]), "value": r[4]}
                for r in outside
            ],
        }
    return out


def _duplicates(conn: psycopg.Connection) -> dict[str, str | None]:
    """Repeated (site, hour) or (site, date) rows cannot exist while the primary keys hold; the
    check names them, and repeated stamps within a file are counted from the files."""
    rows = conn.execute(
        """SELECT conrelid::regclass::text, pg_get_constraintdef(oid) FROM pg_constraint
            WHERE contype = 'p' AND conrelid IN ('weather_obs_hour'::regclass,
                                                 'weather_obs_day'::regclass)"""
    ).fetchall()
    found = dict(rows)
    return {table: found.get(table) for table in ("weather_obs_hour", "weather_obs_day")}


def check_observations(conn: psycopg.Connection, folder: Path) -> dict:
    manifest = fetching.read_manifest(folder)
    files = _files(conn)
    windows = product_windows(files)
    present = _present(conn, windows)
    names = dict(conn.execute("SELECT site_id, name FROM weather_site").fetchall())
    gaps: dict[str, dict] = {}
    stale: dict[str, list] = {}
    for name, window in windows.items():
        product = BY_PRODUCT[name]
        steps = window.steps(product)
        winter_steps = _winter_days(window)
        rows = files.filter(pl.col("product") == name)
        shares = []
        listed = []
        stale[name] = []
        end = window.bounds(product)[1]
        for row in rows.iter_rows(named=True):
            seen = present.get((row["site_id"], name), {"present": 0, "newest": None, "winter": 0})
            share = 1 - seen["present"] / steps
            winter_share = (
                1 - seen.get("winter", 0) / winter_steps if name == "snow_depth" else None
            )
            shares.append(share)
            newest = seen["newest"]
            limit = end - timedelta(days=STALE_DAYS)
            if newest is None or newest < limit:
                stale[name].append(
                    {
                        "site_id": row["site_id"],
                        "name": names.get(row["site_id"]),
                        "newest": str(newest),
                    }
                )
            if share > GAP_LIMIT:
                entry = {
                    "site_id": row["site_id"],
                    "name": names.get(row["site_id"]),
                    "missing_share": round(share, 4),
                }
                if winter_share is not None:
                    entry["winter_missing_share"] = round(winter_share, 4)
                entry |= _reason(folder, manifest, row, window)
                listed.append(entry)
        under = sum(1 for s in shares if s <= GAP_LIMIT)
        gaps[name] = {
            "window": [str(window.first), str(window.last)],
            "steps": steps,
            "sites": len(shares),
            "sites_at_or_under_2_percent": under,
            "share_at_or_under_2_percent": round(under / len(shares), 4) if shares else None,
            "median_missing_share": round(sorted(shares)[len(shares) // 2], 4) if shares else None,
            "above_2_percent": sorted(listed, key=lambda e: -e["missing_share"]),
        }
    pairs = sum(g["sites"] for g in gaps.values())
    under = sum(g["sites_at_or_under_2_percent"] for g in gaps.values())
    hourly_pairs = sum(g["sites"] for n, g in gaps.items() if n != "snow_depth")
    hourly_under = sum(
        g["sites_at_or_under_2_percent"] for n, g in gaps.items() if n != "snow_depth"
    )
    return {
        "gap_limit": GAP_LIMIT,
        "pairs": {
            "all": pairs,
            "at_or_under_2_percent": under,
            "share": round(under / pairs, 4) if pairs else None,
            "hourly": hourly_pairs,
            "hourly_at_or_under_2_percent": hourly_under,
            "hourly_share": round(hourly_under / hourly_pairs, 4) if hourly_pairs else None,
        },
        "gaps": gaps,
        "ranges": _ranges(conn),
        "duplicates_in_table": _duplicates(conn),
        **_dwd_counts(folder, manifest, files),
        "stale_days": STALE_DAYS,
        "stale": stale,
    }

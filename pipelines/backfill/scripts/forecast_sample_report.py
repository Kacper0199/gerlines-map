"""Tables of a forecast-history sample from its manifest: rows and bytes per day, rail arrival
events against piebro's converted days (an independent IRIS source), and per horizon the coverage
of the feed and how often its forecast already equals the final delay.

Usage: ``uv run python pipelines/backfill/scripts/forecast_sample_report.py <sample folder>
[<data/backfill/piebro>]``. Tolerances, fixed before the first window was read: rail arrival
events within 10 % of piebro's per day and 5 % over the window. Piebro's service day is the
Berlin date of a run's start, the archive's the UTC date, so runs leaving between 00:00 and 01:00
Berlin time fall on different days. The archive also covers stations piebro does not (foreign
stations and stops without an EVA number), so a second count keeps only the sample's arrivals at
the stations piebro lists that day; that scope was added after the first window was read.

The error tables, the comparisons and the ages pool by the Berlin service day
(``service_date_berlin``), as the scorer and the quoted sentence do: a Berlin day spread over two
files is summed across them and rows of a Berlin day outside the scored days are left out, so the
pair counts equal the scorer's (with ``--exclude-crawl-gaps``). Rows in crawl gaps are left out.
"""

import json
import sys
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_predict.scorer.intervals import newey_west

DAY_TOLERANCE = 0.10
WINDOW_TOLERANCE = 0.05


def piebro_arrivals(folder: Path, day: str) -> pl.DataFrame | None:
    """Piebro's rail arrivals of the day: one row per arrival with its EVA number."""
    month = folder / day[:7]
    stops, trips = month / "stops" / f"{day}.parquet", month / "trips" / f"{day}.parquet"
    if not stops.exists() or not trips.exists():
        return None
    rail = pl.scan_parquet(trips).filter(pl.col("category_code") != "bus").select("trip_key")
    return (
        pl.scan_parquet(stops)
        .filter(pl.col("scheduled_arrival").is_not_null())
        .join(rail, on="trip_key", how="semi")
        .select("eva")
        .collect()
    )


def sample_at(folder: Path, entry: dict, stations: pl.Series) -> int:
    """The sample's arrivals (seen in realtime) at the stations piebro lists that day."""
    path = folder / "examples" / entry["output"]["file"]
    first = min(entry["counts"]["horizons_min"])
    return (
        pl.scan_parquet(path)
        .filter((pl.col("horizon_min") == first) & pl.col("eva").is_in(stations.implode()))
        .select(pl.len())
        .collect()
        .item()
    )


def share(part: int, whole: int) -> str:
    return f"{100 * part / whole:.1f} %" if whole else "missing"


def verdict(ours: int, theirs: int, outside: list[str]) -> str:
    window = ours / theirs
    state = "within" if abs(window - 1) <= WINDOW_TOLERANCE else "outside"
    days = ", ".join(outside) if outside else "none"
    return (
        f"{ours:,} against piebro's {theirs:,} (ratio {window:.3f}, window tolerance"
        f" {WINDOW_TOLERANCE:.0%}: {state}); days outside {DAY_TOLERANCE:.0%}: {days}."
    )


def days_table(folder: Path, manifest: dict, piebro: Path | None) -> list[str]:
    lines = [
        "| day | weekday | rows read | member MB | rail arrival events | with realtime | examples"
        " | file MB | piebro rail arrivals | ratio all | sample at piebro's stations | ratio |",
        "|" + " --- |" * 12,
    ]
    totals = {"all": 0, "common": 0, "theirs": 0}
    outside: dict[str, list[str]] = {"all": [], "common": []}
    for entry in manifest["days"]:
        counts = entry["counts"]
        ours = counts["arrival_events"]
        realtime = ours - counts["arrival_events_without_realtime"]
        arrivals = piebro_arrivals(piebro, entry["service_date"]) if piebro else None
        cells = ["missing"] * 4
        if arrivals is not None and arrivals.height:
            theirs = arrivals.height
            common = sample_at(folder, entry, arrivals["eva"].unique())
            totals["all"] += ours
            totals["common"] += common
            totals["theirs"] += theirs
            for name, value in (("all", ours), ("common", common)):
                if abs(value / theirs - 1) > DAY_TOLERANCE:
                    outside[name].append(entry["service_date"])
            cells = [f"{theirs:,}", f"{ours / theirs:.3f}", f"{common:,}", f"{common / theirs:.3f}"]
        lines.append(
            f"| {entry['service_date']} | {entry['weekday']} | {counts['rows_read']:,} |"
            f" {entry['member']['bytes'] / 1e6:.1f} | {ours:,} | {realtime:,} |"
            f" {entry['output']['rows']:,} | {entry['output']['bytes'] / 1e6:.1f} | "
            + " | ".join(cells)
            + " |"
        )
    if totals["theirs"]:
        lines += [
            "",
            "All rail arrival events: " + verdict(totals["all"], totals["theirs"], outside["all"]),
            "",
            "Sample arrivals at piebro's stations: "
            + verdict(totals["common"], totals["theirs"], outside["common"]),
        ]
    return lines


def horizon_table(manifest: dict) -> list[str]:
    sums: dict[int, dict[str, int]] = {}
    for entry in manifest["days"]:
        for horizon, values in entry["counts"]["by_horizon"].items():
            mine = sums.setdefault(int(horizon), dict.fromkeys(values, 0))
            for name, value in values.items():
                mine[name] += value
    lines = [
        "| minutes ahead | examples | feed forecast | feed says cancelled | current delay"
        " | cancellation known by as_of | final row known by as_of | feed equals final"
        " | feed equals final, final 6 min late or more | values without known time |",
        "|" + " --- |" * 10,
    ]
    for horizon in sorted(sums):
        s = sums[horizon]
        missing = (
            s["feed_delay_without_known_at"]
            + s["current_delay_without_known_at"]
            + s["cancelled_without_known_at"]
        )
        lines.append(
            f"| {horizon} | {s['examples']:,} | {share(s['feed_delay'], s['examples'])} |"
            f" {share(s['feed_cancelled'], s['examples'])} |"
            f" {share(s['current_delay'], s['examples'])} |"
            f" {share(s['cancelled_known_by_as_of'], s['cancelled'])} |"
            f" {share(s['final_known_by_as_of'], s['examples'])} |"
            f" {share(s['feed_equals_final'], s['feed_and_final_open'])} |"
            f" {share(s['feed_equals_final_late_6'], s['feed_and_final_open_late_6'])} |"
            f" {missing} |"
        )
    return lines


def gaps_section(folder: Path, manifest: dict) -> list[str]:
    """The crawl-gap rule of the package, its result as stored in the manifest, and the files of
    the scored days."""
    gaps = manifest["crawl_gaps"]
    lines = ["Crawl gaps (rule from `gerlines_backfill.crawl_gaps`, as stored in the manifest):"]
    lines += [f"- {name}: {value}" for name, value in gaps["rule"].items()]
    lines += [
        "",
        "| day | examples in gaps | share | gaps (UTC, minutes) | holes |",
        "|" + " --- |" * 5,
    ]
    for entry in manifest["days"]:
        counts = entry["counts"]
        runs = "; ".join(
            f"{run['first'][5:]} to {run['last'][11:]} ({run['minutes']})"
            for run in entry["crawl_gaps"]
        )
        lines.append(
            f"| {entry['service_date']} | {counts['examples_in_crawl_gap']:,} |"
            f" {share(counts['examples_in_crawl_gap'], counts['examples'])} | {runs or 'none'} |"
            f" {'; '.join(entry['coverage_holes']) or 'none'} |"
        )
    lines += ["", "Degraded days:"]
    lines += [f"- {day}: {'; '.join(reasons)}" for day, reasons in gaps["degraded_days"].items()]
    scored = set(gaps["scored_days"])
    files = [
        str(folder / "examples" / entry["output"]["file"])
        for entry in manifest["days"]
        if entry["service_date"] in scored
    ]
    flagged = sum(
        entry["counts"]["examples_in_crawl_gap"]
        for entry in manifest["days"]
        if entry["service_date"] in scored
    )
    lines += [
        "",
        f"Scored days ({len(files)}, chosen by {gaps['scored_by']}; {flagged:,} of their"
        f" examples lie in crawl gaps): {', '.join(sorted(scored))}",
        "",
        f"Files to score ({len(files)}): {' '.join(files)}",
    ]
    return lines


BUCKETS = ((15, "0_15"), (30, "16_30"), (60, "31_60"), (120, "61_120"))
GROUPS = {
    "hsr": "long_distance",
    "ld": "long_distance",
    "night": "long_distance",
    "rfast": "regional",
    "reg": "regional",
    "sbahn": "sbahn",
}
LEVEL = 0.95
ORDER = {
    "all": ["all"],
    "minutes ahead": [label for _, label in BUCKETS] + ["over_120"],
    "group": ["long_distance", "regional", "sbahn"],
    "category": ["hsr", "ld", "night", "rfast", "reg", "sbahn"],
}


def bucket() -> pl.Expr:
    expr = pl.lit("over_120")
    for high, label in reversed(BUCKETS):
        expr = pl.when(pl.col("horizon_min") <= high).then(pl.lit(label)).otherwise(expr)
    return expr


def minutes(column: str) -> pl.Expr:
    """Whole minutes, the seconds truncated toward zero (minus 30 s is 0), as the scorer."""
    seconds = pl.col(column).cast(pl.Int64)
    return seconds.abs().floordiv(60) * seconds.sign()


def day_sums(path: Path) -> pl.DataFrame:
    """One day's sums per cell (all, minutes bucket, category group, category) for the error
    tables. Rows in crawl gaps are left out; a question is open while the stop had not arrived
    and its cancellation was not known at ``as_of``, as the scorer asks it."""
    arrived = (pl.col("final_arrival") <= pl.col("as_of")).fill_null(value=False)
    known = (pl.col("cancelled_known_at") <= pl.col("as_of")).fill_null(value=False)
    open_ = ~arrived & ~(pl.col("cancelled") & known)
    observed = open_ & pl.col("final_delay_s").is_not_null()
    feed = observed & pl.col("feed_delay_s").is_not_null()
    error = (minutes("final_delay_s") - minutes("feed_delay_s")).abs()
    later = pl.col("final_known_at") > pl.col("as_of")
    fop = observed & pl.col("feed_or_plan_delay_s").is_not_null()
    error_fop = (minutes("final_delay_s") - minutes("feed_or_plan_delay_s")).abs()
    plan = observed & pl.col("feed_from_plan")
    common = feed & pl.col("current_delay_s").is_not_null()
    error_b0 = (minutes("final_delay_s") - minutes("current_delay_s")).abs()
    common_pop = feed & pl.col("current_or_plan_delay_s").is_not_null()
    error_pop = (minutes("final_delay_s") - minutes("current_or_plan_delay_s")).abs()
    asked = open_ & pl.col("feed_delay_s").is_not_null()
    late = pl.col("cancelled") | (pl.col("final_delay_s") >= 360)
    says = pl.col("feed_delay_s") >= 360
    kept = ~pl.col("cancelled")
    gone = open_ & pl.col("cancelled")
    only_arrival = asked & pl.col("arrival_only_cancelled")
    sums = [
        observed.sum().alias("questions"),
        feed.sum().alias("n"),
        error.filter(feed).sum().alias("s"),
        (feed & later).sum().alias("n_later"),
        error.filter(feed & later).sum().alias("s_later"),
        fop.sum().alias("n_fop"),
        error_fop.filter(fop).sum().alias("s_fop"),
        plan.sum().alias("n_plan"),
        error_fop.filter(plan).sum().alias("s_plan"),
        common.sum().alias("n_common"),
        error.filter(common).sum().alias("s_common_feed"),
        error_b0.filter(common).sum().alias("s_common_b0"),
        (common & later).sum().alias("n_common_later"),
        error.filter(common & later).sum().alias("s_common_later_feed"),
        error_b0.filter(common & later).sum().alias("s_common_later_b0"),
        common_pop.sum().alias("n_pop"),
        error.filter(common_pop).sum().alias("s_pop_feed"),
        error_pop.filter(common_pop).sum().alias("s_pop_ref"),
        (common_pop & later).sum().alias("n_pop_later"),
        error.filter(common_pop & later).sum().alias("s_pop_later_feed"),
        error_pop.filter(common_pop & later).sum().alias("s_pop_later_ref"),
        (asked & says).sum().alias("n_says"),
        (asked & says & late).sum().alias("y_says"),
        (asked & ~says).sum().alias("n_not"),
        (asked & ~says & late).sum().alias("y_not"),
        (asked & says & kept).sum().alias("n_says_kept"),
        (asked & says & kept & late).sum().alias("y_says_kept"),
        (asked & ~says & kept).sum().alias("n_not_kept"),
        (asked & ~says & kept & late).sum().alias("y_not_kept"),
        gone.sum().alias("n_cancelled"),
        (only_arrival & says).sum().alias("ao_says"),
        (only_arrival & ~says).sum().alias("ao_not"),
        (gone & says.fill_null(value=False)).sum().alias("cancelled_says"),
        (gone & pl.col("feed_cancelled").fill_null(value=False)).sum().alias("cancelled_shown"),
        (gone & pl.col("feed_known_at").is_null()).sum().alias("cancelled_silent"),
    ]
    needed = [
        "horizon_min",
        "category",
        "service_date_berlin",
        "as_of",
        "final_arrival",
        "final_delay_s",
        "final_known_at",
        "cancelled",
        "cancelled_known_at",
        "feed_delay_s",
        "feed_known_at",
        "feed_cancelled",
        "feed_or_plan_delay_s",
        "feed_from_plan",
        "current_delay_s",
        "current_or_plan_delay_s",
        "arrival_only_cancelled",
    ]
    frame = (
        pl.scan_parquet(path)
        .filter(~pl.col("crawl_gap"))
        .select(needed)
        .with_columns(
            bucket().alias("bucket"),
            pl.col("category").replace_strict(GROUPS, default=pl.col("category")).alias("group"),
        )
        .collect()
    )
    keys = {
        "all": pl.lit("all"),
        "minutes ahead": pl.col("bucket"),
        "group": pl.col("group"),
        "category": pl.col("category"),
    }
    day = pl.col("service_date_berlin").cast(pl.String).alias("day")
    parts = [
        frame.group_by(day, key.alias("cell")).agg(sums).with_columns(pl.lit(kind).alias("kind"))
        for kind, key in keys.items()
    ]
    return pl.concat(parts, how="diagonal")


def sums_by_day(files: list[Path]) -> pl.DataFrame:
    """The sums per Berlin service day, in date order, as the scorer pools: a Berlin day spread
    over two files is summed across them, and rows of a Berlin day that is not one of the given
    files' days are left out (the first hour of a day whose previous file is not scored)."""
    scored = [path.stem for path in files]
    parts = pl.concat([day_sums(path) for path in sorted(files)], how="diagonal")
    numbers = [name for name in parts.columns if name not in {"day", "kind", "cell"}]
    return (
        parts.group_by("day", "kind", "cell")
        .agg(pl.col(name).sum() for name in numbers)
        .filter(pl.col("day").is_in(scored))
        .sort("day", "kind", "cell")
    )


def pooled(days: pl.DataFrame, numerator: str, denominator: str) -> tuple[float, float, float]:
    """The pooled ratio and its Newey-West interval (lag 3, fixed-b) across days, as the scorer."""
    sums = days[numerator].to_numpy().astype(float)
    counts = days[denominator].to_numpy().astype(float)
    if counts.sum() == 0:
        return (float("nan"), float("nan"), float("nan"))
    estimate = sums.sum() / counts.sum()
    rest = counts.sum() - counts
    without = (sums.sum() - sums) / np.where(rest > 0, rest, np.nan)
    low, high = newey_west(estimate, without, LEVEL)
    return (
        estimate,
        float("nan") if low is None else low,
        float("nan") if high is None else high,
    )


def shown(triple: tuple[float, float, float], scale: float = 1.0, places: int = 2) -> str:
    estimate, low, high = (value * scale for value in triple)
    if np.isnan(estimate):
        return "missing"
    return f"{estimate:.{places}f} ({low:.{places}f} to {high:.{places}f})"


def error_sections(per_day: pl.DataFrame) -> list[str]:
    """The bracket with coverage and feed or plan, what the feed's yes or no
    for 6 minutes does, and cancelled stops as their own slice."""
    bracket = [
        "| slice | cell | questions | feed pairs | coverage | MAE feed, all pairs | pairs, final"
        " after as_of | MAE feed, final after as_of | MAE feed or plan, all questions | MAE plan"
        " where the feed is silent (pairs) |",
        "|" + " --- |" * 10,
    ]
    rates = [
        "| slice | cell | feed says 6 or more (pairs) | of them late or cancelled | feed says less"
        " (pairs) | of them late or cancelled | without cancelled stops: says, says less |",
        "|" + " --- |" * 7,
    ]
    cancelled = [
        "| slice | cell | cancelled stops asked | feed showed cancelled | feed showed 6 or more"
        " | feed silent |",
        "|" + " --- |" * 6,
    ]
    for kind, cells in ORDER.items():
        for cell in cells:
            days = per_day.filter((pl.col("kind") == kind) & (pl.col("cell") == cell)).fill_null(0)
            if days.is_empty():
                continue
            total = {
                name: int(days[name].sum())
                for name in days.columns
                if name not in {"kind", "cell", "day"}
            }
            coverage = share(total["n"], total["questions"])
            bracket.append(
                f"| {kind} | {cell} | {total['questions']:,} | {total['n']:,} | {coverage} |"
                f" {shown(pooled(days, 's', 'n'))} | {total['n_later']:,} |"
                f" {shown(pooled(days, 's_later', 'n_later'))} |"
                f" {shown(pooled(days, 's_fop', 'n_fop'))} |"
                f" {shown(pooled(days, 's_plan', 'n_plan'))} ({total['n_plan']:,}) |"
            )
            rates.append(
                f"| {kind} | {cell} | {total['n_says']:,} |"
                f" {shown(pooled(days, 'y_says', 'n_says'), 100, 1)} % | {total['n_not']:,} |"
                f" {shown(pooled(days, 'y_not', 'n_not'), 100, 1)} % |"
                f" {share(total['y_says_kept'], total['n_says_kept'])},"
                f" {share(total['y_not_kept'], total['n_not_kept'])} |"
            )
            cancelled.append(
                f"| {kind} | {cell} | {total['n_cancelled']:,} |"
                f" {share(total['cancelled_shown'], total['n_cancelled'])} |"
                f" {share(total['cancelled_says'], total['n_cancelled'])} |"
                f" {share(total['cancelled_silent'], total['n_cancelled'])} |"
            )
    return [
        f"Error tables over {per_day['day'].n_unique()} Berlin service days (service_date_berlin,"
        " as the scorer pools; rows of other Berlin days left out), rows in crawl gaps left out;"
        " minutes are the seconds truncated toward zero; 95 % Newey-West intervals across days,"
        " Bartlett lag 3 with fixed-b critical values (the scorer's function). Both the forecasts"
        " and the finals come from IRIS.",
        "",
        *bracket,
        "",
        "The feed's yes or no for 6 minutes late (late: 6 minutes or more, or cancelled):",
        "",
        *rates,
        "",
        "Cancelled stops as their own slice (open at as_of: cancellation not yet known):",
        "",
        *cancelled,
    ]


REFERENCES = (
    (
        "persistence of the current delay",
        ("n_common", "s_common_feed", "s_common_b0"),
        ("n_common_later", "s_common_later_feed", "s_common_later_b0"),
    ),
    (
        "persistence or plan (0 before the train's first stop)",
        ("n_pop", "s_pop_feed", "s_pop_ref"),
        ("n_pop_later", "s_pop_later_feed", "s_pop_later_ref"),
    ),
)


def compare(days: pl.DataFrame, names: tuple[str, str, str]) -> tuple[int, str, str, str, str]:
    """Pairs, MAE of the feed, MAE of the reference, the paired difference (feed minus reference)
    with its interval, and the skill (1 minus the ratio of the two MAEs)."""
    count, feed, reference = names
    with_difference = days.with_columns((pl.col(feed) - pl.col(reference)).alias("difference"))
    feed_mae = pooled(days, feed, count)
    reference_mae = pooled(days, reference, count)
    skill = "missing"
    if reference_mae[0] and not np.isnan(reference_mae[0]):
        skill = f"{100 * (1 - feed_mae[0] / reference_mae[0]):.1f} %"
    return (
        int(days[count].sum()),
        shown(feed_mae),
        shown(reference_mae),
        shown(pooled(with_difference, "difference", count), places=3),
        skill,
    )


def comparison_section(per_day: pl.DataFrame) -> list[str]:
    """The feed against persistence and against persistence or plan, paired on the rows where
    both answer, per minutes bucket and category group: over all pairs, and over the
    pairs whose final came after ``as_of``. Only the second may be quoted: over all pairs about a
    fifth of the rows score the feed against its own last word (its error is 0 there by
    construction)."""
    lines = [
        "The feed against references, paired on the rows where both answer (minutes, 95 %"
        " Newey-West intervals, lag 3, fixed-b). Quote only the rows marked 'final after as_of':"
        " over all pairs the feed is partly scored against its own last word.",
    ]
    for title, everything, later in REFERENCES:
        lines += [
            "",
            f"Against {title}:",
            "",
            "| slice | cell | pairs | rows | MAE feed | MAE reference | feed minus reference |"
            " skill | may be quoted |",
            "|" + " --- |" * 9,
        ]
        for kind in ("all", "minutes ahead", "group"):
            for cell in ORDER[kind]:
                days = per_day.filter((pl.col("kind") == kind) & (pl.col("cell") == cell))
                if days.is_empty():
                    continue
                days = days.fill_null(0)
                for label, names, quotable in (
                    ("all pairs", everything, "no"),
                    ("final after as_of", later, "yes"),
                ):
                    pairs, feed, reference, difference, skill = compare(days, names)
                    lines.append(
                        f"| {kind} | {cell} | {label} | {pairs:,} | {feed} | {reference} |"
                        f" {difference} | {skill} | {quotable} |"
                    )
    return lines


def arrival_only_section(per_day: pl.DataFrame) -> list[str]:
    """Stops where only the arrival is cancelled and the departure runs (the run was cut back and
    starts there) under both outcomes: counted late (the scorer's default, the traveller's view)
    and void (DB's rule; piebro's conversion and the rollups built from it count such a stop as
    served)."""
    lines = [
        "Arrival-only cancellations (the train starts at the stop), and the feed's yes or no for 6"
        " minutes with them counted late and with them void:",
        "",
        "| slice | cell | asked | feed showed 6 or more | counted late: says, says less |"
        " void: says, says less |",
        "|" + " --- |" * 6,
    ]
    for kind in ("all", "minutes ahead", "group"):
        for cell in ORDER[kind]:
            days = per_day.filter((pl.col("kind") == kind) & (pl.col("cell") == cell))
            if days.is_empty():
                continue
            days = days.fill_null(0).with_columns(
                (pl.col("n_says") - pl.col("ao_says")).alias("n_says_void"),
                (pl.col("y_says") - pl.col("ao_says")).alias("y_says_void"),
                (pl.col("n_not") - pl.col("ao_not")).alias("n_not_void"),
                (pl.col("y_not") - pl.col("ao_not")).alias("y_not_void"),
            )
            asked = int(days["ao_says"].sum() + days["ao_not"].sum())
            lines.append(
                f"| {kind} | {cell} | {asked:,} | {share(int(days['ao_says'].sum()), asked)} |"
                f" {shown(pooled(days, 'y_says', 'n_says'), 100, 1)} %,"
                f" {shown(pooled(days, 'y_not', 'n_not'), 100, 1)} % |"
                f" {shown(pooled(days, 'y_says_void', 'n_says_void'), 100, 1)} %,"
                f" {shown(pooled(days, 'y_not_void', 'n_not_void'), 100, 1)} % |"
            )
    return lines


def balanced(days: pl.DataFrame, numerator: str, denominator: str) -> tuple[float, float, float]:
    """The weekday-balanced ratio: each weekday's pooled ratio, averaged with equal weight, and its
    Newey-West interval (lag 3, fixed-b) from the estimate with each day left out once."""
    weekday = np.array([date.fromisoformat(day).weekday() for day in days["day"]])
    sums = days[numerator].to_numpy().astype(float)
    counts = days[denominator].to_numpy().astype(float)

    def estimate(keep: np.ndarray) -> float:
        ratios = [
            sums[keep & (weekday == w)].sum() / counts[keep & (weekday == w)].sum()
            for w in range(7)
            if counts[keep & (weekday == w)].sum() > 0
        ]
        return float(np.mean(ratios)) if ratios else float("nan")

    everything = np.ones(len(sums), dtype=bool)
    value = estimate(everything)
    without = np.array(
        [estimate(everything & (np.arange(len(sums)) != i)) for i in range(len(sums))]
    )
    low, high = newey_west(value, without, LEVEL)
    return (value, float("nan") if low is None else low, float("nan") if high is None else high)


def balance_section(per_day: pl.DataFrame) -> list[str]:
    """Pooled (every pair weighs the same) against weekday-balanced (every weekday weighs the
    same) MAE of the feed, for the main cells."""
    lines = [
        "Pooled against weekday-balanced MAE of the feed (pooled: every pair weighs the same;"
        " weekday-balanced: each weekday's MAE, averaged with equal weight):",
        "",
        "| slice | cell | pooled, all pairs | balanced, all pairs | pooled, final after as_of |"
        " balanced, final after as_of |",
        "|" + " --- |" * 6,
    ]
    for kind in ("all", "minutes ahead", "group"):
        for cell in ORDER[kind]:
            days = per_day.filter((pl.col("kind") == kind) & (pl.col("cell") == cell)).fill_null(0)
            if days.is_empty():
                continue
            lines.append(
                f"| {kind} | {cell} | {shown(pooled(days, 's', 'n'))} |"
                f" {shown(balanced(days, 's', 'n'))} |"
                f" {shown(pooled(days, 's_later', 'n_later'))} |"
                f" {shown(balanced(days, 's_later', 'n_later'))} |"
            )
    return lines


def age_section(files: list[Path]) -> list[str]:
    """Quantiles of the feed value's age, ``as_of`` minus ``feed_known_at``, in whole minutes
    (rounded down) per horizon, from per-day counts so no day is held in memory with another.
    Rows are stored only when a stop's record changed, so this is the time since the last change,
    not since the last poll."""
    age = ((pl.col("as_of") - pl.col("feed_known_at")).dt.total_seconds() // 60).cast(pl.Int64)
    counts = pl.concat(
        [
            pl.scan_parquet(path)
            .filter(
                ~pl.col("crawl_gap")
                & pl.col("feed_known_at").is_not_null()
                & pl.col("service_date_berlin").cast(pl.String).is_in([p.stem for p in files])
            )
            .group_by("horizon_min", age.alias("age"))
            .len()
            .collect()
            for path in sorted(files)
        ]
    )
    table = (
        counts.group_by("horizon_min", "age")
        .agg(pl.col("len").sum())
        .sort("horizon_min", "age")
        .with_columns(
            (
                pl.col("len").cum_sum().over("horizon_min")
                / pl.col("len").sum().over("horizon_min")
            ).alias("cumulative")
        )
    )
    quantiles = (0.1, 0.25, 0.5, 0.75, 0.9)
    summary = (
        table.group_by("horizon_min")
        .agg(
            pl.col("len").sum().alias("values"),
            *(
                pl.col("age").filter(pl.col("cumulative") >= q).first().alias(f"q{int(q * 100)}")
                for q in quantiles
            ),
            (pl.col("len").filter(pl.col("age") >= 30).sum() / pl.col("len").sum()).alias(
                "over_30"
            ),
        )
        .sort("horizon_min")
    )
    lines = [
        "Age of the feed value at as_of in whole minutes: the time since the stop's record last"
        " changed, not since the last poll (rows are stored only on change).",
        "",
        "| minutes ahead | values | 10 % | 25 % | median | 75 % | 90 % | 30 minutes or more |",
        "|" + " --- |" * 8,
    ]
    lines.extend(
        f"| {row['horizon_min']} | {row['values']:,} | {row['q10']} | {row['q25']} |"
        f" {row['q50']} | {row['q75']} | {row['q90']} | {row['over_30']:.1%} |"
        for row in summary.iter_rows(named=True)
    )
    return lines


def piebro_stops(folder: Path, day: date) -> pl.DataFrame | None:
    """Piebro's rail arrivals of the day and the days around it (its service day is the Berlin
    date), keyed by station, train number and planned arrival; keys that repeat are dropped."""
    frames = []
    for offset in (-1, 0, 1):
        moment = day + timedelta(days=offset)
        month = folder / moment.strftime("%Y-%m")
        stops = month / "stops" / f"{moment}.parquet"
        trips = month / "trips" / f"{moment}.parquet"
        if not stops.exists() or not trips.exists():
            continue
        numbers = pl.read_parquet(trips, columns=["trip_key", "train_number", "category_code"])
        frames.append(
            pl.read_parquet(stops, columns=["trip_key", "eva", "scheduled_arrival", "cancelled"])
            .filter(pl.col("scheduled_arrival").is_not_null())
            .join(numbers.filter(pl.col("category_code") != "bus"), on="trip_key")
            .select(
                "eva",
                "train_number",
                pl.col("scheduled_arrival").dt.cast_time_unit("ms"),
                pl.col("cancelled").alias("piebro_cancelled"),
            )
        )
    if not frames:
        return None
    return pl.concat(frames).unique(["eva", "train_number", "scheduled_arrival"], keep="none")


def cancellation_section(folder: Path, manifest: dict, piebro: Path | None) -> list[str]:
    """Per day, stops the archive marks cancelled that piebro does not, and the reverse, among
    the stops both hold (station, train number and planned arrival)."""
    lines = [
        "Cancellations against piebro (arrivals seen in realtime, matched on station, train number"
        " and planned arrival):",
        "",
        "| day | matched | cancelled in both | archive only | piebro only |",
        "|" + " --- |" * 5,
    ]
    if piebro is None:
        return [*lines, "| no piebro folder given | | | | |"]
    totals = [0, 0, 0, 0]
    for entry in manifest["days"]:
        day = date.fromisoformat(entry["service_date"])
        theirs = piebro_stops(piebro, day)
        if theirs is None:
            lines.append(f"| {day} | missing | missing | missing | missing |")
            continue
        first = min(entry["counts"]["horizons_min"])
        ours = (
            pl.scan_parquet(folder / "examples" / entry["output"]["file"])
            .filter(pl.col("horizon_min") == first)
            .select("eva", "train_number", "scheduled_arrival", "cancelled")
            .collect()
            .unique(["eva", "train_number", "scheduled_arrival"], keep="none")
        )
        both = ours.join(theirs, on=["eva", "train_number", "scheduled_arrival"])
        counts = [
            both.height,
            int((both["cancelled"] & both["piebro_cancelled"]).sum()),
            int((both["cancelled"] & ~both["piebro_cancelled"]).sum()),
            int((~both["cancelled"] & both["piebro_cancelled"]).sum()),
        ]
        totals = [a + b for a, b in zip(totals, counts, strict=True)]
        lines.append(f"| {day} | " + " | ".join(f"{value:,}" for value in counts) + " |")
    lines.append("| all | " + " | ".join(f"{value:,}" for value in totals) + " |")
    return lines


def main(folder: Path, piebro: Path | None) -> None:
    manifest = json.loads((folder / "manifest.json").read_text())
    window = manifest["window"]
    first, last = date.fromisoformat(window["first_day"]), date.fromisoformat(window["last_day"])
    totals = manifest["totals"]
    print(
        f"Window {first} to {last}: {window['days']} days {window['weekdays']}, horizons"
        f" {window['horizons_min']} min; {totals['examples']:,} examples,"
        f" {totals['bytes']:,} bytes; {totals['rows_read']:,} archive rows read from"
        f" {totals['member_bytes_read']:,} member bytes; code {manifest['code']['commit']}"
        f" (package files changed: {manifest['code']['package_files_changed']})."
    )
    print()
    print("\n".join(days_table(folder, manifest, piebro)))
    print()
    print("\n".join(horizon_table(manifest)))
    print()
    print("\n".join(gaps_section(folder, manifest)))
    files = [
        folder / "examples" / f"{day}.parquet" for day in manifest["crawl_gaps"]["scored_days"]
    ]
    if files:
        print()
        per_day = sums_by_day(files)
        print("\n".join(error_sections(per_day)))
        print()
        print("\n".join(comparison_section(per_day)))
        print()
        print("\n".join(arrival_only_section(per_day)))
        print()
        print("\n".join(balance_section(per_day)))
        print()
        print("\n".join(age_section(files)))
    print()
    print("\n".join(cancellation_section(folder, manifest, piebro)))


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]) if len(sys.argv) > 2 else None)

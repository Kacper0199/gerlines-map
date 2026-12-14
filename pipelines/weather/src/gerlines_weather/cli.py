"""Command line: ``gerlines-weather <command>``; see pipelines/weather/README.md."""

import argparse
import hashlib
import json
import os
import resource
import sys
import time
import urllib.error
from dataclasses import asdict
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_weather import archive
from gerlines_weather import fetch as fetching
from gerlines_weather.cells import (
    COUNTS,
    GROUPS,
    Context,
    count_arrivals,
    day_cells,
    days_between,
)
from gerlines_weather.curves import Subset, daily, decide, estimate, timetable_change_days
from gerlines_weather.dwd import (
    Grid,
    historical_files,
    historical_site,
    listed_sites,
    parse_site_list,
    read_grid,
    read_product,
    reported_share,
    rolling_max,
)
from gerlines_weather.obs_cli import (
    add_commands,
    command_check,
    command_compare,
    command_load,
    command_pin,
)
from gerlines_weather.obs_cli import command_read as command_read_obs
from gerlines_weather.sources import (
    BASE_VARIABLES,
    BY_NAME,
    CDC,
    CODE,
    DWD_LICENCE,
    GUST,
    GUST_24H,
    GUST_WINDOW_MIN_HOURS,
    HOLIDAYS_API,
    HOLIDAYS_LICENCE,
    SNOW,
    SNOW_NEXT,
    VARIABLES,
    Variable,
)
from gerlines_weather.statements import write as write_statements
from gerlines_weather.stations import LAND_INDEX, busiest, nearest_sites, ranked_sites, read_stada
from gerlines_weather.strata import (
    SEASON_PERIODS,
    calendar_year,
    parse_holidays,
    rule_holidays,
)

OBS_COMMANDS = {
    "load-obs": command_load,
    "check-obs": command_check,
    "read-obs": command_read_obs,
    "compare-obs": command_compare,
    "pin-obs": command_pin,
}
MAX_SHIFT_DAYS = 28
INCOMPLETE_DAY = 0.5
MIN_FINAL_SHARE = 0.8
MAX_SEASON_SPAN_DAYS = 366
WINTER = (12, 1, 2)
SNOW_REPORTED = 0.9


DEFAULT_PERIOD = "half-month"
HISTORY_FIRST = date(2024, 1, 1)
HISTORY_LAST = date(2025, 5, 10)


def suffixed(folder: str, period: str, *, without_timetable_change: bool = False) -> str:
    """``cells`` and ``curves`` for half-month strata, ``cells-month`` and so on otherwise."""
    name = folder if period == DEFAULT_PERIOD else f"{folder}-{period}"
    return f"{name}-without-timetable-change" if without_timetable_change else name


def peak_rss_mb() -> float:
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1 << 20)


def _fetcher(out: Path, env_file: Path | None, licence: str, pause: float) -> fetching.Fetcher:
    agent = fetching.user_agent(env_file, dict(os.environ))
    return fetching.Fetcher(out / "downloads", agent, licence, pause_s=pause)


def _relative(url: str) -> str:
    if url.startswith(CDC):
        return "dwd/" + url.removeprefix(CDC + "/")
    msg = f"unexpected URL {url}"
    raise ValueError(msg)


def weather_window(first: date, last: date) -> tuple[date, date]:
    return first - timedelta(days=MAX_SHIFT_DAYS + 2), last + timedelta(days=1)


def command_sites(args: argparse.Namespace) -> dict:
    counts = [count_arrivals(args.converted, day) for day in days_between(args.first, args.last)]
    arrivals = pl.concat(counts).group_by("eva").agg(pl.col("arrivals").sum())
    stations = read_stada(args.stada)
    chosen = busiest(arrivals, stations, args.per_land).with_columns(
        pl.col("land").replace_strict(LAND_INDEX).cast(pl.Int8).alias("land_index")
    )
    fetcher = _fetcher(args.out, args.env_file, DWD_LICENCE, args.pause)
    weather_first, weather_last = weather_window(args.first, args.last)
    report: dict = {
        "stations": chosen["station"].n_unique(),
        "eva_numbers": chosen.height,
        "per_land": args.per_land,
        "arrivals_all_stations": int(arrivals["arrivals"].sum()),
        "arrivals_matched_to_stada": int(arrivals.join(stations, on="eva")["arrivals"].sum()),
        "arrivals_chosen": int(chosen["arrivals"].sum()),
        "variables": {},
    }
    for variable in BASE_VARIABLES:
        entry = fetcher.fetch(variable.site_list, _relative(variable.site_list))
        listing = fetcher.fetch(variable.folder, _relative(variable.folder) + "index.html")
        with_file = listed_sites((fetcher.folder / listing.path).read_bytes(), variable)
        listed = parse_site_list((fetcher.folder / entry.path).read_bytes())
        sites = [site for site in listed if site.site in with_file]
        mapped = nearest_sites(chosen, sites, variable, weather_first, weather_last)
        chosen = chosen.join(
            mapped.rename({"site": f"{variable.name}_site", "km": f"{variable.name}_km"}),
            on="eva",
        )
        km = mapped.filter(pl.col("site").is_not_null())["km"]
        report["variables"][variable.name] = {
            "sites_listed": len(listed),
            "sites_with_file": len(sites),
            "stations_with_site": int(mapped["site"].is_not_null().sum()),
            "distinct_sites": int(mapped["site"].drop_nulls().n_unique()),
            "km_median": float(km.median()) if len(km) else None,
            "km_p95": float(km.quantile(0.95)) if len(km) else None,
            "km_max": float(km.max()) if len(km) else None,
            "limit_km": variable.max_distance_km,
        }
    plan = args.out / "plan"
    plan.mkdir(parents=True, exist_ok=True)
    chosen.write_csv(plan / "stations.csv")
    report["by_land"] = (
        chosen.group_by("land")
        .agg(
            pl.col("station").n_unique().alias("stations"),
            pl.len().alias("eva_numbers"),
            pl.col("arrivals").sum(),
        )
        .sort("land")
        .to_dicts()
    )
    (plan / "plan.json").write_text(json.dumps(report, indent=2, default=str))
    return report


def read_plan(out: Path) -> pl.DataFrame:
    return pl.read_csv(
        out / "plan" / "stations.csv",
        schema_overrides={"eva": pl.Int32, "land_index": pl.Int8}
        | {f"{v.name}_site": pl.Int32 for v in BASE_VARIABLES},
    )


def holiday_urls(first: date, last: date) -> list[tuple[str, str]]:
    query = f"countryIsoCode=DE&languageIsoCode=EN&validFrom={first}&validTo={last}"
    return [
        (f"{HOLIDAYS_API}/PublicHolidays?{query}", "holidays/public.json"),
        (f"{HOLIDAYS_API}/SchoolHolidays?{query}", "holidays/school.json"),
    ]


def reselect_snow_sites(
    args: argparse.Namespace, plan: pl.DataFrame, fetcher: fetching.Fetcher
) -> dict:
    """Move each station to the nearest site that reports snow depth on most winter days.

    Many precipitation sites never report snow depth, so the nearest site alone leaves stations
    without snow; candidates are tried nearest first within the limit and fetched when needed.
    """
    pinned = fetching.read_manifest(fetcher.folder)
    listing = (fetcher.folder / pinned[SNOW.folder].path).read_bytes()
    with_file = listed_sites(listing, SNOW)
    sites = [
        site
        for site in parse_site_list((fetcher.folder / pinned[SNOW.site_list].path).read_bytes())
        if site.site in with_file
    ]
    weather_first, weather_last = weather_window(args.first, args.last)
    ranked = ranked_sites(plan, sites, SNOW, weather_first, weather_last)
    verdict: dict[int, bool] = {}

    def reports(site: int) -> bool:
        if site not in verdict:
            url = SNOW.site_file(site)
            entry = fetcher.fetch(url, _relative(url))
            frame = read_product(
                (fetcher.folder / entry.path).read_bytes(), SNOW.column, hourly=False
            )
            share = reported_share(frame, args.first, args.last, WINTER)
            verdict[site] = share >= SNOW_REPORTED
        return verdict[site]

    chosen_site, chosen_km = [], []
    for eva in plan["eva"].to_list():
        pick = next(((s, km) for s, km in ranked[int(eva)] if reports(s)), (None, None))
        chosen_site.append(pick[0])
        chosen_km.append(pick[1])
    before = plan["snow_site"]
    plan = plan.with_columns(
        pl.Series("snow_site", chosen_site, dtype=pl.Int32),
        pl.Series("snow_km", chosen_km, dtype=pl.Float64),
    )
    plan.write_csv(args.out / "plan" / "stations.csv")
    return {
        "rule": f"at least {SNOW_REPORTED:.0%} of December to February days with a snow depth",
        "sites_checked": len(verdict),
        "sites_reporting": sum(verdict.values()),
        "stations_moved": int((before.fill_null(-1) != plan["snow_site"].fill_null(-1)).sum()),
        "stations_with_site": int(plan["snow_site"].is_not_null().sum()),
        "km_median": plan["snow_km"].median(),
        "km_max": plan["snow_km"].max(),
    }


def command_fetch(args: argparse.Namespace) -> dict:
    plan = read_plan(args.out)
    fetcher = _fetcher(args.out, args.env_file, DWD_LICENCE, args.pause)
    budget = args.max_mb * 1_000_000
    pinned = list(fetching.read_manifest(fetcher.folder).values())
    files = 0
    missing: list[dict] = []
    for variable in BASE_VARIABLES:
        for site in sorted(plan[f"{variable.name}_site"].drop_nulls().unique().to_list()):
            if fetching.total_bytes(pinned) > budget:
                msg = f"download budget of {args.max_mb} MB reached"
                raise RuntimeError(msg)
            url = variable.site_file(int(site))
            try:
                entry = fetcher.fetch(url, _relative(url))
            except urllib.error.HTTPError as error:
                missing.append({"url": url, "status": error.code})
                continue
            pinned = [p for p in pinned if p.url != url] + [entry]
            files += 1
    snow = reselect_snow_sites(args, plan, fetcher)
    holiday_fetcher = fetching.Fetcher(
        fetcher.folder, fetcher.user_agent, HOLIDAYS_LICENCE, pause_s=args.pause
    )
    holiday_fetcher.requests = fetcher.requests
    first, last = weather_window(args.first, args.last)
    for url, relative in holiday_urls(first, last):
        pinned.append(holiday_fetcher.fetch(url, relative, accept="application/json"))
    manifest = fetching.read_manifest(fetcher.folder)
    return {
        "site_files": files,
        "missing": missing,
        "snow_sites": snow,
        "requests_this_run": holiday_fetcher.requests,
        "manifest_files": len(manifest),
        "manifest_mb": round(fetching.total_bytes(manifest.values()) / 1e6, 2),
    }


def _pinned_paths(folder: Path) -> dict[str, Path]:
    return {
        url: fetching.verified(folder, entry)
        for url, entry in fetching.read_manifest(folder).items()
    }


def historical_paths(folder: Path, variable: Variable, sites: set[int]) -> dict[int, list[Path]]:
    """Pinned ``historical`` files of ``variable`` per site of ``sites``."""
    found: dict[int, list[Path]] = {}
    for url, entry in sorted(fetching.read_manifest(folder).items()):
        site = historical_site(url) if url.startswith(variable.historical_folder) else None
        if site in sites:
            found.setdefault(site, []).append(fetching.verified(folder, entry))
    return found


def weather_grids(
    plan: pl.DataFrame, folder: Path, window: tuple[date, date], historical: tuple[str, ...]
) -> tuple[dict[str, Grid], dict]:
    """Grids of every variable: from the pinned ``recent`` files, or for the variables named in
    ``historical`` from the pinned ``historical`` files (the others then stay empty)."""
    first, last = window
    grids: dict[str, Grid] = {}
    coverage: dict = {}
    paths = None if historical else _pinned_paths(folder)
    for variable in BASE_VARIABLES:
        sites = {int(s) for s in plan[f"{variable.name}_site"].drop_nulls().unique().to_list()}
        if not historical:
            files = [paths[variable.site_file(site)] for site in sorted(sites)]
        elif variable.name in historical:
            by_site = historical_paths(folder, variable, sites)
            files = [path for site in sorted(by_site) for path in by_site[site]]
            coverage[variable.name] = {"sites": len(sites), "sites_with_file": len(by_site)}
        else:
            files = []
        grids[variable.name] = read_grid(variable, files, first, last)
        if historical and variable.name in historical:
            values = grids[variable.name].values
            coverage[variable.name]["values_present_share"] = (
                float((~np.isnan(values)).sum() / (len(sites) * values.shape[1])) if sites else None
            )
    grids[GUST_24H.name] = rolling_max(grids[GUST.name], GUST_24H, GUST_WINDOW_MIN_HOURS)
    snow = grids[SNOW.name]
    grids[SNOW_NEXT.name] = Grid(SNOW_NEXT, snow.origin, snow.sites, snow.values)
    return grids, coverage


def command_cells(args: argparse.Namespace) -> dict:
    plan = read_plan(args.out)
    folder = args.out / "downloads"
    first, last = weather_window(args.first, args.last)
    grids, coverage = weather_grids(plan, folder, (first, last), tuple(args.historical))
    if args.holidays == "rules":
        holidays = rule_holidays(first, last)
    else:
        public, school = (
            (folder / relative).read_bytes() for _, relative in holiday_urls(first, last)
        )
        holidays = parse_holidays(public, school, first, last)
    joined = plan.select(["eva", "land_index", *(f"{v.name}_site" for v in BASE_VARIABLES)])
    context = Context(joined, grids, holidays, args.period)
    report: dict = {
        "shifts": {},
        "historical": list(args.historical),
        "historical_coverage": coverage,
        "holidays": args.holidays,
    }
    for shift in args.shift_days:
        name = args.target or suffixed("cells", args.period)
        target = args.out / name / f"shift{shift}"
        target.mkdir(parents=True, exist_ok=True)
        funnel = []
        month_frames: dict[str, list[pl.DataFrame]] = {}
        for day in days_between(args.first, args.last):
            cells, counts = day_cells(args.converted, day, context, shift_days=shift)
            month_frames.setdefault(day.strftime("%Y-%m"), []).append(cells)
            funnel.append(counts)
            if day.day == 1 or day == args.last:
                print(f"shift {shift}: {day} peak {peak_rss_mb():.0f} MB", file=sys.stderr)
        for month, frames in month_frames.items():
            pl.concat(frames).write_parquet(target / f"{month}.parquet")
        funnel_frame = pl.DataFrame([asdict(f) for f in funnel])
        funnel_frame.write_csv(target / "funnel.csv")
        report["shifts"][shift] = {
            column: int(funnel_frame[column].sum())
            for column in ("stops", "with_arrival", "rail", "selected")
        }
    report["peak_rss_mb"] = round(peak_rss_mb(), 1)
    return report


def analysis_days(
    cells: pl.LazyFrame, *, without_timetable_change: bool, without: tuple[date, ...] = ()
) -> tuple[list, list]:
    """Service days with at least half the median day's planned arrivals and a final time for at
    least 80 % of the planned arrivals that were not cancelled; optionally without the days within
    3 days of the timetable change and without the days of ``without``."""
    totals = (
        cells.filter(pl.col("variable") == 0)
        .group_by("service_date")
        .agg(pl.col(["planned", "cancelled", "observed"]).sum())
        .collect()
    )
    floor = INCOMPLETE_DAY * totals["planned"].median()
    running = pl.col("planned") - pl.col("cancelled")
    incomplete = totals.filter(
        (pl.col("planned") < floor) | (pl.col("observed") < MIN_FINAL_SHARE * running)
    )["service_date"].to_list()
    left_out = set(incomplete)
    if without_timetable_change:
        left_out |= set(timetable_change_days())
    left_out |= set(without)
    days = sorted(day for day in totals["service_date"].to_list() if day not in left_out)
    return days, sorted(left_out)


DECISION_COLUMNS = ("holm_p", "gates_failed", "allowed")


def relative_to_out(path: Path, out: Path) -> str:
    """``path`` relative to the weather folder when it lies inside it, else its name: the run
    report names no machine's folders."""
    try:
        return str(path.resolve().relative_to(out.resolve()))
    except ValueError:
        return path.name


def window_columns(first: str, last: str, days: int) -> list[pl.Expr]:
    return [
        pl.lit(first).alias("window_first"),
        pl.lit(last).alias("window_last"),
        pl.lit(days, dtype=pl.Int64).alias("window_days"),
    ]


def with_stored(
    frame: pl.DataFrame, path: Path | None, variables: set[str], window: tuple[str, str, int]
) -> tuple[pl.DataFrame, int]:
    """The run's rows with their window, joined by the Germany rows of a stored curve table for the
    variables this run leaves out (with that run's window), decided again together, so Holm runs
    over the whole primary set and one table holds every primary row. Returns the table and the
    number of stored rows."""
    ours = frame.drop([c for c in DECISION_COLUMNS if c in frame.columns]).with_columns(
        window_columns(*window)
    )
    if path is None:
        return decide(ours), 0
    run = json.loads((path.parent / "run.json").read_text())
    stored = pl.read_csv(path, infer_schema_length=None).filter(
        (pl.col("scope") == "DE") & ~pl.col("variable").is_in(sorted(variables))
    )
    stored = stored.drop([c for c in DECISION_COLUMNS if c in stored.columns])
    stored = stored.select(
        pl.col(c).cast(ours.schema[c]) if c in ours.schema else pl.col(c) for c in stored.columns
    )
    stored = stored.with_columns(window_columns(run["first_day"], run["last_day"], run["days"]))
    combined = pl.concat([ours, stored], how="diagonal_relaxed")
    return decide(combined), stored.height


def command_curves(args: argparse.Namespace) -> dict:
    started = time.monotonic()
    folders = [args.out / name for name in (args.cells or [suffixed("cells", args.period)])]
    if len(folders) > 1 and not args.calendar_years:
        msg = "several cell folders span several years: add --calendar-years"
        raise SystemExit(msg)
    target = args.out / (
        args.target
        or suffixed("curves", args.period, without_timetable_change=args.without_timetable_change)
    )
    target.mkdir(parents=True, exist_ok=True)

    def files(shift: int) -> list[Path]:
        return sorted(path for f in folders for path in (f / f"shift{shift}").glob("*.parquet"))

    real = pl.scan_parquet(files(0))
    days, left_out = analysis_days(
        real,
        without_timetable_change=args.without_timetable_change,
        without=tuple(args.without_days),
    )
    if (days[-1] - days[0]).days > MAX_SEASON_SPAN_DAYS and not args.calendar_years:
        msg = "the days span more than a year: add --calendar-years"
        raise SystemExit(msg)
    columns = ["service_date", "stratum", "land", "group", "variable", "bin", *COUNTS]

    def loader(shift: int, group: int, code: int) -> pl.DataFrame:
        frame = (
            pl.scan_parquet(files(shift))
            .filter(
                (pl.col("group") == group) & (pl.col("variable") == code) & (pl.col("bin") >= 0)
            )
            .select(columns)
            .collect()
        )
        if not args.calendar_years:
            return frame
        dates = frame["service_date"]
        code_with_year = calendar_year(
            frame["stratum"].to_numpy(),
            dates.dt.year().to_numpy(),
            dates.dt.month().to_numpy(),
            args.period,
        )
        return frame.with_columns(pl.Series("stratum", code_with_year))

    names = args.variables or [v.name for v in VARIABLES]
    frame = estimate(
        loader,
        days,
        (args.replicates, args.seed, args.block_days),
        germany_only=args.germany_only,
        subset=Subset(tuple(CODE[name] for name in names)),
    )
    frame, stored_rows = with_stored(
        frame, args.holm_from, set(names), (str(days[0]), str(days[-1]), len(days))
    )
    frame.write_csv(target / "curves.csv")
    kept = real.filter(pl.col("service_date").is_in(days))
    daily(real).with_columns(pl.col("service_date").is_in(days).not_().alias("left_out")).write_csv(
        target / "days.csv"
    )
    totals = (
        kept.filter(pl.col("variable") == 0)
        .select(pl.col(["planned", "observed", "cancelled"]).sum())
        .collect()
    )
    with_weather = (
        kept.filter(pl.col("bin") >= 0).group_by("variable").agg(pl.col("planned").sum()).collect()
    )
    report = {
        "replicates": args.replicates,
        "seed": args.seed,
        "block_days": args.block_days,
        "season_period": args.period,
        "without_timetable_change": args.without_timetable_change,
        "without_days": [str(day) for day in args.without_days],
        "germany_only": args.germany_only,
        "cells": [f.name for f in folders],
        "variables": names,
        "calendar_years": args.calendar_years,
        "holm_from": None
        if args.holm_from is None
        else {
            "path": relative_to_out(args.holm_from, args.out),
            "sha256": fetching.sha256_of(args.holm_from),
        },
        "holm_family": int(frame["primary"].sum()),
        "stored_rows": stored_rows,
        "days": len(days),
        "first_day": str(days[0]),
        "last_day": str(days[-1]),
        "days_left_out": [str(day) for day in left_out],
        "rows_planned": int(totals["planned"][0]),
        "rows_observed": int(totals["observed"][0]),
        "rows_cancelled": int(totals["cancelled"][0]),
        "rows_with_weather": {
            VARIABLES[row["variable"]].name: int(row["planned"])
            for row in with_weather.sort("variable").iter_rows(named=True)
        },
        "shown_bins": int(frame["shown"].sum()),
        "primary_shown": int((frame["primary"] & frame["shown"]).sum()),
        "allowed": int(frame["allowed"].sum()),
        "groups": list(GROUPS),
        "seconds": round(time.monotonic() - started, 1),
        "peak_rss_mib": round(peak_rss_mb(), 1),
    }
    (target / "run.json").write_text(json.dumps(report, indent=2, default=str))
    return report


def command_history_cost(args: argparse.Namespace) -> dict:
    """Which DWD ``historical`` files the sites of the plan need for 2024-01-01 to 2025-05-10,
    and their size, from the pinned folder listings."""
    plan = read_plan(args.out)
    fetcher = _fetcher(args.out, args.env_file, DWD_LICENCE, args.pause)
    report: dict = {"window": [str(HISTORY_FIRST), str(HISTORY_LAST)], "variables": {}}
    total = 0
    for variable in BASE_VARIABLES:
        listing = fetcher.fetch(
            variable.historical_folder, _relative(variable.historical_folder) + "index.html"
        )
        files = historical_files((fetcher.folder / listing.path).read_bytes(), variable)
        sites = set(plan[f"{variable.name}_site"].drop_nulls().unique().to_list())
        needed = [
            f
            for f in files
            if f.site in sites and f.last >= HISTORY_FIRST and f.first <= HISTORY_LAST
        ]
        size = sum(f.size for f in needed)
        total += size
        report["variables"][variable.name] = {
            "folder": variable.historical_folder,
            "sites_in_plan": len(sites),
            "files": len(needed),
            "sites_without_file": len(sites - {f.site for f in needed}),
            "bytes": size,
            "mb": round(size / 1e6, 1),
        }
    report["total_mb"] = round(total / 1e6, 1)
    return report


def command_archive_arrivals(args: argparse.Namespace) -> dict:
    """Berlin service days of the Bahn-Vorhersage tars at the plan's EVA numbers, in the converted
    layout ``cells`` reads."""
    plan = read_plan(args.out)
    report = archive.convert(
        args.archives, args.target, plan["eva"].to_list(), args.first, args.last
    )
    report["peak_rss_mb"] = round(peak_rss_mb(), 1)
    return report


def command_archive_compare(args: argparse.Namespace) -> dict:
    """Bahn-Vorhersage against piebro on the days both cover, and the archive's monthly coverage."""
    plan = read_plan(args.out)
    report = archive.compare(
        args.converted, args.target, plan["eva"].to_list(), args.first, args.last
    )
    if args.coverage_first is not None:
        report["monthly_coverage"] = archive.monthly_coverage(
            args.target, args.coverage_first, args.coverage_last or args.last
        )
    if args.report is not None:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, indent=2, default=str))
    return report


def command_fetch_historical(args: argparse.Namespace) -> dict:
    """The DWD ``historical`` station files of the plan's sites for the named variables, over the
    weather window of ``--first`` to ``--last``, one request per ``--pause`` seconds, each pinned in
    the manifest. The bytes still to fetch are summed from the pinned folder listings first, and
    nothing is fetched when they exceed ``--max-mb``. Any HTTP error stops the run."""
    plan = read_plan(args.out)
    fetcher = _fetcher(args.out, args.env_file, DWD_LICENCE, args.pause)
    pinned = fetching.read_manifest(fetcher.folder)
    first, last = weather_window(args.first, args.last)
    wanted: list[tuple[Variable, str, int]] = []
    report: dict = {"window": [str(first), str(last)], "variables": {}}
    for name in args.variables:
        variable = BY_NAME[name]
        listing = pinned.get(variable.historical_folder)
        if listing is None:
            msg = f"no pinned listing of {variable.historical_folder}; run history-cost first"
            raise RuntimeError(msg)
        files = historical_files(fetching.verified_bytes(fetcher.folder, listing), variable)
        sites = {int(s) for s in plan[f"{variable.name}_site"].drop_nulls().unique().to_list()}
        needed = [f for f in files if f.site in sites and f.last >= first and f.first <= last]
        wanted += [(variable, variable.historical_folder + f.name, f.size) for f in needed]
        report["variables"][name] = {
            "sites_in_plan": len(sites),
            "files": len(needed),
            "sites_without_file": sorted(sites - {f.site for f in needed}),
            "listed_bytes": sum(f.size for f in needed),
        }
    to_fetch = [(v, url, size) for v, url, size in wanted if url not in pinned]
    budget = args.max_mb * 1_000_000
    report["listed_bytes_to_fetch"] = sum(size for _, _, size in to_fetch)
    if report["listed_bytes_to_fetch"] > budget:
        msg = f"{report['listed_bytes_to_fetch']} bytes to fetch exceed the {args.max_mb} MB budget"
        raise RuntimeError(msg)
    fetched = 0
    for _, url, _ in to_fetch:
        entry = fetcher.fetch(url, _relative(url))
        fetched += entry.bytes
    report["files_fetched"] = len(to_fetch)
    report["bytes_fetched"] = fetched
    report["requests"] = fetcher.requests
    manifest = fetching.read_manifest(fetcher.folder)
    report["manifest_files"] = len(manifest)
    report["manifest_mb"] = round(fetching.total_bytes(manifest.values()) / 1e6, 2)
    return report


def command_statements(args: argparse.Namespace) -> dict:
    """The served artefact of the statements the method allows (docs/weather-delay.md)."""
    path = write_statements(args.out, args.target, args.curves)
    data = path.read_bytes()
    document = json.loads(data)
    return {
        "file": str(path),
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "statements": len(document["statements"]),
        "not_shown_primary": len(document["notShown"]["primary"]),
        "inputs": document["inputs"],
    }


def window(command: argparse.ArgumentParser) -> None:
    command.add_argument("--first", type=date.fromisoformat, default=date(2025, 11, 1))
    command.add_argument("--last", type=date.fromisoformat, default=date(2026, 10, 31))
    command.add_argument("--out", type=Path, required=True, help="data/weather")


def add_curves(commands: argparse._SubParsersAction) -> None:
    curves = commands.add_parser("curves", help="adjusted differences with their intervals")
    window(curves)
    curves.add_argument("--period", choices=SEASON_PERIODS, default=DEFAULT_PERIOD)
    curves.add_argument("--replicates", type=int, default=400)
    curves.add_argument("--seed", type=int, default=20261112)
    curves.add_argument("--block-days", type=int, default=7)
    curves.add_argument("--without-timetable-change", action="store_true")
    curves.add_argument("--germany-only", action="store_true", help="only the Germany rows")
    curves.add_argument(
        "--cells",
        nargs="+",
        default=None,
        help="folder names under --out whose cells are pooled (default cells)",
    )
    curves.add_argument("--target", default=None, help="folder name under --out (default curves)")
    curves.add_argument(
        "--variables",
        nargs="+",
        default=None,
        choices=[v.name for v in VARIABLES],
        help="only these variables",
    )
    curves.add_argument(
        "--holm-from",
        type=Path,
        default=None,
        help="a curve table whose primary rows of the variables not run join the Holm family",
    )
    curves.add_argument(
        "--without-days",
        nargs="+",
        type=date.fromisoformat,
        default=[],
        help="service days left out (a sensitivity run)",
    )
    curves.add_argument(
        "--calendar-years",
        action="store_true",
        help="strata hold the year as well, so each half month of each year is its own",
    )


def add_second_year(commands: argparse._SubParsersAction) -> None:
    historical = commands.add_parser(
        "fetch-historical", help="DWD historical station files of the plan's sites"
    )
    window(historical)
    historical.add_argument(
        "--variables", nargs="+", required=True, choices=[v.name for v in BASE_VARIABLES]
    )
    historical.add_argument("--env-file", type=Path, default=None)
    historical.add_argument("--pause", type=float, default=1.0)
    historical.add_argument("--max-mb", type=float, default=300.0)

    arrivals = commands.add_parser(
        "archive-arrivals", help="planned rail arrivals from the Bahn-Vorhersage tars"
    )
    window(arrivals)
    arrivals.add_argument("--archives", type=Path, required=True, help="folder with <year>.tar")
    arrivals.add_argument("--target", type=Path, required=True, help="converted folder to write")

    compare = commands.add_parser(
        "archive-compare", help="Bahn-Vorhersage against piebro on the days both cover"
    )
    window(compare)
    compare.add_argument("--converted", type=Path, required=True, help="data/backfill/piebro")
    compare.add_argument(
        "--target", type=Path, required=True, help="the archive's converted folder"
    )
    compare.add_argument("--coverage-first", type=date.fromisoformat, default=None)
    compare.add_argument("--coverage-last", type=date.fromisoformat, default=None)
    compare.add_argument("--report", type=Path, default=None)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="gerlines-weather", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    sites = commands.add_parser(
        "sites", help="busiest stations per Land and their nearest DWD sites"
    )
    window(sites)
    sites.add_argument("--converted", type=Path, required=True, help="data/backfill/piebro")
    sites.add_argument("--stada", type=Path, required=True, help="StaDa full list JSON")
    sites.add_argument("--per-land", type=int, default=40)
    sites.add_argument("--env-file", type=Path, default=None)
    sites.add_argument("--pause", type=float, default=0.3)

    fetch = commands.add_parser("fetch", help="station files of the planned sites and holidays")
    window(fetch)
    fetch.add_argument("--env-file", type=Path, default=None)
    fetch.add_argument("--pause", type=float, default=0.3)
    fetch.add_argument("--max-mb", type=float, default=300.0)

    cells = commands.add_parser("cells", help="arrivals joined to weather, summed to cells")
    window(cells)
    cells.add_argument("--converted", type=Path, required=True, help="data/backfill/piebro")
    cells.add_argument("--shift-days", type=int, nargs="+", default=[0, MAX_SHIFT_DAYS])
    cells.add_argument("--period", choices=SEASON_PERIODS, default=DEFAULT_PERIOD)
    cells.add_argument(
        "--historical",
        nargs="*",
        default=[],
        choices=[v.name for v in BASE_VARIABLES],
        help="variables read from the pinned historical files; the others stay empty",
    )
    cells.add_argument("--holidays", choices=("openholidays", "rules"), default="openholidays")
    cells.add_argument("--target", default=None, help="folder name under --out (default cells)")

    add_curves(commands)

    history = commands.add_parser(
        "history-cost", help="DWD historical files a second year would need, with sizes"
    )
    window(history)
    history.add_argument("--env-file", type=Path, default=None)
    history.add_argument("--pause", type=float, default=0.3)

    statements = commands.add_parser(
        "statements", help="the served artefact of the statements allowed on screen"
    )
    statements.add_argument("--out", type=Path, required=True, help="data/weather")
    statements.add_argument(
        "--target", type=Path, required=True, help="folder that receives weather-delay.json"
    )
    statements.add_argument(
        "--curves", default="curves", help="the curve folder under --out (curves-second-year)"
    )

    add_second_year(commands)

    figures = commands.add_parser("figures", help="figures from the curve tables")
    window(figures)
    add_commands(commands)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.command == "figures":
        from gerlines_weather.figures import draw_all  # noqa: PLC0415

        result = draw_all(args.out)
    else:
        handler = {
            "sites": command_sites,
            "fetch": command_fetch,
            "cells": command_cells,
            "curves": command_curves,
            "history-cost": command_history_cost,
            "statements": command_statements,
            "archive-arrivals": command_archive_arrivals,
            "fetch-historical": command_fetch_historical,
            "archive-compare": command_archive_compare,
            **OBS_COMMANDS,
        }[args.command]
        result = handler(args)
    code = int(result.pop("exit_code", 0)) if isinstance(result, dict) else 0
    print(json.dumps(result, indent=2, default=str))
    return code


if __name__ == "__main__":
    raise SystemExit(main())

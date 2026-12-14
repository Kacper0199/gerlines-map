"""The history commands of ``gerlines-weather``: ``load-obs``, ``check-obs``, ``read-obs`` and
``compare-obs``. They need ``DATABASE_URL`` naming the target database; there is no default."""

import argparse
import json
import os
import resource
import sys
import time
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path

import psycopg

from gerlines_weather import compare
from gerlines_weather import fetch as fetching
from gerlines_weather.history import load_observations
from gerlines_weather.obs_checks import check_observations
from gerlines_weather.pin import PAUSE_S, pin_files, wanted
from gerlines_weather.read import (
    ATTRIBUTION,
    Place,
    file_entry,
    local_hour_stamps,
    raw_line,
    read_hour,
)
from gerlines_weather.sources import DWD_LICENCE

APPLICATION = "gerlines-weather"
EXTRA_STATIONS = ("Eibsee", "Neustadt, Hauptbahnhof")
EIBSEE_SITES = (1550, 5792)
BAND_EXTRA = 10


class MissingDatabaseUrlError(RuntimeError):
    """A database command was started without DATABASE_URL."""


def database_url(environ: dict[str, str]) -> str:
    url = environ.get("DATABASE_URL", "").strip()
    if not url:
        msg = "this command needs DATABASE_URL naming the target database; there is no default"
        raise MissingDatabaseUrlError(msg)
    return url


def _connect() -> psycopg.Connection:
    return psycopg.connect(database_url(dict(os.environ)), application_name=APPLICATION)


def peak_rss_mb() -> float:
    return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1 << 20), 1)


def _write(report: dict, path: Path | None) -> None:
    if path is not None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(report, indent=2, ensure_ascii=False, default=str) + "\n")


def command_load(args: argparse.Namespace) -> dict:
    started = time.monotonic()

    def log(step: str) -> None:
        print(f"{time.monotonic() - started:7.1f} s  {step}", file=sys.stderr, flush=True)

    with _connect() as conn:
        report = load_observations(conn, args.out / "downloads", args.feed_version, log).as_dict()
    report["seconds"] = round(time.monotonic() - started, 1)
    report["peak_rss_mb"] = peak_rss_mb()
    _write(report, args.report)
    report.pop("without_pinned_file")
    refused = sum(len(p["files_refused"]) for p in report["products"].values())
    report["exit_code"] = 1 if refused else 0
    return report


def command_pin(args: argparse.Namespace) -> dict:
    started = time.monotonic()
    folder = args.out / "downloads"
    manifest = fetching.read_manifest(folder)
    with _connect() as conn, conn.cursor() as cur:
        files = wanted(cur, args.feed_version, manifest)
    agent = fetching.user_agent(args.env_file, dict(os.environ))
    fetcher = fetching.Fetcher(folder, agent, DWD_LICENCE, pause_s=PAUSE_S)
    report = asdict(pin_files(fetcher, files, int(args.max_mb * 1_000_000)))
    report["files_wanted"] = len(files)
    report["seconds"] = round(time.monotonic() - started, 1)
    _write(report, args.report)
    report["without_file"] = len(report["without_file"])
    report["exit_code"] = (
        2 if report["stopped"] and "budget" not in report["stopped"]["reason"] else 0
    )
    return report


def command_check(args: argparse.Namespace) -> dict:
    started = time.monotonic()
    with _connect() as conn:
        report = check_observations(conn, args.out / "downloads")
    report["seconds"] = round(time.monotonic() - started, 1)
    report["peak_rss_mb"] = peak_rss_mb()
    _write(report, args.report)
    return {
        "pairs": report["pairs"],
        "gaps": {
            name: {k: v for k, v in gap.items() if k != "above_2_percent"}
            | {"above_2_percent": len(gap["above_2_percent"])}
            for name, gap in report["gaps"].items()
        },
        "ranges": {
            name: {k: v for k, v in r.items() if k != "outside_examples"}
            for name, r in report["ranges"].items()
        },
        "duplicates_in_table": report["duplicates_in_table"],
        "files_with_repeated_stamps": len(report["files_with_repeated_stamps"]),
        "missing_vs_dwd": report["missing_vs_dwd"],
        "stale": {name: len(rows) for name, rows in report["stale"].items()},
        "seconds": report["seconds"],
        "peak_rss_mb": report["peak_rss_mb"],
    }


def _hours(args: argparse.Namespace) -> list[tuple[str, datetime]]:
    if args.hour is not None:
        hour = datetime.fromisoformat(args.hour)
        return [("utc", hour if hour.tzinfo else hour.replace(tzinfo=UTC))]
    local = datetime.fromisoformat(args.local)
    return [
        (f"local {local:%Y-%m-%d %H}:00", stamp)
        for stamp in local_hour_stamps(local.date(), local.hour)
    ]


def command_read(args: argparse.Namespace) -> dict:
    folder = args.out / "downloads"
    as_of = datetime.fromisoformat(args.as_of) if args.as_of else None
    out: dict = {"stop_place_id": args.stop_place, "readings": []}
    with _connect() as conn:
        name = conn.execute(
            "SELECT name FROM stop_place WHERE stop_place_id = %s", (args.stop_place,)
        ).fetchone()
        out["name"] = name[0] if name else None
        for label, stamp in _hours(args):
            for reading in read_hour(conn, Place(args.feed_version, args.stop_place), stamp, as_of):
                entry = {"hour": label, "obs_hour": str(stamp), **asdict(reading)}
                if reading.file_id is not None:
                    url, sha256, _ = file_entry(conn, reading.file_id)
                    product = "snow_depth" if reading.parameter == "snow_depth_cm" else None
                    hourly = product is None
                    entry["file"] = url
                    entry["raw_line"] = raw_line(
                        folder, url, sha256, reading.observed_at, hourly=hourly
                    )
                if reading.status == "value":
                    entry["attribution"] = ATTRIBUTION
                out["readings"].append(entry)
    return out


def command_compare(args: argparse.Namespace) -> dict:
    started = time.monotonic()
    agent = fetching.user_agent(args.env_file, dict(os.environ))
    hours = compare.stamps(compare.DAYS)
    with _connect() as conn:
        busiest = compare.busiest(conn, args.feed_version, args.stations)
        extras = compare.stations_named(conn, args.feed_version, list(EXTRA_STATIONS))
        pairs = compare.band_pairs(conn, args.feed_version, hours)
        temperature_pairs = sorted(
            (p for p in pairs if p["parameter_group"] == "temperature" and p["hours_both"]),
            key=lambda p: -(p["mean_abs_diff"] or 0),
        )
        known = {s.stop_place_id for s in busiest} | {s.stop_place_id for s in extras}
        band_extra_ids = [
            p["stop_place_id"]
            for p in temperature_pairs[:BAND_EXTRA]
            if p["stop_place_id"] not in known
        ]
        band_extra = [
            s
            for s in compare.stations_named(
                conn,
                args.feed_version,
                [p["name"] for p in temperature_pairs[:BAND_EXTRA]],
            )
            if s.stop_place_id in band_extra_ids
        ]
        top = {s.stop_place_id for s in busiest}
        stations = busiest + [s for s in extras if s.stop_place_id not in top] + band_extra
        by_id = {s.stop_place_id: s for s in stations}
        ours = compare.our_readings(conn, args.feed_version, stations, hours)
        band_temp = [p for p in temperature_pairs if p["stop_place_id"] in by_id]
        site_ids = sorted({p[k] for p in band_temp for k in ("band_site_id", "nearest_site_id")})
        series: dict[tuple[int, datetime], float] = {
            (site, at): float(value)
            for site, at, value in conn.execute(
                """SELECT site_id, obs_hour, temperature_c FROM weather_obs_hour
                    WHERE site_id = ANY(%s) AND obs_hour = ANY(%s)
                      AND temperature_c IS NOT NULL""",
                (site_ids, hours),
            ).fetchall()
        }
    statuses: dict[str, dict[str, int]] = {}
    for (place, _, parameter), reading in ours.items():
        if place in {s.stop_place_id for s in busiest}:
            counts = statuses.setdefault(parameter, {})
            counts[reading["status"]] = counts.get(reading["status"], 0) + 1
    meteo = fetching.Fetcher(args.answers, agent, compare.OPEN_METEO_LICENCE)
    meteo.pause_s = compare.OPEN_METEO_PAUSE_S
    om_values, elevations, om_urls = compare.fetch_open_meteo(meteo, stations, compare.DAYS)
    banded_busiest = [
        by_id[p["stop_place_id"]]
        for p in temperature_pairs
        if p["stop_place_id"] in {s.stop_place_id for s in busiest}
    ][: compare.BRIGHT_SKY_BANDED]
    sample = []
    for station in (
        busiest[: compare.BRIGHT_SKY_BUSIEST]
        + banded_busiest
        + [by_id[s.stop_place_id] for s in extras]
    ):
        if station not in sample:
            sample.append(station)
    sky = fetching.Fetcher(args.answers, agent, compare.BRIGHT_SKY_LICENCE)
    sky.pause_s = compare.BRIGHT_SKY_PAUSE_S
    sky.requests = 1
    bs_values, bs_urls = compare.fetch_bright_sky(sky, sample, compare.DAYS)
    eibsee_sites = compare.fetch_bright_sky_sites(sky, list(EIBSEE_SITES), compare.DAYS)
    for pair in band_temp:
        place = pair["stop_place_id"]
        for role, site in (("band", pair["band_site_id"]), ("nearest", pair["nearest_site_id"])):
            diffs = [
                series[(site, at)] - om_values[(place, at, "temperature_c")]
                for at in hours
                if (site, at) in series and (place, at, "temperature_c") in om_values
            ]
            pair[f"open_meteo_mae_{role}"] = (
                round(sum(abs(d) for d in diffs) / len(diffs), 2) if diffs else None
            )
    garmisch, zugspitze = (eibsee_sites.get(site, {}) for site in EIBSEE_SITES)
    common = [at for at in hours if at in garmisch and at in zugspitze]
    report = {
        "days": [str(d) for d in compare.DAYS],
        "hours": len(hours),
        "stations": {
            "busiest": len(busiest),
            "extra": [s.name for s in stations[len(busiest) :]],
            "busiest_calls_range": [busiest[-1].calls, busiest[0].calls] if busiest else None,
        },
        "our_status_counts_busiest": statuses,
        "open_meteo": {
            "requests": len(om_urls),
            "locations": len(stations),
            **compare.against_open_meteo(ours, om_values, by_id, elevations),
        },
        "bright_sky": {
            "requests": len(bs_urls) + len(EIBSEE_SITES),
            "stations": [s.name for s in sample],
            **compare.against_bright_sky(ours, bs_values, by_id),
        },
        "band_vs_nearest": {
            "temperature_pairs_with_data": len([p for p in temperature_pairs if p["hours_both"]]),
            "gust_pairs_with_data": sum(
                1 for p in pairs if p["parameter_group"] == "gust" and p["hours_both"]
            ),
            "largest_temperature": [p for p in temperature_pairs if p["hours_both"]][:10],
            "largest_gust": sorted(
                (p for p in pairs if p["parameter_group"] == "gust" and p["hours_both"]),
                key=lambda p: -(p["mean_abs_diff"] or 0),
            )[:5],
        },
        "eibsee": {
            "bright_sky_hours_both": len(common),
            "mean_garmisch_minus_zugspitze_c": (
                round(sum(garmisch[a] - zugspitze[a] for a in common) / len(common), 2)
                if common
                else None
            ),
            "range_garmisch_c": [min(garmisch.values()), max(garmisch.values())]
            if garmisch
            else None,
            "range_zugspitze_c": (
                [min(zugspitze.values()), max(zugspitze.values())] if zugspitze else None
            ),
        },
        "answers": str(args.answers),
        "seconds": round(time.monotonic() - started, 1),
        "peak_rss_mb": peak_rss_mb(),
    }
    _write(report, args.report)
    return report


def add_commands(commands: argparse._SubParsersAction) -> None:
    def common(command: argparse.ArgumentParser) -> None:
        command.add_argument("--out", type=Path, required=True, help="data/weather")
        command.add_argument("--report", type=Path, default=None, help="write the report as JSON")

    load = commands.add_parser(
        "load-obs", help="fill weather_obs_hour and weather_obs_day from the pinned files"
    )
    common(load)
    load.add_argument("--feed-version", type=int, required=True)

    check = commands.add_parser("check-obs", help="gaps, ranges, repeated stamps, newest values")
    common(check)

    read = commands.add_parser("read-obs", help="a stop place's weather with the raw file lines")
    read.add_argument("--out", type=Path, required=True, help="data/weather")
    read.add_argument("--feed-version", type=int, required=True)
    read.add_argument("--stop-place", required=True, help="stop place id (uuid)")
    when = read.add_mutually_exclusive_group(required=True)
    when.add_argument("--hour", help="DWD hour stamp in UTC, for example 2025-11-20T12:00+00:00")
    when.add_argument(
        "--local", help="local hour start in Europe/Berlin, for example 2025-10-26T02"
    )
    read.add_argument("--as-of", default=None, help="refuse rows produced after this instant")

    pin = commands.add_parser(
        "pin-obs", help="pin the station files of serving sites that have none, one a second"
    )
    common(pin)
    pin.add_argument("--feed-version", type=int, required=True)
    pin.add_argument("--env-file", type=Path, default=None)
    pin.add_argument("--max-mb", type=float, default=150.0)

    comparison = commands.add_parser(
        "compare-obs", help="our read against Bright Sky and Open-Meteo for six days"
    )
    common(comparison)
    comparison.add_argument("--feed-version", type=int, required=True)
    comparison.add_argument("--stations", type=int, default=300)
    comparison.add_argument("--answers", type=Path, required=True, help="the recorded answers")
    comparison.add_argument("--env-file", type=Path, default=None)

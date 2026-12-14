"""Command line: ``gerlines-signals <command>``; see pipelines/signals/README.md."""

import argparse
import json
import os
import resource
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

import psycopg

from gerlines_common import project_paths, user_agent_from_env
from gerlines_signals import __version__
from gerlines_signals.build import BuildError, Elevation, Release, build_reference
from gerlines_signals.cells import CellError
from gerlines_signals.checks import Vg250Municipalities, cap_areas, resolve_cells, vg250_check
from gerlines_signals.elevation import Terrain, archive_lookup, file_sha256
from gerlines_signals.fetch import (
    FetchError,
    fetch_reference,
    latest_release,
    read_manifest,
    urllib_get,
)
from gerlines_signals.report import reference_report
from gerlines_signals.sites import SiteListError

APPLICATION = f"gerlines-signals/{__version__}"
REFERENCE_FOLDER = Path("inputs") / "dwd-reference"
DEM_ARCHIVE = Path("rail_graph") / "dem" / "mapterhorn-z12-de.pmtiles"
DEM_SOURCE = "mapterhorn-z12"
VG250_ARCHIVE = Path("geo") / "bkg-vg250" / "vg250_01-01.utm32s.gpkg.ebenen.zip"


class MissingDatabaseError(SystemExit):
    """A database command was started without DATABASE_URL."""


def database_url(environ: dict[str, str]) -> str:
    url = environ.get("DATABASE_URL", "").strip()
    if not url:
        msg = "this command needs DATABASE_URL naming the target database; there is no default"
        raise MissingDatabaseError(msg)
    return url


def peak_rss_mb() -> float:
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return round(peak / (1024 * 1024 if sys.platform == "darwin" else 1024), 1)


def _download(folder: Path) -> dict:
    get = urllib_get(user_agent_from_env(__version__))
    fetch_reference(folder, get, datetime.now(UTC), APPLICATION)
    return read_manifest(folder)


def cmd_fetch_reference(args: argparse.Namespace) -> int:
    folder = args.out or args.data / REFERENCE_FOLDER / datetime.now(UTC).date().isoformat()
    manifest = _download(folder)
    summary = [
        {k: entry.get(k) for k in ("name", "bytes", "sha256", "release_date", "features")}
        for entry in manifest["files"]
    ]
    print(json.dumps({"folder": str(folder), "files": summary}, indent=2, ensure_ascii=False))
    return 0


def _release(args: argparse.Namespace) -> Release:
    if args.inputs is not None:
        return Release(args.inputs, read_manifest(args.inputs))
    found = latest_release(args.data / REFERENCE_FOLDER)
    if found is None or args.download:
        folder = args.data / REFERENCE_FOLDER / datetime.now(UTC).date().isoformat()
        return Release(folder, _download(folder))
    return Release(found, read_manifest(found))


def _dem(args: argparse.Namespace) -> Path | None:
    if args.no_dem:
        return None
    path = args.dem or args.data / DEM_ARCHIVE
    if not path.is_file():
        msg = f"no DEM archive at {path}; pass --dem <pmtiles> or --no-dem"
        raise SystemExit(msg)
    return path


def cmd_reference_areas(args: argparse.Namespace) -> int:
    started = time.monotonic()
    release = _release(args)
    dem_path = _dem(args)
    url = database_url(dict(os.environ))
    dem_record = None

    def log(step: str) -> None:
        print(f"{time.monotonic() - started:7.1f} s  {step}", file=sys.stderr, flush=True)

    with psycopg.connect(url, application_name=APPLICATION) as conn:
        if dem_path is None:
            result = build_reference(conn, args.feed_version, release, None, log)
        else:
            dem_record = {
                "path": str(dem_path),
                "bytes": dem_path.stat().st_size,
                "sha256": file_sha256(dem_path),
            }
            log("DEM hashed")
            with dem_path.open("rb") as handle:
                terrain = Terrain(archive_lookup(handle))
                elevation = Elevation(terrain.heights, DEM_SOURCE, dem_record["sha256"])
                result = build_reference(conn, args.feed_version, release, elevation, log)
            dem_record["tiles_read"] = terrain.tiles_read
        report = reference_report(conn, result, args.feed_version, release, dem_record)
        log("report")
        vg250 = None if args.no_vg250 else args.vg250 or args.data / VG250_ARCHIVE
        if vg250 is not None and vg250.is_file():
            municipalities = Vg250Municipalities(vg250)
            report["vg250_check"] = {
                "archive": str(vg250),
                **vg250_check(conn, args.feed_version, municipalities),
            }
            log("VG250 check")
    report["seconds"] = round(time.monotonic() - started, 1)
    report["peak_rss_mb"] = peak_rss_mb()
    text = json.dumps(report, indent=2, ensure_ascii=False, default=str)
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(text + "\n", encoding="utf-8")
    print(
        json.dumps(
            {
                key: report[key]
                for key in (
                    "feed_version_id",
                    "places",
                    "relations",
                    "exactly_one_municipality_cell",
                    "municipality_overlap",
                    "municipality_nearest",
                    "municipality_none",
                    "seconds",
                    "peak_rss_mb",
                )
            },
            indent=2,
            default=str,
        )
    )
    return 0


def cmd_check_warning_cells(args: argparse.Namespace) -> int:
    url = database_url(dict(os.environ))
    areas = [area for path in args.zips for area in cap_areas(path.read_bytes())]
    with psycopg.connect(url, application_name=APPLICATION) as conn:
        result = resolve_cells(conn, areas)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="gerlines-signals", description=__doc__)
    parser.add_argument("--data", type=Path, default=None, help="data folder (default <root>/data)")
    commands = parser.add_subparsers(dest="command", required=True)

    fetch = commands.add_parser("fetch-reference", help="download the DWD reference files once")
    fetch.add_argument("--out", type=Path, default=None, help="target folder")
    fetch.set_defaults(func=cmd_fetch_reference)

    build = commands.add_parser(
        "reference-areas", help="warn cells and weather sites for the stop places of a feed version"
    )
    build.add_argument("--feed-version", type=int, required=True)
    build.add_argument("--inputs", type=Path, default=None, help="release folder with SOURCE.json")
    build.add_argument("--download", action="store_true", help="fetch a new release first")
    build.add_argument("--dem", type=Path, default=None, help="Mapterhorn PMTiles extract")
    build.add_argument("--no-dem", action="store_true", help="leave stop place heights empty")
    build.add_argument("--vg250", type=Path, default=None, help="BKG VG250 archive for the check")
    build.add_argument("--no-vg250", action="store_true", help="skip the VG250 check")
    build.add_argument("--report", type=Path, default=None, help="write the full report as JSON")
    build.set_defaults(func=cmd_reference_areas)

    check = commands.add_parser(
        "check-warning-cells", help="look up the warn cells of DWD CAP zips in the area table"
    )
    check.add_argument("zips", type=Path, nargs="+")
    check.set_defaults(func=cmd_check_warning_cells)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.data is None:
        args.data = project_paths().data
    try:
        return args.func(args)
    except CellError as error:
        print(f"gerlines-signals: a warn cell file is not usable: {error}", file=sys.stderr)
        return 2
    except SiteListError as error:
        print(f"gerlines-signals: a DWD site list is not usable: {error}", file=sys.stderr)
        return 2
    except (BuildError, FetchError) as error:
        print(f"gerlines-signals: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

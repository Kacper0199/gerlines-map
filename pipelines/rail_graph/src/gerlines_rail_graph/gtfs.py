"""Streaming reads of a GTFS zip: only the columns and rows the shape comparison needs."""

import csv
import io
import re
import sys
import zipfile
from collections import defaultdict
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import date
from pathlib import Path


def rows(zip_path: Path, member: str) -> Iterator[dict[str, str]]:
    """Rows of ``member`` from a GTFS zip, or from a folder holding the unpacked feed."""
    if zip_path.is_dir():
        with (zip_path / member).open(encoding="utf-8-sig", newline="") as text:
            yield from csv.DictReader(text)
        return
    with zipfile.ZipFile(zip_path) as archive, archive.open(member) as raw:
        yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))


GTFS_TIME = re.compile(r"([0-9]{1,3}):([0-5][0-9]):([0-5][0-9])")


def gtfs_seconds(value: str) -> int | None:
    """Seconds of a GTFS ``H:MM:SS`` time, past 24 h included; None for anything else."""
    match = GTFS_TIME.fullmatch(value)
    if match is None:
        return None
    hours, minutes, seconds = (int(part) for part in match.groups())
    return hours * 3600 + minutes * 60 + seconds


@dataclass(frozen=True, slots=True)
class Stop:
    name: str
    lat: float
    lon: float


@dataclass(frozen=True, slots=True)
class Route:
    route_type: int
    short_name: str
    agency_id: str


@dataclass(frozen=True, slots=True)
class Trip:
    route_id: str
    service_id: str
    shape_id: str
    short_name: str
    headsign: str
    direction_id: str = ""


def read_stops(zip_path: Path) -> dict[str, Stop]:
    return {
        r["stop_id"]: Stop(r["stop_name"], float(r["stop_lat"]), float(r["stop_lon"]))
        for r in rows(zip_path, "stops.txt")
        if r["stop_lat"] and r["stop_lon"]
    }


def read_routes(zip_path: Path) -> dict[str, Route]:
    return {
        r["route_id"]: Route(int(r["route_type"]), r["route_short_name"], r["agency_id"])
        for r in rows(zip_path, "routes.txt")
    }


def read_trips(zip_path: Path) -> dict[str, Trip]:
    return {
        r["trip_id"]: Trip(
            r["route_id"],
            r["service_id"],
            r["shape_id"],
            r["trip_short_name"],
            r["trip_headsign"],
            r.get("direction_id", ""),
        )
        for r in rows(zip_path, "trips.txt")
    }


def active_services(zip_path: Path, day: date) -> set[str]:
    key = day.strftime("%Y%m%d")
    weekday = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")[
        day.weekday()
    ]
    active = {
        r["service_id"]
        for r in rows(zip_path, "calendar.txt")
        if r["start_date"] <= key <= r["end_date"] and r[weekday] == "1"
    }
    for r in rows(zip_path, "calendar_dates.txt"):
        if r["date"] != key:
            continue
        if r["exception_type"] == "1":
            active.add(r["service_id"])
        elif r["exception_type"] == "2":
            active.discard(r["service_id"])
    return active


def _stderr(line: str) -> None:
    print(line, file=sys.stderr, flush=True)


def read_stop_times(
    zip_path: Path, trip_ids: set[str], log: Callable[[str], None] = _stderr
) -> dict[str, list[tuple[str, int, int]]]:
    """Per trip, (stop_id, arrival s, departure s) in stop_sequence order.

    A trip with a stop that has no readable time is left out, and their count is logged.
    """
    found: dict[str, list[tuple[int, str, int, int]]] = defaultdict(list)
    unreadable: set[str] = set()
    for r in rows(zip_path, "stop_times.txt"):
        if r["trip_id"] in trip_ids:
            arrival = gtfs_seconds(r["arrival_time"])
            departure = gtfs_seconds(r["departure_time"])
            arrival = departure if arrival is None else arrival
            departure = arrival if departure is None else departure
            if arrival is None or departure is None:
                unreadable.add(r["trip_id"])
                continue
            found[r["trip_id"]].append((int(r["stop_sequence"]), r["stop_id"], arrival, departure))
    if unreadable:
        trips = "trip" if len(unreadable) == 1 else "trips"
        log(f"stop_times: {len(unreadable)} {trips} left out for a stop without a readable time")
    return {
        trip: [(s, a, d) for _, s, a, d in sorted(stops)]
        for trip, stops in found.items()
        if trip not in unreadable
    }


def read_shapes(zip_path: Path, shape_ids: set[str]) -> dict[str, list[tuple[float, float]]]:
    """Per shape, (lon, lat) in shape_pt_sequence order."""
    found: dict[str, list[tuple[int, float, float]]] = defaultdict(list)
    for r in rows(zip_path, "shapes.txt"):
        if r["shape_id"] in shape_ids:
            found[r["shape_id"]].append(
                (int(r["shape_pt_sequence"]), float(r["shape_pt_lon"]), float(r["shape_pt_lat"]))
            )
    return {
        shape: [(lon, lat) for _, lon, lat in sorted(points)] for shape, points in found.items()
    }

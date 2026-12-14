"""Read a stop place's weather through ``weather_at_stop_place``, and where each value came from.

A local hour is the hour that starts at ``hour:00`` on the station's wall clock (Europe/Berlin); its
DWD stamp is the end of that hour in UTC. On the spring change the hour 02:00 does not exist and
gives no stamp; on the autumn change it happens twice and gives two.
"""

import io
import zipfile
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import NamedTuple
from zoneinfo import ZoneInfo

import psycopg

from gerlines_weather import fetch as fetching
from gerlines_weather.dwd import _text

BERLIN = ZoneInfo("Europe/Berlin")
ATTRIBUTION = {"de": "Quelle: Deutscher Wetterdienst", "en": "Source: Deutscher Wetterdienst"}


class Place(NamedTuple):
    feed_version_id: int
    stop_place_id: str


@dataclass(frozen=True, slots=True)
class Reading:
    parameter: str
    value: float | None
    quality: int | None
    status: str
    observed_at: datetime | None
    parameter_group: str
    site_id: int | None
    site_name: str | None
    site_role: str | None
    distance_m: float | None
    height_diff_m: float | None
    file_id: int | None
    source_id: str | None
    available_at: datetime | None


def local_hour_stamps(day: date, hour: int, zone: ZoneInfo = BERLIN) -> list[datetime]:
    """DWD stamps (UTC, end of the hour) of the local hour starting at ``hour:00`` on ``day``."""
    stamps: set[datetime] = set()
    for fold in (0, 1):
        local = datetime(day.year, day.month, day.day, hour, tzinfo=zone, fold=fold)
        utc = local.astimezone(UTC)
        if utc.astimezone(zone).replace(tzinfo=None) == local.replace(tzinfo=None):
            stamps.add(utc + timedelta(hours=1))
    return sorted(stamps)


def local_day_stamps(day: date, zone: ZoneInfo = BERLIN) -> list[tuple[int, datetime]]:
    """Every (local hour, stamp) of a local day: 23 on the spring change, 25 on the autumn one."""
    return [(hour, stamp) for hour in range(24) for stamp in local_hour_stamps(day, hour, zone)]


def read_hour(
    conn: psycopg.Connection, place: Place, obs_hour: datetime, as_of: datetime | None = None
) -> list[Reading]:
    rows = conn.execute(
        "SELECT * FROM weather_at_stop_place(%s, %s, %s, %s)",
        (place.feed_version_id, place.stop_place_id, obs_hour, as_of),
    ).fetchall()
    return [
        Reading(
            row[0],
            None if row[1] is None else round(float(row[1]), 1),
            *row[2:9],
            None if row[9] is None else float(row[9]),
            None if row[10] is None else float(row[10]),
            *row[11:],
        )
        for row in rows
    ]


def read_local_hour(
    conn: psycopg.Connection, place: Place, day: date, hour: int, as_of: datetime | None = None
) -> list[tuple[datetime, list[Reading]]]:
    """The readings of each DWD hour a local hour maps to (none, one or two)."""
    return [(stamp, read_hour(conn, place, stamp, as_of)) for stamp in local_hour_stamps(day, hour)]


def file_entry(conn: psycopg.Connection, file_id: int) -> tuple[str, str, str]:
    """URL, sha256 and product member of a file row."""
    return conn.execute(
        "SELECT url, sha256, member FROM weather_obs_file WHERE file_id = %s", (file_id,)
    ).fetchone()


def raw_line(folder: Path, url: str, sha256: str, observed_at: datetime, *, hourly: bool) -> str:
    """The line of the pinned file that holds ``observed_at``, read after its digest is checked."""
    entry = fetching.read_manifest(folder).get(url)
    if entry is None or entry.sha256 != sha256:
        msg = f"{url} with sha256 {sha256[:12]} is not pinned in {folder}"
        raise fetching.ManifestError(msg)
    path = fetching.verified(folder, entry)
    stamp = observed_at.astimezone(UTC).strftime("%Y%m%d%H" if hourly else "%Y%m%d")
    with zipfile.ZipFile(io.BytesIO(path.read_bytes())) as archive:
        member = next(i for i in archive.infolist() if i.filename.startswith("produkt_"))
        text = _text(archive.read(member))
    for line in text.splitlines():
        cells = line.split(";")
        if len(cells) > 1 and cells[1].strip() == stamp:
            return line
    return ""

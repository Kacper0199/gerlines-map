"""DWD observation site lists (``*_Beschreibung_Stationen.txt``) as typed records.

Each list is fixed-width Latin-1 text with two header lines: site id, first and last date of the
product, height in metres, latitude, longitude, then the name, the Land and the release status
(``Frei`` when the data are on the open data server), each column at least two spaces apart.
"""

import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, timedelta

from gerlines_signals.sources import ACTIVE_DAYS, Group, Resolution

RELEASED = "Frei"
_COLUMNS = re.compile(r"\s{2,}")
_HEADER = "Stations_id"


class SiteListError(ValueError):
    """A site list line does not have the documented columns."""


@dataclass(frozen=True, slots=True)
class SiteRecord:
    site_id: int
    first_date: date
    last_date: date
    height_m: float
    lat: float
    lon: float
    name: str
    state: str
    released: bool


@dataclass(frozen=True, slots=True)
class SiteProduct:
    group: Group
    resolution: Resolution
    record: SiteRecord
    active: bool


def _date(text: str) -> date:
    return date(int(text[:4]), int(text[4:6]), int(text[6:8]))


def parse_line(line: str) -> SiteRecord:
    tokens = line.split(None, 6)
    if len(tokens) != 7:
        msg = f"expected seven columns in {line.strip()!r}"
        raise SiteListError(msg)
    site_id, first, last, height, lat, lon, rest = tokens
    parts = _COLUMNS.split(rest.strip())
    if not 2 <= len(parts) <= 3 or not site_id.isdigit():
        msg = f"expected a site id, a name, a Land and a release status in {line.strip()!r}"
        raise SiteListError(msg)
    try:
        return SiteRecord(
            site_id=int(site_id),
            first_date=_date(first),
            last_date=_date(last),
            height_m=float(height),
            lat=float(lat),
            lon=float(lon),
            name=parts[0],
            state=parts[1],
            released=len(parts) == 3 and parts[2] == RELEASED,
        )
    except ValueError as error:
        msg = f"unreadable value in {line.strip()!r}"
        raise SiteListError(msg) from error


def parse_site_list(data: bytes) -> list[SiteRecord]:
    lines = data.decode("latin-1").splitlines()
    if not lines or not lines[0].startswith(_HEADER):
        msg = "not a DWD site list: the first line does not name Stations_id"
        raise SiteListError(msg)
    return [parse_line(line) for line in lines[2:] if line.strip()]


def products(
    records: Iterable[SiteRecord], group: Group, resolution: Resolution
) -> list[SiteProduct]:
    """Every listed site with its activity: released and reporting within ``ACTIVE_DAYS`` of the
    newest last date in the same list."""
    records = list(records)
    if not records:
        return []
    newest = max(r.last_date for r in records)
    since = newest - timedelta(days=ACTIVE_DAYS)
    return [SiteProduct(group, resolution, r, r.released and r.last_date >= since) for r in records]

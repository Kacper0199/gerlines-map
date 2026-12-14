"""Readers for DWD CDC station lists and station product files (hourly and daily, ``recent``).

Hourly ``MESS_DATUM`` is the end of the hour in UTC (``R1`` and ``FX_911`` cover the hour before
it, ``TT_TU`` is the value at it); daily ``MESS_DATUM`` is the date. ``-999`` is missing.
"""

import io
import re
import zipfile
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_weather.sources import MISSING, Variable

SITE_LIST_COLUMNS = 6
MAX_MEMBER_BYTES = 64 << 20


@dataclass(frozen=True, slots=True)
class Site:
    site: int
    first: date
    last: date
    height_m: float
    lat: float
    lon: float
    name: str
    land: str


def _text(raw: bytes) -> str:
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("latin-1")


def parse_site_list(raw: bytes) -> list[Site]:
    """Rows of a ``*_Beschreibung_Stationen.txt`` list: id, dates, height, position, name, Land."""
    sites = []
    for line in _text(raw).splitlines()[2:]:
        tokens = line.split()
        if len(tokens) < SITE_LIST_COLUMNS + 3 or not tokens[0].isdigit():
            continue
        sites.append(
            Site(
                site=int(tokens[0]),
                first=datetime.strptime(tokens[1], "%Y%m%d").date(),
                last=datetime.strptime(tokens[2], "%Y%m%d").date(),
                height_m=float(tokens[3]),
                lat=float(tokens[4]),
                lon=float(tokens[5]),
                name=" ".join(tokens[6:-2]),
                land=tokens[-2],
            )
        )
    return sites


def listed_sites(index_html: bytes, variable: Variable) -> set[int]:
    """Site ids that have a station file in a ``recent/`` folder listing."""
    prefix = "stundenwerte" if variable.hourly else "tageswerte"
    pattern = re.compile(rf'href="{prefix}_{variable.code}_(\d{{5}})_akt\.zip"')
    return {int(match) for match in pattern.findall(_text(index_html))}


def read_product(raw_zip: bytes, column: str, *, hourly: bool) -> pl.DataFrame:
    """``site``, ``at`` (UTC end of hour, or the date) and ``value`` from a station zip."""
    with zipfile.ZipFile(io.BytesIO(raw_zip)) as archive:
        members = [info for info in archive.infolist() if info.filename.startswith("produkt_")]
        if len(members) != 1:
            msg = f"expected one produkt_ member, found {len(members)}"
            raise ValueError(msg)
        if members[0].file_size > MAX_MEMBER_BYTES:
            msg = f"{members[0].filename} is larger than {MAX_MEMBER_BYTES} bytes"
            raise ValueError(msg)
        text = _text(archive.read(members[0]))
    frame = pl.read_csv(
        io.StringIO(text), separator=";", infer_schema=False, truncate_ragged_lines=True
    )
    frame = frame.rename({name: name.strip() for name in frame.columns})
    stamp = pl.col("MESS_DATUM").str.strip_chars()
    at = (
        (stamp + "00").str.strptime(pl.Datetime("us"), "%Y%m%d%H%M").dt.replace_time_zone("UTC")
        if hourly
        else stamp.str.strptime(pl.Date, "%Y%m%d")
    )
    value = pl.col(column).str.strip_chars().cast(pl.Float64)
    return frame.select(
        pl.col("STATIONS_ID").str.strip_chars().cast(pl.Int32).alias("site"),
        at.alias("at"),
        pl.when(value <= MISSING).then(None).otherwise(value).cast(pl.Float32).alias("value"),
    ).drop_nulls("at")


def reported_share(frame: pl.DataFrame, first: date, last: date, months: tuple[int, ...]) -> float:
    """Share of the days of ``months`` between ``first`` and ``last`` with a value."""
    days = [
        first + timedelta(days=offset)
        for offset in range((last - first).days + 1)
        if (first + timedelta(days=offset)).month in months
    ]
    if not days:
        return 0.0
    present = frame.filter(pl.col("value").is_not_null() & pl.col("at").is_in(days))
    return present["at"].n_unique() / len(days)


@dataclass(frozen=True, slots=True)
class Grid:
    """Values per site and step (hour or day) from ``origin``; NaN where DWD has none."""

    variable: Variable
    origin: datetime
    sites: np.ndarray
    values: np.ndarray

    @property
    def step(self) -> timedelta:
        return timedelta(hours=1) if self.variable.hourly else timedelta(days=1)

    def row_of(self, sites: np.ndarray) -> np.ndarray:
        """Row index per site id, -1 for a site not in the grid."""
        if len(self.sites) == 0:
            return np.full(len(sites), -1, dtype=np.int64)
        order = np.argsort(self.sites)
        sorted_sites = self.sites[order]
        position = np.clip(np.searchsorted(sorted_sites, sites), 0, len(sorted_sites) - 1)
        return np.where(sorted_sites[position] == sites, order[position], -1)

    def lookup(self, sites: np.ndarray, steps: np.ndarray) -> np.ndarray:
        """Value per (site id, step index); NaN outside the grid."""
        rows = self.row_of(sites)
        inside = (rows >= 0) & (steps >= 0) & (steps < self.values.shape[1])
        out = np.full(len(sites), np.nan, dtype=np.float32)
        out[inside] = self.values[rows[inside], steps[inside]]
        return out


def build_grid(variable: Variable, frames: list[pl.DataFrame], first: date, last: date) -> Grid:
    """A dense grid from ``first`` 00:00 UTC to ``last`` 23:00 UTC, or by day for daily values."""
    origin = datetime(first.year, first.month, first.day, tzinfo=UTC)
    days = (last - first).days + 1
    width = days * 24 if variable.hourly else days
    sites = np.array(sorted({int(s) for f in frames for s in f["site"].unique()}), dtype=np.int32)
    grid = Grid(variable, origin, sites, np.full((len(sites), width), np.nan, dtype=np.float32))
    for frame in frames:
        if frame.is_empty():
            continue
        if variable.hourly:
            step = (frame["at"] - origin).dt.total_hours().to_numpy()
        else:
            step = (frame["at"] - first).dt.total_days().to_numpy()
        keep = (step >= 0) & (step < width)
        rows = grid.row_of(frame["site"].to_numpy()[keep])
        grid.values[rows, step[keep]] = frame["value"].to_numpy()[keep]
    return grid


def read_grid(variable: Variable, paths: list[Path], first: date, last: date) -> Grid:
    """The grid of ``first`` to ``last`` from station zips; each file is cut to the window as it is
    read, so a ``historical`` file of a site's whole record does not stay in memory."""
    if variable.hourly:
        start = datetime(first.year, first.month, first.day, tzinfo=UTC)
        inside = pl.col("at").is_between(start, start + timedelta(days=(last - first).days + 1))
    else:
        inside = pl.col("at").is_between(first, last)
    frames = [
        read_product(path.read_bytes(), variable.column, hourly=variable.hourly).filter(inside)
        for path in paths
    ]
    return build_grid(variable, frames, first, last)


_HISTORICAL_SITE = re.compile(r"_(\d{5})_\d{8}_\d{8}_hist\.zip$")


def historical_site(url: str) -> int | None:
    """The site id of a ``historical`` station file URL."""
    match = _HISTORICAL_SITE.search(url)
    return int(match.group(1)) if match else None


def rolling_max(grid: Grid, variable: Variable, min_values: int) -> Grid:
    """Highest value of the ``variable.window_hours`` steps ending at each step.

    A step whose window holds fewer than ``min_values`` values is missing.
    """
    window = variable.window_hours
    values = grid.values
    width = values.shape[1]
    highest = np.full(values.shape, np.nan, dtype=np.float32)
    present = np.zeros(values.shape, dtype=np.int16)
    for lag in range(window):
        shifted = np.full(values.shape, np.nan, dtype=np.float32)
        shifted[:, lag:] = values[:, : width - lag]
        present += ~np.isnan(shifted)
        highest = np.fmax(highest, shifted)
    highest[present < min_values] = np.nan
    return Grid(variable, grid.origin, grid.sites, highest)


@dataclass(frozen=True, slots=True)
class HistoricalFile:
    site: int
    first: date
    last: date
    name: str
    size: int


_HISTORICAL = re.compile(
    r'href="((?:stunden|tages)werte_([A-Z]+)_(\d{5})_(\d{8})_(\d{8})_hist\.zip)".*?(\d+)\s*$'
)


def historical_files(index_html: bytes, variable: Variable) -> list[HistoricalFile]:
    """Station files of a ``historical/`` folder listing with their period and size in bytes."""
    files = []
    for line in _text(index_html).splitlines():
        match = _HISTORICAL.search(line)
        if match and match.group(2) == variable.code:
            files.append(
                HistoricalFile(
                    site=int(match.group(3)),
                    first=datetime.strptime(match.group(4), "%Y%m%d").date(),
                    last=datetime.strptime(match.group(5), "%Y%m%d").date(),
                    name=match.group(1),
                    size=int(match.group(6)),
                )
            )
    return files

"""Daily Parquet members of the Bahn-Vorhersage yearly tar archives, read in place.

Each yearly archive (``data/inputs/bahn-vorhersage/<fetch date>/<year>.tar``, ODbL) is an
uncompressed tar of one Parquet file per service day, ``YYYY-MM-DD.parquet``. A member is read by
its byte range: one seek and one read of its bytes, hashed while in memory, never unpacked to
disk. Listing the members reads only the 512-byte tar headers.
"""

import hashlib
import io
import tarfile
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import polars as pl

SOURCE_ID = "bahn-vorhersage"


@dataclass(frozen=True, slots=True)
class Member:
    archive: Path
    name: str
    offset: int
    size: int

    @property
    def day(self) -> date:
        return date.fromisoformat(self.name.removesuffix(".parquet"))


@dataclass(frozen=True, slots=True)
class Day:
    """A member's bytes, read once and hashed; columns are decoded from memory on demand."""

    member: Member
    sha256: str
    data: bytes

    def rows(
        self, columns: Sequence[str] | None = None, where: pl.Expr | None = None
    ) -> pl.DataFrame:
        """The named columns (all when none are named) of the rows that match ``where``,
        filtered while decoding."""
        scan = pl.scan_parquet(io.BytesIO(self.data))
        if columns is not None:
            scan = scan.select(columns)
        return (scan if where is None else scan.filter(where)).collect()


def members(archive: Path) -> dict[date, Member]:
    """Every daily member of an archive by service day, from the tar headers alone."""
    found: dict[date, Member] = {}
    with tarfile.open(archive, "r:") as tar:
        for info in tar:
            if not info.isfile() or not info.name.endswith(".parquet"):
                continue
            member = Member(archive, info.name, info.offset_data, info.size)
            found[member.day] = member
    return found


def archive_for(inputs: Path, day: date) -> Path:
    return inputs / f"{day.year}.tar"


def read_day(member: Member) -> Day:
    """One member's bytes, by one seek and one read of its range, and their sha256."""
    with member.archive.open("rb") as handle:
        handle.seek(member.offset)
        data = handle.read(member.size)
    if len(data) != member.size:
        msg = f"{member.archive.name}:{member.name} ends after {len(data)} of {member.size} bytes"
        raise OSError(msg)
    return Day(member, hashlib.sha256(data).hexdigest(), data)

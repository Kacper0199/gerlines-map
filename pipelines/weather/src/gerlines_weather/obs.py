"""The DWD station products of the history table and a reader that keeps what a file says.

Hourly ``MESS_DATUM`` is the end of the hour in UTC (DWD metadata: "Stundenwerte in UTC"):
``TT_TU`` is the value at that instant, ``R1`` and ``FX_911`` cover the hour before it. Daily
``SH_TAG`` is the snow depth read at the 06 UTC term of the date. ``-999`` marks a missing value
and becomes null; the quality level (``QN_9``, ``QN_8``, ``QN_6``) is kept as DWD gives it.
"""

import io
import re
import zipfile
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

import polars as pl

from gerlines_weather.dwd import MAX_MEMBER_BYTES, _text
from gerlines_weather.sources import GUST, MISSING, PRECIPITATION, SNOW, TEMPERATURE, Variable

PRODUCER = "gerlines-weather.obs@1"
OBS_SOURCE_ID = "dwd-cdc-observations"
_MEMBER = re.compile(r"^produkt_[a-z_]+_(\d{8})_(\d{8})_(\d{5})\.txt$")
_GAP_TIME = "%d.%m.%Y-%H:%M"
WHOLE_SPAN = "Gesamt_Messzeitraum"


TABLE_RANGE: dict[str, tuple[float, float]] = {
    "temperature": (-60.0, 50.0),
    "precipitation": (0.0, 300.0),
    "gust": (0.0, 100.0),
    "snow_depth": (0.0, 1000.0),
}


class ProductFileError(ValueError):
    """A station file does not hold what its name and product promise."""


@dataclass(frozen=True, slots=True)
class Product:
    """A DWD product as stored: ``name`` prefixes its quality and file columns, ``column`` holds
    the value with its unit in the name, ``qn_column`` is DWD's quality column."""

    name: str
    variable: Variable
    qn_column: str
    column: str

    @property
    def hourly(self) -> bool:
        return self.variable.hourly

    def url(self, site: int) -> str:
        return self.variable.site_file(site)


TEMPERATURE_OBS = Product("temperature", TEMPERATURE, "QN_9", "temperature_c")
PRECIPITATION_OBS = Product("precipitation", PRECIPITATION, "QN_8", "precipitation_mm")
GUST_OBS = Product("gust", GUST, "QN_8", "gust_m_s")
SNOW_OBS = Product("snow_depth", SNOW, "QN_6", "snow_depth_cm")

HOURLY_PRODUCTS: tuple[Product, ...] = (TEMPERATURE_OBS, PRECIPITATION_OBS, GUST_OBS)
PRODUCTS: tuple[Product, ...] = (*HOURLY_PRODUCTS, SNOW_OBS)
BY_PRODUCT: dict[str, Product] = {product.name: product for product in PRODUCTS}
GROUP_OF: dict[str, str] = {
    "temperature": "temperature",
    "precipitation": "precipitation",
    "gust": "gust",
    "snow_depth": "precipitation",
}


@dataclass(frozen=True, slots=True)
class ProductFile:
    """One station file: ``rows`` has ``at`` (UTC end of the hour, or the date), ``value`` (null
    where DWD wrote -999) and ``qn``."""

    product: Product
    site: int
    member: str
    span_first: date
    span_last: date
    rows: pl.DataFrame
    duplicates: int

    @property
    def missing(self) -> int:
        return int(self.rows["value"].null_count())

    @property
    def window(self) -> int:
        """Steps (hours or days) between the first and last date of the file name."""
        days = (self.span_last - self.span_first).days + 1
        return days * 24 if self.product.hourly else days


def _member(archive: zipfile.ZipFile) -> zipfile.ZipInfo:
    members = [info for info in archive.infolist() if info.filename.startswith("produkt_")]
    if len(members) != 1:
        msg = f"expected one produkt_ member, found {len(members)}"
        raise ProductFileError(msg)
    if members[0].file_size > MAX_MEMBER_BYTES:
        msg = f"{members[0].filename} is larger than {MAX_MEMBER_BYTES} bytes"
        raise ProductFileError(msg)
    return members[0]


def _number(name: str) -> pl.Expr:
    return pl.col(name).str.strip_chars().cast(pl.Float64)


def read_product_file(raw_zip: bytes, product: Product, site: int) -> ProductFile:
    """Every row of the station file of ``site``; refuses a file of another site or product."""
    with zipfile.ZipFile(io.BytesIO(raw_zip)) as archive:
        info = _member(archive)
        text = _text(archive.read(info))
    match = _MEMBER.match(info.filename)
    if match is None or int(match.group(3)) != site:
        msg = f"{info.filename} is not a product file of site {site:05d}"
        raise ProductFileError(msg)
    frame = pl.read_csv(io.StringIO(text), separator=";", infer_schema=False)
    frame = frame.rename({name: name.strip() for name in frame.columns})
    expected = {"STATIONS_ID", "MESS_DATUM", product.qn_column, product.variable.column}
    if not expected <= set(frame.columns):
        msg = f"{info.filename} lacks {sorted(expected - set(frame.columns))}"
        raise ProductFileError(msg)
    stamp = pl.col("MESS_DATUM").str.strip_chars()
    at = (
        (stamp + "00").str.strptime(pl.Datetime("us"), "%Y%m%d%H%M").dt.replace_time_zone("UTC")
        if product.hourly
        else stamp.str.strptime(pl.Date, "%Y%m%d")
    )
    value = _number(product.variable.column)
    qn = _number(product.qn_column)
    rows = frame.select(
        pl.col("STATIONS_ID").str.strip_chars().cast(pl.Int32).alias("site"),
        at.alias("at"),
        pl.when(value <= MISSING).then(None).otherwise(value).cast(pl.Float32).alias("value"),
        pl.when(qn <= MISSING).then(None).otherwise(qn).cast(pl.Int16).alias("qn"),
    )
    if rows["at"].null_count():
        kind = "UTC hour" if product.hourly else "date"
        msg = f"{info.filename} has a MESS_DATUM that is not a {kind}"
        raise ProductFileError(msg)
    if (rows["site"] != site).any():
        msg = f"{info.filename} holds rows of another site"
        raise ProductFileError(msg)
    duplicates = rows.height - rows["at"].n_unique()
    return ProductFile(
        product=product,
        site=site,
        member=info.filename,
        span_first=datetime.strptime(match.group(1), "%Y%m%d").date(),
        span_last=datetime.strptime(match.group(2), "%Y%m%d").date(),
        rows=rows.select("at", "value", "qn").sort("at"),
        duplicates=duplicates,
    )


def window_bounds(product: Product, first: date, last: date) -> tuple[datetime, datetime]:
    """The first and last stamp of a span of dates: hours 00 to 23 UTC, or 06 UTC readings."""
    if product.hourly:
        start = datetime(first.year, first.month, first.day, tzinfo=UTC)
        return start, datetime(last.year, last.month, last.day, 23, tzinfo=UTC)
    return (
        datetime(first.year, first.month, first.day, 6, tzinfo=UTC),
        datetime(last.year, last.month, last.day, 6, tzinfo=UTC),
    )


@dataclass(frozen=True, slots=True)
class MissingSpan:
    """A stretch DWD itself lists as missing in ``Metadaten_Fehlwerte``."""

    parameter: str
    first: datetime
    last: datetime
    count: int
    reason: str


@dataclass(frozen=True, slots=True)
class MissingReport:
    """DWD's own account of the missing values of a file: the total per parameter
    (``Metadaten_Fehldaten``, ``Gesamt_Fehlwerte``) and the stretches."""

    totals: dict[str, int]
    spans: tuple[MissingSpan, ...]


def _rows(text: str) -> list[list[str]]:
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return [
        [cell.strip() for cell in line.split(";")]
        for line in lines[1:]
        if not line.startswith("generiert") and ";" in line
    ]


def _stamp(text: str, *, end: bool) -> datetime:
    """A stamp of DWD's missing lists: ``dd.mm.yyyy-HH:MM``, or a bare date for whole days."""
    if "-" in text:
        return datetime.strptime(text, _GAP_TIME).replace(tzinfo=UTC)
    day = datetime.strptime(text, "%d.%m.%Y").replace(tzinfo=UTC)
    return day + timedelta(hours=23) if end else day


def read_missing_report(raw_zip: bytes) -> MissingReport | None:
    """DWD's lists of missing values in a station zip, or None when the zip has none (some
    precipitation zips and the daily ones carry none). A count written as ``-`` (a parameter the
    site does not measure) is left out."""
    with zipfile.ZipFile(io.BytesIO(raw_zip)) as archive:
        names = {info.filename: info for info in archive.infolist()}
        totals_name = next(
            (n for n in names if n.startswith("Metadaten_Fehldaten_") and n.endswith(".txt")), None
        )
        spans_name = next(
            (n for n in names if n.startswith("Metadaten_Fehlwerte_") and n.endswith(".txt")), None
        )
        if totals_name is None and spans_name is None:
            return None
        totals: dict[str, int] = {}
        if totals_name is not None:
            for row in _rows(_text(archive.read(totals_name))):
                if len(row) >= 7 and row[5].isdigit() and row[6] == WHOLE_SPAN:
                    totals[row[2]] = totals.get(row[2], 0) + int(row[5])
        rows = _rows(_text(archive.read(spans_name))) if spans_name is not None else []
        spans = [
            MissingSpan(
                row[2], _stamp(row[3], end=False), _stamp(row[4], end=True), int(row[5]), row[6]
            )
            for row in rows
            if len(row) >= 7 and row[0].isdigit() and row[5].isdigit()
        ]
    return MissingReport(totals, tuple(spans))


def hour_containing(instant: datetime) -> datetime:
    """The DWD hour stamp (end of the hour, UTC) of the hour an instant falls in; an instant on
    the full hour starts the next hour."""
    if instant.tzinfo is None:
        msg = "the instant needs a time zone"
        raise ValueError(msg)
    utc = instant.astimezone(UTC)
    return utc.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)


def within_range(pf: ProductFile) -> tuple[ProductFile, list[tuple[object, float]]]:
    """The file with every value outside the table's range checks set to null, and those values.

    A DWD value the table cannot hold never stops a load; the loader lists it in its report.
    """
    low, high = TABLE_RANGE[pf.product.name]
    outside = pf.rows.filter(pl.col("value").is_not_null() & ~pl.col("value").is_between(low, high))
    if outside.is_empty():
        return pf, []
    rows = pf.rows.with_columns(
        pl.when(pl.col("value").is_between(low, high)).then(pl.col("value")).alias("value")
    )
    refused = [(row["at"], float(row["value"])) for row in outside.iter_rows(named=True)]
    return (
        ProductFile(
            pf.product, pf.site, pf.member, pf.span_first, pf.span_last, rows, pf.duplicates
        ),
        refused,
    )


@dataclass(frozen=True, slots=True)
class Periods:
    """When the site measured a parameter, from ``Metadaten_Parameter``; ``listed`` is false when
    the zip has no such member, and then nothing is read as not measured."""

    listed: bool
    spans: tuple[tuple[date, date], ...]


def read_parameter_periods(raw_zip: bytes, parameter: str) -> Periods:
    with zipfile.ZipFile(io.BytesIO(raw_zip)) as archive:
        name = next(
            (
                info.filename
                for info in archive.infolist()
                if info.filename.startswith("Metadaten_Parameter_")
                and info.filename.endswith(".txt")
            ),
            None,
        )
        if name is None:
            return Periods(listed=False, spans=())
        text = _text(archive.read(name))
    found: list[tuple[date, date]] = []
    for line in text.splitlines():
        cells = [cell.strip() for cell in line.split(";")]
        if len(cells) < 5 or not cells[0].isdigit() or cells[4] != parameter:
            continue
        found.append(
            (
                datetime.strptime(cells[1], "%Y%m%d").date(),
                datetime.strptime(cells[2], "%Y%m%d").date(),
            )
        )
    merged: list[list[date]] = []
    for first, last in sorted(found):
        if merged and first <= merged[-1][1] + timedelta(days=1):
            merged[-1][1] = max(merged[-1][1], last)
        else:
            merged.append([first, last])
    return Periods(listed=True, spans=tuple((first, last) for first, last in merged))

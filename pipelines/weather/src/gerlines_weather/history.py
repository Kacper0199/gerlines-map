"""Load ``weather_obs_hour`` and ``weather_obs_day`` from the pinned DWD station files.

Only the sites that ``stop_place_weather_site`` names for a feed version are read: for temperature
and gusts the band site and the nearest site within the limit, for precipitation the nearest, and
the precipitation site for snow depth. A site whose file is not pinned stays empty and is listed.
Every file is checked against its manifest entry (bytes and sha256) before it is read.

A value is written only when it is new or differs from the stored one (value or quality level), so a
second load with the same files changes no row; a changed value names its new file and its row gets
a new ``produced_at``. Each batch of sites is one transaction; a session advisory lock keeps two
loads apart.
"""

import io
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass, field
from datetime import UTC, date, datetime
from pathlib import Path

import polars as pl
import psycopg
from psycopg import sql

from gerlines_weather import fetch as fetching
from gerlines_weather.obs import (
    GROUP_OF,
    HOURLY_PRODUCTS,
    OBS_SOURCE_ID,
    PRODUCER,
    PRODUCTS,
    SNOW_OBS,
    Periods,
    Product,
    ProductFile,
    ProductFileError,
    read_parameter_periods,
    read_product_file,
    within_range,
)
from gerlines_weather.sources import DWD_LICENCE_URL

LOAD_LOCK = "gerlines-weather load-obs"
BATCH_SITES = 50
SOURCE_ROW = (
    OBS_SOURCE_ID,
    "DWD Climate Data Center station observations (hourly and daily, recent)",
    "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/",
    "CC-BY-4.0",
    DWD_LICENCE_URL,
    "Deutscher Wetterdienst",
)
STAGING = """
CREATE TEMP TABLE _hour_in (
  site_id integer, obs_hour timestamptz,
  temperature_c real, temperature_qn smallint, temperature_file_id integer,
  precipitation_mm real, precipitation_qn smallint, precipitation_file_id integer,
  gust_m_s real, gust_qn smallint, gust_file_id integer) ON COMMIT DROP;
CREATE TEMP TABLE _day_in (
  site_id integer, obs_date date,
  snow_depth_cm real, snow_depth_qn smallint, snow_depth_file_id integer) ON COMMIT DROP
"""


class LoadError(RuntimeError):
    """The load cannot start: another load runs or the feed version has no site rows."""


def columns_of(product: Product) -> tuple[str, str, str]:
    """Value, quality and file columns of a product in the history tables."""
    return product.column, f"{product.name}_qn", f"{product.name}_file_id"


@dataclass(slots=True)
class SiteNeeds:
    """Per product the sites to read: ``serving`` maps a site to the number of stop places that
    read it (band site first, else the nearest within the limit); ``nearest_only`` are nearest
    sites that a band site replaces everywhere, read for the band comparison."""

    serving: dict[str, dict[int, int]] = field(default_factory=dict)
    nearest_only: dict[str, set[int]] = field(default_factory=dict)
    without_site: dict[str, int] = field(default_factory=dict)
    wind_sites: int = 0

    def sites(self, product: str) -> list[int]:
        return sorted(set(self.serving.get(product, {})) | self.nearest_only.get(product, set()))


def site_needs(cur: psycopg.Cursor, feed_version_id: int) -> SiteNeeds:
    rows = cur.execute(
        """SELECT parameter_group, site_id, band_site_id, count(*)::integer
             FROM stop_place_weather_site
            WHERE feed_version_id = %s AND resolution = 'hourly'
            GROUP BY 1, 2, 3
            ORDER BY 1, 2, 3""",
        (feed_version_id,),
    ).fetchall()
    if not rows:
        msg = f"feed version {feed_version_id} has no stop_place_weather_site rows"
        raise LoadError(msg)
    needs = SiteNeeds()
    wind: set[int] = set()
    for group, nearest, band, places in rows:
        if group == "wind":
            wind |= {site for site in (nearest, band) if site is not None}
            continue
        for product in PRODUCTS:
            if GROUP_OF[product.name] != group:
                continue
            chosen = band if band is not None else nearest
            if chosen is None:
                needs.without_site[product.name] = needs.without_site.get(product.name, 0) + places
                continue
            serving = needs.serving.setdefault(product.name, {})
            serving[chosen] = serving.get(chosen, 0) + places
            if nearest is not None and nearest != chosen:
                needs.nearest_only.setdefault(product.name, set()).add(nearest)
    for product, sites in needs.nearest_only.items():
        sites -= set(needs.serving.get(product, {}))
    needs.wind_sites = len(wind)
    return needs


@dataclass(slots=True)
class ProductCounts:
    sites_serving: int = 0
    sites_nearest_only: int = 0
    places_served: int = 0
    places_without_site: int = 0
    places_on_pinned_sites: int = 0
    files_pinned: int = 0
    files_read: int = 0
    rows_read: int = 0
    missing_in_files: int = 0
    files_refused: list[dict] = field(default_factory=list)
    values_refused: list[dict] = field(default_factory=list)
    without_pinned_file: list[dict] = field(default_factory=list)


@dataclass(slots=True)
class TableCounts:
    rows_new: int = 0
    rows_value_changed: int = 0
    rows_quality_only: int = 0


@dataclass(slots=True)
class LoadReport:
    feed_version_id: int
    products: dict[str, ProductCounts]
    tables: dict[str, TableCounts]
    wind_sites_referenced: int
    batches: int = 0

    def as_dict(self) -> dict:
        products = {}
        for name, counts in self.products.items():
            entry = asdict(counts)
            entry["sites_without_pinned_file"] = len(entry.pop("without_pinned_file"))
            products[name] = entry
        return {
            "feed_version_id": self.feed_version_id,
            "producer": PRODUCER,
            "batches": self.batches,
            "products": products,
            "tables": {name: asdict(counts) for name, counts in self.tables.items()},
            "wind": {
                "sites_referenced": self.wind_sites_referenced,
                "files_pinned": 0,
                "note": "no hourly wind (FF) file is pinned; mean wind is not loaded",
            },
            "without_pinned_file": {
                name: counts.without_pinned_file for name, counts in self.products.items()
            },
        }


def _cond(template: str, product: Product, new: str, old: str) -> sql.Composable:
    value, qn, file_id = columns_of(product)
    return sql.SQL(template).format(
        new=sql.Identifier(new),
        old=sql.Identifier(old),
        f=sql.Identifier(file_id),
        v=sql.Identifier(value),
        q=sql.Identifier(qn),
    )


def changed_value(product: Product, new: str, old: str) -> sql.Composable:
    """The new file holds the product and its value differs from the stored one (or none is)."""
    return _cond(
        "({new}.{f} IS NOT NULL AND ({old}.{f} IS NULL OR {old}.{v} IS DISTINCT FROM {new}.{v}))",
        product,
        new,
        old,
    )


def changed_quality(product: Product, new: str, old: str) -> sql.Composable:
    """Same value, another quality level: the level changes, the value's file and time do not."""
    return _cond(
        "({new}.{f} IS NOT NULL AND {old}.{f} IS NOT NULL"
        " AND {old}.{v} IS NOT DISTINCT FROM {new}.{v} AND {old}.{q} IS DISTINCT FROM {new}.{q})",
        product,
        new,
        old,
    )


@dataclass(frozen=True, slots=True)
class Merge:
    """Statements that merge a staging table into a history table: drop the staged rows that
    change nothing, count the new rows and the rows whose value changes, upsert the rest."""

    table: str
    staging: str
    prune: sql.Composable
    count_new: sql.Composable
    count_values: sql.Composable
    upsert: sql.Composable


def merge_statements(
    table: str, staging: str, key: tuple[str, str], products: tuple[Product, ...]
) -> Merge:
    any_value = sql.SQL(" OR ").join(changed_value(p, "i", "t") for p in products)
    any_quality = sql.SQL(" OR ").join(changed_quality(p, "i", "t") for p in products)
    match = sql.SQL(" AND ").join(sql.SQL("t.{k} = i.{k}").format(k=sql.Identifier(k)) for k in key)
    names = {"table": sql.Identifier(table), "staging": sql.Identifier(staging), "match": match}
    prune = sql.SQL(
        "DELETE FROM {staging} i USING {table} t WHERE {match} AND NOT ({value} OR {quality})"
    ).format(value=any_value, quality=any_quality, **names)
    count_new = sql.SQL(
        "SELECT count(*) FROM {staging} i WHERE NOT EXISTS (SELECT 1 FROM {table} t WHERE {match})"
    ).format(**names)
    count_values = sql.SQL(
        "SELECT count(*) FROM {staging} i JOIN {table} t ON {match} WHERE {value}"
    ).format(value=any_value, **names)
    sets = []
    staged: list[sql.Composable] = []
    inserted: list[str] = []
    for product in products:
        value, qn, file_id = columns_of(product)
        produced = f"{product.name}_produced_at"
        new_value = changed_value(product, "excluded", "t")
        new_quality = changed_quality(product, "excluded", "t")
        for column, condition in (
            (value, new_value),
            (qn, sql.SQL("({} OR {})").format(new_value, new_quality)),
            (file_id, new_value),
            (produced, new_value),
        ):
            sets.append(
                sql.SQL("{c} = CASE WHEN {cond} THEN excluded.{c} ELSE t.{c} END").format(
                    c=sql.Identifier(column), cond=condition
                )
            )
        staged.extend(
            [
                sql.Identifier(value),
                sql.Identifier(qn),
                sql.Identifier(file_id),
                sql.SQL("CASE WHEN {} IS NOT NULL THEN now() END").format(sql.Identifier(file_id)),
            ]
        )
        inserted.extend([value, qn, file_id, produced])
    upsert = sql.SQL(
        "INSERT INTO {table} AS t ({cols}, producer)"
        " SELECT {keys}, {staged}, %s FROM {staging}"
        " ON CONFLICT ({keys}) DO UPDATE SET {sets}, producer = excluded.producer"
    ).format(
        cols=sql.SQL(", ").join(map(sql.Identifier, [*key, *inserted])),
        keys=sql.SQL(", ").join(map(sql.Identifier, key)),
        staged=sql.SQL(", ").join(staged),
        sets=sql.SQL(", ").join(sets),
        table=names["table"],
        staging=names["staging"],
    )
    return Merge(table, staging, prune, count_new, count_values, upsert)


HOUR_MERGE = merge_statements(
    "weather_obs_hour", "_hour_in", ("site_id", "obs_hour"), HOURLY_PRODUCTS
)
DAY_MERGE = merge_statements("weather_obs_day", "_day_in", ("site_id", "obs_date"), (SNOW_OBS,))


def _upsert_source(cur: psycopg.Cursor) -> None:
    cur.execute(
        """INSERT INTO source (source_id, name, homepage_url, licence, licence_url, attribution)
           VALUES (%s, %s, %s, %s, %s, %s)
           ON CONFLICT (source_id) DO UPDATE SET
             name = excluded.name, homepage_url = excluded.homepage_url,
             licence = excluded.licence, licence_url = excluded.licence_url,
             attribution = excluded.attribution
           WHERE (source.name, source.homepage_url, source.licence, source.licence_url,
                  source.attribution)
                 IS DISTINCT FROM
                 (excluded.name, excluded.homepage_url, excluded.licence, excluded.licence_url,
                  excluded.attribution)""",
        SOURCE_ROW,
    )


def reading_time(day: date) -> datetime:
    """The 06 UTC term at which DWD reads the snow depth of ``day``."""
    return datetime(day.year, day.month, day.day, 6, tzinfo=UTC)


def _file_id(cur: psycopg.Cursor, entry: fetching.Pinned, pf: ProductFile, periods: Periods) -> int:
    first = pf.rows["at"].min() if pf.rows.height else None
    last = pf.rows["at"].max() if pf.rows.height else None
    if not pf.product.hourly and first is not None:
        first, last = reading_time(first), reading_time(last)
    row = cur.execute(
        """INSERT INTO weather_obs_file (source_id, product, site_id, url, sha256, bytes,
                                         fetched_at, member, first_at, last_at, rows_in_file,
                                         missing_in_file, periods_listed, produced_at, producer)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now(), %s)
           ON CONFLICT (url, sha256) DO NOTHING
           RETURNING file_id""",
        (
            OBS_SOURCE_ID,
            pf.product.name,
            pf.site,
            entry.url,
            entry.sha256,
            entry.bytes,
            entry.fetched_at,
            pf.member,
            first,
            last,
            pf.rows.height,
            pf.missing,
            periods.listed,
            PRODUCER,
        ),
    ).fetchone()
    if row is not None:
        cur.executemany(
            "INSERT INTO weather_obs_period (file_id, first_date, last_date) VALUES (%s, %s, %s)",
            [(row[0], first_date, last_date) for first_date, last_date in periods.spans],
        )
        return row[0]
    return cur.execute(
        "SELECT file_id FROM weather_obs_file WHERE url = %s AND sha256 = %s",
        (entry.url, entry.sha256),
    ).fetchone()[0]


def _csv(frame: pl.DataFrame) -> bytes:
    buffer = io.BytesIO()
    frame.write_csv(buffer, include_header=False, null_value="")
    return buffer.getvalue()


def hour_frame(site: int, parts: dict[str, tuple[ProductFile, int]]) -> pl.DataFrame:
    """One row per hour that any of the site's hourly files holds, in the staging column order."""
    wide: pl.DataFrame | None = None
    for product in HOURLY_PRODUCTS:
        if product.name not in parts:
            continue
        pf, file_id = parts[product.name]
        value, qn, file_column = columns_of(product)
        frame = pf.rows.select(
            pl.col("at"),
            pl.col("value").alias(value),
            pl.col("qn").alias(qn),
            pl.lit(file_id, dtype=pl.Int32).alias(file_column),
        )
        wide = frame if wide is None else wide.join(frame, on="at", how="full", coalesce=True)
    if wide is None:
        msg = f"site {site} has no hourly file to stage"
        raise ValueError(msg)
    missing = [
        pl.lit(None, dtype=dtype).alias(name)
        for product in HOURLY_PRODUCTS
        for name, dtype in zip(columns_of(product), (pl.Float32, pl.Int16, pl.Int32), strict=True)
        if name not in wide.columns
    ]
    return (
        wide.with_columns(missing)
        .sort("at")
        .select(
            pl.lit(site, dtype=pl.Int32).alias("site_id"),
            pl.col("at").dt.strftime("%Y-%m-%d %H:%M:%S+00").alias("obs_hour"),
            *[name for product in HOURLY_PRODUCTS for name in columns_of(product)],
        )
    )


def day_frame(site: int, pf: ProductFile, file_id: int) -> pl.DataFrame:
    return pf.rows.select(
        pl.lit(site, dtype=pl.Int32).alias("site_id"),
        pl.col("at").dt.strftime("%Y-%m-%d").alias("obs_date"),
        pl.col("value").alias("snow_depth_cm"),
        pl.col("qn").alias("snow_depth_qn"),
        pl.lit(file_id, dtype=pl.Int32).alias("snow_depth_file_id"),
    )


def _batches(items: list[int], size: int) -> Iterable[list[int]]:
    for start in range(0, len(items), size):
        yield items[start : start + size]


def load_observations(
    conn: psycopg.Connection,
    folder: Path,
    feed_version_id: int,
    log: Callable[[str], None] = lambda _: None,
    batch_sites: int = BATCH_SITES,
) -> LoadReport:
    """Fill the history tables from the files pinned in ``folder/MANIFEST.jsonl``."""
    manifest = fetching.read_manifest(folder)
    with conn.cursor() as cur:
        locked = cur.execute(
            "SELECT pg_try_advisory_lock(hashtextextended(%s, 0))", (LOAD_LOCK,)
        ).fetchone()[0]
        conn.commit()
        if not locked:
            msg = "another gerlines-weather load-obs holds the lock"
            raise LoadError(msg)
        try:
            report, pinned = _plan(cur, manifest, feed_version_id)
            conn.commit()
            for number, batch in enumerate(_batches(sorted(pinned), batch_sites), start=1):
                with conn.transaction():
                    _load_batch(cur, folder, {site: pinned[site] for site in batch}, report)
                report.batches = number
                log(f"batch {number}: {len(batch)} sites")
            return report
        finally:
            conn.rollback()
            cur.execute("SELECT pg_advisory_unlock(hashtextextended(%s, 0))", (LOAD_LOCK,))
            conn.commit()


def _plan(
    cur: psycopg.Cursor, manifest: dict[str, fetching.Pinned], feed_version_id: int
) -> tuple[LoadReport, dict[int, dict[str, fetching.Pinned]]]:
    needs = site_needs(cur, feed_version_id)
    names = dict(cur.execute("SELECT site_id, name FROM weather_site").fetchall())
    report = LoadReport(
        feed_version_id,
        {product.name: ProductCounts() for product in PRODUCTS},
        {"weather_obs_hour": TableCounts(), "weather_obs_day": TableCounts()},
        needs.wind_sites,
    )
    pinned: dict[int, dict[str, fetching.Pinned]] = {}
    for product in PRODUCTS:
        counts = report.products[product.name]
        serving = needs.serving.get(product.name, {})
        counts.sites_serving = len(serving)
        counts.sites_nearest_only = len(needs.nearest_only.get(product.name, set()))
        counts.places_served = sum(serving.values())
        counts.places_without_site = needs.without_site.get(product.name, 0)
        for site in needs.sites(product.name):
            entry = manifest.get(product.url(site))
            if entry is None:
                counts.without_pinned_file.append(
                    {
                        "site_id": site,
                        "name": names.get(site),
                        "places": serving.get(site, 0),
                        "role": "serving" if site in serving else "nearest_only",
                    }
                )
                continue
            counts.files_pinned += 1
            counts.places_on_pinned_sites += serving.get(site, 0)
            pinned.setdefault(site, {})[product.name] = entry
    return report, pinned


def _load_batch(
    cur: psycopg.Cursor,
    folder: Path,
    pinned: dict[int, dict[str, fetching.Pinned]],
    report: LoadReport,
) -> None:
    _upsert_source(cur)
    cur.execute(STAGING)
    for site, entries in pinned.items():
        _stage_site(cur, folder, site, entries, report)
    for merge in (HOUR_MERGE, DAY_MERGE):
        cur.execute(sql.SQL("ANALYZE {}").format(sql.Identifier(merge.staging)))
        cur.execute(merge.prune)
        new = cur.execute(merge.count_new).fetchone()[0]
        values = cur.execute(merge.count_values).fetchone()[0]
        cur.execute(merge.upsert, (PRODUCER,))
        counts = report.tables[merge.table]
        counts.rows_new += new
        counts.rows_value_changed += values
        counts.rows_quality_only += cur.rowcount - new - values


def _stage_site(
    cur: psycopg.Cursor,
    folder: Path,
    site: int,
    entries: dict[str, fetching.Pinned],
    report: LoadReport,
) -> None:
    hourly: dict[str, tuple[ProductFile, int]] = {}
    for product in PRODUCTS:
        entry = entries.get(product.name)
        if entry is None:
            continue
        counts = report.products[product.name]
        try:
            raw = fetching.verified_bytes(folder, entry)
            pf = read_product_file(raw, product, site)
            periods = read_parameter_periods(raw, product.variable.column)
        except (fetching.ManifestError, ProductFileError) as error:
            counts.files_refused.append({"site_id": site, "url": entry.url, "reason": str(error)})
            continue
        if pf.duplicates:
            counts.files_refused.append(
                {"site_id": site, "url": entry.url, "reason": f"{pf.duplicates} repeated stamps"}
            )
            continue
        pf, refused = within_range(pf)
        counts.values_refused.extend(
            {"url": entry.url, "site_id": site, "at": str(at), "value": value}
            for at, value in refused
        )
        file_id = _file_id(cur, entry, pf, periods)
        counts.files_read += 1
        counts.rows_read += pf.rows.height
        counts.missing_in_files += pf.missing
        if product.hourly:
            hourly[product.name] = (pf, file_id)
        else:
            with cur.copy("COPY _day_in FROM STDIN (FORMAT csv)") as copy:
                copy.write(_csv(day_frame(site, pf, file_id)))
    if hourly:
        with cur.copy("COPY _hour_in FROM STDIN (FORMAT csv)") as copy:
            copy.write(_csv(hour_frame(site, hourly)))

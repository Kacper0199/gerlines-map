"""Fill ``area``, ``area_place``, ``weather_site``, ``weather_site_product``,
``stop_place_weather_site`` and ``stop_place_height`` for a feed version, in one transaction.

Rows refer to one source release at a time: when the cells or sites change, the place rows of every
feed version that has some are rebuilt in the same transaction; with the same files only the
requested feed version is. A rerun with the same files and the same stop places writes identical
rows. Builds hold an advisory transaction lock, so two of them never interleave.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import psycopg
from psycopg import sql

from gerlines_signals.cells import Cell, credit_licence, outline_drawable, parse_cells
from gerlines_signals.sites import SiteProduct, parse_site_list, products
from gerlines_signals.sources import (
    BAND_GROUPS,
    CELL_LAYERS,
    CELL_NEAREST_LIMIT_M,
    HEIGHT_BAND_M,
    NEAR_CELL_M,
    PLACE_KINDS,
    SITE_LIMITS_M,
    SITE_LISTS,
    SITES,
    WARN_CELLS,
    AreaKind,
    SourceRow,
)

KNN_CANDIDATES = 10
BUILD_LOCK = "gerlines-signals reference-areas"
NEAR_SEARCH_DEGREES = 0.005


class BuildError(RuntimeError):
    """The feed version or the inputs do not allow a build."""


@dataclass(frozen=True, slots=True)
class Place:
    stop_place_id: str
    lon: float | None
    lat: float | None
    land_code: str | None

    @property
    def german(self) -> bool:
        return self.lon is not None and self.land_code not in (None, "foreign")


@dataclass(frozen=True, slots=True)
class Release:
    folder: Path
    manifest: dict

    def entry(self, name: str) -> dict:
        return next(e for e in self.manifest["files"] if e["name"] == name)

    def read(self, name: str) -> bytes:
        return (self.folder / name).read_bytes()


HeightFn = Callable[[np.ndarray, np.ndarray], np.ndarray]


@dataclass(frozen=True, slots=True)
class Elevation:
    """Ground heights from one elevation file, named by its source and sha256."""

    heights: HeightFn
    source: str
    sha256: str


def upsert_sources(cur: psycopg.Cursor, sources: Sequence[SourceRow]) -> None:
    cur.executemany(
        """INSERT INTO source (source_id, name, homepage_url, licence, licence_url, attribution)
           VALUES (%s, %s, %s, %s, %s, %s)
           ON CONFLICT (source_id) DO UPDATE SET
             name = excluded.name, homepage_url = excluded.homepage_url,
             licence = excluded.licence, licence_url = excluded.licence_url,
             attribution = excluded.attribution""",
        [
            (s.source_id, s.name, s.homepage_url, s.licence, s.licence_url, s.attribution)
            for s in sources
        ],
    )


def feed_places(cur: psycopg.Cursor, feed_version_id: int) -> list[Place]:
    """Every stop place a pattern of the feed version calls at, with its point and Land."""
    rows = cur.execute(
        """SELECT DISTINCT sp.stop_place_id::text, ST_X(sp.geom), ST_Y(sp.geom), l.land_code
             FROM trip_pattern_stop tps
             JOIN stop_point pt ON pt.stop_point_id = tps.stop_point_id
             JOIN stop_place sp ON sp.stop_place_id = pt.stop_place_id
             LEFT JOIN stop_place_land l ON l.stop_place_id = sp.stop_place_id
            WHERE tps.feed_version_id = %s
            ORDER BY 1""",
        (feed_version_id,),
    ).fetchall()
    return [Place(*row) for row in rows]


def _check_feed_version(cur: psycopg.Cursor, feed_version_id: int) -> None:
    row = cur.execute(
        "SELECT status FROM feed_version WHERE feed_version_id = %s", (feed_version_id,)
    ).fetchone()
    if row is None:
        msg = f"feed version {feed_version_id} does not exist"
        raise BuildError(msg)
    if row[0] != "loaded":
        msg = f"feed version {feed_version_id} is {row[0]}, not loaded"
        raise BuildError(msg)


def _land_codes(cur: psycopg.Cursor) -> tuple[dict[str, str], dict[str, str]]:
    rows = cur.execute("SELECT land_code, ars, name_de FROM land WHERE ars IS NOT NULL").fetchall()
    return {ars: code for code, ars, _ in rows}, {name: code for code, _, name in rows}


def _sync_areas(cur: psycopg.Cursor, release: Release, by_ars: dict[str, str]) -> int:
    cur.execute(
        """CREATE TEMP TABLE _area_in (LIKE area INCLUDING DEFAULTS) ON COMMIT DROP;
           ALTER TABLE _area_in ALTER COLUMN geom TYPE geometry"""
    )
    for layer in CELL_LAYERS:
        entry = release.entry(layer.filename)
        cells = parse_cells(release.read(layer.filename), layer.kind)
        with cur.copy(
            """COPY _area_in (area_kind, area_id, name, short_name, cell_type, land_code, ags,
                              county_id, min_height_m, max_height_m, geom, geometry_credit,
                              geometry_licence, outline_drawable, source_id, release_date,
                              source_sha256) FROM STDIN"""
        ) as copy:
            for cell in cells:
                copy.write_row(_area_row(cell, by_ars, entry))
    repaired = cur.execute("SELECT count(*) FROM _area_in WHERE NOT ST_IsValid(geom)").fetchone()[0]
    cur.execute(
        """UPDATE _area_in SET geom = ST_Multi(ST_CollectionExtract(ST_MakeValid(geom), 3))
            WHERE NOT ST_IsValid(geom)"""
    )
    cur.execute(
        """DELETE FROM area a WHERE NOT EXISTS (
             SELECT 1 FROM _area_in i WHERE i.area_kind = a.area_kind AND i.area_id = a.area_id)"""
    )
    cur.execute(
        """INSERT INTO area SELECT area_kind, area_id, name, short_name, cell_type, land_code, ags,
                  county_id, min_height_m, max_height_m, ST_SetSRID(geom, 4326), geometry_credit,
                  geometry_licence, outline_drawable, source_id, release_date, source_sha256
             FROM _area_in
           ON CONFLICT (area_kind, area_id) DO UPDATE SET
             name = excluded.name, short_name = excluded.short_name,
             cell_type = excluded.cell_type, land_code = excluded.land_code, ags = excluded.ags,
             county_id = excluded.county_id, min_height_m = excluded.min_height_m,
             max_height_m = excluded.max_height_m, geom = excluded.geom,
             geometry_credit = excluded.geometry_credit,
             geometry_licence = excluded.geometry_licence,
             outline_drawable = excluded.outline_drawable, source_id = excluded.source_id,
             release_date = excluded.release_date, source_sha256 = excluded.source_sha256
           WHERE (area.name, area.short_name, area.cell_type, area.land_code, area.ags,
                  area.county_id, area.min_height_m, area.max_height_m,
                  ST_AsBinary(area.geom), area.geometry_credit, area.geometry_licence,
                  area.outline_drawable, area.source_id, area.release_date, area.source_sha256)
                 IS DISTINCT FROM
                 (excluded.name, excluded.short_name, excluded.cell_type, excluded.land_code,
                  excluded.ags, excluded.county_id, excluded.min_height_m, excluded.max_height_m,
                  ST_AsBinary(excluded.geom), excluded.geometry_credit, excluded.geometry_licence,
                  excluded.outline_drawable, excluded.source_id, excluded.release_date,
                  excluded.source_sha256)"""
    )
    return repaired


def _area_row(cell: Cell, by_ars: dict[str, str], entry: dict) -> tuple:
    land_code = None if cell.land_ars is None else by_ars.get(cell.land_ars)
    if land_code is None and cell.land_ars is not None:
        msg = f"cell {cell.cell_id} names Land {cell.land_ars}, which the land table lacks"
        raise BuildError(msg)
    municipal = cell.kind is AreaKind.MUNICIPALITY
    return (
        cell.kind.value,
        cell.cell_id,
        cell.name,
        cell.short_name,
        cell.cell_type,
        land_code,
        cell.ags if municipal else None,
        cell.county_id if municipal else None,
        cell.min_height_m,
        cell.max_height_m,
        cell.wkb.hex(),
        cell.credit,
        credit_licence(cell.credit),
        outline_drawable(cell.credit),
        WARN_CELLS.source_id,
        entry["release_date"],
        entry["sha256"],
    )


def site_products(release: Release) -> list[tuple[SiteProduct, dict]]:
    found = []
    for site_list in SITE_LISTS:
        entry = release.entry(site_list.filename)
        records = parse_site_list(release.read(site_list.filename))
        found.extend(
            (product, entry) for product in products(records, site_list.group, site_list.resolution)
        )
    return found


def _site_positions(found: list[tuple[SiteProduct, dict]]) -> dict[int, SiteProduct]:
    """Per site the product row with the newest last date (then the list order) that gives its
    name, position and height."""
    chosen: dict[int, SiteProduct] = {}
    for product, _ in found:
        site_id = product.record.site_id
        known = chosen.get(site_id)
        if known is None or product.record.last_date > known.record.last_date:
            chosen[site_id] = product
    return chosen


def _sync_sites(
    cur: psycopg.Cursor, found: list[tuple[SiteProduct, dict]], by_name: dict[str, str]
) -> None:
    chosen = _site_positions(found)
    cur.execute(
        """CREATE TEMP TABLE _site_in (LIKE weather_site) ON COMMIT DROP;
           CREATE TEMP TABLE _product_in (LIKE weather_site_product) ON COMMIT DROP"""
    )
    with cur.copy(
        "COPY _site_in (site_id, name, state_name, land_code, geom, height_m, source_id) FROM STDIN"
    ) as copy:
        for site_id in sorted(chosen):
            r = chosen[site_id].record
            point = f"SRID=4326;POINT({r.lon!r} {r.lat!r})"
            copy.write_row(
                (site_id, r.name, r.state, by_name.get(r.state), point, r.height_m, SITES.source_id)
            )
    with cur.copy(
        """COPY _product_in (site_id, parameter_group, resolution, first_date, last_date,
                             released, active, release_date, source_url, source_sha256)
           FROM STDIN"""
    ) as copy:
        for product, entry in found:
            r = product.record
            copy.write_row(
                (
                    r.site_id,
                    product.group.value,
                    product.resolution.value,
                    r.first_date,
                    r.last_date,
                    r.released,
                    product.active,
                    entry["release_date"],
                    entry["url"],
                    entry["sha256"],
                )
            )
    cur.execute(
        """DELETE FROM weather_site_product p WHERE NOT EXISTS (
             SELECT 1 FROM _product_in i WHERE (i.site_id, i.parameter_group, i.resolution)
                                              = (p.site_id, p.parameter_group, p.resolution));
           DELETE FROM weather_site w WHERE NOT EXISTS (
             SELECT 1 FROM _site_in i WHERE i.site_id = w.site_id);
           INSERT INTO weather_site SELECT * FROM _site_in
           ON CONFLICT (site_id) DO UPDATE SET
             name = excluded.name, state_name = excluded.state_name,
             land_code = excluded.land_code, geom = excluded.geom, height_m = excluded.height_m,
             source_id = excluded.source_id
           WHERE (weather_site.name, weather_site.state_name, weather_site.land_code,
                  ST_AsBinary(weather_site.geom), weather_site.height_m, weather_site.source_id)
                 IS DISTINCT FROM
                 (excluded.name, excluded.state_name, excluded.land_code,
                  ST_AsBinary(excluded.geom), excluded.height_m, excluded.source_id);
           INSERT INTO weather_site_product SELECT * FROM _product_in
           ON CONFLICT (site_id, parameter_group, resolution) DO UPDATE SET
             first_date = excluded.first_date, last_date = excluded.last_date,
             released = excluded.released, active = excluded.active,
             release_date = excluded.release_date, source_url = excluded.source_url,
             source_sha256 = excluded.source_sha256
           WHERE (weather_site_product.first_date, weather_site_product.last_date,
                  weather_site_product.released, weather_site_product.active,
                  weather_site_product.release_date, weather_site_product.source_url,
                  weather_site_product.source_sha256)
                 IS DISTINCT FROM
                 (excluded.first_date, excluded.last_date, excluded.released, excluded.active,
                  excluded.release_date, excluded.source_url, excluded.source_sha256)"""
    )


def _load_places(
    cur: psycopg.Cursor, feed_version_id: int, places: list[Place], elevation: Elevation | None
) -> None:
    german = [p for p in places if p.german]
    values: np.ndarray = np.full(len(german), np.nan)
    if elevation is not None and german:
        values = elevation.heights(
            np.array([p.lon for p in german], dtype=float),
            np.array([p.lat for p in german], dtype=float),
        )
    cur.execute(
        """CREATE TEMP TABLE _place (
             stop_place_id uuid PRIMARY KEY, geom geometry(Point, 4326) NOT NULL,
             geog geography NOT NULL, height_m real) ON COMMIT DROP"""
    )
    with cur.copy("COPY _place (stop_place_id, geom, geog, height_m) FROM STDIN") as copy:
        for place, height in zip(german, values, strict=True):
            point = f"SRID=4326;POINT({place.lon!r} {place.lat!r})"
            copy.write_row(
                (place.stop_place_id, point, point, None if np.isnan(height) else float(height))
            )
    cur.execute("ANALYZE _place")
    if elevation is not None:
        cur.execute(
            """INSERT INTO stop_place_height (feed_version_id, stop_place_id, height_m,
                                              elevation_source, elevation_sha256)
               SELECT %s, stop_place_id, height_m, %s, %s FROM _place WHERE height_m IS NOT NULL""",
            (feed_version_id, elevation.source, elevation.sha256),
        )


def _place_areas(cur: psycopg.Cursor, feed_version_id: int) -> None:
    for kind in PLACE_KINDS:
        params = {
            "v": feed_version_id,
            "kind": kind.value,
            "knn": KNN_CANDIDATES,
            "limit": CELL_NEAREST_LIMIT_M,
        }
        cur.execute(
            """INSERT INTO area_place (feed_version_id, stop_place_id, area_kind, area_id,
                                       relation, cells_covering, distance_m, border_m)
               SELECT %(v)s, p.stop_place_id, %(kind)s, pick.area_id, 'inside', pick.n, 0,
                      pick.border_m
                 FROM _place p
                 CROSS JOIN LATERAL (
                   SELECT c.area_id, c.border_m, (count(*) OVER ())::smallint AS n FROM (
                     SELECT a.area_id,
                            ST_Distance(ST_Boundary(a.geom)::geography, p.geog) AS border_m
                       FROM area a
                      WHERE a.area_kind = %(kind)s AND ST_Covers(a.geom, p.geom)) c
                    ORDER BY c.border_m DESC, c.area_id
                    LIMIT 1) pick""",
            params,
        )
        cur.execute(
            """INSERT INTO area_place (feed_version_id, stop_place_id, area_kind, area_id,
                                       relation, cells_covering, distance_m, border_m)
               SELECT %(v)s, p.stop_place_id, %(kind)s, n.area_id, 'nearest', 0, n.d, n.d
                 FROM _place p
                 CROSS JOIN LATERAL (
                   SELECT k.area_id, ST_Distance(k.geom::geography, p.geog) AS d
                     FROM (SELECT a.area_id, a.geom FROM area a WHERE a.area_kind = %(kind)s
                            ORDER BY a.geom <-> p.geom LIMIT %(knn)s) k
                    ORDER BY 2, 1
                    LIMIT 1) n
                WHERE n.d <= %(limit)s
                  AND NOT EXISTS (
                    SELECT 1 FROM area_place x
                     WHERE x.feed_version_id = %(v)s AND x.stop_place_id = p.stop_place_id
                       AND x.area_kind = %(kind)s)""",
            params,
        )
    cur.execute(
        """INSERT INTO area_place (feed_version_id, stop_place_id, area_kind, area_id, relation,
                                   cells_covering, distance_m, border_m)
           SELECT %(v)s, p.stop_place_id, m.area_kind, a.area_id, 'near', m.cells_covering,
                  ST_Distance(a.geom::geography, p.geog),
                  ST_Distance(ST_Boundary(a.geom)::geography, p.geog)
             FROM _place p
             JOIN area_place m ON m.feed_version_id = %(v)s AND m.stop_place_id = p.stop_place_id
                  AND m.area_kind = %(kind)s AND m.relation <> 'near'
             JOIN area a ON a.area_kind = m.area_kind AND a.area_id <> m.area_id
                  AND a.geom && ST_Expand(p.geom, %(degrees)s)
                  AND ST_DWithin(a.geom::geography, p.geog, %(near)s)""",
        {
            "v": feed_version_id,
            "kind": AreaKind.MUNICIPALITY.value,
            "degrees": NEAR_SEARCH_DEGREES,
            "near": NEAR_CELL_M,
        },
    )


def _place_sites(cur: psycopg.Cursor, feed_version_id: int) -> None:
    cur.execute(
        """CREATE TEMP TABLE _site ON COMMIT DROP AS
             SELECT w.site_id, p.parameter_group, p.resolution, w.geom::geography AS geog,
                    w.height_m
               FROM weather_site_product p JOIN weather_site w USING (site_id)
              WHERE p.active;
           CREATE INDEX ON _site USING gist (geog);
           ANALYZE _site"""
    )
    groups = list(SITE_LIMITS_M)
    cur.execute(
        """INSERT INTO stop_place_weather_site (feed_version_id, stop_place_id, parameter_group,
                     resolution, site_id, distance_m, nearest_site_id, limit_m, height_diff_m,
                     band_site_id, band_distance_m, band_height_diff_m)
           SELECT %(v)s, p.stop_place_id, k.parameter_group, k.resolution,
                  CASE WHEN n.distance_m <= k.limit_m THEN n.site_id END,
                  n.distance_m, n.site_id, k.limit_m,
                  CASE WHEN n.distance_m <= k.limit_m THEN n.height_m - p.height_m END,
                  b.site_id, b.distance_m, b.height_diff_m
             FROM _place p
             CROSS JOIN (
               SELECT DISTINCT s.parameter_group, s.resolution, l.limit_m, l.banded
                 FROM _site s
                 JOIN unnest(%(groups)s::text[], %(limits)s::integer[], %(banded)s::boolean[])
                      AS l(parameter_group, limit_m, banded) USING (parameter_group)) k
             CROSS JOIN LATERAL (
               SELECT c.site_id, c.height_m, c.distance_m FROM (
                 SELECT s.site_id, s.height_m, ST_Distance(s.geog, p.geog) AS distance_m
                   FROM _site s
                  WHERE s.parameter_group = k.parameter_group AND s.resolution = k.resolution
                  ORDER BY s.geog <-> p.geog LIMIT %(knn)s) c
                ORDER BY c.distance_m, c.site_id LIMIT 1) n
             LEFT JOIN LATERAL (
               SELECT s.site_id, ST_Distance(s.geog, p.geog) AS distance_m,
                      s.height_m - p.height_m AS height_diff_m
                 FROM _site s
                WHERE k.banded AND p.height_m IS NOT NULL
                  AND s.parameter_group = k.parameter_group AND s.resolution = k.resolution
                  AND ST_DWithin(s.geog, p.geog, k.limit_m)
                  AND abs(s.height_m - p.height_m) <= %(band)s
                ORDER BY 2, 1 LIMIT 1) b ON true""",
        {
            "v": feed_version_id,
            "groups": [g.value for g in groups],
            "limits": [SITE_LIMITS_M[g] for g in groups],
            "banded": [g in BAND_GROUPS for g in groups],
            "band": HEIGHT_BAND_M,
            "knn": KNN_CANDIDATES,
        },
    )


def _check_every_place_has_a_cell(cur: psycopg.Cursor, feed_version_id: int) -> None:
    """Fail when a German stop place has no cell of a kind inside or within the nearest limit:
    a cell that vanished from a release must not move its stations silently."""
    rows = cur.execute(
        """SELECT k.kind, sp.name, sp.stop_place_id::text
             FROM _place p
             JOIN stop_place sp USING (stop_place_id)
             CROSS JOIN unnest(%(kinds)s::text[]) AS k(kind)
            WHERE NOT EXISTS (
              SELECT 1 FROM area_place x
               WHERE x.feed_version_id = %(v)s AND x.stop_place_id = p.stop_place_id
                 AND x.area_kind = k.kind AND x.relation <> 'near')
            ORDER BY 1, 2, 3""",
        {"v": feed_version_id, "kinds": [k.value for k in PLACE_KINDS]},
    ).fetchall()
    if rows:
        listed = "; ".join(f"{kind}: {name} ({place})" for kind, name, place in rows[:10])
        msg = (
            f"feed version {feed_version_id}: {len(rows)} German stop places lie in no cell and"
            f" more than {CELL_NEAREST_LIMIT_M} m from the nearest, so a cell may have vanished"
            f" from the release: {listed}"
        )
        raise BuildError(msg)


def _feed_versions_with_rows(cur: psycopg.Cursor) -> set[int]:
    rows = cur.execute(
        """SELECT feed_version_id FROM area_place
           UNION SELECT feed_version_id FROM stop_place_weather_site
           UNION SELECT feed_version_id FROM stop_place_height"""
    ).fetchall()
    return {row[0] for row in rows}


@dataclass(frozen=True, slots=True)
class BuildResult:
    feed_versions: list[int]
    places: dict[int, list[Place]]
    repaired_geometries: int
    release_changed: bool


def _release_changed(cur: psycopg.Cursor, release: Release) -> bool:
    """Whether the pinned files differ from those the tables were built from."""
    stored = {
        row[0]
        for row in cur.execute(
            """SELECT source_sha256 FROM area
               UNION SELECT source_sha256 FROM weather_site_product"""
        ).fetchall()
    }
    return stored != {entry["sha256"] for entry in release.manifest["files"]}


def build_reference(
    conn: psycopg.Connection,
    feed_version_id: int,
    release: Release,
    elevation: Elevation | None,
    log: Callable[[str], None] = lambda _: None,
) -> BuildResult:
    """Replace the reference rows for ``feed_version_id`` in one transaction, under an advisory
    lock so that two builds wait for each other. When the pinned files differ from those the
    tables hold, every other feed version with place rows is rebuilt too, so that all rows refer
    to one release; otherwise only ``feed_version_id`` is."""
    places: dict[int, list[Place]] = {}
    with conn.transaction(), conn.cursor() as cur:
        cur.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (BUILD_LOCK,))
        _check_feed_version(cur, feed_version_id)
        upsert_sources(cur, [WARN_CELLS, SITES])
        by_ars, by_name = _land_codes(cur)
        changed = _release_changed(cur, release)
        others = _feed_versions_with_rows(cur) if changed else set()
        versions = sorted(others | {feed_version_id})
        log(f"release {'changed' if changed else 'unchanged'}, building feed versions {versions}")
        for table in ("stop_place_weather_site", "stop_place_height", "area_place"):
            cur.execute(
                sql.SQL("DELETE FROM {} WHERE feed_version_id = ANY(%s)").format(
                    sql.Identifier(table)
                ),
                (versions,),
            )
        repaired = _sync_areas(cur, release, by_ars)
        log("cells loaded")
        _sync_sites(cur, site_products(release), by_name)
        log("sites loaded")
        for version in versions:
            places[version] = feed_places(cur, version)
            _load_places(cur, version, places[version], elevation)
            log(f"feed version {version}: {len(places[version])} places with heights")
            _place_areas(cur, version)
            _check_every_place_has_a_cell(cur, version)
            log(f"feed version {version}: area_place")
            _place_sites(cur, version)
            log(f"feed version {version}: stop_place_weather_site")
            cur.execute("DROP TABLE _place; DROP TABLE _site")
    return BuildResult(versions, places, repaired, changed)

"""What a reference build produced, read back from the tables: counts per Land, the border and
outside cases with the rule applied, consistency between the cell layers and the site distances."""

from collections import Counter

import psycopg

from gerlines_signals.build import BuildResult, Place, Release
from gerlines_signals.sources import (
    ACTIVE_DAYS,
    BAND_GROUPS,
    CELL_NEAREST_LIMIT_M,
    HEIGHT_BAND_M,
    NEAR_CELL_M,
    PLACE_KINDS,
    SITE_LIMITS_M,
    AreaKind,
)

BORDER_BANDS_M = (50, 100, 250)
LISTED_CASES = 200


def _rows(cur: psycopg.Cursor, query: str, params: dict) -> list[dict]:
    cur.execute(query, params)
    names = [c.name for c in cur.description or []]
    return [dict(zip(names, row, strict=True)) for row in cur.fetchall()]


def _round(value: float | None, digits: int = 1) -> float | None:
    return None if value is None else round(float(value), digits)


def _place_counts(places: list[Place]) -> dict:
    return {
        "total": len(places),
        "german": sum(p.german for p in places),
        "foreign": sum(p.land_code == "foreign" for p in places),
        "no_geometry": sum(p.lon is None for p in places),
        "no_land": sum(p.lon is not None and p.land_code is None for p in places),
    }


def _area_counts(cur: psycopg.Cursor) -> dict:
    kinds = dict(cur.execute("SELECT area_kind, count(*) FROM area GROUP BY 1").fetchall())
    credit_rows = _rows(
        cur,
        """SELECT geometry_credit AS credit, geometry_licence AS licence, outline_drawable,
                  count(*) AS cells,
                  (SELECT count(DISTINCT ap.stop_place_id) FROM area_place ap
                     JOIN area x USING (area_kind, area_id)
                    WHERE x.geometry_credit = a.geometry_credit
                      AND ap.relation <> 'near') AS stations
             FROM area a GROUP BY 1, 2, 3 ORDER BY 4 DESC, 1""",
        {},
    )
    return {"cells": kinds, "geometry_credits": credit_rows}


def _relations(cur: psycopg.Cursor, v: int) -> dict:
    rows = cur.execute(
        """SELECT area_kind, CASE WHEN relation = 'inside' AND cells_covering > 1 THEN 'overlap'
                                  ELSE relation END, count(*)
             FROM area_place WHERE feed_version_id = %s GROUP BY 1, 2 ORDER BY 1, 2""",
        (v,),
    ).fetchall()
    out: dict[str, dict[str, int]] = {}
    for kind, relation, count in rows:
        out.setdefault(kind, {})[relation] = count
    return out


def _near(cur: psycopg.Cursor, v: int) -> dict:
    per_station = dict(
        cur.execute(
            """SELECT cells, count(*) FROM (
                 SELECT stop_place_id, count(*) AS cells FROM area_place
                  WHERE feed_version_id = %s AND area_kind = 'municipality'
                  GROUP BY 1) s
                GROUP BY 1 ORDER BY 1""",
            (v,),
        ).fetchall()
    )
    most = _rows(
        cur,
        """SELECT sp.name, count(*) AS cells,
                  array_agg(a.name || ' ' || ap.relation || ' ' || round(ap.distance_m)::text
                            ORDER BY ap.relation, ap.distance_m) AS touching
             FROM area_place ap JOIN area a USING (area_kind, area_id)
             JOIN stop_place sp USING (stop_place_id)
            WHERE ap.feed_version_id = %(v)s AND ap.area_kind = 'municipality'
            GROUP BY sp.stop_place_id, sp.name
           HAVING count(*) = (SELECT max(n) FROM (SELECT count(*) AS n FROM area_place
                               WHERE feed_version_id = %(v)s AND area_kind = 'municipality'
                               GROUP BY stop_place_id) x)
            ORDER BY sp.name""",
        {"v": v},
    )
    return {
        "near_m": NEAR_CELL_M,
        "stations_with_a_near_cell": sum(n for cells, n in per_station.items() if cells > 1),
        "stations_by_cells_touched": per_station,
        "most_cells_touched": most,
    }


def _cases(cur: psycopg.Cursor, v: int) -> list[dict]:
    rows = _rows(
        cur,
        """SELECT ap.area_kind, ap.relation, sp.stop_place_id::text, sp.name, l.land_code,
                  ap.area_id, a.name AS cell_name, ap.cells_covering,
                  round(ap.distance_m::numeric, 1) AS distance_m,
                  round(ap.border_m::numeric, 1) AS border_m,
                  (SELECT array_agg(o.area_id ORDER BY o.area_id) FROM area o
                    WHERE o.area_kind = ap.area_kind AND ST_Covers(o.geom, sp.geom)) AS covering
             FROM area_place ap
             JOIN area a USING (area_kind, area_id)
             JOIN stop_place sp USING (stop_place_id)
             LEFT JOIN stop_place_land l USING (stop_place_id)
            WHERE ap.feed_version_id = %(v)s
              AND (ap.relation = 'nearest' OR (ap.relation = 'inside' AND ap.cells_covering > 1))
            ORDER BY ap.area_kind, ap.relation, ap.distance_m DESC, sp.name
            LIMIT %(n)s""",
        {"v": v, "n": LISTED_CASES},
    )
    for row in rows:
        row["distance_m"] = _round(row["distance_m"])
        row["border_m"] = _round(row["border_m"])
        row["rule"] = (
            "covered by several cells: the cell whose border is farthest away, then the lower id"
            if row["relation"] == "inside"
            else f"in no cell: the nearest cell within {CELL_NEAREST_LIMIT_M} m"
        )
    return rows


def _missing(cur: psycopg.Cursor, v: int, places: list[Place]) -> dict[str, list[dict]]:
    german = {p.stop_place_id for p in places if p.german}
    out: dict[str, list[dict]] = {}
    for kind in PLACE_KINDS:
        placed = {
            row[0]
            for row in cur.execute(
                "SELECT stop_place_id::text FROM area_place WHERE feed_version_id = %s"
                " AND area_kind = %s AND relation <> 'near'",
                (v, kind.value),
            ).fetchall()
        }
        missing = sorted(german - placed)
        out[kind.value] = _rows(
            cur,
            """SELECT sp.stop_place_id::text, sp.name, ST_X(sp.geom) AS lon, ST_Y(sp.geom) AS lat,
                      (SELECT round(min(ST_Distance(a.geom::geography,
                                                    sp.geom::geography))::numeric)
                         FROM area a WHERE a.area_kind = %(kind)s) AS nearest_cell_m
                 FROM stop_place sp WHERE sp.stop_place_id = ANY(%(ids)s::uuid[])
                ORDER BY sp.name""",
            {"kind": kind.value, "ids": missing},
        )
    return out


def _border_bands(cur: psycopg.Cursor, v: int) -> dict:
    row = cur.execute(
        f"""SELECT {", ".join(f"count(*) FILTER (WHERE border_m < {b})" for b in BORDER_BANDS_M)}
              FROM area_place WHERE feed_version_id = %s AND area_kind = 'municipality'
               AND relation = 'inside' AND cells_covering = 1""",  # noqa: S608
        (v,),
    ).fetchone()
    return {
        f"within_and_under_{band}_m_of_the_border": count
        for band, count in zip(BORDER_BANDS_M, row, strict=True)
    }


def _by_land(cur: psycopg.Cursor, v: int) -> list[dict]:
    return _rows(
        cur,
        """WITH m AS (SELECT * FROM area_place WHERE feed_version_id = %(v)s
                        AND area_kind = 'municipality' AND relation <> 'near')
           SELECT l.land_code,
                  count(*) AS places,
                  count(*) FILTER (WHERE m.relation = 'inside' AND m.cells_covering = 1)
                    AS within_one_cell,
                  count(*) FILTER (WHERE m.relation = 'inside' AND m.cells_covering > 1)
                    AS overlap,
                  count(*) FILTER (WHERE m.relation = 'nearest') AS nearest,
                  count(*) FILTER (WHERE m.relation IS NULL) AS no_cell,
                  count(DISTINCT m.area_id) AS municipality_cells,
                  count(DISTINCT c.area_id) AS county_cells
             FROM _report_place p
             JOIN stop_place_land l USING (stop_place_id)
             LEFT JOIN m USING (stop_place_id)
             LEFT JOIN area_place c ON c.feed_version_id = %(v)s AND c.area_kind = 'county'
                  AND c.stop_place_id = p.stop_place_id
            GROUP BY 1 ORDER BY 1""",
        {"v": v},
    )


def _consistency(cur: psycopg.Cursor, v: int) -> dict:
    land = _rows(
        cur,
        """SELECT sp.name, sp.stop_place_id::text, l.land_code AS vg250_land,
                  a.land_code AS cell_land, round(ap.border_m::numeric, 1) AS border_m
             FROM area_place ap JOIN area a USING (area_kind, area_id)
             JOIN stop_place sp USING (stop_place_id) JOIN stop_place_land l USING (stop_place_id)
            WHERE ap.feed_version_id = %(v)s AND ap.area_kind = 'land'
              AND a.land_code <> l.land_code ORDER BY sp.name""",
        {"v": v},
    )
    county = _rows(
        cur,
        """SELECT sp.name, sp.stop_place_id::text, m.area_id AS municipality_cell,
                  am.county_id, c.area_id AS county_cell, ac.name AS county_name,
                  c.area_id %% 1000 = 999 AS joined_city_and_county
             FROM area_place m JOIN area am USING (area_kind, area_id)
             JOIN area_place c ON c.feed_version_id = m.feed_version_id
                  AND c.stop_place_id = m.stop_place_id AND c.area_kind = 'county'
             JOIN area ac ON ac.area_kind = 'county' AND ac.area_id = c.area_id
             JOIN stop_place sp ON sp.stop_place_id = m.stop_place_id
            WHERE m.feed_version_id = %(v)s AND m.area_kind = 'municipality'
              AND m.relation <> 'near' AND substr(c.area_id::text, 2, 5) <> am.county_id
            ORDER BY sp.name""",
        {"v": v},
    )
    for row in land:
        row["border_m"] = _round(row["border_m"])
    return {
        "land_cell_differs_from_vg250_land": land,
        "county_cell_differs_from_municipality_county": county,
    }


def _bands(cur: psycopg.Cursor, v: int) -> dict:
    counts = _rows(
        cur,
        """SELECT parameter_group, resolution,
                  count(site_id) AS places_with_site,
                  count(*) FILTER (WHERE abs(height_diff_m) > %(band)s) AS nearest_outside_band,
                  count(*) FILTER (WHERE band_site_id <> site_id) AS band_site_differs,
                  count(*) FILTER (WHERE abs(height_diff_m) > %(band)s AND band_site_id IS NULL)
                    AS no_site_in_band,
                  round((percentile_cont(0.5) WITHIN GROUP (ORDER BY band_distance_m)
                         FILTER (WHERE band_site_id <> site_id) / 1000)::numeric, 1)
                    AS median_changed_band_km
             FROM stop_place_weather_site
            WHERE feed_version_id = %(v)s AND parameter_group = ANY(%(groups)s)
            GROUP BY 1, 2 ORDER BY 1, 2""",
        {"v": v, "band": HEIGHT_BAND_M, "groups": [g.value for g in BAND_GROUPS]},
    )
    examples = _rows(
        cur,
        """SELECT sp.name, h.height_m::numeric(7, 1) AS place_height_m,
                  w.site_id AS nearest_site, n.name AS nearest_name,
                  round((w.distance_m / 1000)::numeric, 1) AS nearest_km,
                  w.height_diff_m::numeric(7, 1) AS nearest_height_diff_m,
                  w.band_site_id AS band_site, b.name AS band_name,
                  round((w.band_distance_m / 1000)::numeric, 1) AS band_km,
                  w.band_height_diff_m::numeric(7, 1) AS band_height_diff_m
             FROM stop_place_weather_site w
             JOIN stop_place sp USING (stop_place_id)
             JOIN stop_place_height h USING (feed_version_id, stop_place_id)
             JOIN weather_site n ON n.site_id = w.site_id
             LEFT JOIN weather_site b ON b.site_id = w.band_site_id
            WHERE w.feed_version_id = %(v)s AND w.parameter_group = 'temperature'
              AND w.resolution = '10_minutes' AND abs(w.height_diff_m) > %(band)s
            ORDER BY abs(w.height_diff_m) DESC, sp.name LIMIT 12""",
        {"v": v, "band": HEIGHT_BAND_M},
    )
    for row in [*counts, *examples]:
        for key, value in row.items():
            if key.endswith(("_km", "_m")) and value is not None:
                row[key] = float(value)
    return {"band_m": HEIGHT_BAND_M, "counts": counts, "largest_height_differences": examples}


def _heights(cur: psycopg.Cursor, v: int) -> dict:
    (row,) = _rows(
        cur,
        """SELECT count(*) AS places, min(height_m) AS min_m,
                  percentile_cont(0.5) WITHIN GROUP (ORDER BY height_m) AS median_m,
                  max(height_m) AS max_m,
                  array_agg(DISTINCT elevation_source || ' ' || elevation_sha256) AS files
             FROM stop_place_height WHERE feed_version_id = %(v)s""",
        {"v": v},
    )
    for key in ("min_m", "median_m", "max_m"):
        row[key] = _round(row[key])
    return row


def _site_counts(cur: psycopg.Cursor) -> list[dict]:
    return _rows(
        cur,
        """SELECT parameter_group, resolution, count(*) AS listed,
                  count(*) FILTER (WHERE released) AS released,
                  count(*) FILTER (WHERE active) AS active, max(last_date)::text AS newest
             FROM weather_site_product GROUP BY 1, 2 ORDER BY 1, 2""",
        {},
    )


_DISTANCE_STATS = """
  count(*) AS places,
  count(w.site_id) AS within_limit,
  count(*) - count(w.site_id) AS beyond_limit,
  round((percentile_cont(0.5) WITHIN GROUP (ORDER BY w.distance_m) / 1000)::numeric, 2)
    AS median_km,
  round((percentile_cont(0.95) WITHIN GROUP (ORDER BY w.distance_m) / 1000)::numeric, 2)
    AS p95_km,
  round((max(w.distance_m) / 1000)::numeric, 2) AS max_km,
  round(percentile_cont(0.5) WITHIN GROUP (ORDER BY abs(w.height_diff_m))::numeric, 0)
    AS median_abs_height_diff_m,
  round(percentile_cont(0.95) WITHIN GROUP (ORDER BY abs(w.height_diff_m))::numeric, 0)
    AS p95_abs_height_diff_m,
  round(max(abs(w.height_diff_m))::numeric, 0) AS max_abs_height_diff_m"""


def _distances(cur: psycopg.Cursor, v: int) -> dict:
    overall = _rows(
        cur,
        f"""SELECT parameter_group, resolution, min(limit_m) AS limit_m, {_DISTANCE_STATS}
              FROM stop_place_weather_site w WHERE feed_version_id = %(v)s
             GROUP BY 1, 2 ORDER BY 1, 2""",  # noqa: S608
        {"v": v},
    )
    by_land = _rows(
        cur,
        f"""SELECT parameter_group, resolution, l.land_code, {_DISTANCE_STATS}
              FROM stop_place_weather_site w JOIN stop_place_land l USING (stop_place_id)
             WHERE feed_version_id = %(v)s
             GROUP BY 1, 2, 3 ORDER BY 1, 2, 3""",  # noqa: S608
        {"v": v},
    )
    farthest = _rows(
        cur,
        """SELECT parameter_group, resolution, sp.name, l.land_code,
                  round((w.distance_m / 1000)::numeric, 1) AS km, w.nearest_site_id
             FROM stop_place_weather_site w JOIN stop_place sp USING (stop_place_id)
             JOIN stop_place_land l USING (stop_place_id)
            WHERE w.feed_version_id = %(v)s AND w.site_id IS NULL
            ORDER BY 1, 2, w.distance_m DESC""",
        {"v": v},
    )
    for rows in (overall, by_land):
        for row in rows:
            for key, value in row.items():
                if key.endswith(("_km", "_m")) and value is not None:
                    row[key] = float(value)
    for row in farthest:
        row["km"] = float(row["km"])
    return {"overall": overall, "by_land": by_land, "beyond_limit": farthest}


def reference_report(
    conn: psycopg.Connection,
    result: BuildResult,
    feed_version_id: int,
    release: Release,
    dem: dict | None,
) -> dict:
    places = result.places[feed_version_id]
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            "CREATE TEMP TABLE _report_place (stop_place_id uuid PRIMARY KEY) ON COMMIT DROP"
        )
        with cur.copy("COPY _report_place FROM STDIN") as copy:
            for place in places:
                if place.german:
                    copy.write_row((place.stop_place_id,))
        relations = _relations(cur, feed_version_id)
        municipal = relations.get(AreaKind.MUNICIPALITY.value, {})
        missing = _missing(cur, feed_version_id, places)
        report = {
            "feed_version_id": feed_version_id,
            "release": {
                "folder": str(release.folder),
                "fetched_at": release.manifest["fetched_at"],
                "files": [
                    {k: e.get(k) for k in ("name", "bytes", "sha256", "release_date", "features")}
                    for e in release.manifest["files"]
                ],
            },
            "dem": dem,
            "rules": {
                "cell": "the cell that covers the point; in an overlap the one whose border is "
                "farthest away, then the lower id; outside all cells the nearest within "
                f"{CELL_NEAREST_LIMIT_M} m, else none",
                "site": "the nearest active site per parameter group and resolution (released, "
                f"reporting within {ACTIVE_DAYS} days of the newest site of its list), none beyond "
                "the limit",
                "site_limits_m": {g.value: m for g, m in SITE_LIMITS_M.items()},
            },
            "places": _place_counts(places),
            "areas": {**_area_counts(cur), "geometries_repaired": result.repaired_geometries},
            "relations": relations,
            "near_cells": _near(cur, feed_version_id),
            "exactly_one_municipality_cell": municipal.get("inside", 0),
            "municipality_overlap": municipal.get("overlap", 0),
            "municipality_nearest": municipal.get("nearest", 0),
            "municipality_none": len(missing[AreaKind.MUNICIPALITY.value]),
            "border": _border_bands(cur, feed_version_id),
            "cases": _cases(cur, feed_version_id),
            "no_cell": missing,
            "by_land": _by_land(cur, feed_version_id),
            "consistency": _consistency(cur, feed_version_id),
            "sites": _site_counts(cur),
            "site_distances": _distances(cur, feed_version_id),
            "heights": _heights(cur, feed_version_id),
            "height_band": _bands(cur, feed_version_id),
            "rebuilt_feed_versions": result.feed_versions,
            "release_changed": result.release_changed,
        }
    report["sites_by_state"] = dict(
        Counter(
            row[0]
            for row in conn.execute(
                "SELECT coalesce(land_code, state_name) FROM weather_site"
            ).fetchall()
        )
    )
    return report

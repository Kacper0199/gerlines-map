"""Read what the alias rules need from the database, write the build and report on it.

The tables are replaced in one transaction, so a rerun from the same inputs leaves identical rows.
The link from a town to its stations is not stored: a town holds the stop places whose
municipality warn cell (``area_place`` inside or nearest, migration 0099) carries its key, and
those of a neighbouring cell within 250 m (``near``), per feed version; ``station_report`` counts
the towns and aliases that lead to no station in one version.
"""

import csv
from pathlib import Path

import psycopg

from gerlines_catalog import place_names
from gerlines_catalog.place_aliases import LICENCE, SOURCE_ID, AliasBuild, Context

SOURCE = {
    "source_id": SOURCE_ID,
    "name": "Wikidata",
    "homepage_url": "https://www.wikidata.org/",
    "licence": "CC0-1.0",
    "licence_url": "https://creativecommons.org/publicdomain/zero/1.0/",
    "attribution": "Wikidata contributors",
}
LOCK = "gerlines-place-alias"

ALIAS_COLUMNS = (
    "alias_folded", "language", "target_kind", "target_id", "alias", "status", "ambiguity",
    "alias_rank", "source_item", "source_field", "source_text", "source_id", "licence",
    "input_file", "input_sha256", "release_date",
)  # fmt: skip
REGION_COLUMNS = (
    "region_id", "name_de", "name_en", "name_pl", "land_code", "county_ids", "municipality_ags",
    "extent", "source_id", "licence", "input_file", "input_sha256", "release_date",
)  # fmt: skip

TOWN_STATIONS = """
SELECT a.ags, ap.relation, p.name, d.name AS shown
  FROM area_place ap
  JOIN area a ON a.area_kind = ap.area_kind AND a.area_id = ap.area_id
  JOIN stop_place p ON p.stop_place_id = ap.stop_place_id
  LEFT JOIN stop_place_display_name d ON d.stop_place_id = ap.stop_place_id
 WHERE ap.feed_version_id = %(feed_version)s AND ap.area_kind = 'municipality'
   AND a.ags IS NOT NULL
 ORDER BY a.ags, p.name
"""
TOWN_TIERS = """
SELECT a.ags, min(t.tier) AS tier
  FROM station_tier t
 CROSS JOIN LATERAL unnest(t.member_ids) AS m(stop_place_id)
  JOIN area_place ap
    ON ap.feed_version_id = t.feed_version_id AND ap.stop_place_id = m.stop_place_id
  JOIN area a ON a.area_kind = ap.area_kind AND a.area_id = ap.area_id
 WHERE t.feed_version_id = %(feed_version)s AND ap.area_kind = 'municipality'
   AND ap.relation IN ('inside', 'nearest') AND a.ags IS NOT NULL
 GROUP BY a.ags
 ORDER BY a.ags
"""
COUNTY_CELLS = "SELECT area_id, name FROM area WHERE area_kind = 'county' ORDER BY area_id"
COUNTY_WORDS = ("landkreis", "kreis")


def read_places(path: Path) -> dict[str, str]:
    """The German name of each place of search's places file by its id."""
    with path.open(encoding="utf-8", newline="") as handle:
        rows = csv.DictReader(handle, delimiter="\t", quoting=csv.QUOTE_NONE)
        return {row["id"]: row["name_de"] for row in rows}


def county_name(cell_name: str) -> str:
    """A county cell's name without its part (`` - Bergland``), Kreis or Landkreis before it and
    kreis at its end, folded: ``Vogtlandkreis - Tiefland`` is ``vogtland``."""
    name = cell_name.split(" - ", maxsplit=1)[0]
    words = place_names.fold(name).split()
    if words and words[0] in COUNTY_WORDS:
        words = words[1:]
    if words and words[-1].endswith("kreis") and len(words[-1]) > len("kreis"):
        words[-1] = words[-1].removesuffix("kreis")
    return " ".join(words)


def county_key(area_id: int) -> str:
    """The county key of a county warn cell: the five digits after its first one."""
    return str(area_id)[1:6]


def read_context(conn: psycopg.Connection, feed_version: int, places: Path) -> Context:
    town_stations: dict[str, set[frozenset[str]]] = {}
    station_names: set[str] = set()
    for ags, relation, name, shown in conn.execute(TOWN_STATIONS, {"feed_version": feed_version}):
        for station in (name, shown):
            if station is None:
                continue
            station_names.add(place_names.fold(station))
            if relation in ("inside", "nearest"):
                town_stations.setdefault(ags, set()).add(place_names.words_of(station))
    counties: dict[str, set[str]] = {}
    for area_id, name in conn.execute(COUNTY_CELLS):
        counties.setdefault(county_name(name), set()).add(county_key(area_id))
    tiers = dict(conn.execute(TOWN_TIERS, {"feed_version": feed_version}).fetchall())
    return Context(
        places=read_places(places),
        town_stations={
            ags: tuple(sorted(found, key=sorted)) for ags, found in sorted(town_stations.items())
        },
        station_names=frozenset(station_names),
        counties={name: tuple(sorted(keys)) for name, keys in sorted(counties.items())},
        town_tiers=tiers,
    )


class RegionLandError(ValueError):
    """A region's members lie in more than one Land or in none."""


def _land_codes(conn: psycopg.Connection) -> dict[str, str]:
    rows = conn.execute("SELECT ars, land_code FROM land WHERE ars IS NOT NULL").fetchall()
    return dict(rows)


def write(
    conn: psycopg.Connection, build: AliasBuild, release_date: str, region_sha256: str
) -> dict:
    """Replace both tables with the build; returns the row counts written."""
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (LOCK,))
        conn.execute(
            """INSERT INTO source (source_id, name, homepage_url, licence, licence_url, attribution)
               VALUES (%(source_id)s, %(name)s, %(homepage_url)s, %(licence)s, %(licence_url)s,
                       %(attribution)s)
               ON CONFLICT (source_id) DO UPDATE SET
                 name = excluded.name, homepage_url = excluded.homepage_url,
                 licence = excluded.licence, licence_url = excluded.licence_url,
                 attribution = excluded.attribution""",
            SOURCE,
        )
        lands = _land_codes(conn)
        conn.execute("DELETE FROM place_alias")
        conn.execute("DELETE FROM place_region")
        alias_rows = [
            (
                row.folded, row.language, row.target_kind, row.target_id, row.alias, row.status,
                row.reason, row.rank, row.source_item, row.source_field, row.source_text,
                SOURCE_ID, LICENCE, row.source_file, row.source_sha256, release_date,
            )
            for row in build.rows
        ]  # fmt: skip
        region_rows = []
        for region in build.regions:
            member_lands = {lands.get(key[:2]) for _kind, key in region.members}
            if len(member_lands) != 1 or None in member_lands:
                found = sorted(map(str, member_lands))
                msg = f"region {region.item} {region.german} lies in Länder {found}"
                raise RegionLandError(msg)
            region_rows.append(
                (
                    region.item, region.german, region.names.get("en"), region.names.get("pl"),
                    member_lands.pop(),
                    [key for kind, key in region.members if kind == "county"],
                    [key for kind, key in region.members if kind == "municipality"],
                    region.extent, SOURCE_ID, LICENCE, "region-items.json", region_sha256,
                    release_date,
                )
            )  # fmt: skip
        with conn.cursor() as cur:
            cur.executemany(
                f"INSERT INTO place_alias ({', '.join(ALIAS_COLUMNS)})"  # noqa: S608
                f" VALUES ({', '.join(['%s'] * len(ALIAS_COLUMNS))})",
                alias_rows,
            )
            cur.executemany(
                f"INSERT INTO place_region ({', '.join(REGION_COLUMNS)})"  # noqa: S608
                f" VALUES ({', '.join(['%s'] * len(REGION_COLUMNS))})",
                region_rows,
            )
    return {"place_alias": len(alias_rows), "place_region": len(region_rows)}


def fingerprint(conn: psycopg.Connection) -> dict[str, dict[str, object]]:
    """Row count and MD5 of each table in a fixed order, to show that a rerun changes nothing."""
    found: dict[str, dict[str, object]] = {}
    for table in ("place_alias", "place_region"):
        count, digest = conn.execute(
            f"SELECT count(*), md5(coalesce(string_agg(t::text, E'\\n' ORDER BY t::text), ''))"  # noqa: S608
            f" FROM {table} t"
        ).fetchone() or (0, "")
        found[table] = {"rows": count, "md5": digest}
    return found


def _spread(found: list[str], count: int = 10) -> list[str]:
    return found[:: max(1, len(found) // count)][:count]


def station_report(conn: psycopg.Connection, feed_version: int) -> dict[str, object]:
    """Towns and kept aliases that lead to a station in the feed version, and those that do not,
    with the stations of the town's own cell only and with those of the near band as well."""
    own: set[str] = set()
    near: set[str] = set()
    for ags, relation, _name, _shown in conn.execute(TOWN_STATIONS, {"feed_version": feed_version}):
        (own if relation in ("inside", "nearest") else near).add(ags)
    rows = conn.execute(
        "SELECT target_id, count(*) FROM place_alias"
        " WHERE target_kind = 'town' AND status = 'kept' GROUP BY target_id"
    ).fetchall()
    towns = dict(rows)
    without_own = sorted(set(towns) - own)
    without = sorted(set(towns) - own - near)
    gained = sorted(set(without_own) - set(without))
    return {
        "feed_version": feed_version,
        "towns_with_a_station_in_their_cell": len(own),
        "towns_with_a_station_in_their_cell_or_its_near_band": len(own | near),
        "towns_with_kept_aliases": len(towns),
        "of_them_without_a_station_in_their_cell": len(without_own),
        "of_those_with_one_in_the_near_band": len(gained),
        "near_band_examples": _spread(gained),
        "of_them_without_any_station": len(without),
        "kept_town_aliases_without_any_station": sum(towns[t] for t in without),
        "examples_without_any_station": _spread(without),
    }

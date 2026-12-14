"""The ``station-tiers`` step: read a feed version's served stop places, cluster and tier them,
and replace the version's rows of ``station_tier`` in one transaction (a rerun gives the same rows).

Trains are counted on one reference service day (the Wednesday of the feed's first week unless
``day`` is given): a train calls at a place when its service runs that day and its pattern stops
there; long-distance trains are those of category ``hsr``, ``ld`` or ``night``. A station counts
each train once, whichever of its stop places it calls at.
"""

from collections.abc import Callable, Sequence
from datetime import date, datetime

import psycopg

from gerlines_static_import import db
from gerlines_static_import.display_names import STADA
from gerlines_static_import.load import DELFI
from gerlines_static_import.stada import StadaPayload
from gerlines_static_import.station_tiers import (
    DECIDED_BY_STADA,
    RULE_VERSION,
    ServedPlace,
    Station,
    apply_grid_guarantee,
    build_stations,
    cluster_places,
    reference_day,
    tier_report,
)


class NoTrainsError(SystemExit):
    """The feed version has no train on the chosen day."""


_CALLS = """
WITH active AS (
  SELECT t.trip_key, t.trip_pattern_id, t.category_code
    FROM trip t
    JOIN service_calendar c USING (feed_version_id, service_key)
    LEFT JOIN service_calendar_date x
      ON x.feed_version_id = t.feed_version_id AND x.service_key = t.service_key
     AND x.service_date = %(day)s
   WHERE t.feed_version_id = %(feed)s
     AND coalesce(
           x.exception_type = 1,
           c.start_date <= %(day)s AND c.end_date >= %(day)s
             AND (c.weekdays >> %(weekday)s) & 1 = 1,
           false)
), calls AS (
  SELECT DISTINCT sp.stop_place_id, a.trip_key,
         a.category_code IN ('hsr', 'ld', 'night') AS long_distance
    FROM active a
    JOIN trip_pattern_stop tps
      ON tps.feed_version_id = %(feed)s AND tps.trip_pattern_id = a.trip_pattern_id
    JOIN stop_point sp ON sp.stop_point_id = tps.stop_point_id
)
"""

SERVED_QUERY = (
    _CALLS
    + """
SELECT p.stop_place_id::text, p.name, coalesce(d.name, p.name), p.eva, p.dhid,
       ST_X(p.geom), ST_Y(p.geom), l.land_code,
       count(*)::int, (count(*) FILTER (WHERE c.long_distance))::int
  FROM calls c
  JOIN stop_place p ON p.stop_place_id = c.stop_place_id
  LEFT JOIN stop_place_display_name d ON d.stop_place_id = p.stop_place_id
  LEFT JOIN stop_place_land l ON l.stop_place_id = p.stop_place_id
 WHERE p.geom IS NOT NULL
 GROUP BY p.stop_place_id, d.name, l.land_code
 ORDER BY 1
"""
)

STATION_COUNTS_QUERY = (
    _CALLS
    + """
SELECT m.station, count(DISTINCT c.trip_key)::int,
       (count(DISTINCT c.trip_key) FILTER (WHERE c.long_distance))::int
  FROM calls c
  JOIN unnest(%(places)s::uuid[], %(stations)s::int[]) AS m (stop_place_id, station)
    ON m.stop_place_id = c.stop_place_id
 GROUP BY m.station
 ORDER BY m.station
"""
)

INSERT = """
INSERT INTO station_tier (
  feed_version_id, station_id, service_date, name, geom, land_code, eva, dhid, member_ids,
  tier, rule_tier, decided_by, decided_source_id, trains, long_distance,
  stada_number, stada_match, stada_price_class, stada_category, stada_sha256,
  stada_observed_at, rule_version)
VALUES (%s, %s, %s, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326), %s, %s, %s, %s::uuid[],
        %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
"""


def feed_dates(
    conn: psycopg.Connection, feed_version_id: int
) -> tuple[date, date | None, date | None]:
    """Publication day and validity of a feed version."""
    row = conn.execute(
        "SELECT published_on, valid_from, valid_to FROM feed_version WHERE feed_version_id = %s",
        (feed_version_id,),
    ).fetchone()
    if row is None:
        msg = f"feed version {feed_version_id} does not exist"
        raise SystemExit(msg)
    return row[0], row[1], row[2]


def _params(feed_version_id: int, day: date) -> dict[str, object]:
    return {"feed": feed_version_id, "day": day, "weekday": day.weekday()}


def read_served_places(
    conn: psycopg.Connection, feed_version_id: int, day: date
) -> list[ServedPlace]:
    return [
        ServedPlace(
            stop_place_id=row[0],
            name=row[1],
            shown_name=row[2],
            eva=row[3],
            dhid=row[4],
            lon=row[5],
            lat=row[6],
            land_code=row[7],
            trains=row[8],
            long_distance=row[9],
        )
        for row in conn.execute(SERVED_QUERY, _params(feed_version_id, day))
    ]


def count_stations(
    conn: psycopg.Connection,
    feed_version_id: int,
    day: date,
    clusters: Sequence[Sequence[ServedPlace]],
) -> list[tuple[int, int]]:
    """Trains and long-distance trains per cluster, each train once over all its members."""
    places = [p.stop_place_id for members in clusters for p in members]
    stations = [i for i, members in enumerate(clusters) for _ in members]
    params = _params(feed_version_id, day) | {"places": places, "stations": stations}
    counted = {row[0]: (row[1], row[2]) for row in conn.execute(STATION_COUNTS_QUERY, params)}
    return [counted[i] for i in range(len(clusters))]


def _source_of(station: Station) -> str:
    return STADA.source_id if station.decided_by == DECIDED_BY_STADA else DELFI.source_id


def write_station_tiers(
    conn: psycopg.Connection,
    feed_version_id: int,
    day: date,
    stations: Sequence[Station],
    stada: StadaPayload,
) -> int:
    """Replace the feed version's rows, each naming the StaDa payload it used; the caller
    commits."""
    observed = datetime.fromisoformat(stada.observed_at) if stada.observed_at else None
    db.upsert_sources(conn, [DELFI, STADA])
    with conn.cursor() as cur:
        cur.execute("DELETE FROM station_tier WHERE feed_version_id = %s", (feed_version_id,))
        cur.executemany(
            INSERT,
            [
                (
                    feed_version_id,
                    s.station_id,
                    day,
                    s.name,
                    s.lon,
                    s.lat,
                    s.land_code,
                    s.eva,
                    s.dhid,
                    list(s.member_ids),
                    s.tier,
                    s.rule_tier,
                    s.decided_by,
                    _source_of(s),
                    s.trains,
                    s.long_distance,
                    s.stada.number if s.stada else None,
                    s.stada_match,
                    s.stada.price_class if s.stada else None,
                    s.stada.category if s.stada else None,
                    stada.sha256,
                    observed,
                    RULE_VERSION,
                )
                for s in stations
            ],
        )
    return len(stations)


def run_station_tiers(
    feed_version_id: int,
    load_stada: Callable[[date], StadaPayload],
    database_url: str,
    *,
    day: date | None = None,
    dry_run: bool = False,
) -> dict:
    """Cluster, tier and (unless ``dry_run``) replace one feed version's stations;
    ``load_stada`` gets the feed's publication day, so a rebuild of an older version can read the
    StaDa payload of its time."""
    with psycopg.connect(database_url) as conn:
        if dry_run:
            conn.read_only = True
        published_on, valid_from, valid_to = feed_dates(conn, feed_version_id)
        stada = load_stada(published_on)
        chosen = day or reference_day(published_on, valid_from, valid_to)
        places = read_served_places(conn, feed_version_id, chosen)
        if not places:
            msg = f"feed version {feed_version_id} has no trains on {chosen}"
            raise NoTrainsError(msg)
        clusters = cluster_places(places)
        counts = count_stations(conn, feed_version_id, chosen, clusters)
        built, conflicts = build_stations(clusters, counts, stada.index)
        stations = apply_grid_guarantee(built)
        written = (
            0 if dry_run else write_station_tiers(conn, feed_version_id, chosen, stations, stada)
        )
    return {
        "feed_version_id": feed_version_id,
        "service_date": chosen.isoformat(),
        "stada": {
            "origin": stada.origin,
            "observed_at": stada.observed_at,
            "sha256": stada.sha256,
            "stations": stada.stations,
            "eva_numbers": len(stada.index.by_eva),
            "ifopts": len(stada.index.by_ifopt),
            "conflicts": conflicts,
            "skipped": list(stada.skipped),
        },
        "written": written,
        "dry_run": dry_run,
    } | tier_report(stations, served_places=len(places))

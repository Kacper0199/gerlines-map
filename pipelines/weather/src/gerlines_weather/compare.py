"""Compare the history read through our join with two outside sources for the same place and hour.

Bright Sky (api.brightsky.dev, MIT code) serves the same DWD station files through other code. Where
it reads the same site as we do, a difference can only come from parsing (time, units, missing
values); where it picks another site, the difference shows how its choice (nearest by distance)
differs from ours (band site first). It is one request per station, so it covers a sample.

Open-Meteo's archive (archive-api.open-meteo.com, CC BY 4.0) is a model reanalysis on a grid,
downscaled to the point. It is independent of the stations, so it checks plausibility only: a large
difference flags a site at another height or distance, or a measurement of something else, and
proves nothing about which value is right. Many points go into one request.

Neither source is shown to users; the answers are saved with URL, time and sha256.
"""

import json
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from urllib.parse import urlencode

import psycopg

from gerlines_weather import fetch as fetching

DAYS = (
    date(2025, 11, 5),
    date(2025, 11, 6),
    date(2025, 11, 7),
    date(2025, 11, 17),
    date(2025, 11, 20),
    date(2025, 11, 21),
)
OPEN_METEO = "https://archive-api.open-meteo.com/v1/archive"
OPEN_METEO_LICENCE = "CC BY 4.0 (Open-Meteo, open-meteo.com)"
OPEN_METEO_HOURLY = ("temperature_2m", "precipitation", "wind_gusts_10m", "snow_depth")
OPEN_METEO_BATCH = 110
OPEN_METEO_PAUSE_S = 20.0
BRIGHT_SKY = "https://api.brightsky.dev/weather"
BRIGHT_SKY_LICENCE = "DWD data CC BY 4.0 through Bright Sky (MIT)"
BRIGHT_SKY_PAUSE_S = 2.0
BRIGHT_SKY_BUSIEST = 20
BRIGHT_SKY_BANDED = 5
KMH_PER_MS = 3.6
EQUAL_WITHIN = 0.051
PARAMETERS = ("temperature_c", "precipitation_mm", "gust_m_s", "snow_depth_cm")
BRIGHT_SKY_FIELD = {
    "temperature_c": "temperature",
    "precipitation_mm": "precipitation",
    "gust_m_s": "wind_gust_speed",
}
OPEN_METEO_FIELD = {
    "temperature_c": "temperature_2m",
    "precipitation_mm": "precipitation",
    "gust_m_s": "wind_gusts_10m",
    "snow_depth_cm": "snow_depth",
}


@dataclass(frozen=True, slots=True)
class Station:
    stop_place_id: str
    name: str
    lon: float
    lat: float
    height_m: float | None
    calls: int


def stamps(days: Iterable[date] = DAYS) -> list[datetime]:
    """The 24 DWD hour stamps of each UTC date."""
    return [
        datetime(day.year, day.month, day.day, hour, tzinfo=UTC)
        for day in days
        for hour in range(24)
    ]


def busiest(conn: psycopg.Connection, feed_version_id: int, count: int) -> list[Station]:
    """German stop places ranked by the trips of the feed version that call at them."""
    rows = conn.execute(
        """SELECT sp.stop_place_id::text, sp.name, ST_X(sp.geom), ST_Y(sp.geom), h.height_m,
                  count(*)::integer AS calls
             FROM trip t
             JOIN trip_pattern_stop tps
               ON tps.feed_version_id = t.feed_version_id
              AND tps.trip_pattern_id = t.trip_pattern_id
             JOIN stop_point pt ON pt.stop_point_id = tps.stop_point_id
             JOIN stop_place sp ON sp.stop_place_id = pt.stop_place_id
             JOIN stop_place_land l ON l.stop_place_id = sp.stop_place_id
             LEFT JOIN stop_place_height h
               ON h.feed_version_id = t.feed_version_id AND h.stop_place_id = sp.stop_place_id
            WHERE t.feed_version_id = %s AND l.land_code <> 'foreign'
            GROUP BY 1, 2, 3, 4, 5
            ORDER BY calls DESC, sp.name
            LIMIT %s""",
        (feed_version_id, count),
    ).fetchall()
    return [Station(*row) for row in rows]


def stations_named(
    conn: psycopg.Connection, feed_version_id: int, names: list[str]
) -> list[Station]:
    rows = conn.execute(
        """SELECT DISTINCT sp.stop_place_id::text, sp.name, ST_X(sp.geom), ST_Y(sp.geom),
                  h.height_m, 0
             FROM stop_place sp
             JOIN stop_place_weather_site m
               ON m.stop_place_id = sp.stop_place_id AND m.feed_version_id = %s
             LEFT JOIN stop_place_height h
               ON h.feed_version_id = m.feed_version_id AND h.stop_place_id = sp.stop_place_id
            WHERE sp.name = ANY(%s)
            ORDER BY 2""",
        (feed_version_id, names),
    ).fetchall()
    return [Station(*row) for row in rows]


def our_readings(
    conn: psycopg.Connection, feed_version_id: int, stations: list[Station], hours: list[datetime]
) -> dict[tuple[str, datetime, str], dict]:
    rows = conn.execute(
        """SELECT p.id::text, h.at, r.parameter, r.value, r.status, r.site_id, r.site_name,
                  r.site_role, r.distance_m, r.height_diff_m
             FROM unnest(%s::uuid[]) p(id)
             CROSS JOIN unnest(%s::timestamptz[]) h(at)
             CROSS JOIN LATERAL weather_at_stop_place(%s, p.id, h.at) r""",
        ([s.stop_place_id for s in stations], hours, feed_version_id),
    ).fetchall()
    return {
        (row[0], row[1], row[2]): {
            "value": None if row[3] is None else round(float(row[3]), 1),
            "status": row[4],
            "site_id": row[5],
            "site_name": row[6],
            "site_role": row[7],
            "distance_m": row[8],
            "height_diff_m": row[9],
        }
        for row in rows
    }


def band_pairs(conn: psycopg.Connection, feed_version_id: int, hours: list[datetime]) -> list[dict]:
    """Stop places whose band site differs from the nearest site, with the mean absolute
    difference of the two sites' temperature and gusts over ``hours`` where both have a value."""
    rows = conn.execute(
        """SELECT m.stop_place_id::text, sp.name, m.parameter_group, m.site_id, wn.name,
                  wn.height_m, m.distance_m, m.height_diff_m, m.band_site_id, wb.name, wb.height_m,
                  m.band_distance_m, m.band_height_diff_m,
                  count(*) FILTER (WHERE x.v IS NOT NULL AND y.v IS NOT NULL)::integer,
                  avg(abs(x.v - y.v)), avg(y.v - x.v)
             FROM stop_place_weather_site m
             JOIN stop_place sp USING (stop_place_id)
             JOIN weather_site wn ON wn.site_id = m.site_id
             JOIN weather_site wb ON wb.site_id = m.band_site_id
             CROSS JOIN unnest(%s::timestamptz[]) h(at)
             LEFT JOIN LATERAL (
               SELECT CASE m.parameter_group WHEN 'temperature' THEN o.temperature_c
                                              ELSE o.gust_m_s END AS v
                 FROM weather_obs_hour o WHERE o.site_id = m.site_id AND o.obs_hour = h.at) x
               ON true
             LEFT JOIN LATERAL (
               SELECT CASE m.parameter_group WHEN 'temperature' THEN o.temperature_c
                                              ELSE o.gust_m_s END AS v
                 FROM weather_obs_hour o WHERE o.site_id = m.band_site_id AND o.obs_hour = h.at) y
               ON true
            WHERE m.feed_version_id = %s AND m.resolution = 'hourly'
              AND m.parameter_group IN ('temperature', 'gust') AND m.band_site_id <> m.site_id
            GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13""",
        (hours, feed_version_id),
    ).fetchall()
    keys = [
        "stop_place_id",
        "name",
        "parameter_group",
        "nearest_site_id",
        "nearest_name",
        "nearest_height_m",
        "nearest_distance_m",
        "nearest_height_diff_m",
        "band_site_id",
        "band_name",
        "band_height_m",
        "band_distance_m",
        "band_height_diff_m",
        "hours_both",
        "mean_abs_diff",
        "mean_band_minus_nearest",
    ]
    out = [dict(zip(keys, row, strict=True)) for row in rows]
    for entry in out:
        for key in ("mean_abs_diff", "mean_band_minus_nearest"):
            entry[key] = None if entry[key] is None else round(float(entry[key]), 2)
    return out


def _date_ranges(days: Iterable[date]) -> list[tuple[date, date]]:
    ranges: list[list[date]] = []
    for day in sorted(days):
        if ranges and (day - ranges[-1][1]).days <= 3:
            ranges[-1][1] = day
        else:
            ranges.append([day, day])
    return [(first, last) for first, last in ranges]


def open_meteo_url(stations: list[Station], first: date, last: date) -> str:
    query = {
        "latitude": ",".join(f"{s.lat:.5f}" for s in stations),
        "longitude": ",".join(f"{s.lon:.5f}" for s in stations),
        "start_date": first.isoformat(),
        "end_date": last.isoformat(),
        "hourly": ",".join(OPEN_METEO_HOURLY),
        "wind_speed_unit": "ms",
        "timezone": "GMT",
    }
    return f"{OPEN_METEO}?{urlencode(query, safe=',')}"


def bright_sky_url(
    station: Station | None, first: date, last: date, dwd_station_id: str | None = None
) -> str:
    query: dict[str, str] = {
        "date": f"{first.isoformat()}T00:00:00+00:00",
        "last_date": f"{(last + timedelta(days=1)).isoformat()}T00:00:00+00:00",
        "tz": "Etc/UTC",
    }
    if dwd_station_id is not None:
        query["dwd_station_id"] = dwd_station_id
    elif station is not None:
        query |= {"lat": f"{station.lat:.5f}", "lon": f"{station.lon:.5f}"}
    return f"{BRIGHT_SKY}?{urlencode(query)}"


def parse_open_meteo(raw: bytes, stations: list[Station]) -> dict[tuple[str, datetime, str], float]:
    """Values per (stop place, stamp, our parameter) in our units (snow depth in cm)."""
    answer = json.loads(raw)
    places = answer if isinstance(answer, list) else [answer]
    if len(places) != len(stations):
        msg = f"Open-Meteo answered {len(places)} locations for {len(stations)}"
        raise ValueError(msg)
    out: dict[tuple[str, datetime, str], float] = {}
    for station, place in zip(stations, places, strict=True):
        hourly = place["hourly"]
        times = [datetime.fromisoformat(t).replace(tzinfo=UTC) for t in hourly["time"]]
        for parameter, field in OPEN_METEO_FIELD.items():
            for at, value in zip(times, hourly[field], strict=True):
                if value is None:
                    continue
                scaled = value * 100 if parameter == "snow_depth_cm" else value
                out[(station.stop_place_id, at, parameter)] = round(float(scaled), 2)
    return out


def open_meteo_elevations(raw: bytes, stations: list[Station]) -> dict[str, float]:
    answer = json.loads(raw)
    places = answer if isinstance(answer, list) else [answer]
    return {s.stop_place_id: p.get("elevation") for s, p in zip(stations, places, strict=True)}


def parse_bright_sky(raw: bytes, stop_place_id: str) -> dict[tuple[str, datetime, str], dict]:
    """Values per (stop place, stamp, our parameter) with the DWD site Bright Sky read each from
    (its fallback source where it names one); gusts converted from km/h to m/s."""
    answer = json.loads(raw)
    sites = {s["id"]: s for s in answer.get("sources", [])}
    out: dict[tuple[str, datetime, str], dict] = {}
    for record in answer.get("weather", []):
        at = datetime.fromisoformat(record["timestamp"]).astimezone(UTC)
        fallbacks = record.get("fallback_source_ids") or {}
        for parameter, field in BRIGHT_SKY_FIELD.items():
            value = record.get(field)
            if value is None:
                continue
            source = sites.get(fallbacks.get(field, record["source_id"]), {})
            if parameter == "gust_m_s":
                value = value / KMH_PER_MS
            out[(stop_place_id, at, parameter)] = {
                "value": round(float(value), 2),
                "site_id": int(source["dwd_station_id"]) if source.get("dwd_station_id") else None,
                "observation_type": source.get("observation_type"),
                "distance_m": source.get("distance"),
                "fallback": field in fallbacks,
            }
    return out


def _summary(diffs: list[float]) -> dict:
    if not diffs:
        return {"pairs": 0, "mae": None, "bias": None, "max_abs": None}
    return {
        "pairs": len(diffs),
        "mae": round(sum(abs(d) for d in diffs) / len(diffs), 3),
        "bias": round(sum(diffs) / len(diffs), 3),
        "max_abs": round(max(abs(d) for d in diffs), 2),
    }


def against_open_meteo(
    ours: dict[tuple[str, datetime, str], dict],
    theirs: dict[tuple[str, datetime, str], float],
    stations: dict[str, Station],
    elevations: dict[str, float],
) -> dict:
    by_parameter: dict[str, list[float]] = {p: [] for p in PARAMETERS}
    by_station: dict[tuple[str, str], list[float]] = {}
    for (place, at, parameter), mine in ours.items():
        other = theirs.get((place, at, parameter))
        if mine["status"] != "value" or other is None:
            continue
        if parameter == "snow_depth_cm" and at.hour != 6:
            continue
        diff = mine["value"] - other
        by_parameter[parameter].append(diff)
        by_station.setdefault((place, parameter), []).append(diff)
    worst = []
    for (place, parameter), diffs in by_station.items():
        if parameter != "temperature_c":
            continue
        sample = next(v for (p, _, q), v in ours.items() if p == place and q == parameter)
        station = stations[place]
        worst.append(
            {
                "stop_place_id": place,
                "name": station.name,
                "station_height_m": station.height_m,
                "grid_elevation_m": elevations.get(place),
                **{k: sample[k] for k in ("site_id", "site_name", "site_role")},
                "distance_m": round(sample["distance_m"]) if sample["distance_m"] else None,
                "height_diff_m": (
                    round(sample["height_diff_m"]) if sample["height_diff_m"] is not None else None
                ),
                **_summary(diffs),
            }
        )
    worst.sort(key=lambda e: -(e["mae"] or 0))
    return {
        "parameters": {p: _summary(d) for p, d in by_parameter.items()},
        "stations_with_temperature": len(worst),
        "largest_temperature_disagreements": worst[:12],
    }


def against_bright_sky(
    ours: dict[tuple[str, datetime, str], dict],
    theirs: dict[tuple[str, datetime, str], dict],
    stations: dict[str, Station],
) -> dict:
    same: dict[str, list[float]] = {p: [] for p in BRIGHT_SKY_FIELD}
    other: dict[str, list[float]] = {p: [] for p in BRIGHT_SKY_FIELD}
    unequal: list[dict] = []
    joins: dict[tuple[str, str], dict] = {}
    for (place, at, parameter), mine in ours.items():
        if parameter not in BRIGHT_SKY_FIELD:
            continue
        found = theirs.get((place, at, parameter))
        if found is None:
            continue
        key = (place, parameter)
        join = joins.setdefault(
            key,
            {
                "name": stations[place].name,
                "parameter": parameter,
                "our_site": mine["site_id"],
                "our_site_name": mine["site_name"],
                "our_role": mine["site_role"],
                "bright_sky_sites": set(),
                "hours_compared": 0,
            },
        )
        join["bright_sky_sites"].add(found["site_id"])
        if mine["status"] != "value":
            continue
        diff = mine["value"] - found["value"]
        join["hours_compared"] += 1
        if found["site_id"] == mine["site_id"]:
            same[parameter].append(diff)
            if abs(diff) > EQUAL_WITHIN:
                unequal.append(
                    {"name": stations[place].name, "at": str(at), "parameter": parameter}
                    | {"ours": mine["value"], "bright_sky": found["value"]}
                )
        else:
            other[parameter].append(diff)
    for join in joins.values():
        join["bright_sky_sites"] = sorted(s for s in join["bright_sky_sites"] if s is not None)
        join["same_site"] = join["bright_sky_sites"] == [join["our_site"]]
    return {
        "same_site": {
            p: _summary(d) | {"equal": sum(1 for x in d if abs(x) <= EQUAL_WITHIN)}
            for p, d in same.items()
        },
        "other_site": {p: _summary(d) for p, d in other.items()},
        "same_site_unequal": unequal[:50],
        "joins_that_differ": [j for j in joins.values() if not j["same_site"]],
        "station_parameters": len(joins),
    }


def fetch_open_meteo(
    fetcher: fetching.Fetcher, stations: list[Station], days: Iterable[date]
) -> tuple[dict, dict[str, float], list[str]]:
    values: dict = {}
    elevations: dict[str, float] = {}
    urls: list[str] = []
    for first, last in _date_ranges(days):
        for start in range(0, len(stations), OPEN_METEO_BATCH):
            batch = stations[start : start + OPEN_METEO_BATCH]
            url = open_meteo_url(batch, first, last)
            relative = f"openmeteo/archive-{first}-{last}-{start:04d}.json"
            entry = fetcher.fetch(url, relative, accept="application/json")
            raw = (fetcher.folder / entry.path).read_bytes()
            values |= parse_open_meteo(raw, batch)
            elevations |= open_meteo_elevations(raw, batch)
            urls.append(url)
    return values, elevations, urls


def fetch_bright_sky(
    fetcher: fetching.Fetcher, stations: list[Station], days: Iterable[date]
) -> tuple[dict, list[str]]:
    ordered = sorted(days)
    values: dict = {}
    urls: list[str] = []
    for station in stations:
        url = bright_sky_url(station, ordered[0], ordered[-1])
        entry = fetcher.fetch(
            url, f"brightsky/{station.stop_place_id}.json", accept="application/json"
        )
        values |= parse_bright_sky(
            (fetcher.folder / entry.path).read_bytes(), station.stop_place_id
        )
        urls.append(url)
    return values, urls


def fetch_bright_sky_sites(
    fetcher: fetching.Fetcher, sites: list[int], days: Iterable[date]
) -> dict[int, dict[datetime, float]]:
    """Bright Sky's temperature per hour for DWD sites asked by id (sites without a pinned file)."""
    ordered = sorted(days)
    out: dict[int, dict[datetime, float]] = {}
    for site in sites:
        url = bright_sky_url(None, ordered[0], ordered[-1], dwd_station_id=f"{site:05d}")
        entry = fetcher.fetch(url, f"brightsky/site-{site:05d}.json", accept="application/json")
        answer = json.loads((fetcher.folder / entry.path).read_bytes())
        out[site] = {
            datetime.fromisoformat(r["timestamp"]).astimezone(UTC): r["temperature"]
            for r in answer.get("weather", [])
            if r.get("temperature") is not None
            and "temperature" not in (r.get("fallback_source_ids") or {})
        }
    return out

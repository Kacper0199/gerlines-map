"""Rail stations from the DB StaDa list, the busiest per Land, and their nearest DWD sites."""

import json
from datetime import date
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_weather.dwd import Site
from gerlines_weather.sources import Variable

EARTH_RADIUS_KM = 6371.0088

LAENDER: dict[str, str] = {
    "Baden-Württemberg": "BW",
    "Bayern": "BY",
    "Berlin": "BE",
    "Brandenburg": "BB",
    "Bremen": "HB",
    "Hamburg": "HH",
    "Hessen": "HE",
    "Mecklenburg-Vorpommern": "MV",
    "Niedersachsen": "NI",
    "Nordrhein-Westfalen": "NW",
    "Rheinland-Pfalz": "RP",
    "Saarland": "SL",
    "Sachsen": "SN",
    "Sachsen-Anhalt": "ST",
    "Schleswig-Holstein": "SH",
    "Thüringen": "TH",
}
LAND_CODES: tuple[str, ...] = tuple(sorted(LAENDER.values()))
LAND_INDEX: dict[str, int] = {code: index for index, code in enumerate(LAND_CODES)}

STATION_SCHEMA = {
    "eva": pl.Int32,
    "station": pl.Int32,
    "name": pl.String,
    "land": pl.String,
    "lat": pl.Float64,
    "lon": pl.Float64,
}


def read_stada(path: Path) -> pl.DataFrame:
    """One row per EVA number of a StaDa station: station number, name, Land code, position."""
    document = json.loads(path.read_text())
    rows = []
    for station in document["result"]:
        land = LAENDER.get(station.get("federalState") or "")
        for eva in station.get("evaNumbers") or []:
            coordinates = (eva.get("geographicCoordinates") or {}).get("coordinates")
            if land is None or not coordinates:
                continue
            rows.append(
                (
                    int(eva["number"]),
                    int(station["number"]),
                    station["name"],
                    land,
                    coordinates[1],
                    coordinates[0],
                )
            )
    return pl.DataFrame(rows, schema=STATION_SCHEMA, orient="row").unique("eva", keep="first")


def busiest(counts: pl.DataFrame, stations: pl.DataFrame, per_land: int) -> pl.DataFrame:
    """Every EVA number of the ``per_land`` StaDa stations with the most planned arrivals per Land.

    A station's arrivals are summed over its EVA numbers, since IRIS gives some S-Bahn platforms
    their own number (Berlin's 8089xxx), which would otherwise crowd out the main stations.
    """
    joined = counts.join(stations, on="eva", how="inner")
    ranked = (
        joined.group_by(["land", "station"])
        .agg(pl.col("arrivals").sum().alias("station_arrivals"))
        .sort(["land", "station_arrivals", "station"], descending=[False, True, False])
        .group_by("land", maintain_order=True)
        .head(per_land)
    )
    return joined.join(ranked.select("station", "station_arrivals"), on="station").sort(
        ["land", "station_arrivals", "eva"], descending=[False, True, False]
    )


def haversine_km(
    lat1: np.ndarray, lon1: np.ndarray, lat2: np.ndarray, lon2: np.ndarray
) -> np.ndarray:
    """Great-circle distances between every point 1 (rows) and every point 2 (columns)."""
    p1, p2 = np.radians(lat1)[:, None], np.radians(lat2)[None, :]
    dlat = p2 - p1
    dlon = np.radians(lon2)[None, :] - np.radians(lon1)[:, None]
    a = np.sin(dlat / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_KM * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))


def ranked_sites(
    stations: pl.DataFrame, sites: list[Site], variable: Variable, first: date, last: date
) -> dict[int, list[tuple[int, float]]]:
    """Per EVA number, the covering sites within the limit, nearest first, with their distance."""
    covering = [site for site in sites if site.first <= first and site.last >= last]
    if not covering:
        return {int(eva): [] for eva in stations["eva"].to_list()}
    distance = haversine_km(
        stations["lat"].to_numpy(),
        stations["lon"].to_numpy(),
        np.array([s.lat for s in covering]),
        np.array([s.lon for s in covering]),
    )
    ranked = {}
    for row, eva in enumerate(stations["eva"].to_list()):
        order = np.argsort(distance[row], kind="stable")
        ranked[int(eva)] = [
            (covering[i].site, float(distance[row, i]))
            for i in order
            if distance[row, i] <= variable.max_distance_km
        ]
    return ranked


def nearest_sites(
    stations: pl.DataFrame, sites: list[Site], variable: Variable, first: date, last: date
) -> pl.DataFrame:
    """Nearest site with data over ``first`` to ``last``, or none beyond the variable's limit."""
    covering = [site for site in sites if site.first <= first and site.last >= last]
    lat = stations["lat"].to_numpy()
    lon = stations["lon"].to_numpy()
    if not covering:
        empty = np.full(len(lat), None)
        return stations.select("eva").with_columns(
            pl.Series("site", empty, dtype=pl.Int32), pl.Series("km", empty, dtype=pl.Float64)
        )
    distance = haversine_km(
        lat, lon, np.array([s.lat for s in covering]), np.array([s.lon for s in covering])
    )
    best = distance.argmin(axis=1)
    km = distance[np.arange(len(lat)), best]
    ids = np.array([covering[i].site for i in best], dtype=np.int32)
    within = km <= variable.max_distance_km
    return (
        stations.select("eva")
        .with_columns(
            pl.Series("site", np.where(within, ids, 0), dtype=pl.Int32),
            pl.Series("km", km, dtype=pl.Float64),
        )
        .with_columns(
            pl.when(pl.col("site") == 0).then(None).otherwise(pl.col("site")).alias("site")
        )
    )

"""The DWD reference sources: warn cell layers, observation site lists, licences and limits.

``HEIGHT_BAND_M``: a site more than 300 m higher or lower than a station measures another climate.
Air cools by about 0.65 K per 100 m, so 300 m is about 2 K, the size of the error a reader would
see; wind on a summit or a ridge is not the wind in the valley below. Within its distance limit a
site inside the band exists for 214 of the 225 stations whose nearest temperature site is farther
apart in height (feed 2026-10-19).

``NEAR_CELL_M``: DWD generalises its municipality cells, so a station within 250 m of a border can
lie in the neighbour's cell while the town it serves is on the other side (Gelnhausen Bahnhof lies
91 m inside the cell of Linsengericht); every other municipality cell
within 250 m is kept as a near cell, so that its warnings can reach the station.
"""

from dataclasses import dataclass
from enum import StrEnum

WFS_URL = "https://maps.dwd.de/geoserver/wfs"
CDC_URL = "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate"
WFS_PAGE = 2000

DWD_LICENCE = "CC-BY-4.0"
DWD_LICENCE_URL = "https://creativecommons.org/licenses/by/4.0/"
DWD_ATTRIBUTION = "Deutscher Wetterdienst"
CELL_GEOMETRY_NOTE = "© GeoBasis-DE / BKG 2021 (Daten modifiziert)"


class AreaKind(StrEnum):
    MUNICIPALITY = "municipality"
    COUNTY = "county"
    LAND = "land"
    COAST = "coast"
    LAKE = "lake"


PLACE_KINDS = (AreaKind.MUNICIPALITY, AreaKind.COUNTY, AreaKind.LAND)


class Group(StrEnum):
    TEMPERATURE = "temperature"
    PRECIPITATION = "precipitation"
    WIND = "wind"
    GUST = "gust"


class Resolution(StrEnum):
    TEN_MINUTES = "10_minutes"
    HOURLY = "hourly"


@dataclass(frozen=True, slots=True)
class CellLayer:
    kind: AreaKind
    type_name: str
    filename: str


@dataclass(frozen=True, slots=True)
class SiteList:
    group: Group
    resolution: Resolution
    url: str
    filename: str


@dataclass(frozen=True, slots=True)
class SourceRow:
    source_id: str
    name: str
    homepage_url: str
    licence: str
    licence_url: str
    attribution: str


CELL_LAYERS = (
    CellLayer(AreaKind.MUNICIPALITY, "dwd:Warngebiete_Gemeinden", "warncells-municipality.geojson"),
    CellLayer(AreaKind.COUNTY, "dwd:Warngebiete_Kreise", "warncells-county.geojson"),
    CellLayer(AreaKind.LAND, "dwd:Warngebiete_Bundeslaender", "warncells-land.geojson"),
    CellLayer(AreaKind.COAST, "dwd:Warngebiete_Kueste", "warncells-coast.geojson"),
    CellLayer(AreaKind.LAKE, "dwd:Warngebiete_Binnenseen", "warncells-lake.geojson"),
)

_PRODUCTS = (
    (Group.TEMPERATURE, "air_temperature", "tu", "TU"),
    (Group.PRECIPITATION, "precipitation", "rr", "RR"),
    (Group.WIND, "wind", "ff", "FF"),
    (Group.GUST, "extreme_wind", "fx", "FX"),
)

SITE_LISTS = tuple(
    SiteList(
        group,
        Resolution.TEN_MINUTES,
        f"{CDC_URL}/10_minutes/{folder}/now/zehn_now_{short}_Beschreibung_Stationen.txt",
        f"sites-{group.value}-10_minutes.txt",
    )
    for group, folder, short, _ in _PRODUCTS
) + tuple(
    SiteList(
        group,
        Resolution.HOURLY,
        f"{CDC_URL}/hourly/{folder}/recent/{code}_Stundenwerte_Beschreibung_Stationen.txt",
        f"sites-{group.value}-hourly.txt",
    )
    for group, folder, _, code in _PRODUCTS
)

SITE_LIMITS_M = {
    Group.TEMPERATURE: 30_000,
    Group.PRECIPITATION: 20_000,
    Group.WIND: 40_000,
    Group.GUST: 40_000,
}
HEIGHT_BAND_M = 300
BAND_GROUPS = (Group.TEMPERATURE, Group.WIND, Group.GUST)
ACTIVE_DAYS = 3
CELL_NEAREST_LIMIT_M = 500
NEAR_CELL_M = 250

WARN_CELLS = SourceRow(
    source_id="dwd-warncells",
    name="DWD warn cells (GeoServer WFS Warngebiete Gemeinden, Kreise, Bundesländer)",
    homepage_url="https://maps.dwd.de/geoserver/web/",
    licence=f"{DWD_LICENCE} AND DL-DE-BY-2.0 AND ODbL-1.0 AND CC-BY-NC-SA-3.0-DE",
    licence_url=DWD_LICENCE_URL,
    attribution=(
        f"{DWD_ATTRIBUTION}; cell areas {CELL_GEOMETRY_NOTE}; city parts as credited per cell"
        " in area.geometry_credit, the OpenStreetMap ones © OpenStreetMap contributors (ODbL)"
    ),
)

SITES = SourceRow(
    source_id="dwd-cdc-stations",
    name="DWD Climate Data Center observation site lists (10-minute now, hourly recent)",
    homepage_url="https://opendata.dwd.de/climate_environment/CDC/",
    licence=DWD_LICENCE,
    licence_url=DWD_LICENCE_URL,
    attribution=DWD_ATTRIBUTION,
)

"""The weather variables, their DWD products, bins and site distance limits, and the holiday source.

Bin edges follow DWD warning thresholds where DWD has one: gusts at 50, 65, 90 and 105 km/h
(13.9, 18.1, 25.0 and 29.2 m/s: wind gusts, gale-force gusts, severe gale-force gusts, violent
and hurricane-force gusts), heavy rain at 15 mm in an hour. Temperature uses 5 degree steps with
frost at 0 and strong frost at -10 degrees; snow depth uses DWD's whole centimetres.
"""

from dataclasses import dataclass

import numpy as np

CDC = "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate"
DWD_LICENCE = "CC BY 4.0"
DWD_LICENCE_URL = "https://creativecommons.org/licenses/by/4.0/"
DWD_ATTRIBUTION = "Source: Deutscher Wetterdienst"
DWD_TERMS = "https://opendata.dwd.de/climate_environment/CDC/Terms_of_use.txt"

HOLIDAYS_API = "https://openholidaysapi.org"
HOLIDAYS_LICENCE = "ODbL 1.0"
HOLIDAYS_LICENCE_URL = "https://opendatacommons.org/licenses/odbl/1-0/"
HOLIDAYS_ATTRIBUTION = "OpenHolidays API (openholidaysapi.org), data ODbL"

MISSING = -999.0


@dataclass(frozen=True, slots=True)
class Variable:
    name: str
    label: str
    unit: str
    product: str
    code: str
    column: str
    hourly: bool
    edges: tuple[float, ...]
    bin_labels: tuple[str, ...]
    reference_bin: int
    max_distance_km: float
    site: str = ""
    window_hours: int = 1
    next_day_from_hour: int | None = None

    @property
    def site_key(self) -> str:
        """The base variable whose sites and files this one reads."""
        return self.site or self.name

    @property
    def folder(self) -> str:
        return f"{CDC}/{self.product}/recent/"

    @property
    def historical_folder(self) -> str:
        return f"{CDC}/{self.product}/historical/"

    @property
    def site_list(self) -> str:
        kind = "Stundenwerte" if self.hourly else "Tageswerte"
        return f"{self.folder}{self.code}_{kind}_Beschreibung_Stationen.txt"

    def site_file(self, site: int) -> str:
        prefix = "stundenwerte" if self.hourly else "tageswerte"
        return f"{self.folder}{prefix}_{self.code}_{site:05d}_akt.zip"

    def bin_of(self, values: np.ndarray) -> np.ndarray:
        """Bin index per value at DWD's 0.1 resolution, -1 where the value is missing (NaN)."""
        rounded = np.round(np.asarray(values, dtype=np.float64), 1)
        index = np.digitize(rounded, np.asarray(self.edges), right=False).astype(np.int8)
        index[np.isnan(values)] = -1
        return index


TEMPERATURE = Variable(
    name="temperature",
    label="Air temperature at 2 m",
    unit="°C",
    product="hourly/air_temperature",
    code="TU",
    column="TT_TU",
    hourly=True,
    edges=(-10.0, -5.0, 0.0, 5.0, 10.0, 15.0, 20.0, 25.0, 30.0),
    bin_labels=(
        "below -10",
        "-10 to -5",
        "-5 to 0",
        "0 to 5",
        "5 to 10",
        "10 to 15",
        "15 to 20",
        "20 to 25",
        "25 to 30",
        "30 and above",
    ),
    reference_bin=5,
    max_distance_km=25.0,
)

GUST = Variable(
    name="gust",
    label="Highest gust in the hour",
    unit="m/s",
    product="hourly/extreme_wind",
    code="FX",
    column="FX_911",
    hourly=True,
    edges=(10.0, 13.9, 18.1, 25.0, 29.2),
    bin_labels=(
        "below 10",
        "10 to 13.9",
        "13.9 to 18.1",
        "18.1 to 25",
        "25 to 29.2",
        "29.2 and above",
    ),
    reference_bin=0,
    max_distance_km=40.0,
)

PRECIPITATION = Variable(
    name="precipitation",
    label="Precipitation in the hour",
    unit="mm",
    product="hourly/precipitation",
    code="RR",
    column="R1",
    hourly=True,
    edges=(0.05, 1.0, 5.0, 15.0),
    bin_labels=("dry", "0.1 to 0.9", "1 to 4.9", "5 to 14.9", "15 and above"),
    reference_bin=0,
    max_distance_km=15.0,
)

SNOW = Variable(
    name="snow",
    label="Snow depth of the day (06 UTC reading)",
    unit="cm",
    product="daily/more_precip",
    code="RR",
    column="SH_TAG",
    hourly=False,
    edges=(0.5, 5.0, 15.0, 30.0),
    bin_labels=("none", "1 to 4", "5 to 14", "15 to 29", "30 and above"),
    reference_bin=0,
    max_distance_km=20.0,
)

GUST_24H = Variable(
    name="gust_24h",
    label="Highest gust of the previous 24 hours",
    unit="m/s",
    product=GUST.product,
    code=GUST.code,
    column=GUST.column,
    hourly=True,
    edges=GUST.edges,
    bin_labels=GUST.bin_labels,
    reference_bin=GUST.reference_bin,
    max_distance_km=GUST.max_distance_km,
    site=GUST.name,
    window_hours=24,
)

SNOW_NEXT = Variable(
    name="snow_next",
    label="Snow depth, next morning's reading for arrivals from noon",
    unit="cm",
    product=SNOW.product,
    code=SNOW.code,
    column=SNOW.column,
    hourly=False,
    edges=SNOW.edges,
    bin_labels=SNOW.bin_labels,
    reference_bin=SNOW.reference_bin,
    max_distance_km=SNOW.max_distance_km,
    site=SNOW.name,
    next_day_from_hour=12,
)

BASE_VARIABLES: tuple[Variable, ...] = (TEMPERATURE, GUST, PRECIPITATION, SNOW)
VARIABLES: tuple[Variable, ...] = (*BASE_VARIABLES, GUST_24H, SNOW_NEXT)
BY_NAME: dict[str, Variable] = {variable.name: variable for variable in VARIABLES}
CODE: dict[str, int] = {variable.name: code for code, variable in enumerate(VARIABLES)}
GUST_WINDOW_MIN_HOURS = 20

PRIMARY_BINS: dict[str, tuple[int, ...]] = {
    "temperature": (0, 1, 9),
    "gust": (3, 4, 5),
    "precipitation": (3, 4),
    "snow": (2, 3, 4),
}

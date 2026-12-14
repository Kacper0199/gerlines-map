"""Calendar strata (local hour, weekday type, month) and holidays by Land.

Holidays come from OpenHolidays where its answers cover the window. A public holiday counts for a
Land when it is nationwide or regional with that Land among its subdivisions; local holidays (one
city) are left out. A school holiday counts when it applies to the Land's general schools, so
entries limited to a group of schools (vocational schools) are left out. For days OpenHolidays was
not asked about, ``rule_holidays`` gives the statutory public holidays of each Land from the
calendar rules (no school holidays).

With ``calendar_year`` a stratum also holds the year of its season period, so a half month of one
year never shares a stratum with the same half month of another: over several years the strata
stay calendar half months, as they are within one year.
"""

import json
from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np

from gerlines_weather.stations import LAND_CODES, LAND_INDEX

WEEKDAY_TYPES = ("Monday to Friday", "Saturday", "Sunday or public holiday")
HOURS = 24
PERIODS = 24
SEASON_STRATA = HOURS * len(WEEKDAY_TYPES) * PERIODS
FIRST_YEAR = 2024
CALENDAR_YEARS = 4
STRATA = SEASON_STRATA * CALENDAR_YEARS
SEASON_PERIODS = ("month", "half-month")
MID_MONTH = 16
SATURDAY = 5
SUNDAY = 6
LAND_CODE_LENGTH = 5


def _land_codes(entry: dict) -> list[str]:
    if entry.get("nationwide"):
        return list(LAND_CODES)
    codes = []
    for subdivision in entry.get("subdivisions") or []:
        code = subdivision.get("code", "")
        if len(code) == LAND_CODE_LENGTH and code.startswith("DE-") and code[3:] in LAND_INDEX:
            codes.append(code[3:])
    return codes


def _days(entry: dict) -> list[date]:
    first = date.fromisoformat(entry["startDate"])
    last = date.fromisoformat(entry["endDate"])
    return [first + timedelta(days=offset) for offset in range((last - first).days + 1)]


@dataclass(frozen=True, slots=True)
class Holidays:
    """Flags per Land (rows in ``LAND_CODES`` order) and day from ``origin``."""

    origin: date
    public: np.ndarray
    school: np.ndarray

    def flags(self, land: np.ndarray, day: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        inside = (day >= 0) & (day < self.public.shape[1]) & (land >= 0)
        public = np.zeros(len(day), dtype=bool)
        school = np.zeros(len(day), dtype=bool)
        public[inside] = self.public[land[inside], day[inside]]
        school[inside] = self.school[land[inside], day[inside]]
        return public, school


def parse_holidays(public_json: bytes, school_json: bytes, first: date, last: date) -> Holidays:
    width = (last - first).days + 1
    public = np.zeros((len(LAND_CODES), width), dtype=bool)
    school = np.zeros((len(LAND_CODES), width), dtype=bool)
    for target, raw, skip_groups in ((public, public_json, False), (school, school_json, True)):
        for entry in json.loads(raw):
            if entry.get("regionalScope") == "Local" or (skip_groups and entry.get("groups")):
                continue
            for code in _land_codes(entry):
                for day in _days(entry):
                    offset = (day - first).days
                    if 0 <= offset < width:
                        target[LAND_INDEX[code], offset] = True
    return Holidays(first, public, school)


def weekday_type(weekday: np.ndarray, public_holiday: np.ndarray) -> np.ndarray:
    """0 Monday to Friday, 1 Saturday, 2 Sunday or public holiday (``weekday`` 0 is Monday)."""
    kind = np.zeros(len(weekday), dtype=np.int16)
    kind[weekday == SATURDAY] = 1
    kind[(weekday == SUNDAY) | public_holiday] = 2
    return kind


def season_period(month: np.ndarray, day: np.ndarray, kind: str = "month") -> np.ndarray:
    """0-based season period: the month (0 to 11), or the half month (0 to 23, from the 16th)."""
    if kind == "month":
        return (month - 1).astype(np.int16)
    if kind == "half-month":
        return (2 * (month - 1) + (day >= MID_MONTH)).astype(np.int16)
    msg = f"unknown season period {kind!r}, expected one of {SEASON_PERIODS}"
    raise ValueError(msg)


def stratum(hour: np.ndarray, kind: np.ndarray, period: np.ndarray) -> np.ndarray:
    """Calendar stratum from local hour, weekday type and 0-based season period."""
    return (hour + HOURS * (kind + len(WEEKDAY_TYPES) * period)).astype(np.int16)


def unpack_stratum(code: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Local hour, weekday type and 0-based season period of a stratum."""
    hour = code % HOURS
    rest = code // HOURS
    return hour, rest % len(WEEKDAY_TYPES), rest // len(WEEKDAY_TYPES)


def calendar_year(
    code: np.ndarray, service_year: np.ndarray, service_month: np.ndarray, kind: str
) -> np.ndarray:
    """``code`` with the year of its season period added (from ``FIRST_YEAR``).

    The year is the service day's, but a January period on a December service day (a run that
    started on New Year's Eve) belongs to the next year.
    """
    _, _, period = unpack_stratum(np.asarray(code, dtype=np.int64))
    january = period < (2 if kind == "half-month" else 1)
    year = np.asarray(service_year, dtype=np.int64) + ((np.asarray(service_month) == 12) & january)
    index = year - FIRST_YEAR
    if len(index) and (index.min() < 0 or index.max() >= CALENDAR_YEARS):
        msg = f"years outside {FIRST_YEAR} to {FIRST_YEAR + CALENDAR_YEARS - 1}"
        raise ValueError(msg)
    return (np.asarray(code, dtype=np.int64) + SEASON_STRATA * index).astype(np.int16)


def easter(year: int) -> date:
    """Western Easter Sunday (the anonymous Gregorian algorithm)."""
    a, b, c = year % 19, year // 100, year % 100
    d, e = b // 4, b % 4
    g = (8 * b + 13) // 25
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7  # noqa: E741
    m = (a + 11 * h + 19 * l) // 433
    month = (h + l - 7 * m + 90) // 25
    return date(year, month, (h + l - 7 * m + 33 * month + 19) % 32)


def _repentance_day(year: int) -> date:
    """The Wednesday before 23 November."""
    day = date(year, 11, 22)
    return day - timedelta(days=(day.weekday() - 2) % 7)


def statutory_holidays(year: int) -> dict[date, tuple[str, ...]]:
    """Public holidays by Land code under each Land's holiday law; ``ALL`` for nationwide ones.

    The Land sets follow the OpenHolidays reading (``parse_holidays``), which gave the same
    land-days over 2025-10-02 to 2026-11-01: Assumption counts for all of Bayern, Corpus Christi
    in parts of Sachsen and Thüringen and local holidays (Augsburg) are left out. Easter and Whit
    Sunday in Brandenburg do not change the weekday type.
    """
    sunday = easter(year)
    days: dict[date, tuple[str, ...]] = {
        date(year, 1, 1): ("ALL",),
        sunday - timedelta(days=2): ("ALL",),
        sunday + timedelta(days=1): ("ALL",),
        date(year, 5, 1): ("ALL",),
        sunday + timedelta(days=39): ("ALL",),
        sunday + timedelta(days=50): ("ALL",),
        date(year, 10, 3): ("ALL",),
        date(year, 12, 25): ("ALL",),
        date(year, 12, 26): ("ALL",),
        date(year, 1, 6): ("BW", "BY", "ST"),
        sunday + timedelta(days=60): ("BW", "BY", "HE", "NW", "RP", "SL"),
        sunday: ("BB",),
        sunday + timedelta(days=49): ("BB",),
        date(year, 8, 15): ("BY", "SL"),
        date(year, 9, 20): ("TH",),
        date(year, 10, 31): ("BB", "HB", "HH", "MV", "NI", "SN", "ST", "SH", "TH"),
        date(year, 11, 1): ("BW", "BY", "NW", "RP", "SL"),
        _repentance_day(year): ("SN",),
    }
    women = ("BE", "MV") if year >= 2023 else ("BE",)
    days[date(year, 3, 8)] = women
    if year == 2025:
        days[date(2025, 5, 8)] = ("BE",)
    return days


def rule_holidays(first: date, last: date) -> Holidays:
    """Public holidays by Land from ``statutory_holidays``; no school holidays."""
    width = (last - first).days + 1
    public = np.zeros((len(LAND_CODES), width), dtype=bool)
    for year in range(first.year, last.year + 1):
        for day, lands in statutory_holidays(year).items():
            offset = (day - first).days
            if not 0 <= offset < width:
                continue
            for code in LAND_CODES if lands == ("ALL",) else lands:
                public[LAND_INDEX[code], offset] = True
    return Holidays(first, public, np.zeros_like(public))

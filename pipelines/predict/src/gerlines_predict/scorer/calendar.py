"""Named days a scoring window excludes or flags (docs/forecasting.md, rule 2).

- **Timetable change week:** the European timetable changes on the Sunday after the second
  Saturday of December (2025-12-14, 2026-12-13); the Saturday before it through the Saturday after
  it are flagged, as train numbers, stops and times change.
- **Christmas and New Year weeks:** 24 December to 6 January.
- **Nationwide public holidays** (all 16 Länder, by the holiday laws of the Länder): New Year,
  Good Friday, Easter Monday, Labour Day, Ascension Day, Whit Monday, German Unity Day, Christmas
  Day and Boxing Day. Holidays of single Länder and school holidays are not in this list.
"""

from collections.abc import Iterator
from datetime import date, timedelta

TIMETABLE_CHANGE = "timetable_change_week"
CHRISTMAS = "christmas_new_year_weeks"
HOLIDAY = "public_holiday"
REASONS = (TIMETABLE_CHANGE, CHRISTMAS, HOLIDAY)


def easter(year: int) -> date:
    """Easter Sunday in the Gregorian calendar (the anonymous Gregorian algorithm)."""
    a = year % 19
    b, c = divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    ell = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * ell) // 451
    month, day = divmod(h + ell - 7 * m + 114, 31)
    return date(year, month, day + 1)


def timetable_change(year: int) -> date:
    """The Sunday after the second Saturday of December."""
    first = date(year, 12, 1)
    first_saturday = first + timedelta(days=(5 - first.weekday()) % 7)
    return first_saturday + timedelta(days=8)


def holidays(year: int) -> dict[date, str]:
    sunday = easter(year)
    return {
        date(year, 1, 1): "new_year",
        sunday - timedelta(days=2): "good_friday",
        sunday + timedelta(days=1): "easter_monday",
        date(year, 5, 1): "labour_day",
        sunday + timedelta(days=39): "ascension_day",
        sunday + timedelta(days=50): "whit_monday",
        date(year, 10, 3): "german_unity_day",
        date(year, 12, 25): "christmas_day",
        date(year, 12, 26): "boxing_day",
    }


def days(first: date, last: date) -> Iterator[date]:
    day = first
    while day <= last:
        yield day
        day += timedelta(days=1)


def named_days(first: date, last: date) -> dict[date, list[str]]:
    """Every day of the window with a reason, with all its reasons (``reason`` or
    ``reason:name``)."""
    named: dict[date, list[str]] = {}
    for year in range(first.year - 1, last.year + 2):
        change = timetable_change(year)
        for day in days(change - timedelta(days=1), change + timedelta(days=6)):
            named.setdefault(day, []).append(f"{TIMETABLE_CHANGE}:{change.isoformat()}")
        for day in days(date(year, 12, 24), date(year + 1, 1, 6)):
            named.setdefault(day, []).append(CHRISTMAS)
        for day, name in holidays(year).items():
            named.setdefault(day, []).append(f"{HOLIDAY}:{name}")
    return {
        day: sorted(set(reasons)) for day, reasons in sorted(named.items()) if first <= day <= last
    }


def excluded(first: date, last: date, reasons: tuple[str, ...] = REASONS) -> dict[date, list[str]]:
    """The named days whose reasons include one of ``reasons`` (by prefix)."""
    return {
        day: names
        for day, names in named_days(first, last).items()
        if any(name.split(":")[0] in reasons for name in names)
    }

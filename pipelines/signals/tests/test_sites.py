from datetime import date
from pathlib import Path

import pytest

from gerlines_signals.sites import SiteListError, parse_line, parse_site_list, products
from gerlines_signals.sources import ACTIVE_DAYS, Group, Resolution

FIXTURES = Path(__file__).parent / "fixtures" / "dwd-reference-saarland"


def test_reads_a_released_site_with_its_dates_height_and_position() -> None:
    sites = parse_site_list((FIXTURES / "sites-temperature-10_minutes.txt").read_bytes())
    berus = next(s for s in sites if s.site_id == 460)
    assert berus.name == "Berus"
    assert berus.state == "Saarland"
    assert berus.first_date == date(1993, 9, 30)
    assert berus.last_date == date(2026, 11, 12)
    assert berus.height_m == 362
    assert (berus.lat, berus.lon) == (49.2641, 6.6868)
    assert berus.released


def test_decodes_latin1_names() -> None:
    sites = parse_site_list((FIXTURES / "sites-temperature-10_minutes.txt").read_bytes())
    assert any(s.name.startswith("Saarbrücken") for s in sites)


def test_a_site_without_frei_is_not_released() -> None:
    sites = parse_site_list((FIXTURES / "sites-precipitation-hourly.txt").read_bytes())
    perl = next(s for s in sites if s.site_id == 6255)
    assert not perl.released
    assert perl.name == "Perl/Saar"


def test_active_means_released_and_reporting_within_the_window_of_the_newest_site() -> None:
    sites = parse_site_list((FIXTURES / "sites-wind-hourly.txt").read_bytes())
    found = {p.record.site_id: p.active for p in products(sites, Group.WIND, Resolution.HOURLY)}
    assert found[460] is True
    assert found[981] is False
    assert found[3274] is False


def test_the_window_is_counted_from_the_newest_last_date_in_the_list() -> None:
    line = "00001 20000101 {} 10 50.0 8.0 Name                                     Hessen  Frei"
    newest = parse_line(line.format("20261112"))
    edge = parse_line(line.format(f"202611{12 - ACTIVE_DAYS:02d}"))
    late = parse_line(line.format(f"202611{11 - ACTIVE_DAYS:02d}"))
    found = products([newest, edge, late], Group.GUST, Resolution.TEN_MINUTES)
    assert [p.active for p in found] == [True, True, False]
    assert products([], Group.GUST, Resolution.TEN_MINUTES) == []


@pytest.mark.parametrize(
    "line",
    [
        "00044 20070208 20261112 44 52.9336",
        "0004x 20070208 20261112 44 52.9 8.2 Name  Niedersachsen  Frei",
        "00044 2007020 20261112 44 52.9 8.2 Name  Niedersachsen  Frei",
        "00044 20070208 20261112 high 52.9 8.2 Name  Niedersachsen  Frei",
        "00044 20070208 20261112 44 52.9 8.2 Name",
    ],
)
def test_refuses_lines_without_the_documented_columns(line: str) -> None:
    with pytest.raises(SiteListError):
        parse_line(line)


def test_refuses_a_file_that_is_not_a_site_list() -> None:
    with pytest.raises(SiteListError):
        parse_site_list(b"<html>404</html>")

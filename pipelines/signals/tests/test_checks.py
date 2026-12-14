import io
import zipfile
from pathlib import Path

from gerlines_signals.checks import cap_areas

FIXTURES = Path(__file__).parent / "fixtures"


def test_reads_the_warn_cell_of_every_area_and_skips_event_codes() -> None:
    areas = cap_areas((FIXTURES / "dwd-cap-communeunion-de-2-alerts.zip").read_bytes())
    assert sorted(a.cell_id for a in areas) == [
        501000002,
        801055017,
        801055021,
        801055031,
        801055046,
    ]
    helgoland = next(a for a in areas if a.cell_id == 501000002)
    assert (helgoland.event, helgoland.area_desc) == ("STURM", "Helgoland")
    assert len({a.identifier for a in areas}) == 2


def test_ignores_files_that_are_not_xml() -> None:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as zipped:
        zipped.writestr("readme.txt", "no warnings")
    assert cap_areas(buffer.getvalue()) == []

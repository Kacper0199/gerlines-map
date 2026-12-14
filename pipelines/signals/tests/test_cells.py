import json
from pathlib import Path

import pytest
import shapely

from gerlines_signals.cells import CellError, credit_licence, outline_drawable, parse_cells
from gerlines_signals.sources import AreaKind

FIXTURES = Path(__file__).parent / "fixtures" / "dwd-reference-saarland"


def _layer(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def test_reads_municipality_cells_with_ags_county_land_and_credit() -> None:
    cells = parse_cells(_layer("warncells-municipality.geojson"), AreaKind.MUNICIPALITY)
    assert len(cells) == 13
    saarlouis = next(c for c in cells if c.cell_id == 810044115)
    assert saarlouis.name == "Stadt Saarlouis"
    assert saarlouis.ags == "10044115"
    assert saarlouis.county_id == "10044"
    assert saarlouis.land_ars == "10"
    assert saarlouis.cell_type == 8
    assert saarlouis.credit == "© GeoBasis-DE / BKG 2021 (Daten modifiziert)"
    assert all(str(c.cell_id)[1:] == c.ags for c in cells)


def test_wraps_polygons_into_multipolygons() -> None:
    cells = parse_cells(_layer("warncells-county.geojson"), AreaKind.COUNTY)
    assert {c.cell_id for c in cells} == {110042000, 110044000}
    for cell in cells:
        geometry = shapely.from_wkb(cell.wkb)
        assert geometry.geom_type == "MultiPolygon"
        assert geometry.is_valid
        assert cell.land_ars == "10"
        assert cell.ags is not None or cell.kind is AreaKind.COUNTY


def test_coast_cells_have_no_land_and_lake_cells_have_one() -> None:
    (helgoland,) = parse_cells(_layer("warncells-coast.geojson"), AreaKind.COAST)
    assert (helgoland.cell_id, helgoland.name, helgoland.land_ars) == (501000002, "Helgoland", None)
    (lakes,) = parse_cells(_layer("warncells-lake.geojson"), AreaKind.LAKE)
    assert (lakes.cell_id, lakes.land_ars) == (201068000, "01")


def test_reads_the_land_cell() -> None:
    (saarland,) = parse_cells(_layer("warncells-land.geojson"), AreaKind.LAND)
    assert saarland.cell_id == 910000000
    assert saarland.land_ars == "10"
    assert (saarland.min_height_m, saarland.max_height_m) == (140, 693)


TRIANGLE = {"type": "Polygon", "coordinates": [[[7, 49], [7.1, 49], [7.1, 49.1], [7, 49]]]}


def _feature(cell_id: object, **props: object) -> dict:
    return {
        "type": "Feature",
        "properties": {"WARNCELLID": cell_id, "NAME": "X", "TYPE": 8, "STATE": 10, **props},
        "geometry": TRIANGLE,
    }


def _collection(*features: dict) -> bytes:
    return json.dumps({"type": "FeatureCollection", "features": list(features)}).encode()


@pytest.mark.parametrize(
    ("kind", "feature"),
    [
        (AreaKind.MUNICIPALITY, _feature(110044000)),
        (AreaKind.LAND, _feature(810044115)),
        (AreaKind.COUNTY, _feature("110044000")),
        (AreaKind.COUNTY, _feature(11004400)),
        (AreaKind.COUNTY, _feature(110044000, NAME=" ")),
        (AreaKind.COUNTY, _feature(110044000, STATE=17)),
        (AreaKind.COUNTY, {**_feature(110044000), "geometry": None}),
        (
            AreaKind.COUNTY,
            {**_feature(110044000), "geometry": {"type": "Point", "coordinates": [7, 49]}},
        ),
    ],
)
def test_refuses_cells_without_the_fields_the_build_needs(kind: AreaKind, feature: dict) -> None:
    with pytest.raises(CellError):
        parse_cells(_collection(feature), kind)


def test_refuses_a_repeated_cell_id() -> None:
    with pytest.raises(CellError, match="repeats"):
        parse_cells(_collection(_feature(110044000), _feature(110044000)), AreaKind.COUNTY)


CREDITS = [
    ("© GeoBasis-DE / BKG 2021 (Daten modifiziert)", "DL-DE-BY-2.0", True),
    (
        "© OpenStreetMap (and) contributors; Geobasisdaten unterliegen der Open Database License"
        " (ODbL) ( https://opendatacommons.org/licenses/odbl/1.0/ ) (2017; Daten modifiziert)",
        "ODbL-1.0",
        False,
    ),
    (
        "Creative Commons Lizenz CC BY-NC-SA 3.0 DE  (https://creativecommons.org/licenses/"
        "by-nc-sa/3.0/de/) (2017; Daten modifiziert)",
        "CC-BY-NC-SA-3.0-DE",
        False,
    ),
    (
        "© Daten der Landeshauptstadt Stuttgart / Stadtmessungsamt, dl-de/by-2-0"
        " (www.govdata.de/dl-de/by-2-0) (2021; Daten modifiziert)",
        "DL-DE-BY-2.0",
        False,
    ),
    (
        "Stadt Dortmund / Vermessungs-und Katasteramt, dl-de/by-2-0  (2017; Daten modifiziert)",
        "DL-DE-BY-2.0",
        False,
    ),
    ("Geoportal Berlin /Ortsteile von Berlin (2020; Daten modifiziert)", None, False),
    (
        "Landeshauptstadt Düsseldorf - Vermessungs- und Katasteramt (2021; Daten modifiziert)",
        None,
        False,
    ),
    (
        "Stadt Saarbrücken - Vermessungs- und Geoinformationsdienst (2021; Daten modifiziert)",
        None,
        False,
    ),
    ("Stadt Kaiserslautern/Referat Stadtentwicklung (2021; Daten modifiziert)", None, False),
    ("© Stadt Freiburg, geoportal.freiburg.de (2021; Daten modifiziert)", None, False),
]


@pytest.mark.parametrize(("credit", "licence", "drawable"), CREDITS)
def test_every_credit_of_the_release_maps_to_its_named_licence_or_none(
    credit: str, licence: str | None, drawable: bool
) -> None:
    assert credit_licence(credit) == licence
    assert outline_drawable(credit) is drawable

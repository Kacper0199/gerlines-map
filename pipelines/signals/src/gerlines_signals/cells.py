"""DWD warn cells from the canonical GeoJSON of a WFS layer.

Cell ids (``WARNCELLID``): municipality cells are ``8`` and the 8-digit AGS, or ``7`` and a city
part for the 28 cities DWD divides (Berlin, München, Hamburg and others); county cells are ``1``,
the 5-digit county and ``000``, or ``9``, the county and a part number where DWD splits a county
into coast and inland or joins a city with its county; Land cells are ``9``, the 2-digit Land and
``000000``; the 8 coast and sea cells start with ``5`` and belong to no Land; the 23 lake cells
start with ``2`` and the Land. The geometry is generalised by DWD and credited per cell
(``COPYRIGHT``).

Licences per cell: a credit that names its licence keeps it (ODbL for the OpenStreetMap city parts,
CC BY-NC-SA 3.0 DE for the Nürnberg parts, DL-DE BY 2.0 for Stuttgart and Dortmund); the BKG credit
"© GeoBasis-DE / BKG" is DL-DE BY 2.0, the licence of BKG's open GeoBasis-DE data (as VG250 in this
repository); any other credit (Berlin, Düsseldorf, Saarbrücken, Kaiserslautern, Freiburg) names no
licence and gets none. Only BKG-credited outlines may be drawn from our copy.
"""

import json
from dataclasses import dataclass

import shapely
from shapely.geometry import MultiPolygon, Polygon, shape

from gerlines_signals.sources import AreaKind

_PREFIXES = {
    AreaKind.MUNICIPALITY: ("7", "8"),
    AreaKind.COUNTY: ("1", "9"),
    AreaKind.LAND: ("9",),
    AreaKind.COAST: ("5",),
    AreaKind.LAKE: ("2",),
}
CELL_ID_DIGITS = 9
BKG_CREDIT_PREFIX = "© GeoBasis-DE / BKG"
_NAMED_LICENCES = (
    ("Open Database License (ODbL)", "ODbL-1.0"),
    ("CC BY-NC-SA 3.0 DE", "CC-BY-NC-SA-3.0-DE"),
    ("dl-de/by-2-0", "DL-DE-BY-2.0"),
)


def credit_licence(credit: str) -> str | None:
    """The licence a credit names, or BKG's licence for a BKG credit; None when it names none."""
    if credit.startswith(BKG_CREDIT_PREFIX):
        return "DL-DE-BY-2.0"
    return next((licence for text, licence in _NAMED_LICENCES if text in credit), None)


def outline_drawable(credit: str) -> bool:
    """Whether our copy of the outline may be drawn: BKG-credited cells only."""
    return credit.startswith(BKG_CREDIT_PREFIX)


class CellError(ValueError):
    """A warn cell feature lacks a field the build needs or has an unexpected id."""


@dataclass(frozen=True, slots=True)
class Cell:
    kind: AreaKind
    cell_id: int
    name: str
    short_name: str | None
    cell_type: int
    land_ars: str | None
    ags: str | None
    county_id: str | None
    min_height_m: float | None
    max_height_m: float | None
    credit: str
    wkb: bytes


def _land_ars(kind: AreaKind, props: dict) -> str | None:
    if kind is AreaKind.COAST:
        return None
    if kind is AreaKind.MUNICIPALITY and props.get("BLID"):
        return str(props["BLID"]).zfill(2)
    state = props.get("STATE")
    if not isinstance(state, int) or not 1 <= state <= 16:
        msg = f"cell {props.get('WARNCELLID')} has no Land number"
        raise CellError(msg)
    return f"{state:02d}"


def _multipolygon(geometry: dict | None, cell_id: int) -> bytes:
    if not geometry:
        msg = f"cell {cell_id} has no geometry"
        raise CellError(msg)
    geom = shape(geometry)
    if isinstance(geom, Polygon):
        geom = MultiPolygon([geom])
    if not isinstance(geom, MultiPolygon) or geom.is_empty:
        msg = f"cell {cell_id} is a {geom.geom_type}, not a polygon"
        raise CellError(msg)
    return shapely.to_wkb(geom, output_dimension=2)


def _height(value: object) -> float | None:
    return float(value) if isinstance(value, int | float) else None


def _text(value: object) -> str | None:
    return str(value).strip() or None if value is not None else None


def parse_cells(data: bytes, kind: AreaKind) -> list[Cell]:
    features = json.loads(data)["features"]
    cells = []
    for feature in features:
        props = feature["properties"]
        cell_id = props.get("WARNCELLID")
        text = str(cell_id)
        if not isinstance(cell_id, int) or len(text) != CELL_ID_DIGITS:
            msg = f"{kind.value} cell id {cell_id!r} is not a 9-digit number"
            raise CellError(msg)
        if not text.startswith(_PREFIXES[kind]):
            msg = f"{kind.value} cell id {cell_id} has an unexpected first digit"
            raise CellError(msg)
        name = _text(props.get("NAME"))
        if name is None:
            msg = f"cell {cell_id} has no name"
            raise CellError(msg)
        cells.append(
            Cell(
                kind=kind,
                cell_id=cell_id,
                name=name,
                short_name=_text(props.get("KURZNAME")),
                cell_type=int(props["TYPE"]),
                land_ars=_land_ars(kind, props),
                ags=_text(props.get("AGS")),
                county_id=_text(props.get("KRSID")),
                min_height_m=_height(props.get("MIN_HEIGHT")),
                max_height_m=_height(props.get("MAX_HEIGHT")),
                credit=_text(props.get("COPYRIGHT")) or "",
                wkb=_multipolygon(feature.get("geometry"), cell_id),
            )
        )
    ids = [c.cell_id for c in cells]
    if len(set(ids)) != len(ids):
        msg = f"{kind.value} layer repeats a cell id"
        raise CellError(msg)
    return cells

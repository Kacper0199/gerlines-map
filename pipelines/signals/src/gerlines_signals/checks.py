"""Checks against second sources: the BKG VG250 municipality of each stop place, and the warn cell
ids of recorded DWD CAP warnings."""

import io
import zipfile
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol
from xml.etree import ElementTree as ET

import numpy as np
import psycopg
import pyogrio
import shapely
from pyproj import Transformer

VG250_GPKG = "vg250_ebenen_0101/DE_VG250.gpkg"
VG250_CRS = 25832
CAP_NS = {"cap": "urn:oasis:names:tc:emergency:cap:1.2"}
WARNCELLID = "WARNCELLID"
MAX_CAP_FILE_BYTES = 8 * 1024 * 1024
LISTED = 100


@dataclass(frozen=True, slots=True)
class Municipality:
    ags: str
    name: str


class MunicipalityLookup(Protocol):
    def at(self, lon: float, lat: float) -> list[Municipality]: ...


class Vg250Municipalities:
    """VG250 municipalities (``vg250_gem``, land and water areas) for point lookups."""

    def __init__(self, archive: Path) -> None:
        meta, _, wkb, fields = pyogrio.raw.read(
            f"/vsizip/{archive}/{VG250_GPKG}", layer="vg250_gem", columns=["AGS", "GEN"]
        )
        names = list(meta["fields"])
        self._ags = np.asarray(fields[names.index("AGS")]).astype(str)
        self._gen = np.asarray(fields[names.index("GEN")]).astype(str)
        self._tree = shapely.STRtree(shapely.from_wkb(wkb))
        self._to_utm = Transformer.from_crs(4326, VG250_CRS, always_xy=True)

    def at(self, lon: float, lat: float) -> list[Municipality]:
        x, y = self._to_utm.transform(lon, lat)
        hits = self._tree.query(shapely.Point(x, y), predicate="intersects")
        found = {(self._ags[i], self._gen[i]) for i in hits.tolist()}
        return [Municipality(str(a), str(n)) for a, n in sorted(found)]


def vg250_check(
    conn: psycopg.Connection, feed_version_id: int, municipalities: MunicipalityLookup
) -> dict:
    """Compare the AGS of each stop place's municipality cell with the VG250 municipality."""
    rows = conn.execute(
        """SELECT sp.stop_place_id::text, sp.name, ST_X(sp.geom), ST_Y(sp.geom), a.area_id,
                  a.name, a.ags, ap.relation,
                  ARRAY(SELECT n.ags FROM area_place x JOIN area n USING (area_kind, area_id)
                         WHERE x.feed_version_id = ap.feed_version_id
                           AND x.stop_place_id = ap.stop_place_id
                           AND x.area_kind = 'municipality' AND x.relation = 'near')
             FROM area_place ap JOIN area a USING (area_kind, area_id)
             JOIN stop_place sp USING (stop_place_id)
            WHERE ap.feed_version_id = %s AND ap.area_kind = 'municipality'
              AND ap.relation <> 'near'
            ORDER BY sp.name, sp.stop_place_id""",
        (feed_version_id,),
    ).fetchall()
    outcome: Counter[str] = Counter()
    differing: list[dict] = []
    for place_id, name, lon, lat, cell_id, cell_name, cell_ags, relation, near_ags in rows:
        hits = municipalities.at(lon, lat)
        codes = {h.ags for h in hits}
        if not hits:
            outcome["no_vg250_municipality"] += 1
        elif cell_ags in codes:
            outcome["same_ags"] += 1
        else:
            outcome["different_ags"] += 1
            if codes & set(near_ags):
                outcome["different_ags_but_a_near_cell_has_it"] += 1
            differing.append(
                {
                    "stop_place_id": place_id,
                    "name": name,
                    "relation": relation,
                    "near_ags": near_ags,
                    "cell": cell_id,
                    "cell_name": cell_name,
                    "cell_ags": cell_ags,
                    "vg250": [{"ags": h.ags, "name": h.name} for h in hits],
                }
            )
    return {
        "places": len(rows),
        "outcome": dict(outcome),
        "different": differing[:LISTED],
    }


@dataclass(frozen=True, slots=True)
class CapArea:
    identifier: str
    event: str
    area_desc: str
    cell_id: int


def cap_areas(archive: bytes) -> list[CapArea]:
    """Every warn cell id named by the CAP messages in a DWD ``COMMUNEUNION`` zip."""
    found = []
    with zipfile.ZipFile(io.BytesIO(archive)) as zipped:
        for info in sorted(zipped.infolist(), key=lambda i: i.filename):
            if not info.filename.endswith(".xml") or info.file_size > MAX_CAP_FILE_BYTES:
                continue
            root = ET.fromstring(zipped.read(info))  # noqa: S314
            identifier = root.findtext("cap:identifier", "", CAP_NS)
            for info_el in root.findall("cap:info", CAP_NS):
                event = info_el.findtext("cap:event", "", CAP_NS)
                for area in info_el.findall("cap:area", CAP_NS):
                    desc = area.findtext("cap:areaDesc", "", CAP_NS)
                    for geocode in area.findall("cap:geocode", CAP_NS):
                        if geocode.findtext("cap:valueName", "", CAP_NS) != WARNCELLID:
                            continue
                        value = geocode.findtext("cap:value", "", CAP_NS).strip()
                        if value.isdigit():
                            found.append(CapArea(identifier, event, desc, int(value)))
    return found


def resolve_cells(conn: psycopg.Connection, areas: Iterable[CapArea]) -> dict:
    areas = list(areas)
    ids = sorted({a.cell_id for a in areas})
    known = dict(
        conn.execute(
            "SELECT area_id, area_kind FROM area WHERE area_id = ANY(%s)", (ids,)
        ).fetchall()
    )
    unresolved = sorted({(a.cell_id, a.area_desc) for a in areas if a.cell_id not in known})
    return {
        "messages": len({a.identifier for a in areas}),
        "cell_references": len(areas),
        "distinct_cells": len(ids),
        "resolved_by_kind": dict(Counter(known.values())),
        "unresolved": len({cell for cell, _ in unresolved}),
        "unresolved_by_first_digit": dict(Counter(str(cell)[0] for cell, _ in set(unresolved))),
        "unresolved_cells": [{"cell": c, "area_desc": d} for c, d in unresolved[:LISTED]],
    }

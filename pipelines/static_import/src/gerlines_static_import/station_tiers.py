"""Stations clustered from the served stop places of a feed version, and the zoom tier of each.

A station is one or more stop places a person sees as one place: the same EVA number within 1 km
(Leipzig Hbf main hall and S-Bahn tunnel), or within 400 m with names that say the same: both a
main station ("Hauptbahnhof (tief)" next to Stuttgart's "Hauptbahnhof"), or one name's words
inside the other's when the two do not carry different EVA numbers ("Frankfurt (Main) Flughafen
Regionalbahnhof" and "Fernbahnhof"; not "Ersingen West" and "Ersingen Bahnhof", two stations to DB)
and the extra words are not only a position (nord, ost, süd, west, mitte, ort, stadt).
City stops that share only their town ("Karlsruhe Augartenstraße" next to "Karlsruhe
Hauptbahnhof") stay apart.

A German station gets at most one StaDa row: by an EVA number of a member first, else by the
StaDa IFOPT equal to a member's DHID (``normal_dhid``), so a main station DELFI lists without an
EVA number (Mönchengladbach Hbf) still has its row; a row never goes to two stations.

Tier rule A, first match wins:

1. DB price class (StaDa ``priceCategory``, the Preisklasse that replaced the Bahnhofskategorie
   in 2017) 1 or 2, or at least 20 long-distance trains (``hsr``, ``ld``, ``night``);
2. price class 3 or 4, any long-distance train, or at least 150 trains when the station has a
   StaDa row or lies abroad (street stops of tram-trains in Karlsruhe, Kassel or
   Heilbronn and other German stops without a StaDa row reach tier 2 only by long-distance trains
   or the grid);
3. price class 5, or at least 40 trains;
4. every other served station.

Grid guarantee: in every cell of 0.75 by 0.5 degrees that holds a German station but no tier-1
station, the busiest station (long-distance trains, then trains) becomes tier 1, so no region is
empty at national zoom. Foreign stations take the same rule, without StaDa and without the grid.
"""

import math
import re
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date, timedelta

import numpy as np

from gerlines_static_import.spatial import EARTH_RADIUS_M, distance_m

RULE_VERSION = "a4-rule-a-grid-1"
EVA_TWIN_M = 1000.0
NEAR_M = 400.0
GRID_LON_DEG = 0.75
GRID_LAT_DEG = 0.5
MAX_NEAREST_TIER1_KM = 55.0
TIERS = (1, 2, 3, 4)
WEDNESDAY = 2

DECIDED_BY_STADA = "stada_price_class"
DECIDED_BY_LONG_DISTANCE = "long_distance"
DECIDED_BY_TRAINS = "trains"
DECIDED_BY_SERVED = "served"
DECIDED_BY_GRID = "grid"
MATCH_EVA = "eva"
MATCH_IFOPT = "ifopt"

_MAIN_STATION_PHRASE = re.compile(r"\bhl\.?\s*n\.?(?=\W|$)|\bhlavni\s+nadrazi\b")
_TOKEN = re.compile(r"[a-z0-9]+")
_MAIN_STATION_WORDS = frozenset({"hbf", "hauptbahnhof", "glowny"})
_IGNORED_WORDS = frozenset(
    {"s", "u", "bahnhof", "bhf", "bf", "fernbahnhof", "regionalbahnhof", "station"}
)
_FOLD = str.maketrans({"ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss"})
_MAIN = "hbf"
_POSITION_WORDS = frozenset({"nord", "ost", "sued", "sud", "west", "mitte", "ort", "stadt"})
_UNRATED = 99


@dataclass(frozen=True, slots=True)
class ServedPlace:
    """A stop place with trains on the reference day; ``name`` is the timetable's name."""

    stop_place_id: str
    name: str
    shown_name: str
    eva: int | None
    dhid: str | None
    lon: float
    lat: float
    land_code: str | None
    trains: int
    long_distance: int


@dataclass(frozen=True, slots=True)
class StadaStation:
    """A StaDa station: its number, price class (the rule's input, missing on some rows) and the
    older category."""

    number: int
    price_class: int | None
    category: int | None
    ifopt: str | None = None


@dataclass(frozen=True, slots=True)
class StadaIndex:
    """StaDa stations by every EVA number they list and by their IFOPT in ``normal_dhid`` form."""

    by_eva: Mapping[int, StadaStation]
    by_ifopt: Mapping[str, StadaStation]


@dataclass(frozen=True, slots=True)
class StadaMatch:
    station: StadaStation
    key: str


@dataclass(frozen=True, slots=True)
class Station:
    station_id: str
    name: str
    lon: float
    lat: float
    land_code: str | None
    eva: int | None
    dhid: str | None
    member_ids: tuple[str, ...]
    trains: int
    long_distance: int
    stada: StadaStation | None
    stada_match: str | None
    rule_tier: int
    decided_by: str
    tier: int

    @property
    def german(self) -> bool:
        return is_german(self.land_code)


def is_german(land_code: str | None) -> bool:
    return land_code is not None and land_code.startswith("DE-")


def name_tokens(name: str) -> frozenset[str]:
    """The words that tell a station apart: folded, main-station words as one token, without
    mode markers (S, U) and words for the kind of station (Bahnhof, Bf, Fernbahnhof)."""
    folded = unicodedata.normalize("NFKD", name.lower().translate(_FOLD))
    plain = "".join(char for char in folded if not unicodedata.combining(char))
    plain = _MAIN_STATION_PHRASE.sub(f" {_MAIN} ", plain)
    tokens = set()
    for token in _TOKEN.findall(plain):
        if token in _MAIN_STATION_WORDS:
            tokens.add(_MAIN)
        elif token not in _IGNORED_WORDS:
            tokens.add(token)
    return frozenset(tokens)


def _names_agree(a: frozenset[str], b: frozenset[str], *, own_numbers: bool) -> bool:
    """Both main stations, or one name's words inside the other's, unless DB numbers the two
    places as different stations (``own_numbers``) or the only extra words name a position (Essen
    Dellwig Ost next to Essen Dellwig, Markkleeberg Mitte next to Markkleeberg)."""
    if _MAIN in a and _MAIN in b:
        return True
    small, large = (a, b) if len(a) <= len(b) else (b, a)
    if own_numbers or not small or not small <= large:
        return False
    extra = large - small
    return not extra or not extra <= _POSITION_WORDS


def _distance(a: ServedPlace, b: ServedPlace) -> float:
    return distance_m(a.lat, a.lon, b.lat, b.lon)


class _Union:
    def __init__(self, size: int) -> None:
        self.parent = list(range(size))

    def find(self, i: int) -> int:
        while self.parent[i] != i:
            self.parent[i] = self.parent[self.parent[i]]
            i = self.parent[i]
        return i

    def join(self, i: int, j: int) -> None:
        a, b = self.find(i), self.find(j)
        if a != b:
            self.parent[max(a, b)] = min(a, b)


def _join_eva_twins(ordered: Sequence[ServedPlace], union: _Union) -> None:
    by_eva: dict[int, list[int]] = defaultdict(list)
    for i, item in enumerate(ordered):
        if item.eva is not None:
            by_eva[item.eva].append(i)
    for members in by_eva.values():
        for k, i in enumerate(members):
            for j in members[k + 1 :]:
                if _distance(ordered[i], ordered[j]) <= EVA_TWIN_M:
                    union.join(i, j)


def _neighbour_pairs(ordered: Sequence[ServedPlace]) -> Iterable[tuple[int, int]]:
    """Index pairs ``i < j`` in the same or adjacent cells of about 1.1 km, a superset of every
    pair closer than ``NEAR_M``."""
    cells: dict[tuple[int, int], list[int]] = defaultdict(list)
    for i, item in enumerate(ordered):
        cells[(math.floor(item.lat * 100), math.floor(item.lon * 60))].append(i)
    for (row, col), members in cells.items():
        near = [
            k for dr in (-1, 0, 1) for dc in (-1, 0, 1) for k in cells.get((row + dr, col + dc), ())
        ]
        yield from ((i, j) for i in members for j in near if i < j)


def _join_named_neighbours(ordered: Sequence[ServedPlace], union: _Union) -> None:
    tokens = [name_tokens(p.name) for p in ordered]
    for i, j in _neighbour_pairs(ordered):
        a, b = ordered[i], ordered[j]
        own = a.eva is not None and b.eva is not None and a.eva != b.eva
        if _names_agree(tokens[i], tokens[j], own_numbers=own) and _distance(a, b) < NEAR_M:
            union.join(i, j)


def cluster_places(places: Iterable[ServedPlace]) -> list[list[ServedPlace]]:
    """Stop places grouped into stations, members and clusters ordered by stop place id."""
    ordered = sorted(places, key=lambda p: p.stop_place_id)
    union = _Union(len(ordered))
    _join_eva_twins(ordered, union)
    _join_named_neighbours(ordered, union)
    groups: dict[int, list[ServedPlace]] = defaultdict(list)
    for i, item in enumerate(ordered):
        groups[union.find(i)].append(item)
    return [groups[root] for root in sorted(groups)]


def lead_place(members: Sequence[ServedPlace], index: StadaIndex) -> ServedPlace:
    """The member a station is keyed, named and placed by, chosen so that it stays the same between
    feed versions: a member with a StaDa row (by EVA number or IFOPT) first, then one with an EVA
    number, then the smallest stop place id. Train counts never decide it, since they
    change every week."""
    return min(
        members,
        key=lambda p: (
            not _eva_rows(p, index) and not _ifopt_rows(p, index),
            p.eva is None,
            p.stop_place_id,
        ),
    )


def _busy(item: ServedPlace | Station) -> tuple[int, int]:
    return (item.long_distance, item.trains)


def rule_tier(
    price_class: int | None, long_distance: int, trains: int, *, stada_row: bool, german: bool
) -> tuple[int, str]:
    """Rule A with the input that decided it; StaDa first where both decide the same tier."""
    rated = price_class if price_class is not None else _UNRATED
    checks = (
        (1, DECIDED_BY_STADA, rated <= 2),
        (1, DECIDED_BY_LONG_DISTANCE, long_distance >= 20),
        (2, DECIDED_BY_STADA, rated <= 4),
        (2, DECIDED_BY_LONG_DISTANCE, long_distance >= 1),
        (2, DECIDED_BY_TRAINS, trains >= 150 and (stada_row or not german)),
        (3, DECIDED_BY_STADA, rated <= 5),
        (3, DECIDED_BY_TRAINS, trains >= 40),
    )
    return next(((tier, by) for tier, by, hit in checks if hit), (4, DECIDED_BY_SERVED))


def normal_dhid(value: str | None) -> str | None:
    """A DHID in the form both keys are compared in: lower case, cut to its first three levels
    (country, district key, stop: the stop place). A fourth level names an area and a fifth a quay
    of that stop place; StaDa describes stations, so an area or quay id stands for its stop place.
    Fewer than three levels name no stop place."""
    parts = (value or "").strip().lower().split(":")
    if len(parts) < 3 or not all(parts[:3]):
        return None
    return ":".join(parts[:3])


def _eva_rows(place: ServedPlace, index: StadaIndex) -> list[StadaStation]:
    row = index.by_eva.get(place.eva) if place.eva is not None else None
    return [row] if row is not None else []


def _ifopt_rows(place: ServedPlace, index: StadaIndex) -> list[StadaStation]:
    row = index.by_ifopt.get(normal_dhid(place.dhid) or "")
    return [row] if row is not None else []


def _stada_rank(station: StadaStation) -> tuple[int, int]:
    rated = station.price_class if station.price_class is not None else _UNRATED
    return (rated, station.number)


def match_stada(
    clusters: Sequence[Sequence[ServedPlace]],
    counts: Sequence[tuple[int, int]],
    leads: Sequence[ServedPlace],
    index: StadaIndex,
) -> tuple[list[StadaMatch | None], list[dict]]:
    """At most one StaDa row per German cluster and one cluster per StaDa row.

    First by EVA number: busier clusters (long-distance trains, then trains, then station id) pick
    first, each its best row (price class, then StaDa number) that no busier cluster holds. Then
    by IFOPT, for the clusters still without a row: StaDa ``ifopt`` equal to a member's DHID in
    ``normal_dhid`` form; a row already joined by EVA stays there, a row two clusters reach by
    IFOPT goes to the busier one. Every refused claim is returned as a conflict."""
    order = sorted(
        (i for i, lead in enumerate(leads) if is_german(lead.land_code)),
        key=lambda i: (-counts[i][1], -counts[i][0], leads[i].stop_place_id),
    )
    matches: list[StadaMatch | None] = [None] * len(clusters)
    taken: dict[int, StadaMatch] = {}
    taken_by: dict[int, int] = {}
    conflicts: list[dict] = []
    for key, rows_of in ((MATCH_EVA, _eva_rows), (MATCH_IFOPT, _ifopt_rows)):
        for i in order:
            if matches[i] is not None:
                continue
            candidates = sorted(
                {row.number: row for p in clusters[i] for row in rows_of(p, index)}.values(),
                key=_stada_rank,
            )
            for row in candidates:
                if row.number in taken:
                    kept_with = taken[row.number].key
                    conflicts.append(
                        {
                            "kind": _conflict_kind(key, kept_with),
                            "stada_number": row.number,
                            "kept_by": leads[taken_by[row.number]].shown_name,
                            "kept_with": kept_with,
                            "refused": leads[i].shown_name,
                        }
                    )
                    continue
                matches[i] = StadaMatch(row, key)
                taken[row.number] = matches[i]
                taken_by[row.number] = i
                break
    return matches, conflicts


def _conflict_kind(key: str, kept_with: str) -> str:
    if key == MATCH_EVA:
        return "eva_shared"
    return "eva_wins" if kept_with == MATCH_EVA else "ifopt_busier"


def build_stations(
    clusters: Sequence[Sequence[ServedPlace]],
    counts: Sequence[tuple[int, int]],
    index: StadaIndex,
) -> tuple[list[Station], list[dict]]:
    """One station per cluster with its rule tier, and the StaDa join conflicts; ``counts`` holds
    (trains, long-distance trains) per cluster, counted once per train over all members."""
    leads = [lead_place(members, index) for members in clusters]
    matches, conflicts = match_stada(clusters, counts, leads, index)
    stations = []
    for members, lead, match, (trains, long_distance) in zip(
        clusters, leads, matches, counts, strict=True
    ):
        best = match.station if match else None
        tier, decided_by = rule_tier(
            best.price_class if best else None,
            long_distance,
            trains,
            stada_row=best is not None,
            german=is_german(lead.land_code),
        )
        stations.append(
            Station(
                station_id=lead.stop_place_id,
                name=lead.shown_name,
                lon=lead.lon,
                lat=lead.lat,
                land_code=lead.land_code,
                eva=lead.eva
                if lead.eva is not None
                else next((p.eva for p in members if p.eva is not None), None),
                dhid=lead.dhid,
                member_ids=tuple(sorted(p.stop_place_id for p in members)),
                trains=trains,
                long_distance=long_distance,
                stada=best,
                stada_match=match.key if match else None,
                rule_tier=tier,
                decided_by=decided_by,
                tier=tier,
            )
        )
    return stations, conflicts


def grid_cell(lon: float, lat: float) -> tuple[int, int]:
    return (math.floor(lon / GRID_LON_DEG), math.floor(lat / GRID_LAT_DEG))


def apply_grid_guarantee(stations: Sequence[Station]) -> list[Station]:
    """Promote the busiest German station of every grid cell without a tier-1 station."""
    cells: dict[tuple[int, int], list[int]] = defaultdict(list)
    for i, station in enumerate(stations):
        if station.german:
            cells[grid_cell(station.lon, station.lat)].append(i)
    promoted = list(stations)
    for members in cells.values():
        if any(stations[i].tier == 1 for i in members):
            continue
        best = max(
            sorted(members, key=lambda i: stations[i].station_id), key=lambda i: _busy(stations[i])
        )
        promoted[best] = replace(stations[best], tier=1, decided_by=DECIDED_BY_GRID)
    return promoted


def nearest_tier1_km(stations: Sequence[Station]) -> dict[str, float]:
    """Distance in km from every German station to the nearest German tier-1 station."""
    german = [s for s in stations if s.german]
    tops = [s for s in german if s.tier == 1]
    if not german or not tops:
        return {}
    lat = np.radians([s.lat for s in german])[:, None]
    lon = np.radians([s.lon for s in german])[:, None]
    top_lat = np.radians([s.lat for s in tops])[None, :]
    top_lon = np.radians([s.lon for s in tops])[None, :]
    h = (
        np.sin((top_lat - lat) / 2) ** 2
        + np.cos(lat) * np.cos(top_lat) * np.sin((top_lon - lon) / 2) ** 2
    )
    nearest = (2 * EARTH_RADIUS_M * np.arcsin(np.sqrt(np.clip(h, 0.0, 1.0)))).min(axis=1) / 1000
    return {s.station_id: float(km) for s, km in zip(german, nearest, strict=True)}


def _tier_counts(values: Iterable[int]) -> dict[str, int]:
    counted = Counter(values)
    return {str(tier): counted.get(tier, 0) for tier in TIERS}


def _percentile(values: Sequence[float], share: float) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(share * len(ordered)))]


def tier_report(stations: Sequence[Station], served_places: int) -> dict:
    """Counts per tier for Germany and abroad, per Land, the distance to the nearest tier 1, and
    the checks of the guarantee: every Land with a station has a tier 1, and no German station lies
    more than ``MAX_NEAREST_TIER1_KM`` from one."""
    german = [s for s in stations if s.german]
    foreign = [s for s in stations if not s.german]
    distances = nearest_tier1_km(stations)
    by_id = {s.station_id: s for s in stations}
    per_land: dict[str, dict[str, int]] = {}
    for land in sorted({s.land_code for s in german if s.land_code}):
        members = [s for s in german if s.land_code == land]
        per_land[land] = _tier_counts(s.tier for s in members) | {"all": len(members)}
    farthest = sorted(distances.items(), key=lambda item: -item[1])[:5]
    lands_without = sorted(land for land, row in per_land.items() if row["1"] == 0)
    largest = max(distances.values()) if distances else None
    return {
        "rule_version": RULE_VERSION,
        "served_stop_places": served_places,
        "stations": len(stations),
        "multi_member_stations": sum(1 for s in stations if len(s.member_ids) > 1),
        "germany": {
            "stations": len(german),
            "tiers": _tier_counts(s.tier for s in german),
            "rule_tiers": _tier_counts(s.rule_tier for s in german),
            "grid_promotions": sum(1 for s in german if s.decided_by == DECIDED_BY_GRID),
            "decided_by": dict(sorted(Counter(s.decided_by for s in german).items())),
            "with_stada_row": sum(1 for s in german if s.stada is not None),
            "stada_matches": {
                MATCH_EVA: sum(1 for s in german if s.stada_match == MATCH_EVA),
                MATCH_IFOPT: sum(1 for s in german if s.stada_match == MATCH_IFOPT),
                "none": sum(1 for s in german if s.stada_match is None),
            },
            "lands_without_tier1": lands_without,
            "nearest_tier1_km": {
                "p50": round(_percentile(list(distances.values()), 0.5), 1),
                "p90": round(_percentile(list(distances.values()), 0.9), 1),
                "max": round(max(distances.values()), 1),
                "farthest": [
                    {"station": by_id[i].name, "land": by_id[i].land_code, "km": round(km, 1)}
                    for i, km in farthest
                ],
            }
            if distances
            else None,
        },
        "foreign": {"stations": len(foreign), "tiers": _tier_counts(s.tier for s in foreign)},
        "per_land": per_land,
        "checks": {
            "lands_without_tier1": lands_without,
            "max_nearest_tier1_km": None if largest is None else round(largest, 1),
            "limit_km": MAX_NEAREST_TIER1_KM,
            "passed": not lands_without and (largest is None or largest <= MAX_NEAREST_TIER1_KM),
        },
    }


def reference_day(published_on: date, valid_from: date | None, valid_to: date | None) -> date:
    """The first Wednesday on or after the publication day, inside the feed's validity."""
    day = published_on + timedelta(days=(WEDNESDAY - published_on.weekday()) % 7)
    if (valid_from is not None and day < valid_from) or (valid_to is not None and day > valid_to):
        msg = f"reference day {day} is outside the feed validity {valid_from} to {valid_to}"
        raise ValueError(msg)
    return day

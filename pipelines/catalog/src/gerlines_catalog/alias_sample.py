"""The seeded sample of exonyms the search must resolve, drawn before the alias table is built.

Population: items with exactly one municipality key in force (``place_names.ItemKeys.current``)
whose town is in the places file of search and holds at least one served stop place of the feed
version (its municipality warn cell, ``area_place`` inside or nearest), and whose English or Polish
label differs from the German one in words: after folding, the two word sets differ and neither
holds the other (a label that only adds or drops words, such as Naumburg for Naumburg (Saale), is
not an exonym). A label two such items share is left out. The population is sorted by key and
label and ``random.Random(seed).sample`` draws ``SAMPLE_SIZE`` of it. The plan asked for half
Polish and half English; on the inputs of 2026-11-13 and feed 1 the rule leaves 38 Polish and 13
English labels, so the draw is taken from both together. The ten names the research named are added
as they are.
"""

import csv
import random
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import psycopg

from gerlines_catalog import place_names

SEED = 135
SAMPLE_SIZE = 50
SAMPLE_LANGUAGES = ("pl", "en")
NAMED = (
    ("Monachium", "pl", "place:München"),
    ("Munich", "en", "place:München"),
    ("Kolonia", "pl", "place:Köln"),
    ("Lipsk", "pl", "place:Leipzig"),
    ("Bawaria", "pl", "place:Bayern"),
    ("Bavaria", "en", "place:Bayern"),
    ("Brunszwik", "pl", "place:Braunschweig"),
    ("Hanower", "pl", "place:Hannover"),
    ("Drezno", "pl", "place:Dresden"),
    ("Akwizgran", "pl", "place:Aachen"),
)

TOWNS_WITH_STATIONS = """
SELECT DISTINCT a.ags
  FROM area_place ap
  JOIN area a ON a.area_kind = ap.area_kind AND a.area_id = ap.area_id
 WHERE ap.feed_version_id = %(feed_version)s AND ap.area_kind = 'municipality'
   AND ap.relation IN ('inside', 'nearest') AND a.ags IS NOT NULL
"""


@dataclass(frozen=True, slots=True)
class Candidate:
    ags: str
    language: str
    label: str
    german: str


def towns_with_stations(url: str, feed_version: int) -> set[str]:
    with psycopg.connect(url) as conn, conn.cursor() as cursor:
        conn.read_only = True
        cursor.execute(TOWNS_WITH_STATIONS, {"feed_version": feed_version})
        return {row[0] for row in cursor.fetchall()}


def places_german_names(path: Path) -> dict[str, str]:
    """German name of each town of the places file by municipality key."""
    with path.open(encoding="utf-8", newline="") as handle:
        rows = csv.DictReader(handle, delimiter="\t", quoting=csv.QUOTE_NONE)
        return {
            row["id"].removeprefix("town:"): row["name_de"] for row in rows if row["type"] == "town"
        }


def differs_in_words(label: str, german: str) -> bool:
    mine, theirs = place_names.words_of(label), place_names.words_of(german)
    return mine != theirs and not mine < theirs and not theirs < mine


def population(
    keys: dict[str, place_names.ItemKeys],
    names: Iterable[place_names.Name],
    places: dict[str, str],
    with_stations: set[str],
) -> list[Candidate]:
    by_item: dict[str, list[place_names.Name]] = {}
    for name in names:
        by_item.setdefault(name.item, []).append(name)
    found: list[Candidate] = []
    for item, item_names in by_item.items():
        current = keys[item].current if item in keys else ()
        german = place_names.german_name(item_names)
        if len(current) != 1 or german is None:
            continue
        ags = current[0]
        if ags not in places or ags not in with_stations:
            continue
        found += [
            Candidate(ags, name.language, name.text, places[ags])
            for name in item_names
            if name.field == "label"
            and name.language in SAMPLE_LANGUAGES
            and differs_in_words(name.text, german)
        ]
    held: dict[tuple[str, str], set[str]] = {}
    for candidate in found:
        held.setdefault((candidate.language, place_names.fold(candidate.label)), set()).add(
            candidate.ags
        )
    unique = [c for c in found if len(held[(c.language, place_names.fold(c.label))]) == 1]
    return sorted(unique, key=lambda c: (c.language, c.ags, c.label))


def draw(candidates: list[Candidate], seed: int = SEED) -> list[Candidate]:
    return random.Random(seed).sample(candidates, min(SAMPLE_SIZE, len(candidates)))  # noqa: S311


def golden_queries(drawn: list[Candidate]) -> list[dict]:
    sampled = [
        {"q": c.label, "locale": c.language, "expect": f"place:{c.german}",
         "tags": ["alias-sample", c.language]}
        for c in drawn
    ]  # fmt: skip
    named = [
        {"q": q, "locale": locale, "expect": expect, "tags": ["alias-named"]}
        for q, locale, expect in NAMED
    ]
    return sampled + named

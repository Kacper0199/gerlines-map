"""The alias table of towns, Länder and regions, built from the pinned Wikidata names.

The candidates are every label and alias in German, English, Polish and Wikidata's ``mul``, and the
official names (P1448) with the former ones (P1448 with an end date) of an item with a German
municipality key in force (a town, by its key), of a Land (by its ISO code) and of a region (by
its item). Each is compared with the place's reference name: the German name search already holds
for it (the places file, BKG VG250), else the German label. Nothing is invented, translated or
transliterated; the only change to a name is the removal of a disambiguation part. Besides the
pinned answers the rules read the places file, the stations of each town in one feed version
(``area_place``) with their best tier (``station_tier``) and the county warn cells (``area``), so
a rerun with the same inputs gives the same rows.

A place people look up by many names is a town with a tier 1 or tier 2 station inside it, a Land
or a region: only such a place keeps the names Wikidata lists as "also known as" (aliases). Every
town keeps its labels and its official and former names.

First one trailing part in parentheses or angle brackets and then one trailing part after a comma
are removed (``Bergen, Upper Bavaria`` is ``Bergen``, ``Brühl <Erftkreis>`` is ``Brühl``); then
the first rule that applies decides.

Dropped (no row):
- ``not_a_name``: a colon, square or curly brackets, a closing parenthesis before a full stop,
  unbalanced parentheses, or a letter outside the Latin script (``Category:Abenberger Wald``,
  ``Maintal (Stadt). Hauptamt``, a Cyrillic transcription);
- ``code``: capitals only, a code or an abbreviation (``DE-BY``, ``MUC``, ``HH``), except a single
  word of three or more capitals naming a Land (``NRW``, ``NDS``);
- ``too_short``: fewer than four letters after folding (``Ach``), except an alias of three letters
  that equals no station name and no place name and that Wikidata also lists as a short name of
  the item (P1813, ``Mpf``) or that names a town with a tier 1 station (``Ffm``, ``Bln``);
- ``same_as_german``: equal to the reference name after folding (``Muenchen``), except a region's
  German label, which is the name search knows the region by;
- ``same_as_label``: a name in another language or field equal to the German label, which has its
  own row (the English label ``Weiden in der Oberpfalz``);
- ``part_of_german``: its words are some of the reference name's words, so search finds the place
  by them as typed (``Bad Homburg``, ``Halle`` for ``Halle (Saale)``);
- ``german_with_title``: the reference name with title words, unless it is the place's German label
  or German official name (``Lutherstadt Eisleben``, ``Hansestadt Lüneburg``, ``Markt
  Oberstaufen``). Title words are Stadt, Stadtkreis, Hansestadt, Hanse, Universitäts,
  Landeshauptstadt, Markt, Gemeinde, Amt, Kreisfreie, Kreisstadt, Große, Freistaat, Freie, und,
  Land, Flecken, Deutschland, Germany, City, Town, Municipality, University, Hanseatic, Imperial,
  Federal, Free, Mixed, State, and, of, a postcode, and any word ending in stadt or gemeinde. A
  title form is the reference name with title words only, or with other words before it that
  begin with a title word or end in one: ``Stadt München``, ``Land Berlin``, ``Freie und
  Hansestadt Hamburg``, ``Town of Aachen``, ``Universitäts- und Hansestadt Greifswald``,
  ``Friedrich-Ludwig-Weidig-Stadt Butzbach``. The reference name with other words stays (``Halle
  an der Saale``, ``Köln am Rhein``);
- ``nickname``: equal to a nickname Wikidata gives the item (P1449, ``Mainhattan``);
- ``station_in_town``: an alias of a town whose words are all words of the name of a station inside
  the same town and do not hold the reference name's words: the name of a district
  (``Sondernheim`` for Germersheim, ``Spöck`` for Stutensee);
- ``alias_of_small_town``: an alias of a town without a tier 1 or tier 2 station, unless Wikidata
  also lists it as the item's short name (P1813, ``Kastl/Oberpfalz``);
- ``not_polish``: a Polish label or official name of a town without a tier 1 or tier 2 station
  with a letter outside the Polish alphabet (a ą b c ć d e ę f g h i j k l ł m n ń o ó p r s ś t
  u w y z ź ż), or a Polish alias not written in Polish spelling (see ``polish_spelling``) that
  does not hold the reference name's words: Frisian, Danish, Low German, Sorbian and Czech names
  filed as Polish (``Schülp bei Rendsburg``, ``Niboel``, ``Slesvig``, ``Drážďany``);
- ``not_english``: an English alias with a letter outside a to z that does not hold the reference
  name's words (``Kölle``, ``Neemünster``, ``Budyšin``);
- ``not_a_spelling``: an alias of a town or a region, in any of the four languages, that is not
  another spelling of the reference name: more than one edit (insertion, deletion, substitution or
  swap) per three letters of the folded reference name. This drops district names, dialect forms
  (``Kölle``, ``Oche`` in German), nicknames and slogans Wikidata files as aliases (``Medical
  Valley``), regions' historic names (``Mainkreis``) and foreign names in the German slot
  (``Aix-la-Chapelle``); other spellings stay (``Cöln``, ``Carlsruhe``, ``Constanz``). Not checked
  by it: labels, official and former names, every name of a Land, an alias that holds the reference
  name's words (a word of the reference written with a dot after it is held by any word that
  begins with it: ``Hannoversch Münden`` holds ``Hann. Münden``), an alias that is the item's label
  in another of the four languages (``Monachium``), and of a town with a tier 1 or tier 2 station
  or a region a Polish alias (written in Polish spelling, ``Drezdno``, ``Kamienica Saska``) and an
  English alias written as one word (``Ratisbon``, ``Aix-la-Chapelle``).

Kept, marked ambiguous (``status = 'ambiguous'``, search does not use them):
- ``names_another_place``: equal after folding to the name of another place in the places file or
  to the reference name or German label of another town, Land or region (``Bodensee``, the lake
  region and a town);
- ``shared``: the same folded name left for places of more than one Wikidata item.

Every other name is kept. One row per folded name, language and target, from the first source in
the order label, official name, former name, alias, then the written form.
"""

import re
import unicodedata
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field, replace

from gerlines_catalog import place_names
from gerlines_catalog.place_names import InputError, Name, PinnedInputs

SOURCE_ID = "wikidata"
LICENCE = "CC0-1.0"
ALIAS_LANGUAGES = ("de", "en", "pl", "mul")
LANGUAGE_ORDER = {"en": 0, "pl": 1, "mul": 2, "de": 3}
FIELD_ORDER = {"label": 0, "official_name": 1, "former_name": 2, "alias": 3}
MIN_LETTERS = 4
SHORT_NAME_LETTERS = 3
LAND_CODE_LETTERS = 3
MAJOR_TIER = 2
TOP_TIER = 1
SPELLING_LANGUAGES = ("de", "en", "pl", "mul")
SPELLING_KINDS = ("town", "region")
POLISH_ALPHABET = frozenset("aąbcćdeęfghijklłmnńoóprsśtuwyzźż")
ENGLISH_ALPHABET = frozenset("abcdefghijklmnopqrstuvwxyz")
TITLE_WORDS = frozenset(
    place_names.fold(word)
    for word in (
        "Stadt", "Stadtkreis", "Hansestadt", "Hanse", "Universitäts", "Landeshauptstadt", "Markt",
        "Gemeinde", "Amt", "Kreisfreie", "Kreisstadt", "Große", "Freistaat", "Freie", "und",
        "Land", "Flecken", "Deutschland", "Germany", "City", "Town", "Municipality", "University",
        "Hanseatic", "Imperial", "Federal", "Free", "Mixed", "State", "and", "of",
    )
)  # fmt: skip
TITLE_ENDINGS = ("stadt", "gemeinde")
STATEMENT_FILE = "statements"
_NOT_A_NAME = re.compile(r"[:\[\]{}]|\)\.")
_WORD = re.compile(r"[^\W_]+\.?")
_NOT_POLISH_PAIR = re.compile(r"([aeiouy])\1|ae|oe|ue")
_TRAILING_PARENS = re.compile(r"\s*(\([^()]*\)|<[^<>]*>)\s*$")
_TRAILING_COMMA = re.compile(r"\s*,[^,]*$")

DROP_RULES = (
    "not_a_name",
    "code",
    "too_short",
    "same_as_german",
    "same_as_label",
    "part_of_german",
    "german_with_title",
    "nickname",
    "station_in_town",
    "alias_of_small_town",
    "not_polish",
    "not_english",
    "not_a_spelling",
)
AMBIGUOUS_RULES = ("names_another_place", "shared")


@dataclass(frozen=True)
class Context:
    """What the rules read besides the pinned answers: the German name search holds for each
    place by its id (``town:<key>``, ``land:<ISO code>``), the word sets of the station names
    inside each town by key, every folded station name, the county keys by the folded name of
    their county cell (without Kreis, Landkreis and a trailing kreis) and the best tier of the
    stations inside each town by key (``station_tier``, 1 national to 4 local)."""

    places: Mapping[str, str] = field(default_factory=dict)
    town_stations: Mapping[str, tuple[frozenset[str], ...]] = field(default_factory=dict)
    station_names: frozenset[str] = frozenset()
    counties: Mapping[str, tuple[str, ...]] = field(default_factory=dict)
    town_tiers: Mapping[str, int] = field(default_factory=dict)

    @property
    def place_names(self) -> frozenset[str]:
        return frozenset(place_names.fold(name) for name in self.places.values())

    def tier(self, target: "Target") -> int | None:
        return self.town_tiers.get(target.target_id) if target.kind == "town" else None

    def major(self, target: "Target") -> bool:
        """A town with a tier 1 or tier 2 station, a Land or a region: a place people look up by
        many names."""
        tier = self.tier(target)
        return target.kind != "town" or (tier is not None and tier <= MAJOR_TIER)


@dataclass(frozen=True, slots=True)
class Target:
    kind: str
    target_id: str
    item: str
    german: str
    reference: str
    source_file: str
    source_sha256: str


@dataclass(frozen=True, slots=True)
class ItemFacts:
    """Nicknames (P1449), short names (P1813) and labels with their language of an item, folded."""

    nicknames: frozenset[str] = frozenset()
    short_names: frozenset[str] = frozenset()
    labels: frozenset[tuple[str, str]] = frozenset()


@dataclass(frozen=True, slots=True)
class AliasRow:
    folded: str
    alias: str
    language: str
    target_kind: str
    target_id: str
    source_item: str
    source_field: str
    source_text: str
    source_file: str
    source_sha256: str
    status: str
    reason: str | None
    rank: int


@dataclass(frozen=True, slots=True)
class Dropped:
    rule: str
    item: str
    language: str
    field: str
    text: str
    german: str


@dataclass(frozen=True, slots=True)
class Region:
    item: str
    german: str
    names: dict[str, str]
    members: tuple[tuple[str, str], ...]
    extent: str


@dataclass
class AliasBuild:
    rows: list[AliasRow] = field(default_factory=list)
    dropped: list[Dropped] = field(default_factory=list)
    targets: list[Target] = field(default_factory=list)
    regions: list[Region] = field(default_factory=list)
    left_out_regions: dict[str, str] = field(default_factory=dict)
    skipped_items: dict[str, str] = field(default_factory=dict)
    not_in_places: list[Target] = field(default_factory=list)
    admitted_short: list[str] = field(default_factory=list)


def _is_latin_letter(char: str) -> bool:
    return not char.isalpha() or unicodedata.name(char, "").startswith("LATIN")


def without_disambiguation(text: str) -> str:
    """The name without one trailing part in parentheses or angle brackets and one trailing part
    after a comma."""
    stripped = _TRAILING_PARENS.sub("", text.strip())
    stripped = _TRAILING_COMMA.sub("", stripped).strip()
    return stripped or text.strip()


def edit_distance(a: str, b: str) -> int:
    """Optimal string alignment distance, as ``editDistance`` of the search (a swap counts one)."""
    rows = [list(range(len(b) + 1))]
    for i in range(1, len(a) + 1):
        row = [i] + [0] * len(b)
        for j in range(1, len(b) + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            row[j] = min(rows[-1][j] + 1, row[j - 1] + 1, rows[-1][j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                row[j] = min(row[j], rows[-2][j - 2] + 1)
        rows.append(row)
    return rows[-1][-1]


def _capitals(text: str) -> bool:
    letters = [char for char in text if char.isalpha()]
    return len(letters) >= 2 and all(char.isupper() for char in letters)


def _land_code(text: str, kind: str) -> bool:
    return kind == "land" and text.isalpha() and len(text) >= LAND_CODE_LETTERS and _capitals(text)


def _balanced(text: str) -> bool:
    depth = 0
    for char in text:
        depth += {"(": 1, ")": -1}.get(char, 0)
        if depth < 0:
            return False
    return depth == 0


def _title_word(word: str) -> bool:
    return word in TITLE_WORDS or word.endswith(TITLE_ENDINGS) or word.isdigit()


def _title_form(text: str, reference: str, extras: Iterable[str]) -> bool:
    """The reference name with title words only, or after other words that begin with a title
    word or end in one (``Stadt Hagen in Westfalen``, ``Universitäts- und Hansestadt
    Greifswald``, ``Friedrich-Ludwig-Weidig-Stadt Butzbach``)."""
    if all(_title_word(word) for word in extras):
        return True
    words = place_names.fold(text).split()
    parts = _reference_parts(reference)
    if not parts or not words:
        return False
    first, abbreviated = parts[0]
    at = next(
        (n for n, word in enumerate(words)
         if word == first or (abbreviated and word.startswith(first))),
        0,
    )  # fmt: skip
    return at > 0 and (_title_word(words[0]) or _title_word(words[at - 1]))


@dataclass(frozen=True, slots=True)
class _Name:
    """One candidate name with what the rules compare it with."""

    name: Name
    text: str
    target: Target
    facts: ItemFacts

    @property
    def folded(self) -> str:
        return place_names.fold(self.text)

    @property
    def compact(self) -> str:
        return self.folded.replace(" ", "")

    @property
    def words(self) -> frozenset[str]:
        return place_names.words_of(self.text)

    @property
    def reference_words(self) -> frozenset[str]:
        return place_names.words_of(self.target.reference)


def _reference_parts(reference: str) -> tuple[tuple[str, bool], ...]:
    """The folded words of a reference name, each with whether it was written with a dot after
    it (``Hann.`` in ``Hann. Münden``)."""
    return tuple(
        (word, token.endswith("."))
        for token in _WORD.findall(reference)
        for word in place_names.fold(token).split()
    )


def holds_reference(words: frozenset[str], reference: str) -> bool:
    """Every word of the reference name is one of the words, a word written with a dot after it
    also any word that begins with it (``Hannoversch Münden`` holds ``Hann. Münden``)."""
    return all(
        word in words or (abbreviated and any(w.startswith(word) for w in words))
        for word, abbreviated in _reference_parts(reference)
    )


def _short_name_admitted(candidate: _Name, context: Context, place_folds: frozenset[str]) -> bool:
    """A short alias of three letters that Wikidata also gives as the item's short name, or
    any of a town with a tier 1 station (``Ffm``), when it names no station and no place."""
    folded = candidate.folded
    tier = context.tier(candidate.target)
    return (
        candidate.name.field == "alias"
        and len(candidate.compact) >= SHORT_NAME_LETTERS
        and (folded in candidate.facts.short_names or (tier is not None and tier <= TOP_TIER))
        and folded not in context.station_names
        and folded not in place_folds
    )


def _not_a_name(text: str) -> bool:
    return (
        bool(_NOT_A_NAME.search(text))
        or not _balanced(text)
        or not all(_is_latin_letter(char) for char in text)
    )


def _in_town_station(candidate: _Name, context: Context) -> bool:
    if (
        candidate.name.field != "alias"
        or candidate.target.kind != "town"
        or holds_reference(candidate.words, candidate.target.reference)
    ):
        return False
    words = candidate.words
    return any(
        words <= station for station in context.town_stations.get(candidate.target.target_id, ())
    )


def _alias_of_small_town(candidate: _Name, context: Context) -> bool:
    return (
        candidate.name.field == "alias"
        and not context.major(candidate.target)
        and candidate.folded not in candidate.facts.short_names
    )


def _letters_in(text: str, alphabet: frozenset[str]) -> bool:
    return all(char in alphabet for char in text.lower() if char.isalpha())


def polish_spelling(text: str) -> bool:
    """Written with the letters of the Polish alphabet only, no vowel doubled and none of ae, oe
    and ue, which Polish does not write: ``Drezdno``, not ``Drážďany``, ``Deefholt``, ``Niboel``."""
    return _letters_in(text, POLISH_ALPHABET) and not _NOT_POLISH_PAIR.search(text.lower())


def _not_polish(candidate: _Name, context: Context) -> bool:
    """A Polish label or official name of a town without a tier 1 or tier 2 station with a letter
    outside the Polish alphabet, or a Polish alias not written in Polish spelling that does not
    hold the reference name's words: a Frisian, Danish, Low German, Sorbian or Czech name."""
    name, text = candidate.name, candidate.text
    if name.language != "pl":
        return False
    if name.field != "alias":
        return not context.major(candidate.target) and not _letters_in(text, POLISH_ALPHABET)
    return not polish_spelling(text) and not holds_reference(
        candidate.words, candidate.target.reference
    )


def _not_english(candidate: _Name) -> bool:
    """An English alias with a letter outside a to z that does not hold the reference name's
    words: English writes a German place by its German name or by an English one."""
    return (
        candidate.name.language == "en"
        and candidate.name.field == "alias"
        and not _letters_in(candidate.text, ENGLISH_ALPHABET)
        and not holds_reference(candidate.words, candidate.target.reference)
    )


def _spelling_exempt(candidate: _Name, context: Context) -> bool:
    """An alias the spelling test does not check: one that holds the reference name's words, one
    that is the item's label in another language, a short one, and of a place people look up by
    many names a Polish one and an English one written as one word (``Drezdno``, ``Ratisbon``)."""
    name = candidate.name
    other_labels = {text for language, text in candidate.facts.labels if language != name.language}
    return (
        holds_reference(candidate.words, candidate.target.reference)
        or candidate.folded in other_labels
        or len(candidate.compact) < MIN_LETTERS
        or (
            context.major(candidate.target)
            and (name.language == "pl" or (name.language == "en" and " " not in candidate.text))
        )
    )


def _not_a_spelling(candidate: _Name, context: Context) -> bool:
    name, target = candidate.name, candidate.target
    if (
        name.field != "alias"
        or name.language not in SPELLING_LANGUAGES
        or target.kind not in SPELLING_KINDS
        or _spelling_exempt(candidate, context)
    ):
        return False
    reference = place_names.fold(target.reference).replace(" ", "")
    return edit_distance(candidate.compact, reference) > len(reference) // 3


def _own_german_name(candidate: _Name) -> bool:
    """The German label or official name: a title form that is the place's own name stays
    (``Lutherstadt Eisleben``, ``Markt Oberstaufen``)."""
    name = candidate.name
    return name.language == "de" and name.field in ("label", "official_name")


def drop_rule(
    candidate: _Name, context: Context, place_folds: frozenset[str] = frozenset()
) -> str | None:
    """The rule that drops a cleaned candidate name, None when it is kept."""
    text, target, name = candidate.text, candidate.target, candidate.name
    land_code = _land_code(text, target.kind)
    folded, words, reference_words = candidate.folded, candidate.words, candidate.reference_words
    is_german_label = name.field == "label" and name.language == "de"
    checks = (
        ("not_a_name", lambda: _not_a_name(text)),
        ("code", lambda: _capitals(text) and not land_code),
        (
            "too_short",
            lambda: (
                len(candidate.compact) < MIN_LETTERS
                and not land_code
                and not _short_name_admitted(candidate, context, place_folds)
            ),
        ),
        (
            "same_as_german",
            lambda: (
                folded == place_names.fold(target.reference)
                and not (target.kind == "region" and is_german_label)
            ),
        ),
        (
            "same_as_label",
            lambda: not is_german_label and folded == place_names.fold(target.german),
        ),
        ("part_of_german", lambda: words < reference_words),
        (
            "german_with_title",
            lambda: (
                not _own_german_name(candidate)
                and words != reference_words
                and holds_reference(words, target.reference)
                and _title_form(text, target.reference, words - reference_words)
            ),
        ),
        ("nickname", lambda: folded in candidate.facts.nicknames),
        ("station_in_town", lambda: _in_town_station(candidate, context)),
        ("alias_of_small_town", lambda: _alias_of_small_town(candidate, context)),
        ("not_polish", lambda: _not_polish(candidate, context)),
        ("not_english", lambda: _not_english(candidate)),
        ("not_a_spelling", lambda: _not_a_spelling(candidate, context)),
    )
    return next((rule for rule, applies in checks if applies()), None)


def _names_by_item(names: Iterable[Name]) -> dict[str, list[Name]]:
    by_item: dict[str, list[Name]] = {}
    for name in names:
        if name.language in ALIAS_LANGUAGES:
            by_item.setdefault(name.item, []).append(name)
    return by_item


def read_statements(bindings: Iterable[dict]) -> tuple[dict[str, list[Name]], dict[str, ItemFacts]]:
    """Official and former names (P1448 without and with an end date) as names of their item, and
    each item's nicknames (P1449) and short names (P1813)."""
    names: dict[str, set[Name]] = {}
    nicknames: dict[str, set[str]] = {}
    short: dict[str, set[str]] = {}
    for binding in bindings:
        item = place_names.item_of(binding)
        kind = place_names.value(binding, "kind")
        text = place_names.value(binding, "name") or ""
        language = place_names.language(binding, "name") or ""
        if kind == "nickname":
            nicknames.setdefault(item, set()).add(place_names.fold(text))
        elif kind == "short_name":
            short.setdefault(item, set()).add(place_names.fold(text))
        elif kind == "official_name" and language in ALIAS_LANGUAGES:
            ended = place_names.value(binding, "end") is not None
            field_name = "former_name" if ended else "official_name"
            names.setdefault(item, set()).add(Name(item, field_name, language, text))
    facts = {
        item: ItemFacts(frozenset(nicknames.get(item, ())), frozenset(short.get(item, ())))
        for item in set(nicknames) | set(short)
    }
    ordered = {
        item: sorted(found, key=lambda n: (n.field, n.language, n.text))
        for item, found in names.items()
    }
    return ordered, facts


def town_targets(
    inputs: PinnedInputs, build: AliasBuild, context: Context
) -> dict[str, list[Name]]:
    keys = place_names.read_keys(inputs.bindings("keys"))
    names: dict[str, list[Name]] = {}
    for land in place_names.LAND_KEYS:
        file = f"names-{land}"
        for item, found in _names_by_item(place_names.read_names(inputs.bindings(file))).items():
            current = keys[item].current if item in keys else ()
            german = place_names.german_name(found)
            if len(current) != 1 or german is None:
                build.skipped_items[item] = (
                    "no German name" if german is None else f"{len(current)} keys in force"
                )
                continue
            if not current[0].startswith(land) or item in names:
                continue
            names[item] = found
            reference = context.places.get(f"town:{current[0]}")
            target = Target(
                "town", current[0], item, german, reference or german, f"{file}.json",
                inputs.sha256(file),
            )  # fmt: skip
            build.targets.append(target)
            if context.places and reference is None:
                build.not_in_places.append(target)
    return names


def land_targets(
    inputs: PinnedInputs, build: AliasBuild, context: Context
) -> dict[str, list[Name]]:
    bindings = inputs.bindings("laender")
    iso = {place_names.item_of(b): place_names.value(b, "iso") or "" for b in bindings}
    names = _names_by_item(place_names.read_names(bindings))
    for item, found in sorted(names.items()):
        german = place_names.german_name(found)
        if german is None or len(iso[item]) != 5:
            build.skipped_items[item] = "Land without German name or ISO code"
            continue
        reference = context.places.get(f"land:{iso[item]}") or german
        build.targets.append(
            Target("land", iso[item], item, german, reference, "laender.json",
                   inputs.sha256("laender"))
        )  # fmt: skip
    return names


def _region_members(bindings: Iterable[dict]) -> dict[str, dict[str, set[tuple[str, str]]]]:
    """Per region item: each member item with its county keys (P440), else its municipality keys
    (a district-free city has both; its county key covers it)."""
    found: dict[str, dict[str, set[tuple[str, str]]]] = {}
    for binding in bindings:
        item = place_names.item_of(binding)
        members = found.setdefault(item, {})
        member = place_names.value(binding, "member")
        if member is None:
            continue
        keys = members.setdefault(place_names.qid_of(member), set())
        if (district := place_names.value(binding, "memberDistrict")) is not None:
            keys.add(("county", district))
        if (ags := place_names.value(binding, "memberAgs")) is not None:
            keys.add(("municipality", ags))
    for members in found.values():
        for keys in members.values():
            counties = {key for key in keys if key[0] == "county"}
            if counties:
                keys.intersection_update(counties)
    return found


def _qid_number(qid: str) -> int:
    return int(qid[1:])


def _region_extent(
    label: str,
    items: list[str],
    members: dict[str, dict[str, set[tuple[str, str]]]],
    context: Context,
) -> tuple[str | None, tuple[tuple[str, str], ...], str]:
    """The item and member units of a region name, and how its extent was found, or the reason it
    is left out. Wikidata's own list of official units (P150) comes first; else a region whose name
    is the name of exactly one county we hold takes that county, named by the item of the smallest
    number among those carrying the name."""
    held = {
        item: units
        for item in items
        if (units := members.get(item)) and all(len(keys) == 1 for keys in units.values())
    }
    if len(held) == 1:
        item, units = next(iter(held.items()))
        return item, tuple(sorted(next(iter(k)) for k in units.values())), "member_units"
    if len(held) > 1:
        return None, (), f"{len(held)} items with this name list official units"
    counties = context.counties.get(place_names.fold(label), ())
    if len(counties) == 1 and items:
        return items[0], (("county", counties[0]),), "county_name"
    if len(counties) > 1:
        return None, (), f"{len(counties)} county cells carry this name"
    return None, (), "no item lists official units and no county cell carries this name"


def region_targets(
    inputs: PinnedInputs, build: AliasBuild, context: Context
) -> dict[str, list[Name]]:
    """A region is kept when its extent is official units we hold (see ``_region_extent``)."""
    item_bindings = inputs.bindings("region-items")
    labels: dict[str, set[str]] = {}
    for binding in item_bindings:
        labels.setdefault(place_names.value(binding, "label") or "", set()).add(
            place_names.item_of(binding)
        )
    members = _region_members(item_bindings)
    names = _names_by_item(place_names.read_names(inputs.bindings("region-names")))
    chosen: dict[str, list[Name]] = {}
    for label in inputs.manifest.get("region_names", place_names.REGION_NAMES):
        items = sorted(labels.get(label, set()), key=_qid_number)
        if not items:
            build.left_out_regions[label] = "no item in Germany has this German name"
            continue
        item, units, extent = _region_extent(label, items, members, context)
        if item is None or item in chosen:
            build.left_out_regions[label] = extent if item is None else "item already a region"
            continue
        found = names.get(item, [])
        german = place_names.german_name(found) or label
        region_names = {
            n.language: n.text for n in found if n.field == "label" and n.language != "mul"
        }
        build.regions.append(Region(item, german, region_names, units, extent))
        build.targets.append(
            Target("region", item, item, german, german, "region-names.json",
                   inputs.sha256("region-names"))
        )  # fmt: skip
        chosen[item] = found
    return chosen


@dataclass(frozen=True, slots=True)
class _Candidate:
    target: Target
    name: Name
    cleaned: str
    folded: str
    source_file: str
    source_sha256: str


def _order(candidate: _Candidate) -> tuple:
    name = candidate.name
    return (
        candidate.target.kind,
        candidate.target.target_id,
        candidate.folded,
        name.language,
        FIELD_ORDER[name.field],
        name.text,
    )


def build_aliases(inputs: PinnedInputs, context: Context | None = None) -> AliasBuild:
    context = context or Context()
    build = AliasBuild()
    statement_names, facts = read_statements(
        inputs.bindings(STATEMENT_FILE) if STATEMENT_FILE in inputs.files else []
    )
    by_item: dict[str, list[Name]] = {}
    towns = town_targets(inputs, build, context)
    for found in (
        towns,
        land_targets(inputs, build, context),
        region_targets(inputs, build, context),
    ):
        for item, item_names in found.items():
            by_item.setdefault(item, item_names)
    own_names: dict[str, set[str]] = {}
    for place_id, german in context.places.items():
        own_names.setdefault(place_names.fold(german), set()).add(place_id)
    for target in build.targets:
        for german in (target.reference, target.german):
            own_names.setdefault(place_names.fold(german), set()).add(_place_key(target))
    place_folds = context.place_names
    candidates: list[_Candidate] = []
    for target in build.targets:
        extra = statement_names.get(target.item, []) if target.kind == "town" else []
        item_names = by_item.get(target.item, [])
        labels = frozenset(
            (n.language, place_names.fold(without_disambiguation(n.text)))
            for n in item_names
            if n.field == "label"
        )
        item_facts = replace(facts.get(target.item, ItemFacts()), labels=labels)
        for name in [*item_names, *extra]:
            cleaned = without_disambiguation(name.text)
            candidate = _Name(name, cleaned, target, item_facts)
            rule = drop_rule(candidate, context, place_folds)
            if rule is not None:
                build.dropped.append(
                    Dropped(
                        rule, target.item, name.language, name.field, name.text, target.reference
                    )
                )
                continue
            if len(candidate.compact) < MIN_LETTERS and target.kind != "land":
                build.admitted_short.append(f"{cleaned} ({target.reference})")
            from_statements = name.field in ("official_name", "former_name")
            file = f"{STATEMENT_FILE}.json" if from_statements else target.source_file
            sha = inputs.sha256(STATEMENT_FILE) if from_statements else target.source_sha256
            candidates.append(_Candidate(target, name, cleaned, candidate.folded, file, sha))
    holders: dict[str, set[str]] = {}
    for candidate in candidates:
        holders.setdefault(candidate.folded, set()).add(candidate.target.item)
    unique: dict[tuple[str, str, str, str], _Candidate] = {}
    for candidate in sorted(candidates, key=_order):
        row_key = (
            candidate.folded,
            candidate.name.language,
            candidate.target.kind,
            candidate.target.target_id,
        )
        unique.setdefault(row_key, candidate)
    build.rows = _ranked(unique.values(), own_names, holders)
    return build


def _place_key(target: Target) -> str:
    return f"{target.kind}:{target.target_id}"


def _status(candidate: _Candidate, own_names: dict[str, set[str]],
            holders: dict[str, set[str]]) -> str | None:  # fmt: skip
    if own_names.get(candidate.folded, set()) - {_place_key(candidate.target)}:
        return "names_another_place"
    if len(holders[candidate.folded]) > 1:
        return "shared"
    return None


def _ranked(
    candidates: Iterable[_Candidate],
    own_names: dict[str, set[str]],
    holders: dict[str, set[str]],
) -> list[AliasRow]:
    by_target: dict[tuple[str, str], list[_Candidate]] = {}
    for candidate in candidates:
        by_target.setdefault((candidate.target.kind, candidate.target.target_id), []).append(
            candidate
        )
    rows: list[AliasRow] = []
    for _target, found in sorted(by_target.items()):
        ordered = sorted(
            found,
            key=lambda c: (
                _status(c, own_names, holders) is not None,
                FIELD_ORDER[c.name.field],
                LANGUAGE_ORDER[c.name.language],
                c.folded,
            ),
        )
        for rank, candidate in enumerate(ordered, start=1):
            reason = _status(candidate, own_names, holders)
            target, name = candidate.target, candidate.name
            rows.append(
                AliasRow(
                    folded=candidate.folded,
                    alias=candidate.cleaned,
                    language=name.language,
                    target_kind=target.kind,
                    target_id=target.target_id,
                    source_item=target.item,
                    source_field=name.field,
                    source_text=name.text,
                    source_file=candidate.source_file,
                    source_sha256=candidate.source_sha256,
                    status="kept" if reason is None else "ambiguous",
                    reason=reason,
                    rank=rank,
                )
            )
    return rows


def summary(build: AliasBuild, examples: int = 10) -> dict:
    """Counts by status, language, field and target kind, the drop rules and examples of each."""
    counts: dict[str, dict[str, int]] = {}
    for row in build.rows:
        key = row.status if row.reason is None else f"{row.status}:{row.reason}"
        bucket = counts.setdefault(key, {})
        parts = (
            f"language:{row.language}", f"target:{row.target_kind}", f"field:{row.source_field}",
            "all",
        )  # fmt: skip
        for part in parts:
            bucket[part] = bucket.get(part, 0) + 1
    dropped: dict[str, int] = {}
    for drop in build.dropped:
        dropped[drop.rule] = dropped.get(drop.rule, 0) + 1
    by_rule: dict[str, list[str]] = {}
    for drop in build.dropped:
        by_rule.setdefault(drop.rule, []).append(
            f"{drop.text} ({drop.language} {drop.field}, {drop.german})"
        )
    ambiguous: dict[str, list[str]] = {}
    for row in build.rows:
        if row.reason is not None:
            ambiguous.setdefault(row.reason, []).append(
                f"{row.alias} ({row.language}) for {row.target_kind} {row.target_id}"
            )
    kept_targets = {row.target_id for row in build.rows if row.status == "kept"}
    return {
        "targets": {
            kind: sum(t.kind == kind for t in build.targets) for kind in ("town", "land", "region")
        },
        "rows": counts,
        "dropped": dropped,
        "drop_examples": {rule: _spread(found, examples) for rule, found in by_rule.items()},
        "ambiguous_examples": {rule: _spread(found, examples) for rule, found in ambiguous.items()},
        "regions": {
            r.item: f"{r.german} ({r.extent}: {len(r.members)} units)" for r in build.regions
        },
        "left_out_regions": build.left_out_regions,
        "skipped_items": len(build.skipped_items),
        "admitted_short_names": build.admitted_short,
        "keys_not_in_places": {
            "count": len(build.not_in_places),
            "with_kept_rows": sum(t.target_id in kept_targets for t in build.not_in_places),
            "examples": _spread(
                [f"{t.target_id} {t.german} ({t.item})" for t in build.not_in_places], examples
            ),
        },
    }


def _spread(found: list[str], count: int) -> list[str]:
    """``count`` entries spread evenly over the sorted list, so examples are not hand picked."""
    ordered = sorted(found)
    if len(ordered) <= count:
        return ordered
    step = len(ordered) / count
    return [ordered[int(n * step)] for n in range(count)]


def required_inputs() -> list[str]:
    return [
        "keys",
        *(f"names-{land}" for land in place_names.LAND_KEYS),
        "laender",
        "region-items",
        "region-names",
        STATEMENT_FILE,
    ]


__all__ = ["AliasBuild", "AliasRow", "Context", "InputError", "build_aliases", "required_inputs"]

"""Names of German towns, Länder and regions in German, English and Polish from Wikidata (CC0).

A small number of pinned SPARQL requests: the municipality keys (P439) of every item, the labels and
aliases of those items one Land at a time, the 16 Länder by ISO code (P300) and a stated list of
regions with the official units Wikidata says they contain (P150). Each answer is saved with its
query, URL, time, size and SHA-256 under ``data/inputs/wikidata/<date>/`` and listed in
``SOURCE.json``; the alias build reads only these files and refuses a file whose SHA-256 differs.
"""

import json
import re
import time
import unicodedata
import urllib.error
import urllib.request
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from gerlines_catalog.cache import FetchError, ResearchCache, sha256_hex
from gerlines_catalog.wikidata import SPARQL_URL, WIKIDATA_LICENCE, qid_of

INPUT_FORMAT = "gerlines-wikidata-place-names"
INPUT_VERSION = 1
LAND_KEYS = tuple(f"{n:02d}" for n in range(1, 17))
NAME_LANGUAGES = ("de", "en", "pl", "mul")
STATE_OF_GERMANY = "Q1221156"
GERMANY = "Q183"
PAUSE_S = 5.0
MAX_RETRY_AFTER_S = 120.0
SPARQL_JSON = "application/sparql-results+json"

REGION_NAMES = (
    "Allgäu",
    "Altmark",
    "Bergisches Land",
    "Bodensee",
    "Breisgau",
    "Eichsfeld",
    "Eifel",
    "Emsland",
    "Erzgebirge",
    "Franken",
    "Harz",
    "Hunsrück",
    "Lausitz",
    "Lüneburger Heide",
    "Mittelfranken",
    "Münsterland",
    "Niederbayern",
    "Niederlausitz",
    "Oberbayern",
    "Oberfranken",
    "Oberlausitz",
    "Oberpfalz",
    "Odenwald",
    "Ostfriesland",
    "Pfalz",
    "Prignitz",
    "Rheingau",
    "Rheinhessen",
    "Rhön",
    "Ruhrgebiet",
    "Sauerland",
    "Schwaben",
    "Schwarzwald",
    "Siegerland",
    "Spreewald",
    "Taunus",
    "Uckermark",
    "Unterfranken",
    "Vogtland",
    "Vorpommern",
    "Wendland",
    "Westerwald",
)


class InputError(ValueError):
    """The pinned input folder is missing a file or a file differs from its recorded SHA-256."""


def _language_filter(variable: str) -> str:
    languages = ", ".join(f'"{language}"' for language in NAME_LANGUAGES)
    return f"FILTER(LANG(?{variable}) IN ({languages}))"


def keys_query() -> str:
    """Every statement of the German municipality key with its rank and validity."""
    return """SELECT ?item ?ags ?rank ?start ?end ?dissolved WHERE {
  ?item p:P439 ?statement .
  ?statement ps:P439 ?ags ; wikibase:rank ?rank .
  OPTIONAL { ?statement pq:P580 ?start }
  OPTIONAL { ?statement pq:P582 ?end }
  OPTIONAL { ?item wdt:P576 ?dissolved }
}"""


def names_query(land: str) -> str:
    """Labels and aliases of the items whose municipality key starts with the Land key."""
    if land not in LAND_KEYS:
        msg = f"not a Land key: {land!r}"
        raise ValueError(msg)
    keyed = f'?item p:P439/ps:P439 ?ags . FILTER(STRSTARTS(?ags, "{land}"))'
    return f"""SELECT ?item ?field ?name WHERE {{
  hint:Query hint:optimizer "None" .
  {{ SELECT DISTINCT ?item WHERE {{ {keyed} }} }}
  {{ ?item rdfs:label ?name . BIND("label" AS ?field) }}
  UNION
  {{ ?item skos:altLabel ?name . BIND("alias" AS ?field) }}
  {_language_filter("name")}
}}"""


def laender_query() -> str:
    """Labels and aliases of the 16 Länder, found by their ISO 3166-2 code."""
    return f"""SELECT ?item ?iso ?field ?name WHERE {{
  ?item wdt:P300 ?iso ; wdt:P31 wd:{STATE_OF_GERMANY} .
  FILTER(STRSTARTS(?iso, "DE-"))
  {{ ?item rdfs:label ?name . BIND("label" AS ?field) }}
  UNION
  {{ ?item skos:altLabel ?name . BIND("alias" AS ?field) }}
  {_language_filter("name")}
}}"""


def _region_values(names: Sequence[str]) -> str:
    literals = [json.dumps(name, ensure_ascii=False) for name in names]
    return " ".join(f"{literal}@de {literal}@mul" for literal in literals)


def region_items_query(names: Sequence[str] = REGION_NAMES) -> str:
    """Items in Germany labelled with a region name, their classes, county key and members."""
    return f"""SELECT ?label ?item ?class ?district ?member ?memberDistrict ?memberAgs WHERE {{
  VALUES ?label {{ {_region_values(names)} }}
  ?item rdfs:label ?label ; wdt:P17 wd:{GERMANY} .
  OPTIONAL {{ ?item wdt:P31 ?class }}
  OPTIONAL {{ ?item wdt:P440 ?district }}
  OPTIONAL {{
    ?item wdt:P150 ?member .
    OPTIONAL {{ ?member wdt:P440 ?memberDistrict }}
    OPTIONAL {{ ?member wdt:P439 ?memberAgs }}
  }}
}}"""


def region_names_query(names: Sequence[str] = REGION_NAMES) -> str:
    """Labels and aliases of the items the region query finds."""
    return f"""SELECT ?item ?field ?name WHERE {{
  VALUES ?label {{ {_region_values(names)} }}
  ?item rdfs:label ?label ; wdt:P17 wd:{GERMANY} .
  {{ ?item rdfs:label ?name . BIND("label" AS ?field) }}
  UNION
  {{ ?item skos:altLabel ?name . BIND("alias" AS ?field) }}
  {_language_filter("name")}
}}"""


NAME_STATEMENTS = {"P1448": "official_name", "P1813": "short_name", "P1449": "nickname"}


def statements_query() -> str:
    """Official names (P1448, with their start and end), short names (P1813) and nicknames (P1449)
    of every item with a municipality key, in the name languages."""
    blocks = "\n  UNION\n".join(
        f'  {{ ?item p:{prop} ?statement . ?statement ps:{prop} ?name . BIND("{kind}" AS ?kind) }}'
        for prop, kind in NAME_STATEMENTS.items()
    )
    return f"""SELECT ?item ?kind ?name ?rank ?start ?end WHERE {{
  hint:Query hint:optimizer "None" .
  {{ SELECT DISTINCT ?item WHERE {{ ?item p:P439 [] }} }}
{blocks}
  ?statement wikibase:rank ?rank .
  OPTIONAL {{ ?statement pq:P580 ?start }}
  OPTIONAL {{ ?statement pq:P582 ?end }}
  {_language_filter("name")}
}}"""


def pinned_queries() -> list[tuple[str, str]]:
    """The requests of one input release, in the order they are sent."""
    return [
        ("keys", keys_query()),
        *((f"names-{land}", names_query(land)) for land in LAND_KEYS),
        ("laender", laender_query()),
        ("region-items", region_items_query()),
        ("region-names", region_names_query()),
        ("statements", statements_query()),
    ]


Sleep = Callable[[float], None]


def polite_transport(
    sleep: Sleep = time.sleep, log: Callable[[str], None] = print
) -> Callable[[urllib.request.Request, float], bytes]:
    """urllib with one wait on HTTP 429 as long as Retry-After asks (at most two minutes)."""

    def send(request: urllib.request.Request, timeout_s: float) -> bytes:
        for attempt in range(2):
            try:
                with urllib.request.urlopen(request, timeout=timeout_s) as response:  # noqa: S310
                    return response.read()
            except urllib.error.HTTPError as error:
                retry_after = error.headers.get("Retry-After") if error.headers else None
                if error.code != 429 or attempt == 1 or retry_after is None:
                    msg = f"{request.full_url} answered HTTP {error.code}"
                    raise FetchError(msg) from error
                wait = min(float(retry_after), MAX_RETRY_AFTER_S)
                log(f"HTTP 429, waiting {wait:.0f} s as Retry-After asks")
                sleep(wait)
        msg = f"{request.full_url} gave no answer"
        raise FetchError(msg)

    return send


@dataclass(frozen=True, slots=True)
class InputFile:
    name: str
    query: str
    bindings: list[dict]
    sha256: str


def fetch(cache: ResearchCache, folder: str, out_dir: Path, log: Callable[[str], None]) -> dict:
    """Send every pinned query once, save its query and answer, and write ``SOURCE.json``."""
    files = []
    for name, query in pinned_queries():
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / f"{name}.rq").write_text(query + "\n", encoding="utf-8")
        cached = cache.post_form(
            folder,
            f"{name}.json",
            SPARQL_URL,
            {"query": query},
            licence=WIKIDATA_LICENCE,
            accept=SPARQL_JSON,
        )
        rows = len(json.loads(cached.body)["results"]["bindings"])
        state = "reused" if cached.reused else "fetched"
        log(f"{state} {name}: {rows} rows, {len(cached.body)} bytes")
        files.append(
            {
                "name": f"{name}.json",
                "query_file": f"{name}.rq",
                "query_sha256": sha256_hex(query.encode()),
                "url": SPARQL_URL,
                "method": "POST",
                "fetched_at": cached.sidecar["fetched_at"],
                "bytes": len(cached.body),
                "sha256": cached.sidecar["sha256"],
                "rows": rows,
            }
        )
    manifest = {
        "format": INPUT_FORMAT,
        "version": INPUT_VERSION,
        "source": "Wikidata",
        "licence": WIKIDATA_LICENCE,
        "endpoint": SPARQL_URL,
        "written_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "region_names": list(REGION_NAMES),
        "files": files,
    }
    (out_dir / "SOURCE.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return manifest


@dataclass(frozen=True, slots=True)
class PinnedInputs:
    folder: Path
    manifest: dict
    files: dict[str, InputFile] = field(default_factory=dict)

    def bindings(self, name: str) -> list[dict]:
        return self.files[name].bindings

    def sha256(self, name: str) -> str:
        return self.files[name].sha256


def read_inputs(folder: Path, names: Iterable[str] | None = None) -> PinnedInputs:
    """The pinned answers of ``folder``, each checked against its SHA-256 in ``SOURCE.json``."""
    manifest_path = folder / "SOURCE.json"
    if not manifest_path.is_file():
        msg = f"{manifest_path} is missing; run gerlines-catalog place-names-fetch first"
        raise InputError(msg)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("format") != INPUT_FORMAT or manifest.get("version") != INPUT_VERSION:
        msg = f"{manifest_path} is not a {INPUT_FORMAT} manifest of version {INPUT_VERSION}"
        raise InputError(msg)
    wanted = None if names is None else set(names)
    files: dict[str, InputFile] = {}
    for entry in manifest["files"]:
        name = entry["name"].removesuffix(".json")
        if wanted is not None and name not in wanted:
            continue
        body = (folder / entry["name"]).read_bytes()
        digest = sha256_hex(body)
        if digest != entry["sha256"]:
            msg = f"{entry['name']} has sha256 {digest}, SOURCE.json records {entry['sha256']}"
            raise InputError(msg)
        query = (folder / entry["query_file"]).read_text(encoding="utf-8").rstrip("\n")
        bindings = json.loads(body)["results"]["bindings"]
        files[name] = InputFile(name, query, bindings, digest)
    missing = (wanted or set()) - set(files)
    if missing:
        msg = f"{folder} lacks {', '.join(sorted(missing))}"
        raise InputError(msg)
    return PinnedInputs(folder, manifest, files)


def value(binding: dict, key: str) -> str | None:
    entry = binding.get(key)
    return entry["value"] if entry else None


def language(binding: dict, key: str) -> str | None:
    entry = binding.get(key)
    return entry.get("xml:lang") if entry else None


def item_of(binding: dict, key: str = "item") -> str:
    raw = value(binding, key)
    if raw is None:
        msg = f"binding without {key}: {binding}"
        raise InputError(msg)
    return qid_of(raw)


_SPECIAL_LETTERS = {"ß": "ss", "ł": "l", "đ": "d", "ø": "o", "æ": "ae", "œ": "oe", "\u0131": "i"}
_DIGRAPHS = re.compile(r"([aou])e")
_NOT_ALPHANUMERIC = re.compile(r"[\W_]+")


def fold(text: str) -> str:
    """The search's ``foldText`` (apps/api/src/search/fold.ts): lower case, no diacritics, the
    German digraphs ae, oe, ue read as the plain vowel, any run of other characters one space."""
    lower = unicodedata.normalize("NFKD", text.lower())
    plain = "".join(char for char in lower if not unicodedata.category(char).startswith("M"))
    mapped = "".join(_SPECIAL_LETTERS.get(char, char) for char in plain)
    return _NOT_ALPHANUMERIC.sub(" ", _DIGRAPHS.sub(r"\1", mapped)).strip()


def words_of(text: str) -> frozenset[str]:
    return frozenset(fold(text).split())


@dataclass(frozen=True, slots=True)
class KeyStatement:
    ags: str
    rank: str
    ended: bool


@dataclass(frozen=True, slots=True)
class ItemKeys:
    item: str
    statements: tuple[KeyStatement, ...]
    dissolved: bool

    @property
    def current(self) -> tuple[str, ...]:
        """The keys in force: not deprecated and without an end date; the preferred ones when
        several remain. Empty for an item with a dissolution date."""
        if self.dissolved:
            return ()
        live = [s for s in self.statements if s.rank != "DeprecatedRank" and not s.ended]
        preferred = [s for s in live if s.rank == "PreferredRank"]
        return tuple(sorted({s.ags for s in (preferred or live)}))


def read_keys(bindings: Iterable[dict]) -> dict[str, ItemKeys]:
    statements: dict[str, set[KeyStatement]] = {}
    dissolved: set[str] = set()
    for binding in bindings:
        item = item_of(binding)
        rank = (value(binding, "rank") or "").rsplit("#", 1)[-1]
        ags = value(binding, "ags") or ""
        statements.setdefault(item, set()).add(
            KeyStatement(ags, rank, value(binding, "end") is not None)
        )
        if value(binding, "dissolved") is not None:
            dissolved.add(item)
    return {
        item: ItemKeys(item, tuple(sorted(found, key=lambda s: (s.ags, s.rank))), item in dissolved)
        for item, found in statements.items()
    }


@dataclass(frozen=True, slots=True)
class Name:
    item: str
    field: str
    language: str
    text: str


def read_names(bindings: Iterable[dict]) -> list[Name]:
    names = {
        Name(item_of(binding), value(binding, "field") or "", language(binding, "name") or "",
             value(binding, "name") or "")
        for binding in bindings
    }  # fmt: skip
    return sorted(names, key=lambda n: (n.item, n.field, n.language, n.text))


def german_name(names: Iterable[Name]) -> str | None:
    """The German label, else the label for many languages (``mul``)."""
    labels = {n.language: n.text for n in names if n.field == "label"}
    return labels.get("de") or labels.get("mul")

import json
from pathlib import Path

import pytest

from gerlines_catalog import alias_sample, place_names
from gerlines_catalog.cache import sha256_hex

ENTITY = "http://www.wikidata.org/entity/"


def key(item: str, ags: str, rank: str = "NormalRank", *, end: bool = False) -> dict:
    binding = {
        "item": {"type": "uri", "value": ENTITY + item},
        "ags": {"type": "literal", "value": ags},
        "rank": {"type": "uri", "value": f"http://wikiba.se/ontology#{rank}"},
    }
    if end:
        binding["end"] = {"type": "literal", "value": "2018-12-31T00:00:00Z"}
    return binding


def name(item: str, field: str, lang: str, text: str) -> place_names.Name:
    return place_names.Name(item, field, lang, text)


@pytest.mark.parametrize(
    ("text", "folded"),
    [
        ("München", "munchen"),
        ("Muenchen", "munchen"),
        ("Frankfurt nad Odrą", "frankfurt nad odra"),
        ("Weißwasser/O.L.", "weisswasser o l"),
        ("Łódź", "lodz"),
        ("Gross_Quenstedt -- x", "gross qunstedt x"),
        ("  Köln (Deutschland) ", "koln deutschland"),
    ],
)
def test_fold_matches_the_search_fold(text: str, folded: str) -> None:
    assert place_names.fold(text) == folded


def test_current_key_drops_ended_deprecated_and_dissolved() -> None:
    keys = place_names.read_keys(
        [
            key("Q1", "16061025", end=True),
            key("Q1", "16061118", "PreferredRank"),
            key("Q2", "01001000"),
            key("Q2", "01001999", "DeprecatedRank"),
            key("Q3", "07000999"),
            key("Q3", "10042999"),
            {**key("Q4", "03154010"), "dissolved": {"type": "literal", "value": "2017"}},
        ]
    )
    assert keys["Q1"].current == ("16061118",)
    assert keys["Q2"].current == ("01001000",)
    assert keys["Q3"].current == ("07000999", "10042999")
    assert keys["Q4"].current == ()


def test_german_name_falls_back_to_the_label_for_many_languages() -> None:
    assert place_names.german_name([name("Q1", "label", "mul", "Görlitz")]) == "Görlitz"
    assert (
        place_names.german_name(
            [name("Q1", "label", "mul", "Goerlitz"), name("Q1", "label", "de", "Görlitz")]
        )
        == "Görlitz"
    )


@pytest.mark.parametrize(
    ("label", "german", "exonym"),
    [
        ("Monachium", "München", True),
        ("Frankfurt nad Menem", "Frankfurt am Main", True),
        ("Naumburg", "Naumburg (Saale)", False),
        ("Acht (gmina)", "Acht", False),
        ("Muenchen", "München", False),
        ("Sankt Ingbert", "St. Ingbert", True),
    ],
)
def test_an_exonym_differs_in_words(label: str, german: str, exonym: bool) -> None:
    assert alias_sample.differs_in_words(label, german) is exonym


def test_population_keeps_towns_with_a_station_and_unique_labels() -> None:
    keys = place_names.read_keys(
        [key("Q1", "05334002"), key("Q2", "09162000"), key("Q3", "01001000"), key("Q4", "01002000")]
    )
    names = [
        name("Q1", "label", "de", "Aachen"),
        name("Q1", "label", "pl", "Akwizgran"),
        name("Q2", "label", "de", "München"),
        name("Q2", "label", "en", "Munich"),
        name("Q2", "alias", "pl", "Monachjum"),
        name("Q3", "label", "de", "Flensburg"),
        name("Q3", "label", "pl", "Same"),
        name("Q4", "label", "de", "Kiel"),
        name("Q4", "label", "pl", "Same"),
    ]
    places = {"05334002": "Aachen", "09162000": "München", "01001000": "Flensburg",
              "01002000": "Kiel"}  # fmt: skip
    found = alias_sample.population(keys, names, places, {"05334002", "01001000", "01002000"})
    assert [(c.language, c.label, c.german) for c in found] == [("pl", "Akwizgran", "Aachen")]


def test_the_draw_is_fixed_by_its_seed() -> None:
    pool = [alias_sample.Candidate(f"{n:08d}", "pl", f"Name{n}", "x") for n in range(80)]
    first = alias_sample.draw(pool)
    assert first == alias_sample.draw(list(pool))
    assert len(first) == alias_sample.SAMPLE_SIZE
    assert first != alias_sample.draw(pool, seed=alias_sample.SEED + 1)


def write_inputs(folder: Path, bodies: dict[str, dict]) -> None:
    files = []
    for stem, body in bodies.items():
        raw = json.dumps(body).encode()
        (folder / f"{stem}.json").write_bytes(raw)
        (folder / f"{stem}.rq").write_text("SELECT 1\n")
        files.append(
            {"name": f"{stem}.json", "query_file": f"{stem}.rq", "sha256": sha256_hex(raw)}
        )
    manifest = {"format": place_names.INPUT_FORMAT, "version": place_names.INPUT_VERSION,
                "files": files}  # fmt: skip
    (folder / "SOURCE.json").write_text(json.dumps(manifest))


def test_read_inputs_refuses_a_changed_file(tmp_path: Path) -> None:
    write_inputs(tmp_path, {"keys": {"results": {"bindings": [key("Q1", "05334002")]}}})
    assert place_names.read_inputs(tmp_path, ["keys"]).bindings("keys")[0]["ags"]["value"]
    (tmp_path / "keys.json").write_text('{"results": {"bindings": []}}')
    with pytest.raises(place_names.InputError, match="sha256"):
        place_names.read_inputs(tmp_path, ["keys"])


def test_read_inputs_names_a_missing_file(tmp_path: Path) -> None:
    write_inputs(tmp_path, {"keys": {"results": {"bindings": []}}})
    with pytest.raises(place_names.InputError, match="laender"):
        place_names.read_inputs(tmp_path, ["keys", "laender"])


def test_pinned_queries_are_one_per_land_and_name_their_languages() -> None:
    queries = dict(place_names.pinned_queries())
    assert [n for n in queries if n.startswith("names-")] == [
        f"names-{land}" for land in place_names.LAND_KEYS
    ]
    assert 'STRSTARTS(?ags, "09")' in queries["names-09"]
    assert '"de", "en", "pl", "mul"' in queries["laender"]
    with pytest.raises(ValueError, match="Land key"):
        place_names.names_query("17")


def test_polite_transport_waits_once_on_429() -> None:
    import email.message  # noqa: PLC0415
    import io  # noqa: PLC0415
    import urllib.error  # noqa: PLC0415
    import urllib.request  # noqa: PLC0415
    from unittest import mock  # noqa: PLC0415

    headers = email.message.Message()
    headers["Retry-After"] = "7"
    busy = urllib.error.HTTPError("https://x", 429, "busy", headers, io.BytesIO())
    answer = mock.MagicMock()
    answer.__enter__.return_value.read.return_value = b"{}"
    waits: list[float] = []
    with mock.patch("urllib.request.urlopen", side_effect=[busy, answer]):
        send = place_names.polite_transport(sleep=waits.append, log=lambda _line: None)
        assert send(urllib.request.Request("https://x"), 1.0) == b"{}"
    assert waits == [7.0]
    with mock.patch("urllib.request.urlopen", side_effect=[busy, busy]):
        send = place_names.polite_transport(sleep=waits.append, log=lambda _line: None)
        with pytest.raises(place_names.FetchError, match="429"):
            send(urllib.request.Request("https://x"), 1.0)

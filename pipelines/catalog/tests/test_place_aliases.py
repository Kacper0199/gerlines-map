from pathlib import Path

import psycopg
import pytest
import yaml

from gerlines_catalog import place_aliases, place_aliases_db, place_names
from gerlines_catalog.place_names import InputFile, Name, PinnedInputs

ENTITY = "http://www.wikidata.org/entity/"
ROOT = Path(__file__).resolve().parents[3]


def uri(item: str) -> dict:
    return {"type": "uri", "value": ENTITY + item}


def literal(text: str, lang: str | None = None) -> dict:
    return {"type": "literal", "value": text, **({"xml:lang": lang} if lang else {})}


def key(item: str, ags: str) -> dict:
    return {
        "item": uri(item),
        "ags": literal(ags),
        "rank": {"type": "uri", "value": "http://wikiba.se/ontology#NormalRank"},
    }


def named(item: str, field: str, lang: str, text: str, **extra: dict) -> dict:
    return {"item": uri(item), "field": literal(field), "name": literal(text, lang), **extra}


def inputs(**files: list[dict]) -> PinnedInputs:
    names = place_aliases.required_inputs()
    found = {
        name: InputFile(name, "SELECT 1", files.get(name.replace("-", "_"), []), f"{n:064x}")
        for n, name in enumerate(names, start=1)
    }
    manifest = {
        "region_names": ["Oberbayern", "Allgäu", "Uckermark", "Harz"],
        "written_at": "2026-11-13T00:00:00Z",
    }
    return PinnedInputs(Path(), manifest, found)


def town(
    target_id: str = "05334002", german: str = "Aachen", reference: str | None = None
) -> place_aliases.Target:
    return place_aliases.Target(
        "town", target_id, "Q1", german, reference or german, "names-05.json", "0" * 64
    )


def land(german: str = "Nordrhein-Westfalen") -> place_aliases.Target:
    return place_aliases.Target("land", "DE-NW", "Q2", german, german, "laender.json", "0" * 64)


TIERS = {
    "05334002": 1, "09562000": 1, "06412000": 1, "14511000": 1, "14612000": 1, "05315000": 1,
    "08212000": 1, "08215111": 2, "09363000": 1, "15002000": 1, "06434001": 2, "02000000": 1,
    "13075039": 2, "06440004": 2, "03251012": 1, "01004000": 1, "05515000": 1, "03159017": 2,
    "09162000": 1, "07111000": 1, "11000000": 1,
}  # fmt: skip
STUTENSEE = place_aliases.Context(
    places={"town:08215111": "Stutensee", "town:06412000": "Frankfurt am Main"},
    town_stations={"08215111": (frozenset({"spock"}), frozenset({"blankenloch", "nord"}))},
    station_names=frozenset({"spock", "blankenloch nord", "fft"}),
    town_tiers=TIERS,
)
FACTS = place_aliases.ItemFacts(
    nicknames=frozenset({"mainhattan"}),
    short_names=frozenset({"ffm", "fft", "f", "mpf"}),
    labels=frozenset({("pl", "monachium"), ("de", "munchen")}),
)


def rule(
    text: str,
    target: place_aliases.Target,
    field: str = "label",
    lang: str = "pl",
    context: place_aliases.Context = STUTENSEE,
) -> str:
    candidate = place_aliases._Name(Name(target.item, field, lang, text), text, target, FACTS)
    return place_aliases.drop_rule(candidate, context, context.place_names) or "kept"


def region(german: str = "Oberfranken", item: str = "Q10554") -> place_aliases.Target:
    return place_aliases.Target("region", item, item, german, german, "region-names.json", "0" * 64)


@pytest.mark.parametrize(
    ("text", "cleaned"),
    [
        ("Bergen, Upper Bavaria", "Bergen"),
        ("Acht (gmina)", "Acht"),
        ("Halle (Saale)", "Halle"),
        ("Frankfurt nad Menem", "Frankfurt nad Menem"),
        ("(Saale)", "(Saale)"),
        ("Breesen, Mecklenburgische Seenplatte (Ort)", "Breesen"),
        ("Brühl <Erftkreis>", "Brühl"),
    ],
)
def test_disambiguation_parts_are_removed(text: str, cleaned: str) -> None:
    assert place_aliases.without_disambiguation(text) == cleaned


@pytest.mark.parametrize(
    ("text", "target", "field", "lang", "expected"),
    [
        ("Akwizgran", town(), "label", "pl", "kept"),
        ("Aix la Chapelle", town(), "alias", "en", "not_a_spelling"),
        ("Aix-la-Chapelle", town(), "alias", "en", "kept"),
        ("Aix-la-Chapelle", town(), "alias", "de", "not_a_spelling"),
        ("Oche", town(), "alias", "de", "not_a_spelling"),
        ("Oche", town(), "alias", "en", "kept"),
        ("Medical Valley", town("09562000", "Erlangen"), "alias", "en", "not_a_spelling"),
        ("Isem", town("07337044", "Insheim"), "alias", "pl", "alias_of_small_town"),
        ("Mpf", town("09278159", "Mallersdorf-Pfaffenberg"), "alias", "de", "kept"),
        ("Hüsem", town("01054056", "Husum"), "alias", "de", "alias_of_small_town"),
        ("Hüsem", town("01054056", "Husum"), "label", "de", "kept"),
        ("Category:Aachen", town(), "alias", "en", "not_a_name"),
        ("Maintal (Stadt). Hauptamt", town("06435014", "Maintal"), "alias", "de", "not_a_name"),
        ("Ахен", town(), "alias", "mul", "not_a_name"),
        ("Aachen (Nordrhein", town(), "alias", "de", "not_a_name"),
        ("AC", town(), "alias", "de", "code"),
        ("DE-NW", land(), "alias", "en", "code"),
        ("NRW", land(), "alias", "mul", "kept"),
        ("NRW", town(german="Nordrhein"), "alias", "mul", "code"),
        ("Ach", town("08317001", "Achern"), "alias", "pl", "too_short"),
        ("Bln", town("11000000", "Berlin"), "alias", "de", "kept"),
        ("Aachen", town(), "label", "en", "same_as_german"),
        ("AACHEN", town(), "alias", "en", "code"),
        ("Bad Homburg", town("06434001", "Bad Homburg vor der Höhe"), "alias", "en",
         "part_of_german"),
        ("Stadt Aachen", town(), "alias", "de", "german_with_title"),
        ("Stadt Aachen", town(), "official_name", "de", "kept"),
        ("Stadt Aachen", town(), "official_name", "en", "german_with_title"),
        ("Town of Aachen", town(), "alias", "en", "german_with_title"),
        ("Stadtkreis Ulm", town("08421000", "Ulm"), "alias", "de", "german_with_title"),
        ("Freie und Hansestadt Hamburg", town("02000000", "Hamburg"), "alias", "de",
         "german_with_title"),
        ("Free and Hanseatic City of Hamburg", town("02000000", "Hamburg"), "alias", "en",
         "german_with_title"),
        ("Universitäts- und Hansestadt Greifswald", town("13075039", "Greifswald"), "alias",
         "de", "german_with_title"),
        ("Friedrich-Ludwig-Weidig-Stadt Butzbach", town("06440004", "Butzbach"), "alias", "de",
         "german_with_title"),
        ("Lutherstadt Eisleben", town("15087130", "Eisleben"), "official_name", "de", "kept"),
        ("Lutherstadt Eisleben", town("15087130", "Eisleben"), "alias", "en",
         "german_with_title"),
        ("Land Berlin", land("Berlin"), "alias", "de", "german_with_title"),
        ("Neustadt bei Coburg", town("09473152", "Neustadt b.Coburg"),
         "alias", "en", "alias_of_small_town"),
        ("91625 Schnelldorf", town("09571193", "Schnelldorf"), "alias", "de", "german_with_title"),
        ("Halle an der Saale", town("15002000", "Halle (Saale)"), "alias", "de", "kept"),
        ("Köln am Rhein", town("05315000", "Köln"), "alias", "de", "kept"),
        ("Weiden in der Oberpfalz", town("09363000", "Weiden in der Oberpfalz",
         "Weiden i.d.OPf."), "label", "de", "kept"),
        ("Weiden in der Oberpfalz", town("09363000", "Weiden in der Oberpfalz",
         "Weiden i.d.OPf."), "label", "en", "same_as_label"),
        ("Weiden", town("09363000", "Weiden in der Oberpfalz", "Weiden i.d.OPf."), "alias",
         "en", "part_of_german"),
        ("Spöck", town("08215111", "Stutensee"), "alias", "en", "station_in_town"),
        ("Blankenloch", town("08215111", "Stutensee"), "alias", "pl", "station_in_town"),
        ("Mainhattan", town("06412000", "Frankfurt am Main"), "alias", "de", "nickname"),
        ("Ffm", town("06412000", "Frankfurt am Main"), "alias", "de", "kept"),
        ("Fft", town("06412000", "Frankfurt am Main"), "alias", "de", "too_short"),
        ("Ffm", town("06412000", "Frankfurt am Main"), "label", "de", "too_short"),
        ("Karl-Marx-Stadt", town("14511000", "Chemnitz"), "former_name", "de", "kept"),
        ("Karl-Marx-Stadt", town("14511000", "Chemnitz"), "alias", "de", "not_a_spelling"),
        ("Mainkreis", region(), "alias", "de", "not_a_spelling"),
        ("Cöln", town("05315000", "Köln"), "alias", "de", "kept"),
        ("Carlsruhe", town("08212000", "Karlsruhe"), "alias", "mul", "kept"),
        ("Kölle", town("05315000", "Köln"), "alias", "de", "not_a_spelling"),
        ("Kölle", town("05315000", "Köln"), "alias", "en", "not_english"),
        ("Neemünster", town("01004000", "Neumünster"), "alias", "en", "not_english"),
        ("Papenkamp", town("01058025", "Brammer"), "alias", "de", "alias_of_small_town"),
        ("Kolonia", town("05315000", "Köln"), "label", "pl", "kept"),
        ("MeckPomm", land("Mecklenburg-Vorpommern"), "alias", "de", "kept"),
        ("Cleves", town("05154036", "Kleve"), "alias", "en", "alias_of_small_town"),
        ("Coblence", town("07111000", "Koblenz"), "alias", "en", "kept"),
        ("Drezdno", town("14612000", "Dresden"), "alias", "pl", "kept"),
        ("Kamienica Saska", town("14511000", "Chemnitz"), "alias", "pl", "kept"),
        ("Drážďany", town("14612000", "Dresden"), "alias", "pl", "not_polish"),
        ("Deefholt", town("03251012", "Diepholz"), "alias", "pl", "not_polish"),
        ("Górny Palatynat", region("Oberpfalz", "Q10555"), "alias", "pl", "kept"),
        ("Schülp bei Rendsburg", town("01058141", "Schülp b.Rendsburg"), "label", "pl",
         "not_polish"),
        ("Münster in Westfalen", town("05515000", "Münster"), "label", "pl", "kept"),
        ("Hannoversch Münden", town("03159017", "Hann. Münden", "Hann.Münden"), "alias", "de",
         "kept"),
        ("Hannoversch Münden", town("03159018", "Hann. Münden", "Hann.Münden"), "alias", "de",
         "alias_of_small_town"),
        ("Monachium", town("09162000", "München"), "alias", "de", "kept"),
        ("Mnichov", town("09162000", "München"), "alias", "de", "not_a_spelling"),
        ("Oberfranken", region(), "label", "de", "kept"),
        ("Oberfranken", region(), "label", "en", "same_as_german"),
    ],
)  # fmt: skip
def test_drop_rules(
    text: str, target: place_aliases.Target, field: str, lang: str, expected: str
) -> None:
    assert rule(text, target, field, lang) == expected


def test_a_dotted_word_of_the_reference_is_held_by_any_word_it_begins() -> None:
    held = place_aliases.holds_reference
    assert held(place_names.words_of("Hannoversch Münden"), "Hann.Münden")
    assert held(place_names.words_of("Bad Homburg vor der Höhe"), "Bad Homburg v.d.Höhe")
    assert not held(place_names.words_of("Hannover Münden"), "Hannoversch Münden")
    assert not held(place_names.words_of("Münden"), "Hann.Münden")


def test_polish_spelling() -> None:
    spelled = place_aliases.polish_spelling
    assert spelled("Drezdno")
    assert spelled("Kamienica Saska")
    assert spelled("Strzałów")
    assert not spelled("Drážďany")
    assert not spelled("Slesvig")
    assert not spelled("Niboel")
    assert not spelled("Deefholt")


def test_three_letters_of_a_town_with_a_tier_1_station_stay_unless_they_name_a_station() -> None:
    frankfurt = town("06412000", "Frankfurt am Main")
    plain = place_aliases.ItemFacts()

    def short(text: str, context: place_aliases.Context) -> str:
        name = place_aliases._Name(Name("Q1794", "alias", "de", text), text, frankfurt, plain)
        return place_aliases.drop_rule(name, context, context.place_names) or "kept"

    top = place_aliases.Context(town_tiers={"06412000": 1})
    assert short("Ffm", top) == "kept"
    assert short("FFM", top) == "code"
    assert short("Ffm", place_aliases.Context(town_tiers={"06412000": 2})) == "too_short"
    named_station = place_aliases.Context(
        town_tiers={"06412000": 1}, station_names=frozenset({"ffm"})
    )
    assert short("Ffm", named_station) == "too_short"


def test_edit_distance_counts_a_swap_once() -> None:
    assert place_aliases.edit_distance("bayren", "bayern") == 1
    assert place_aliases.edit_distance("coln", "koln") == 1
    assert place_aliases.edit_distance("kolle", "koln") == 2
    assert place_aliases.edit_distance("", "abc") == 3


def sample_inputs() -> PinnedInputs:
    return inputs(
        keys=[
            key("Q1017", "05334002"),
            key("Q64", "11000000"),
            key("Q100", "03255020"),
            key("Q101", "15002000"),
            key("Q102", "08111000"),
            key("Q103", "09180117"),
        ],
        names_05=[
            named("Q1017", "label", "de", "Aachen"),
            named("Q1017", "label", "pl", "Akwizgran"),
            named("Q1017", "label", "en", "Aachen"),
            named("Q1017", "alias", "en", "Aix la Chapelle"),
            named("Q1017", "alias", "de", "Stadt Aachen"),
            named("Q1017", "alias", "de", "Aachen an der Wurm"),
        ],
        statements=[
            {
                "item": uri("Q1017"),
                "kind": literal("official_name"),
                "name": literal("Aquis", "de"),
                "end": literal("1800-01-01T00:00:00Z"),
            },
            {
                "item": uri("Q1017"),
                "kind": literal("nickname"),
                "name": literal("Kaiserstadt", "de"),
            },
        ],
        names_11=[
            named("Q64", "label", "de", "Berlin"),
            named("Q64", "alias", "pl", "Berolina"),
        ],
        names_03=[
            named("Q100", "label", "de", "Halle"),
            named("Q100", "label", "pl", "Twinname"),
        ],
        names_15=[
            named("Q101", "label", "de", "Halle (Saale)"),
            named("Q101", "label", "en", "Halle"),
            named("Q101", "label", "pl", "Twinname"),
        ],
        names_08=[
            named("Q102", "label", "de", "Stuttgart"),
            named("Q102", "label", "pl", "Garmisch"),
        ],
        names_09=[named("Q103", "label", "de", "Garmisch")],
        laender=[
            {**named("Q64", "label", "de", "Berlin"), "iso": literal("DE-BE")},
            {**named("Q64", "alias", "pl", "Berolina"), "iso": literal("DE-BE")},
        ],
        region_items=[
            {
                "label": literal("Oberbayern", "de"),
                "item": uri("Q10562"),
                "member": uri("Q1726"),
                "memberDistrict": literal("09162"),
                "memberAgs": literal("09162000"),
            },
            {
                "label": literal("Oberbayern", "de"),
                "item": uri("Q10562"),
                "member": uri("Q10504"),
                "memberDistrict": literal("09173"),
            },
            {"label": literal("Allgäu", "de"), "item": uri("Q169276")},
            {"label": literal("Uckermark", "de"), "item": uri("Q338635")},
            {"label": literal("Harz", "de"), "item": uri("Q4186")},
            {"label": literal("Harz", "de"), "item": uri("Q321389")},
        ],
        region_names=[
            named("Q10562", "label", "de", "Oberbayern"),
            named("Q10562", "label", "en", "Upper Bavaria"),
            named("Q10562", "label", "pl", "Górna Bawaria"),
        ],
    )


CONTEXT = place_aliases.Context(
    places={"town:05334002": "Aachen", "town:15002000": "Halle (Saale)", "land:DE-BE": "Berlin"},
    counties={"uckermark": ("12073",), "harz": ("15085",)},
    town_tiers={"05334002": 1, "11000000": 1, "15002000": 1},
)


def test_build_keeps_cleans_and_marks_ambiguous_rows() -> None:
    build = place_aliases.build_aliases(sample_inputs(), CONTEXT)
    rows = {(r.alias, r.target_kind, r.target_id): r for r in build.rows}
    assert rows[("Akwizgran", "town", "05334002")].status == "kept"
    assert rows[("Akwizgran", "town", "05334002")].rank == 1
    assert rows[("Aquis", "town", "05334002")].source_field == "former_name"
    assert rows[("Aquis", "town", "05334002")].source_file == "statements.json"
    assert rows[("Aachen an der Wurm", "town", "05334002")].status == "kept"
    assert ("Aix la Chapelle", "town", "05334002") not in rows
    assert rows[("Akwizgran", "town", "05334002")].source_item == "Q1017"
    assert rows[("Akwizgran", "town", "05334002")].source_file == "names-05.json"
    assert rows[("Berolina", "town", "11000000")].status == "kept"
    assert rows[("Berolina", "land", "DE-BE")].status == "kept"
    assert rows[("Twinname", "town", "03255020")].reason == "shared"
    assert rows[("Twinname", "town", "15002000")].reason == "shared"
    assert rows[("Garmisch", "town", "08111000")].reason == "names_another_place"
    assert ("Halle", "town", "15002000") not in rows
    assert rows[("Upper Bavaria", "region", "Q10562")].status == "kept"
    assert rows[("Oberbayern", "region", "Q10562")].source_field == "label"
    assert rows[("Oberbayern", "region", "Q10562")].status == "kept"
    dropped = {(d.text, d.rule) for d in build.dropped}
    assert ("Stadt Aachen", "german_with_title") in dropped
    assert ("Aix la Chapelle", "not_a_spelling") in dropped
    assert ("Halle", "part_of_german") in dropped
    regions = {r.german: r for r in build.regions}
    assert regions["Oberbayern"].members == (("county", "09162"), ("county", "09173"))
    assert regions["Oberbayern"].extent == "member_units"
    assert regions["Uckermark"].members == (("county", "12073"),)
    assert regions["Uckermark"].extent == "county_name"
    assert regions["Harz"].item == "Q4186"
    assert build.left_out_regions == {
        "Allgäu": "no item lists official units and no county cell carries this name"
    }


def test_the_german_label_is_a_row_when_search_holds_another_name() -> None:
    weiden = inputs(
        keys=[key("Q14874", "09363000"), key("Q1017", "05334002")],
        names_09=[
            named("Q14874", "label", "de", "Weiden in der Oberpfalz"),
            named("Q14874", "label", "en", "Weiden in der Oberpfalz"),
            named("Q14874", "alias", "en", "Weiden"),
            named("Q14874", "alias", "de", "Weiden i.d.OPf."),
        ],
        names_05=[named("Q1017", "label", "de", "Aachen")],
    )
    context = place_aliases.Context(places={"town:09363000": "Weiden i.d.OPf."})
    build = place_aliases.build_aliases(weiden, context)
    rows = {(r.alias, r.language, r.source_field) for r in build.rows}
    assert rows == {("Weiden in der Oberpfalz", "de", "label")}
    dropped = {(d.text, d.language, d.rule) for d in build.dropped}
    assert ("Weiden in der Oberpfalz", "en", "same_as_label") in dropped
    assert ("Weiden", "en", "part_of_german") in dropped
    assert ("Weiden i.d.OPf.", "de", "same_as_german") in dropped
    assert [t.german for t in build.not_in_places] == ["Aachen"]


def test_a_region_name_that_names_a_place_is_ambiguous() -> None:
    harz_town = place_aliases.Context(
        places={**CONTEXT.places, "town:15085999": "Harz"},
        counties=CONTEXT.counties,
        town_tiers=CONTEXT.town_tiers,
    )
    pinned = sample_inputs()
    pinned.files["region-names"] = InputFile(
        "region-names",
        "SELECT 1",
        [*pinned.bindings("region-names"), named("Q4186", "label", "de", "Harz")],
        pinned.sha256("region-names"),
    )
    rows = {(r.alias, r.target_id): r for r in place_aliases.build_aliases(pinned, harz_town).rows}
    assert rows[("Harz", "Q4186")].status == "ambiguous"
    assert rows[("Harz", "Q4186")].reason == "names_another_place"
    assert rows[("Oberbayern", "Q10562")].status == "kept"


def test_a_nickname_is_dropped() -> None:
    build = place_aliases.build_aliases(
        inputs(
            keys=[key("Q1017", "05334002")],
            names_05=[
                named("Q1017", "label", "de", "Aachen"),
                named("Q1017", "alias", "de", "Kaiserstadt"),
            ],
            statements=[
                {"item": uri("Q1017"), "kind": literal("nickname"),
                 "name": literal("Kaiserstadt", "de")},
            ],
        ),
        CONTEXT,
    )  # fmt: skip
    assert [(d.text, d.rule) for d in build.dropped if d.text == "Kaiserstadt"] == [
        ("Kaiserstadt", "nickname")
    ]


def test_county_name_and_key() -> None:
    assert place_aliases_db.county_name("Vogtlandkreis - Tiefland") == "vogtland"
    assert place_aliases_db.county_name("Kreis Uckermark") == "uckermark"
    assert place_aliases_db.county_name("Landkreis Harz") == "harz"
    assert place_aliases_db.county_name("Erzgebirgskreis") == "erzgebirgs"
    assert place_aliases_db.county_key(914523001) == "14523"


def test_build_is_deterministic() -> None:
    assert place_aliases.build_aliases(sample_inputs(), CONTEXT).rows == (
        place_aliases.build_aliases(sample_inputs(), CONTEXT).rows
    )


def test_summary_spreads_examples_over_the_sorted_list() -> None:
    assert place_aliases._spread([str(n) for n in range(10, 30)], 4) == ["10", "15", "20", "25"]


def test_the_source_row_equals_the_catalogue_seed() -> None:
    seeds = yaml.safe_load((ROOT / "catalog" / "sources.yaml").read_text(encoding="utf-8"))
    seed = next(s for s in seeds if s["source_id"] == "wikidata")
    assert {k: seed[k] for k in place_aliases_db.SOURCE} == place_aliases_db.SOURCE


def test_fold_is_the_folded_column() -> None:
    build = place_aliases.build_aliases(sample_inputs(), CONTEXT)
    assert all(r.folded == place_names.fold(r.alias) for r in build.rows)


def test_read_context_reads_the_places_file_and_an_empty_feed(
    database_url: str, tmp_path: Path
) -> None:
    places = tmp_path / "places.tsv"
    places.write_text("id\tname_de\ntown:05334002\tAachen\n", encoding="utf-8")
    with psycopg.connect(database_url) as conn:
        context = place_aliases_db.read_context(conn, 1, places)
    assert context.places == {"town:05334002": "Aachen"}
    assert context.town_stations == {}
    assert context.counties == {}
    assert context.town_tiers == {}


def test_write_twice_gives_identical_rows_and_reports_towns_without_a_station(
    database_url: str,
) -> None:
    build = place_aliases.build_aliases(sample_inputs(), CONTEXT)
    with psycopg.connect(database_url) as conn:
        first = place_aliases_db.write(conn, build, "2026-11-13", "a" * 64)
        print_one = place_aliases_db.fingerprint(conn)
        place_aliases_db.write(conn, build, "2026-11-13", "a" * 64)
        assert place_aliases_db.fingerprint(conn) == print_one
        assert first == {"place_alias": len(build.rows), "place_region": 3}
        regions = conn.execute(
            "SELECT name_de, land_code, county_ids, municipality_ags, extent FROM place_region"
            " ORDER BY name_de"
        ).fetchall()
        assert regions == [
            ("Harz", "DE-ST", ["15085"], [], "county_name"),
            ("Oberbayern", "DE-BY", ["09162", "09173"], [], "member_units"),
            ("Uckermark", "DE-BB", ["12073"], [], "county_name"),
        ]
        report = place_aliases_db.station_report(conn, 1)
        assert report["towns_with_a_station_in_their_cell"] == 0
        assert report["of_them_without_any_station"] == report["towns_with_kept_aliases"]


def test_a_region_across_two_laender_is_refused(database_url: str) -> None:
    build = place_aliases.build_aliases(sample_inputs())
    build.regions[0] = place_aliases.Region(
        "Q1", "Grenzland", {}, (("county", "09162"), ("county", "08111")), "member_units"
    )
    with (
        psycopg.connect(database_url) as conn,
        pytest.raises(place_aliases_db.RegionLandError, match="Grenzland"),
    ):
        place_aliases_db.write(conn, build, "2026-11-13", "a" * 64)

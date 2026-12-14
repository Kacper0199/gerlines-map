"""Czech and Danish names of Germany, its Länder and its neighbours.

Natural Earth carries neither language. These are the ``name:cs`` and ``name:da`` tags of the
administrative boundary relations (admin level 2 and 4) in the Geofabrik extract
``germany-2026-10-20.osm.pbf``. A Land OpenStreetMap does not name in a language takes the label
of its Wikidata item in that language (read 2026-12-10); a name neither source has is left out,
and the map shows the English name.
"""

from dataclasses import replace

from gerlines_geo_base.readers import Names

OSM_LANGUAGES = ("cs", "da")
OSM_NAMES_SOURCE = (
    "https://download.geofabrik.de/europe/germany.html"
    " (germany-2026-10-20.osm.pbf, name:cs, name:da)"
)
OSM_NAMES_NOTE = (
    "Czech and Danish names © OpenStreetMap contributors, ODbL 1.0"
    " (https://www.openstreetmap.org/copyright)"
)

OSM_NAMES: dict[str, dict[str, str]] = {
    "DE": {"cs": "Německo", "da": "Tyskland"},
    "DE-BB": {"cs": "Braniborsko"},
    "DE-BE": {"cs": "Berlín", "da": "Berlin"},
    "DE-BW": {"cs": "Bádensko-Württembersko"},
    "DE-BY": {"cs": "Bavorsko", "da": "Bayern"},
    "DE-HH": {"da": "Hamborg"},
    "DE-NI": {"cs": "Dolní Sasko"},
    "DE-NW": {"cs": "Severní Porýní-Vestfálsko"},
    "DE-RP": {"cs": "Porýní-Falc"},
    "DE-SH": {"cs": "Šlesvicko-Holštýnsko"},
    "DE-SL": {"cs": "Země Sársko"},
    "DE-SN": {"cs": "Sasko"},
    "DE-ST": {"cs": "Sasko-Anhaltsko"},
    "DE-TH": {"cs": "Durynsko"},
    "AT": {"cs": "Rakousko", "da": "Østrig"},
    "BE": {"cs": "Belgie", "da": "Belgien"},
    "CH": {"cs": "Švýcarsko", "da": "Schweiz"},
    "CZ": {"cs": "Česko", "da": "Tjekkiet"},
    "DK": {"cs": "Dánsko", "da": "Danmark"},
    "FR": {"cs": "Francie", "da": "Frankrig"},
    "LU": {"cs": "Lucembursko", "da": "Luxembourg"},
    "NL": {"cs": "Nizozemsko", "da": "Holland"},
    "PL": {"cs": "Polsko", "da": "Polen"},
}

WIKIDATA_NAMES_SOURCE = (
    "https://www.wikidata.org/w/api.php?action=wbgetentities (labels cs, da of the Länder items;"
    " Bremen from Q24879, the city the Land is named after)"
)
WIKIDATA_NAMES_NOTE = "Czech and Danish names missing in OpenStreetMap from Wikidata, CC0 1.0"

WIKIDATA_NAMES: dict[str, dict[str, str]] = {
    "DE-BB": {"cs": "Braniborsko", "da": "Brandenburg"},
    "DE-BE": {"cs": "Berlín", "da": "Berlin"},
    "DE-BW": {"cs": "Bádensko-Württembersko", "da": "Baden-Württemberg"},
    "DE-BY": {"cs": "Bavorsko", "da": "Bayern"},
    "DE-HB": {"cs": "Brémy", "da": "Bremen"},
    "DE-HE": {"cs": "Hesensko", "da": "Hessen"},
    "DE-HH": {"cs": "Hamburk", "da": "Hamborg"},
    "DE-MV": {"cs": "Meklenbursko-Přední Pomořansko", "da": "Mecklenburg-Vorpommern"},
    "DE-NI": {"cs": "Dolní Sasko", "da": "Niedersachsen"},
    "DE-NW": {"cs": "Severní Porýní-Vestfálsko", "da": "Nordrhein-Westfalen"},
    "DE-RP": {"cs": "Porýní-Falc", "da": "Rheinland-Pfalz"},
    "DE-SH": {"cs": "Šlesvicko-Holštýnsko", "da": "Slesvig-Holsten"},
    "DE-SL": {"cs": "Sársko", "da": "Saarland"},
    "DE-SN": {"cs": "Sasko", "da": "Sachsen"},
    "DE-ST": {"cs": "Sasko-Anhaltsko", "da": "Sachsen-Anhalt"},
    "DE-TH": {"cs": "Durynsko", "da": "Thüringen"},
}


def with_osm_names(names: Names) -> Names:
    tagged = {**WIKIDATA_NAMES.get(names.code, {}), **OSM_NAMES.get(names.code, {})}
    added = tuple((language, tagged[language]) for language in OSM_LANGUAGES if language in tagged)
    return replace(names, more=names.more + added)

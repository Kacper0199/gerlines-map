import random
from dataclasses import replace
from datetime import date

import pytest

from gerlines_static_import.station_tiers import (
    DECIDED_BY_GRID,
    ServedPlace,
    StadaIndex,
    StadaStation,
    apply_grid_guarantee,
    build_stations,
    cluster_places,
    grid_cell,
    name_tokens,
    nearest_tier1_km,
    normal_dhid,
    reference_day,
    rule_tier,
    tier_report,
)


def place(  # noqa: PLR0913
    stop_place_id: str,
    name: str,
    lon: float,
    lat: float,
    *,
    eva: int | None = None,
    land: str | None = "DE-BY",
    trains: int = 50,
    long_distance: int = 0,
    shown: str | None = None,
    dhid: str | None = None,
) -> ServedPlace:
    return ServedPlace(
        stop_place_id=stop_place_id,
        name=name,
        shown_name=shown or name,
        eva=eva,
        dhid=dhid,
        lon=lon,
        lat=lat,
        land_code=land,
        trains=trains,
        long_distance=long_distance,
    )


def names_of(clusters: list[list[ServedPlace]]) -> list[list[str]]:
    return sorted(sorted(p.name for p in members) for members in clusters)


LEIPZIG_MAIN = place(
    "46459fd2", "Leipzig Hbf", 12.38206, 51.34547, eva=8010205, trains=526, long_distance=109
)
LEIPZIG_TUNNEL = place("3e15f4e2", "Leipzig Hbf", 12.38043, 51.34570, eva=8010205, trains=340)
FRANKFURT = place(
    "30a23232", "Frankfurt (Main) Hauptbahnhof", 8.66266, 50.10682, eva=8000105, trains=1181
)
FRANKFURT_TIEF = place(
    "e513d77c", "Frankfurt (Main) Hauptbahnhof tief", 8.66251, 50.10717, eva=8000105, trains=830
)
STUTTGART = place("4e542447", "Hauptbahnhof", 9.18317, 48.78473, eva=8000096, trains=797)
STUTTGART_TIEF = place("ee7f36fb", "Hauptbahnhof (tief)", 9.18023, 48.78339, trains=848)
MUENCHEN = place("3349710b", "München Hbf", 11.55960, 48.14029, eva=8000261, trains=1184)
MUENCHEN_SBAHN = place("42f09a06", "Hauptbahnhof (U, Tram)", 11.56107, 48.14003, trains=1024)
AIRPORT_FERN = place(
    "1327fb01", "Frankfurt (Main) Flughafen Fernbahnhof", 8.57019, 50.05317, eva=8070003
)
AIRPORT_REGIONAL = place(
    "995c5e11", "Frankfurt (Main) Flughafen Regionalbahnhof", 8.57125, 50.05122
)
YORCK = place("336c00e9", "S+U Yorckstr. (Berlin)", 13.37221, 52.49236, eva=8089050)
YORCK_S1 = place("290dcea7", "S+U Yorckstr. (Großgörschenstr.) (Berlin)", 13.36799, 52.49235)
KARLSRUHE = place("07a60f1f", "Karlsruhe Hauptbahnhof", 8.40104, 48.99335, eva=8000191)
KARLSRUHE_FORECOURT = place("f457e4f4", "KA Hauptbahnhof (Vorplatz)", 8.39959, 48.99435)
KARLSRUHE_AUGARTEN = place("45a17f4e", "Karlsruhe Augartenstraße", 8.40361, 48.99879)
KASSEL = place("937fccaf", "Kassel Hauptbahnhof", 9.48950, 51.31826, eva=8000193)
KASSEL_RATHAUS = place("a9958bc3", "Kassel Rathaus", 9.49238, 51.31238)
KASSEL_RATHAUS_LONG = place("73212882", "Kassel Rathaus/Fünffensterstraße", 9.49106, 51.31230)


class TestNameTokens:
    def test_folds_case_umlauts_and_mode_markers(self) -> None:
        assert name_tokens("S+U Yorckstr. (Großgörschenstr.) (Berlin)") == {
            "yorckstr",
            "grossgoerschenstr",
            "berlin",
        }

    def test_main_station_words_become_one_token(self) -> None:
        assert name_tokens("München Hbf") == {"muenchen", "hbf"}
        assert name_tokens("Hauptbahnhof (U, Tram)") == {"hbf", "tram"}
        assert name_tokens("Praha hl.n.") == {"praha", "hbf"}
        assert name_tokens("Praha, hlavni nadrazi") == {"praha", "hbf"}

    def test_drops_station_kind_words(self) -> None:
        assert name_tokens("Frankfurt (Main) Flughafen Fernbahnhof") == name_tokens(
            "Frankfurt (Main) Flughafen Regionalbahnhof"
        )
        assert name_tokens("Essen Dellwig Bf") == {"essen", "dellwig"}


class TestClusters:
    def test_eva_twins_merge(self) -> None:
        assert names_of(cluster_places([LEIPZIG_MAIN, LEIPZIG_TUNNEL])) == [
            ["Leipzig Hbf", "Leipzig Hbf"]
        ]
        assert len(cluster_places([FRANKFURT, FRANKFURT_TIEF])) == 1

    def test_eva_twins_far_apart_stay_apart(self) -> None:
        far = place("x2", "Leipzig Hbf", 12.40, 51.36, eva=8010205)
        assert len(cluster_places([LEIPZIG_MAIN, far])) == 2

    def test_main_station_rows_without_a_shared_eva_merge(self) -> None:
        assert len(cluster_places([STUTTGART, STUTTGART_TIEF])) == 1
        assert len(cluster_places([MUENCHEN, MUENCHEN_SBAHN])) == 1
        assert len(cluster_places([KARLSRUHE, KARLSRUHE_FORECOURT])) == 1

    def test_one_name_inside_the_other_merges(self) -> None:
        assert len(cluster_places([AIRPORT_FERN, AIRPORT_REGIONAL])) == 1
        assert len(cluster_places([YORCK, YORCK_S1])) == 1
        assert len(cluster_places([KASSEL_RATHAUS, KASSEL_RATHAUS_LONG])) == 1

    def test_city_stops_that_share_only_the_town_stay_apart(self) -> None:
        clusters = cluster_places([KARLSRUHE, KARLSRUHE_FORECOURT, KARLSRUHE_AUGARTEN])
        assert names_of(clusters) == [
            ["KA Hauptbahnhof (Vorplatz)", "Karlsruhe Hauptbahnhof"],
            ["Karlsruhe Augartenstraße"],
        ]
        assert len(cluster_places([KASSEL, KASSEL_RATHAUS, KASSEL_RATHAUS_LONG])) == 2

    def test_places_with_their_own_eva_numbers_stay_apart(self) -> None:
        ersingen = place("63785e40", "Ersingen Bahnhof", 8.63856, 48.93066, eva=8001861)
        ersingen_west = place("beb0afbf", "Ersingen West", 8.63378, 48.93146, eva=8079090)
        norddeich = place("49be9648", "Norddeich(Norden)", 7.16082, 53.62158, eva=8004449)
        mole = place("7f75c3e6", "Norddeich(Norden) Mole", 7.15881, 53.62432, eva=8007768)
        assert len(cluster_places([ersingen, ersingen_west])) == 2
        assert len(cluster_places([norddeich, mole])) == 2

    def test_a_position_word_alone_keeps_two_stations_apart(self) -> None:
        dellwig = place("cf7b6263", "Essen Dellwig Bf", 6.92477, 51.48767, eva=8001903)
        dellwig_ost = place("6d5f564e", "Essen Dellwig Ost Bf", 6.92689, 51.48753)
        markkleeberg = place("fa59c8e7", "Markkleeberg", 12.37262, 51.27903, eva=8012308)
        mitte = place("d5fb6776", "Markkleeberg Mitte", 12.36974, 51.28018)
        assert len(cluster_places([dellwig, dellwig_ost])) == 2
        assert len(cluster_places([markkleeberg, mitte])) == 2

    def test_more_than_a_position_word_still_merges(self) -> None:
        a = place("a", "Neustadt Hafen", 10.0, 50.0, eva=8000001)
        b = place("b", "Neustadt Hafen Süd Fähre", 10.0, 50.002)
        assert len(cluster_places([a, b])) == 1

    def test_same_name_beyond_400_m_stays_apart(self) -> None:
        a = place("a", "Neustadt Mitte", 10.0, 50.0)
        b = place("b", "Neustadt Mitte", 10.0, 50.0045)
        assert len(cluster_places([a, b])) == 2

    def test_clusters_do_not_depend_on_input_order(self) -> None:
        places = [
            LEIPZIG_MAIN,
            LEIPZIG_TUNNEL,
            STUTTGART,
            STUTTGART_TIEF,
            KARLSRUHE,
            KARLSRUHE_FORECOURT,
            KARLSRUHE_AUGARTEN,
        ]
        shuffled = places[::-1]
        assert names_of(cluster_places(places)) == names_of(cluster_places(shuffled))


class TestRule:
    @pytest.mark.parametrize(
        ("price_class", "long_distance", "trains", "expected"),
        [
            (1, 0, 10, (1, "stada_price_class")),
            (2, 30, 500, (1, "stada_price_class")),
            (None, 20, 30, (1, "long_distance")),
            (3, 19, 30, (2, "stada_price_class")),
            (4, 0, 5, (2, "stada_price_class")),
            (None, 1, 5, (2, "long_distance")),
            (6, 0, 150, (2, "trains")),
            (5, 0, 10, (3, "stada_price_class")),
            (None, 0, 40, (3, "trains")),
            (7, 0, 39, (4, "served")),
            (None, 0, 1, (4, "served")),
        ],
    )
    def test_rule_a_with_a_stada_row(
        self, price_class: int | None, long_distance: int, trains: int, expected: tuple[int, str]
    ) -> None:
        assert (
            rule_tier(price_class, long_distance, trains, stada_row=True, german=True) == expected
        )

    @pytest.mark.parametrize(
        ("long_distance", "trains", "german", "expected"),
        [
            (0, 811, True, (3, "trains")),
            (0, 150, True, (3, "trains")),
            (1, 150, True, (2, "long_distance")),
            (20, 30, True, (1, "long_distance")),
            (0, 39, True, (4, "served")),
            (0, 150, False, (2, "trains")),
            (0, 149, False, (3, "trains")),
        ],
    )
    def test_without_a_stada_row_trains_lift_only_foreign_stations_to_tier_2(
        self, long_distance: int, trains: int, *, german: bool, expected: tuple[int, str]
    ) -> None:
        assert rule_tier(None, long_distance, trains, stada_row=False, german=german) == expected


def built(places: list[ServedPlace], index: StadaIndex):
    clusters = cluster_places(places)
    counts = [
        (max(p.trains for p in members), max(p.long_distance for p in members))
        for members in clusters
    ]
    return build_stations(clusters, counts, index)


def stations_from(places: list[ServedPlace], stada: dict[int, StadaStation] | None = None):
    return built(places, StadaIndex(by_eva=stada or {}, by_ifopt={}))[0]


class TestStations:
    def test_the_station_takes_a_stable_member_and_the_best_price_class(self) -> None:
        stada = {
            8010205: StadaStation(number=3631, price_class=1, category=1),
        }
        [station] = stations_from([LEIPZIG_TUNNEL, LEIPZIG_MAIN], stada)
        assert station.station_id == LEIPZIG_TUNNEL.stop_place_id
        assert set(station.member_ids) == {"46459fd2", "3e15f4e2"}
        assert station.stada == stada[8010205]
        assert (station.tier, station.rule_tier, station.decided_by) == (1, 1, "stada_price_class")

    @pytest.mark.parametrize("flip", [False, True])
    def test_station_id_holds_when_the_member_counts_flip_between_versions(
        self, *, flip: bool
    ) -> None:
        """Two feed versions: in the second the S-Bahn rows are busier than the main halls."""
        stada = {
            8010205: StadaStation(number=3631, price_class=1, category=1),
            8000261: StadaStation(number=4234, price_class=1, category=1),
        }
        busy, quiet = (100, 2000) if flip else (2000, 100)
        places = [
            replace(LEIPZIG_MAIN, trains=busy, long_distance=busy // 10),
            replace(LEIPZIG_TUNNEL, trains=quiet, long_distance=quiet // 10),
            replace(MUENCHEN, trains=busy, long_distance=busy // 10),
            replace(MUENCHEN_SBAHN, trains=quiet, long_distance=quiet // 10),
        ]
        stations = sorted(stations_from(places, stada), key=lambda s: s.station_id)
        assert [s.station_id for s in stations] == ["3349710b", "3e15f4e2"]
        assert [s.name for s in stations] == ["München Hbf", "Leipzig Hbf"]

    def test_station_prefers_a_stada_row_then_an_eva_number_then_the_lowest_id(self) -> None:
        with_eva = place("b2", "Musterstadt Hbf", 10.0, 50.0, eva=8000002, trains=10)
        with_stada = place("c3", "Musterstadt Hbf", 10.0, 50.001, eva=8000003, trains=5)
        bare_low = place("a1", "Musterstadt Hbf (tief)", 10.001, 50.0, trains=900)
        stada = {8000003: StadaStation(number=3, price_class=3, category=3)}
        [station] = stations_from([with_eva, with_stada, bare_low], stada)
        assert station.station_id == "c3"
        [station] = stations_from([with_eva, bare_low])
        assert station.station_id == "b2"
        other = place("a0", "Musterstadt Hbf", 10.0, 50.0005, trains=1)
        [station] = stations_from([bare_low, other])
        assert station.station_id == "a0"

    def test_counts_come_from_the_given_cluster_counts(self) -> None:
        clusters = cluster_places([STUTTGART, STUTTGART_TIEF])
        stada = {8000096: StadaStation(number=6071, price_class=6, category=6)}
        [station], _ = build_stations(clusters, [(1500, 0)], StadaIndex(stada, {}))
        assert station.trains == 1500
        assert (station.rule_tier, station.decided_by) == (2, "trains")

    def test_a_busy_german_stop_without_a_stada_row_stays_in_tier_3(self) -> None:
        marktplatz = place("m", "Karlsruhe Marktplatz", 8.40, 49.01, eva=8079035, trains=811)
        [station] = stations_from([marktplatz])
        assert (station.rule_tier, station.decided_by, station.stada) == (3, "trains", None)

    def test_a_stada_row_without_a_price_class_still_lets_trains_decide(self) -> None:
        row = place("r", "Neustadt Mitte", 10.0, 50.0, eva=8000001, trains=200)
        stada = {8000001: StadaStation(number=1, price_class=None, category=None)}
        [station] = stations_from([row], stada)
        assert (station.rule_tier, station.decided_by) == (2, "trains")


def random_stations(seed: int):
    rng = random.Random(seed)  # noqa: S311
    lands = ["DE-BY", "DE-BW", "DE-NI", "DE-MV", "foreign", None]
    places = []
    for i in range(rng.randint(1, 160)):
        trains = rng.randint(1, 400)
        places.append(
            place(
                f"p{i:04d}",
                f"Ort{i} Mitte",
                rng.uniform(5.8, 15.1),
                rng.uniform(47.2, 55.1),
                eva=8000000 + i if rng.random() < 0.6 else None,
                land=rng.choice(lands),
                trains=trains,
                long_distance=rng.choice([0, 0, 0, 0, 1, 5, 25]) if trains > 30 else 0,
            )
        )
    stada = {
        8000000 + i: StadaStation(number=i, price_class=rng.randint(1, 7), category=None)
        for i in range(len(places))
        if rng.random() < 0.5
    }
    return stations_from(places, stada)


@pytest.mark.parametrize("seed", range(150))
def test_grid_guarantee_gives_every_german_cell_a_tier1_station(seed: int) -> None:
    stations = random_stations(seed)
    promoted = apply_grid_guarantee(stations)
    assert len(promoted) == len(stations)
    cells: dict[tuple[int, int], list] = {}
    for station in promoted:
        if station.land_code is not None and station.land_code.startswith("DE-"):
            cells.setdefault(grid_cell(station.lon, station.lat), []).append(station)
    for members in cells.values():
        assert any(s.tier == 1 for s in members)
        lifted = [s for s in members if s.decided_by == DECIDED_BY_GRID]
        assert len(lifted) <= 1
        if lifted:
            assert all(s.rule_tier > 1 for s in members)
            busiest = max(members, key=lambda s: (s.long_distance, s.trains))
            assert (lifted[0].long_distance, lifted[0].trains) == (
                busiest.long_distance,
                busiest.trains,
            )
    for before, after in zip(stations, promoted, strict=True):
        assert after.station_id == before.station_id
        assert after.rule_tier == before.rule_tier
        assert after.tier <= before.tier
        if after.decided_by != DECIDED_BY_GRID:
            assert after.tier == before.tier
        else:
            assert after.land_code is not None
            assert after.land_code.startswith("DE-")


def test_grid_guarantee_is_idempotent() -> None:
    once = apply_grid_guarantee(random_stations(7))
    assert apply_grid_guarantee(once) == once


def test_grid_ties_promote_the_smallest_station_id() -> None:
    stations = apply_grid_guarantee(
        stations_from(
            [
                place("b", "Zweiort", 9.1, 50.1, land="DE-HE", trains=60),
                place("a", "Einort", 9.3, 50.3, land="DE-HE", trains=60),
                place("c", "Dreiort", 9.5, 50.2, land="DE-HE", trains=59),
            ]
        )
    )
    assert [(s.station_id, s.tier, s.decided_by) for s in stations] == [
        ("a", 1, "grid"),
        ("b", 3, "trains"),
        ("c", 3, "trains"),
    ]


def test_equal_price_classes_take_the_lower_stada_number() -> None:
    stada = {
        8000001: StadaStation(number=20, price_class=3, category=3),
        8000002: StadaStation(number=10, price_class=3, category=4),
    }
    first = place("a", "Doppelort Hbf", 10.0, 50.0, eva=8000001)
    second = place("b", "Doppelort Hbf", 10.0, 50.001, eva=8000002)
    [station] = stations_from([first, second], stada)
    assert station.stada == stada[8000002]
    assert station.station_id == "a"


def test_foreign_stations_take_the_rule_without_stada() -> None:
    stada = {5400003: StadaStation(number=99, price_class=1, category=1)}
    decin = place("d", "Decin hl.n.", 14.20, 50.77, eva=5400003, land="foreign", trains=146)
    [station] = stations_from([decin], stada)
    assert station.stada is None
    assert (station.rule_tier, station.decided_by) == (3, "trains")


def test_nearest_tier1_distances_and_report() -> None:
    stations = apply_grid_guarantee(
        stations_from(
            [
                place("a", "Alpha Hbf", 10.0, 50.0, land="DE-HE", long_distance=30, trains=300),
                place("b", "Beta", 10.0, 50.3, land="DE-HE", trains=60),
                place("c", "Gamma", 10.0, 50.45, land="DE-HE", trains=10),
                place("d", "Delta", 9.0, 48.0, land="foreign", trains=10),
            ]
        )
    )
    distances = nearest_tier1_km(stations)
    assert distances["b"] == pytest.approx(33.36, abs=0.05)
    assert distances["c"] == pytest.approx(50.04, abs=0.05)
    assert "d" not in distances
    report = tier_report(stations, served_places=4)
    assert report["germany"]["tiers"] == {"1": 1, "2": 0, "3": 1, "4": 1}
    assert report["germany"]["rule_tiers"] == {"1": 1, "2": 0, "3": 1, "4": 1}
    assert report["germany"]["lands_without_tier1"] == []
    assert report["germany"]["nearest_tier1_km"]["max"] == pytest.approx(50.04, abs=0.05)
    assert report["per_land"]["DE-HE"] == {"1": 1, "2": 0, "3": 1, "4": 1, "all": 3}
    assert report["foreign"]["tiers"] == {"1": 0, "2": 0, "3": 0, "4": 1}
    assert report["checks"] == {
        "lands_without_tier1": [],
        "max_nearest_tier1_km": pytest.approx(50.04, abs=0.05),
        "limit_km": 55.0,
        "passed": True,
    }


def test_checks_fail_for_a_land_without_tier1() -> None:
    stations = apply_grid_guarantee(
        stations_from(
            [
                place("n", "Weser Hbf", 8.80, 53.08, land="DE-NI", long_distance=30, trains=300),
                place("b", "Hafenkante", 8.81, 53.09, land="DE-HB", trains=10),
            ]
        )
    )
    checks = tier_report(stations, served_places=2)["checks"]
    assert checks["lands_without_tier1"] == ["DE-HB"]
    assert checks["passed"] is False


def test_checks_fail_beyond_55_km_inside_one_grid_cell() -> None:
    stations = apply_grid_guarantee(
        stations_from(
            [
                place("a", "Erste Hbf", 9.01, 50.01, land="DE-HE", long_distance=30, trains=300),
                place("b", "Zweite", 9.74, 50.49, land="DE-HE", trains=10),
            ]
        )
    )
    checks = tier_report(stations, served_places=2)["checks"]
    assert checks["lands_without_tier1"] == []
    assert checks["max_nearest_tier1_km"] > 55.0
    assert checks["passed"] is False


class TestReferenceDay:
    def test_wednesday_of_the_publication_week(self) -> None:
        assert reference_day(date(2026, 10, 19), date(2026, 10, 3), date(2026, 12, 12)) == date(
            2026, 10, 21
        )

    def test_first_wednesday_on_or_after_publication(self) -> None:
        assert reference_day(date(2026, 10, 22), None, None) == date(2026, 10, 28)

    def test_refuses_a_day_outside_the_validity(self) -> None:
        with pytest.raises(ValueError, match="outside"):
            reference_day(date(2026, 10, 19), date(2026, 10, 3), date(2026, 10, 20))


def stada_index(*rows: tuple[StadaStation, tuple[int, ...]]) -> StadaIndex:
    by_eva = {eva: station for station, evas in rows for eva in evas}
    by_ifopt = {station.ifopt: station for station, _ in rows if station.ifopt}
    return StadaIndex(by_eva=by_eva, by_ifopt=by_ifopt)


MG_ROW = StadaStation(number=4162, price_class=2, category=2, ifopt="de:05116:23007")
WARSCHAUER_ROW = StadaStation(number=6550, price_class=4, category=4, ifopt="de:11000:900120004")
ZWICKAU_ROW = StadaStation(number=7068, price_class=3, category=3, ifopt="de:14524:41032")
NIEBUELL_ROW = StadaStation(number=4472, price_class=3, category=3, ifopt="de:01054:66926")
WESTERLAND_ROW = StadaStation(number=6714, price_class=3, category=3, ifopt="de:01054:98523")
REAL_ROWS = stada_index(
    (MG_ROW, (8000253,)),
    (WARSCHAUER_ROW, (8089045,)),
    (ZWICKAU_ROW, (8010397,)),
    (NIEBUELL_ROW, (8004343, 8074343, 8085311)),
    (WESTERLAND_ROW, (8006369, 8030918)),
)
MG_HBF = place(
    "32535491", "MG Hbf /Europaplatz", 6.44611, 51.19658, land="DE-NW", trains=410,
    dhid="de:05116:23007",
)  # fmt: skip
WARSCHAUER = place(
    "6d5cc090", "S+U Warschauer Str. (Berlin)", 13.44916, 52.50577, land="DE-BE", trains=1201,
    dhid="de:11000:900120004",
)  # fmt: skip
ZWICKAU = place(
    "06c22455", "Zwickau, Hauptbahnhof", 12.47745, 50.71554, land="DE-SN", trains=232,
    dhid="de:14524:41032",
)  # fmt: skip
KA_MARKTPLATZ = place(
    "1bbfcca4", "Karlsruhe Marktplatz", 8.40264, 49.00968, eva=8079035, land="DE-BW", trains=649,
    dhid="de:08212:1003",
)  # fmt: skip
WESTERLAND = place(
    "3d6a73b8", "Westerland(Sylt) ZOB/Bahnhof", 8.31093, 54.90684, eva=8006369, land="DE-SH",
    trains=66, long_distance=6, dhid="de:01054:98523",
)  # fmt: skip
WESTERLAND_CARS = place(
    "336c9c10", "Westerland(Sylt) Autoverladung", 8.31364, 54.90474, eva=8030918, land="DE-SH",
    trains=23, dhid="de:01054:98527",
)  # fmt: skip


class TestStadaJoin:
    @pytest.mark.parametrize(
        ("value", "expected"),
        [
            ("de:05116:23007", "de:05116:23007"),
            ("DE:05116:23007", "de:05116:23007"),
            (" de:05116:23007 ", "de:05116:23007"),
            ("de:05116:23007:1", "de:05116:23007"),
            ("de:05116:23007:1:2", "de:05116:23007"),
            ("de:05116", None),
            ("", None),
            (None, None),
        ],
    )
    def test_dhids_compare_at_the_stop_place_level(
        self, value: str | None, expected: str | None
    ) -> None:
        assert normal_dhid(value) == expected

    @pytest.mark.parametrize(
        ("member", "row", "tier", "decided_by"),
        [
            (MG_HBF, MG_ROW, 1, "stada_price_class"),
            (WARSCHAUER, WARSCHAUER_ROW, 2, "stada_price_class"),
            (ZWICKAU, ZWICKAU_ROW, 2, "stada_price_class"),
        ],
    )
    def test_a_station_without_an_eva_number_joins_its_stada_row_by_ifopt(
        self, member: ServedPlace, row: StadaStation, tier: int, decided_by: str
    ) -> None:
        [station], conflicts = built([member], REAL_ROWS)
        assert (station.stada, station.stada_match) == (row, "ifopt")
        assert (station.rule_tier, station.decided_by) == (tier, decided_by)
        assert conflicts == []

    def test_a_tram_train_street_stop_stays_without_a_row(self) -> None:
        [station], conflicts = built([KA_MARKTPLATZ], REAL_ROWS)
        assert (station.stada, station.stada_match) == (None, None)
        assert (station.rule_tier, station.decided_by) == (3, "trains")
        assert conflicts == []

    def test_eva_wins_when_the_keys_point_at_two_clusters(self) -> None:
        by_eva = place(
            "a5952332", "Niebüll neg", 8.83296, 54.79960, eva=8004343, land="DE-SH", trains=26,
            dhid="de:01054:66969",
        )  # fmt: skip
        by_ifopt = place(
            "174b718c", "Niebüll", 8.83457, 54.78961, land="DE-SH", trains=95,
            long_distance=6, dhid="de:01054:66926",
        )  # fmt: skip
        stations, conflicts = built([by_eva, by_ifopt], REAL_ROWS)
        matched = {s.name: (s.stada, s.stada_match) for s in stations}
        assert matched == {"Niebüll neg": (NIEBUELL_ROW, "eva"), "Niebüll": (None, None)}
        assert conflicts == [
            {
                "kind": "eva_wins",
                "stada_number": 4472,
                "kept_by": "Niebüll neg",
                "kept_with": "eva",
                "refused": "Niebüll",
            }
        ]

    def test_two_clusters_never_share_a_row_by_eva(self) -> None:
        stations, conflicts = built([WESTERLAND, WESTERLAND_CARS], REAL_ROWS)
        matched = {s.name: s.stada_match for s in stations}
        assert matched == {
            "Westerland(Sylt) ZOB/Bahnhof": "eva",
            "Westerland(Sylt) Autoverladung": None,
        }
        assert [(c["kind"], c["stada_number"], c["refused"]) for c in conflicts] == [
            ("eva_shared", 6714, "Westerland(Sylt) Autoverladung")
        ]

    def test_the_busier_cluster_keeps_a_row_two_claim_by_ifopt(self) -> None:
        quay = place("q1", "Gladbach Steig", 6.40, 51.19, land="DE-NW", trains=50,
                     dhid="de:05116:23007:1")  # fmt: skip
        area = place("q2", "Gladbach Bereich", 6.50, 51.20, land="DE-NW", trains=80,
                     dhid="DE:05116:23007:2:1")  # fmt: skip
        stations, conflicts = built([quay, area], REAL_ROWS)
        matched = {s.name: s.stada_match for s in stations}
        assert matched == {"Gladbach Steig": None, "Gladbach Bereich": "ifopt"}
        assert [(c["kind"], c["kept_by"], c["refused"]) for c in conflicts] == [
            ("ifopt_busier", "Gladbach Bereich", "Gladbach Steig")
        ]

    def test_foreign_stations_join_no_row(self) -> None:
        abroad = replace(MG_HBF, land_code="foreign")
        [station], conflicts = built([abroad], REAL_ROWS)
        assert (station.stada, station.stada_match, conflicts) == (None, None, [])

    def test_the_report_counts_the_keys(self) -> None:
        stations, _ = built([MG_HBF, WESTERLAND, KA_MARKTPLATZ], REAL_ROWS)
        report = tier_report(apply_grid_guarantee(stations), served_places=3)
        assert report["germany"]["stada_matches"] == {"eva": 1, "ifopt": 1, "none": 1}

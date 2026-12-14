import os

import pytest

from gerlines_rail_graph.reuse import (
    ROUTER_NOT_REIMPORTED,
    NewPattern,
    OldLink,
    match_patterns,
    restrict,
    reuse_key,
    without_router,
)


def places_of(stops: tuple[str, ...]) -> tuple[str, ...]:
    return tuple(s.split(":")[0] for s in stops)


def new(  # noqa: PLR0913
    pid: str,
    category: str = "reg",
    stops: tuple[str, ...] = ("a", "b", "c"),
    *,
    route: str | None = None,
    shape_key: str | None = None,
    line: str | None = None,
) -> NewPattern:
    return NewPattern(pid, category, stops, places_of(stops), route, shape_key, line)


def old(  # noqa: PLR0913
    pid: str,
    shape: str,
    *,
    version: int = 1,
    category: str = "reg",
    stops: tuple[str, ...] = ("a", "b", "c"),
    qa: str = "pass",
    method: str = "pfaedle",
    route: str | None = None,
    shape_key: str | None = None,
    line: str | None = None,
) -> OldLink:
    return OldLink(
        version, pid, category, stops, places_of(stops), shape, qa, method, route, shape_key, line
    )


def test_key_depends_on_category_and_stop_order():
    assert reuse_key("reg", ("a", "b")) == reuse_key("reg", ("a", "b"))
    assert reuse_key("reg", ("a", "b")) != reuse_key("reg", ("b", "a"))
    assert reuse_key("reg", ("a", "b")) != reuse_key("sbahn", ("a", "b"))
    assert reuse_key("reg", ("a", "bc")) != reuse_key("reg", ("ab", "c"))


def test_the_same_pattern_id_wins_over_a_pattern_with_the_same_stops():
    matches, unmatched = match_patterns([new("p1")], [old("q9", "s-other"), old("p1", "s-same")])
    assert unmatched == []
    assert [(m.pattern_id, m.link.shape_hash, m.how) for m in matches] == [
        ("p1", "s-same", "same_pattern")
    ]


def test_same_stops_and_category_reuse_another_patterns_shape():
    matches, unmatched = match_patterns(
        [new("p2"), new("p3", stops=("a", "c")), new("p4", category="sbahn")],
        [old("q1", "s1")],
    )
    assert [(m.pattern_id, m.link.shape_hash, m.how) for m in matches] == [
        ("p2", "s1", "same_stops")
    ]
    assert unmatched == ["p3", "p4"]


def test_same_stop_places_on_other_platforms_come_last():
    links = [old("q1", "s-places", stops=("a:1", "b:2", "c:1"))]
    matches, unmatched = match_patterns(
        [new("p1", stops=("a:2", "b:2", "c:1")), new("p2", stops=("a:2", "c:1"))], links
    )
    assert [(m.pattern_id, m.link.shape_hash, m.how) for m in matches] == [
        ("p1", "s-places", "same_places")
    ]
    assert unmatched == ["p2"]
    stops_first, _ = match_patterns(
        [new("p1", stops=("a:2", "b:2", "c:1"))],
        [*links, old("q2", "s-stops", stops=("a:2", "b:2", "c:1"))],
    )
    assert stops_first[0].how == "same_stops"


def test_a_passing_shape_is_preferred_then_the_newest_version():
    links = [
        old("q1", "s-fail", version=3, qa="low_quality"),
        old("q2", "s-old", version=1),
        old("q3", "s-new", version=2),
    ]
    matches, _ = match_patterns([new("p1")], links)
    assert matches[0].link.shape_hash == "s-new"


def test_straight_and_low_quality_shapes_are_built_again_not_reused():
    links = [
        old("q1", "s-low", qa="low_quality", method="straight"),
        old("q2", "s-unmeasured", stops=("a", "b", "d"), qa="unmeasured", method="straight"),
        old("q3", "s-straight-pass", stops=("a", "e"), method="straight"),
        old("p4", "s-fail", stops=("x", "y"), qa="fail"),
    ]
    counts: dict = {}
    matches, unmatched = match_patterns(
        [
            new("p1"),
            new("p2", stops=("a", "b", "d")),
            new("p3", stops=("a", "e")),
            new("p4", stops=("x", "y")),
            new("p5", stops=("z", "y")),
        ],
        links,
        counts=counts,
    )
    assert matches == []
    assert unmatched == ["p1", "p2", "p3", "p4", "p5"]
    assert counts["not_reused_quality"] == 4


def test_a_stop_key_collision_prefers_the_same_shape_key_then_route_then_line():
    links = [
        old("q1", "s-rank", version=2),
        old("q2", "s-line", line="RE 7"),
        old("q3", "s-route", route="r-9", line="RE 7"),
        old("q4", "s-shape", shape_key="sh-1"),
    ]
    p = new("p1", route="r-9", shape_key="sh-1", line="RE 7")
    counts: dict = {}
    matches, _ = match_patterns([p], links, counts=counts)
    assert matches[0].link.shape_hash == "s-shape"
    assert counts["collisions"] == {"same_stops": 1, "same_places": 0}
    assert counts["decided_by"] == {"shape_key": 1, "route_key": 0, "line": 0, "rank": 0}
    by_route, _ = match_patterns([new("p1", route="r-9", line="RE 7")], links)
    assert by_route[0].link.shape_hash == "s-route"
    by_line, _ = match_patterns([new("p1", line="RE 7")], links)
    assert by_line[0].link.shape_hash == "s-line"
    by_rank, _ = match_patterns([new("p1", line="RE 1")], links)
    assert by_rank[0].link.shape_hash == "s-rank"


def test_decided_by_names_the_key_that_separates_the_winner_not_one_every_candidate_shares():
    links = [
        old("q1", "s-other-line", shape_key="sh-1", route="r-9", line="RE 1"),
        old("q2", "s-line", version=0, shape_key="sh-1", route="r-9", line="RE 7"),
        old("q3", "s-line", shape_key="sh-2", route="r-1", line="RE 7"),
    ]
    p = new("p1", route="r-9", shape_key="sh-1", line="RE 7")
    counts: dict = {}
    matches, _ = match_patterns([p], links, counts=counts)
    assert matches[0].link.trip_pattern_id == "q2"
    assert counts["decided_by"] == {"shape_key": 0, "route_key": 0, "line": 1, "rank": 0}
    shared = [old("q1", "s-old", shape_key="sh-1"), old("q2", "s-new", version=2, shape_key="sh-1")]
    counts = {}
    matches, _ = match_patterns([new("p1", shape_key="sh-1")], shared, counts=counts)
    assert matches[0].link.shape_hash == "s-new"
    assert counts["decided_by"] == {"shape_key": 0, "route_key": 0, "line": 0, "rank": 1}


def test_missing_keys_never_count_as_equal():
    links = [old("q1", "s-none"), old("q2", "s-new", version=2, route="r-2")]
    counts: dict = {}
    matches, _ = match_patterns([new("p1")], links, counts=counts)
    assert matches[0].link.shape_hash == "s-new"
    assert counts["decided_by"]["rank"] == 1


def test_one_shape_under_several_old_patterns_is_no_collision():
    counts: dict = {}
    match_patterns([new("p1")], [old("q1", "s1"), old("q2", "s1", route="r")], counts=counts)
    assert counts["collisions"] == {"same_stops": 0, "same_places": 0}


def test_choice_does_not_depend_on_input_order():
    links = [old("q2", "s2"), old("q1", "s1")]
    first, _ = match_patterns([new("p1")], links)
    second, _ = match_patterns([new("p1")], list(reversed(links)))
    assert first[0].link == second[0].link
    assert first[0].link.trip_pattern_id == "q1"


class P:
    def __init__(self, pattern_id: str, rep_trip: str) -> None:
        self.pattern_id = pattern_id
        self.rep_trip = rep_trip


def test_other_shapes_of_the_same_stops_then_places_wait_behind_the_choice():
    links = [
        old("q1", "s-route", route="r-1"),
        old("q2", "s-other", route="r-1"),
        old("q3", "s-route", version=2, route="r-1"),
        old("q4", "s-places", stops=("a:9", "b", "c"), route="r-1"),
    ]
    matches, _ = match_patterns([new("p1", route="r-1")], links)
    assert matches[0].link.shape_hash == "s-route"
    assert [(link.shape_hash, how) for link, how in matches[0].alternates] == [
        ("s-other", "same_stops"),
        ("s-places", "same_places"),
    ]


def test_a_diversion_of_another_delfi_shape_is_never_an_alternate():
    links = [
        old("q1", "s-main", shape_key="sh-main", route="r-1"),
        old("q2", "s-diversion", shape_key="sh-diversion", route="r-1"),
        old("q3", "s-places-diversion", stops=("a:9", "b", "c"), shape_key="sh-diversion"),
    ]
    matches, _ = match_patterns([new("p1", shape_key="sh-main", route="r-1")], links)
    assert matches[0].link.shape_hash == "s-main"
    assert matches[0].alternates == ()


def test_an_alternate_shares_every_key_the_choice_shares_with_the_pattern():
    links = [
        old("q1", "s-1", route="r-1", line="RE 7"),
        old("q2", "s-other-line", route="r-1", line="RE 8"),
        old("q3", "s-2", version=2, route="r-1", line="RE 7"),
    ]
    matches, _ = match_patterns([new("p1", route="r-1", line="RE 7")], links)
    assert [link.shape_hash for link, _ in matches[0].alternates] == ["s-1"]
    assert matches[0].link.shape_hash == "s-2"


def test_a_same_pattern_match_keeps_the_stop_keys_shapes_as_alternates():
    matches, _ = match_patterns([new("p1")], [old("p1", "s-same"), old("q9", "s-stops")])
    assert matches[0].how == "same_pattern"
    assert [(link.shape_hash, how) for link, how in matches[0].alternates] == [
        ("s-stops", "same_stops")
    ]


def test_alternates_never_hold_a_shape_that_is_not_reusable():
    links = [old("q1", "s1"), old("q2", "s-low", qa="low_quality")]
    matches, _ = match_patterns([new("p1")], links)
    assert matches[0].alternates == ()


def test_restrict_keeps_listed_patterns_and_refuses_unknown_ids():
    patterns = [P("p1", "t1"), P("p2", "t2"), P("p3", "t3")]
    assert [p.pattern_id for p in restrict(patterns, ["p3", "p1"])] == ["p1", "p3"]
    with pytest.raises(SystemExit, match="p9"):
        restrict(patterns, ["p1", "p9"])


def test_without_router_gives_every_pattern_no_motis_shape():
    shapes, how, summary = without_router([P("p1", "t1"), P("p2", "t2")])
    assert shapes == {"p1": None, "p2": None}
    assert set(how.values()) == {ROUTER_NOT_REIMPORTED}
    assert summary == {"patterns": 2, "with_shape": 0, "reasons": {ROUTER_NOT_REIMPORTED: 2}}


class _Connection:
    read_only = False

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


@pytest.mark.parametrize(
    ("outcome", "code"),
    [({"unlinked": 0}, None), ({"unlinked": 3}, "3 patterns"), ("unknown", 2)],
)
def test_unlinked_exits_0_when_every_pattern_is_linked_1_with_gaps_and_2_for_no_version(
    monkeypatch, outcome, code
):
    import argparse  # noqa: PLC0415

    import psycopg  # noqa: PLC0415

    from gerlines_rail_graph import pipeline, reuse  # noqa: PLC0415

    connection = _Connection()

    def report(conn, version):
        assert conn.read_only
        if outcome == "unknown":
            raise reuse.UnknownVersionError(version)
        return {"feed_version": version, "patterns": 5, "skipped": 0, **outcome}

    monkeypatch.setenv("DATABASE_URL", "postgres://test/none")
    monkeypatch.setattr(psycopg, "connect", lambda url: connection)
    monkeypatch.setattr(reuse, "unlinked_patterns", report)
    args = argparse.Namespace(feed_version=53)
    if code is None:
        pipeline.cmd_unlinked(args)
        return
    with pytest.raises(SystemExit) as stopped:
        pipeline.cmd_unlinked(args)
    if isinstance(code, int):
        assert stopped.value.code == code
    else:
        assert code in str(stopped.value.code)


DB_URL = os.environ.get("GERLINES_RAIL_GRAPH_TEST_DATABASE_URL")


def copy_version(cur, source: int, patterns: list[str], fill: str = "e") -> int:
    """A new loaded version holding copies of ``patterns`` of ``source`` (routes and stops)."""
    cur.execute(
        "INSERT INTO feed_version (source_id, raw_object_id, published_on, sha256,"
        " category_codes, status, ingest_run_id, loaded_at)"
        " SELECT source_id, raw_object_id, published_on + 7, repeat(%s, 64),"
        " category_codes, 'loaded', ingest_run_id, now() FROM feed_version"
        " WHERE feed_version_id = %s RETURNING feed_version_id",
        (fill, source),
    )
    target = cur.fetchone()[0]
    route_columns = (
        "route_key, agency_key, operator_id, short_name, long_name,"
        " gtfs_route_type, category_code, category_rule, is_foreign"
    )
    cur.execute(
        f"INSERT INTO route (feed_version_id, {route_columns})"  # noqa: S608
        f" SELECT %s, {route_columns} FROM route WHERE feed_version_id = %s AND route_key IN"
        " (SELECT route_key FROM trip_pattern WHERE feed_version_id = %s"
        "  AND trip_pattern_id = ANY(%s::uuid[]))",
        (target, source, source, patterns),
    )
    for table, columns in (
        ("trip_pattern", "trip_pattern_id, route_key, shape_key, stop_count"),
        ("trip_pattern_stop", "trip_pattern_id, stop_index, stop_point_id"),
    ):
        cur.execute(
            f"INSERT INTO {table} (feed_version_id, {columns})"  # noqa: S608
            f" SELECT %s, {columns} FROM {table}"
            " WHERE feed_version_id = %s AND trip_pattern_id = ANY(%s::uuid[])",
            (target, source, patterns),
        )
    return target


def copy_trips(cur, source: int, target: int, patterns: list[str]) -> None:
    cur.execute(
        "INSERT INTO service_calendar"
        " (feed_version_id, service_key, weekdays, start_date, end_date)"
        " SELECT DISTINCT %s, c.service_key, c.weekdays, c.start_date, c.end_date"
        " FROM service_calendar c JOIN trip t ON t.feed_version_id = c.feed_version_id"
        " AND t.service_key = c.service_key"
        " WHERE c.feed_version_id = %s AND t.trip_pattern_id = ANY(%s::uuid[])",
        (target, source, patterns),
    )
    cur.execute(
        "INSERT INTO trip (feed_version_id, trip_key, route_key, service_key, trip_pattern_id,"
        " category_code, is_foreign, first_departure_s, last_arrival_s)"
        " SELECT %s, trip_key, route_key, service_key, trip_pattern_id, category_code,"
        " is_foreign, first_departure_s, last_arrival_s FROM trip"
        " WHERE feed_version_id = %s AND trip_pattern_id = ANY(%s::uuid[])",
        (target, source, patterns),
    )


def shape_of(cur, version: int, pattern: str) -> str:
    cur.execute(
        "SELECT shape_hash FROM trip_pattern_shape"
        " WHERE feed_version_id = %s AND trip_pattern_id = %s",
        (version, pattern),
    )
    return cur.fetchone()[0]


def link_copy(cur, source: int, version: int, pattern: str, shape_hash: str) -> None:
    cur.execute(
        "INSERT INTO trip_pattern_shape (feed_version_id, trip_pattern_id, shape_hash,"
        " group_method, candidate_verdicts, metrics, review_flags)"
        " SELECT %s, trip_pattern_id, %s, group_method, candidate_verdicts, metrics,"
        " review_flags FROM trip_pattern_shape"
        " WHERE feed_version_id = %s AND trip_pattern_id = %s",
        (version, shape_hash, source, pattern),
    )


TWIN_PLATFORM_SQL = """
SELECT ps.trip_pattern_id::text, ps.stop_index, other.stop_point_id
  FROM trip_pattern_stop ps
  JOIN stop_point sp ON sp.stop_point_id = ps.stop_point_id
  JOIN stop_point other
    ON other.stop_place_id = sp.stop_place_id AND other.stop_point_id <> sp.stop_point_id
       AND ST_DWithin(other.geom::geography, sp.geom::geography, 30)
 WHERE ps.feed_version_id = %s AND ps.trip_pattern_id = ANY(%s::uuid[])
 ORDER BY 1, 2, 3
 LIMIT 1
"""


@pytest.fixture
def linked():
    """A rolled-back connection, the first linked version and 200 of its passing patterns, each
    gated with every stop within 30 m."""
    if not DB_URL:
        pytest.skip("GERLINES_RAIL_GRAPH_TEST_DATABASE_URL not set (a migrated database)")
    import psycopg  # noqa: PLC0415

    with psycopg.connect(DB_URL) as conn, conn.transaction(force_rollback=True):
        with conn.cursor() as cur:
            cur.execute(
                "SELECT l.feed_version_id, l.trip_pattern_id::text FROM trip_pattern_shape l"
                " JOIN shape_pattern s USING (shape_hash)"
                " WHERE s.qa_status = 'pass' AND (l.metrics->>'max_stop_m')::float < 30"
                " AND l.feed_version_id = (SELECT min(feed_version_id) FROM trip_pattern_shape)"
                " ORDER BY l.trip_pattern_id LIMIT 200"
            )
            rows = cur.fetchall()
        if len(rows) < 2:
            pytest.skip("the database holds too few linked patterns")
        yield conn, rows[0][0], [pid for _, pid in rows]


@pytest.mark.db
def test_reuse_links_patterns_of_a_new_version_in_the_database(linked):
    from gerlines_rail_graph.reuse import reuse_shapes  # noqa: PLC0415

    conn, source, patterns = linked
    with conn.cursor() as cur:
        target = copy_version(cur, source, patterns)
    report = reuse_shapes(conn, target, [source], max_stop_m=80.0)
    with conn.cursor() as cur:
        cur.execute(
            "SELECT count(*), count(*) FILTER (WHERE metrics ? 'reused_from')"
            " FROM trip_pattern_shape WHERE feed_version_id = %s",
            (target,),
        )
        links, reused = cur.fetchone()
    assert report["patterns"] == len(patterns)
    assert report["reused"]["same_pattern"] == links == reused == len(patterns)
    assert report["new_patterns"] == 0


@pytest.mark.db
def test_reuse_refuses_a_shape_whose_stop_moved_150_m(linked):
    from gerlines_rail_graph.reuse import reuse_shapes  # noqa: PLC0415

    conn, source, patterns = linked
    moved = patterns[0]
    with conn.cursor() as cur:
        target = copy_version(cur, source, patterns)
        cur.execute(
            "UPDATE stop_point SET geom = ST_Project(geom::geography, 150, radians(90))::geometry"
            " WHERE stop_point_id = (SELECT stop_point_id FROM trip_pattern_stop"
            " WHERE feed_version_id = %s AND trip_pattern_id = %s AND stop_index = 1)",
            (target, moved),
        )
    report = reuse_shapes(conn, target, [source], max_stop_m=80.0)
    assert moved in report["new_pattern_ids"]
    assert report["stop_moved"] >= 1
    assert report["inserted"] == len(patterns) - report["new_patterns"]


GATED_FAR_SQL = {
    True: "UPDATE trip_pattern_shape SET metrics = jsonb_set(metrics, '{max_stop_m}', '200')"
    " WHERE feed_version_id = %s AND trip_pattern_id = %s",
    False: "UPDATE trip_pattern_shape"
    " SET metrics = jsonb_set(metrics - 'stop_m', '{max_stop_m}', '200')"
    " WHERE feed_version_id = %s AND trip_pattern_id = %s",
}


def _gate_one_stop_far_and_move_another(cur, source, target, pattern, *, per_stop):
    """The old link says one stop was gated at 200 m; stop 1 of the new pattern moves 120 m."""
    cur.execute(GATED_FAR_SQL[per_stop], (source, pattern))
    cur.execute(
        "UPDATE stop_point SET geom = ST_Project(geom::geography, 120, radians(90))::geometry"
        " WHERE stop_point_id = (SELECT stop_point_id FROM trip_pattern_stop"
        " WHERE feed_version_id = %s AND trip_pattern_id = %s AND stop_index = 1)",
        (target, pattern),
    )


@pytest.mark.db
def test_reuse_compares_each_stop_with_its_own_gated_distance(linked):
    from gerlines_rail_graph.reuse import reuse_shapes  # noqa: PLC0415

    conn, source, patterns = linked
    moved = patterns[0]
    with conn.cursor() as cur:
        target = copy_version(cur, source, patterns)
        _gate_one_stop_far_and_move_another(cur, source, target, moved, per_stop=True)
    report = reuse_shapes(conn, target, [source], max_stop_m=80.0)
    assert moved in report["new_pattern_ids"]


@pytest.mark.db
def test_reuse_falls_back_to_the_worst_gated_stop_without_a_distance_per_stop(linked):
    from gerlines_rail_graph.reuse import reuse_shapes  # noqa: PLC0415

    conn, source, patterns = linked
    moved = patterns[0]
    with conn.cursor() as cur:
        target = copy_version(cur, source, patterns)
        _gate_one_stop_far_and_move_another(cur, source, target, moved, per_stop=False)
    report = reuse_shapes(conn, target, [source], max_stop_m=80.0)
    assert moved not in report["new_pattern_ids"]


@pytest.mark.db
def test_reused_links_record_todays_worst_stop_distance(linked):
    from gerlines_rail_graph.reuse import reuse_shapes  # noqa: PLC0415

    conn, source, patterns = linked
    moved = patterns[0]
    with conn.cursor() as cur:
        target = copy_version(cur, source, patterns)
        cur.execute(
            "UPDATE stop_point SET geom = ST_Project(geom::geography, 50, radians(90))::geometry"
            " WHERE stop_point_id = (SELECT stop_point_id FROM trip_pattern_stop"
            " WHERE feed_version_id = %s AND trip_pattern_id = %s AND stop_index = 1)",
            (target, moved),
        )
    reuse_shapes(conn, target, [source], max_stop_m=80.0)
    with conn.cursor() as cur:
        cur.execute(
            "SELECT trip_pattern_id::text, (metrics->'reused_from'->>'worst_m')::float,"
            " (metrics->>'max_stop_m')::float FROM trip_pattern_shape"
            " WHERE feed_version_id = %s",
            (target,),
        )
        rows = {pid: (worst, gated) for pid, worst, gated in cur.fetchall()}
    assert all(worst is not None for worst, _ in rows.values())
    assert rows[moved][0] > 25
    assert rows[moved][0] > rows[moved][1]
    assert sum(abs(w - g) < 1.0 for pid, (w, g) in rows.items() if pid != moved) >= 0.9 * (
        len(rows) - 1
    )


@pytest.mark.db
def test_reuse_builds_again_a_pattern_whose_old_shape_is_straight(linked):
    from gerlines_rail_graph.reuse import reuse_shapes  # noqa: PLC0415

    conn, source, patterns = linked
    straight = patterns[0]
    with conn.cursor() as cur:
        target = copy_version(cur, source, patterns)
        cur.execute(
            "SELECT shape_hash FROM trip_pattern_shape"
            " WHERE feed_version_id = %s AND trip_pattern_id = %s",
            (source, straight),
        )
        (shape_hash,) = cur.fetchone()
        cur.execute(
            "UPDATE shape_pattern SET method = 'straight', qa_status = 'low_quality'"
            " WHERE shape_hash = %s",
            (shape_hash,),
        )
        cur.execute(
            "SELECT trip_pattern_id::text FROM trip_pattern_shape"
            " WHERE feed_version_id = %s AND shape_hash = %s",
            (source, shape_hash),
        )
        sharing = {r[0] for r in cur.fetchall()} & set(patterns)
    report = reuse_shapes(conn, target, [source], max_stop_m=80.0)
    assert straight in report["new_pattern_ids"]
    assert report["not_reused_quality"] >= len(sharing)


SHIFTED_SHAPE_SQL = """
INSERT INTO shape_pattern (shape_hash, geom, length_m, stop_arc_m, method, qa_status,
  tunnel_spans, bridge_spans, elevation_source, source_note, licence, provenance)
SELECT %s, ST_Translate(geom, 0, 0.003), length_m, stop_arc_m, method, qa_status, tunnel_spans,
       bridge_spans, elevation_source, source_note, licence, provenance
  FROM shape_pattern WHERE shape_hash = %s
"""


@pytest.mark.db
def test_reuse_takes_the_next_shape_of_the_same_stops_when_the_first_lost_a_stop(linked):
    """Two old versions hold the same pattern. The newer one is chosen first, but its shape now
    runs about 330 m beside the stops; the older one still meets them, so the new pattern reuses
    that one and records it as an alternate."""
    from gerlines_rail_graph.reuse import reuse_shapes  # noqa: PLC0415

    conn, source, patterns = linked
    pattern = patterns[0]
    with conn.cursor() as cur:
        target = copy_version(cur, source, [pattern])
        newer = copy_version(cur, source, [pattern], fill="d")
        cur.execute(
            "SELECT shape_hash FROM trip_pattern_shape"
            " WHERE feed_version_id = %s AND trip_pattern_id = %s",
            (source, pattern),
        )
        (good,) = cur.fetchone()
        shifted = "f" * 64
        cur.execute(SHIFTED_SHAPE_SQL, (shifted, good))
        cur.execute(
            "INSERT INTO trip_pattern_shape (feed_version_id, trip_pattern_id, shape_hash,"
            " group_method, candidate_verdicts, metrics, review_flags)"
            " SELECT %s, trip_pattern_id, %s, group_method, candidate_verdicts, metrics,"
            " review_flags FROM trip_pattern_shape"
            " WHERE feed_version_id = %s AND trip_pattern_id = %s",
            (newer, shifted, source, pattern),
        )
    report = reuse_shapes(conn, target, [source, newer], max_stop_m=80.0)
    with conn.cursor() as cur:
        cur.execute(
            "SELECT shape_hash, (metrics->'reused_from'->>'feed_version_id')::int,"
            " (metrics->'reused_from'->>'alternate')::int FROM trip_pattern_shape"
            " WHERE feed_version_id = %s",
            (target,),
        )
        linked_to = cur.fetchall()
    assert report["new_patterns"] == 0
    assert report["reused_alternate"] == 1
    assert linked_to == [(good, source, 1)]


@pytest.mark.db
def test_reuse_builds_again_when_every_shape_of_the_stops_lost_a_stop(linked):
    from gerlines_rail_graph.reuse import reuse_shapes  # noqa: PLC0415

    conn, source, patterns = linked
    pattern = patterns[0]
    with conn.cursor() as cur:
        target = copy_version(cur, source, [pattern])
        cur.execute(
            "SELECT shape_hash FROM trip_pattern_shape"
            " WHERE feed_version_id = %s AND trip_pattern_id = %s",
            (source, pattern),
        )
        (good,) = cur.fetchone()
        shifted = "f" * 64
        cur.execute(SHIFTED_SHAPE_SQL, (shifted, good))
        cur.execute(
            "UPDATE trip_pattern_shape SET shape_hash = %s"
            " WHERE feed_version_id = %s AND trip_pattern_id = %s",
            (shifted, source, pattern),
        )
    report = reuse_shapes(conn, target, [source], max_stop_m=80.0)
    assert report["new_pattern_ids"] == [pattern]
    assert (report["stop_moved"], report["reused_alternate"]) == (1, 0)


@pytest.mark.db
def test_reuse_refuses_a_target_version_that_is_not_loaded(linked):
    from gerlines_rail_graph.reuse import reuse_shapes  # noqa: PLC0415

    conn, source, patterns = linked
    with conn.cursor() as cur:
        target = copy_version(cur, source, patterns[:2])
        cur.execute(
            "UPDATE feed_version SET status = 'loading', loaded_at = NULL"
            " WHERE feed_version_id = %s",
            (target,),
        )
    with pytest.raises(SystemExit, match="not loaded"):
        reuse_shapes(conn, target, [source])


@pytest.mark.db
def test_unlinked_counts_the_patterns_and_trips_no_client_can_draw(linked):
    from gerlines_rail_graph.reuse import reuse_shapes, unlinked_patterns  # noqa: PLC0415

    conn, source, patterns = linked
    with conn.cursor() as cur:
        target = copy_version(cur, source, patterns[:3])
        copy_trips(cur, source, target, patterns[:2])
    before = unlinked_patterns(conn, target)
    reuse_shapes(conn, target, [source], max_stop_m=80.0)
    after = unlinked_patterns(conn, target)
    assert (before["patterns"], before["skipped"], before["unlinked"]) == (3, 1, 2)
    assert before["unlinked_trips"] >= 2
    assert (after["unlinked"], after["unlinked_trips"]) == (0, 0)


@pytest.mark.db
def test_unlinked_refuses_a_version_that_is_not_loaded(linked):
    from gerlines_rail_graph.reuse import UnknownVersionError, unlinked_patterns  # noqa: PLC0415

    conn, _, _ = linked
    with pytest.raises(UnknownVersionError, match="not loaded"):
        unlinked_patterns(conn, 2_000_000_000)


@pytest.mark.db
def test_reuse_takes_a_shape_of_the_same_places_on_another_platform(linked):
    """The chosen shape of the same stop points lost its stops; an old pattern that serves one
    station from another platform still meets every stop, so it is reused as a places alternate."""
    from gerlines_rail_graph.reuse import reuse_shapes  # noqa: PLC0415

    conn, source, patterns = linked
    with conn.cursor() as cur:
        cur.execute(TWIN_PLATFORM_SQL, (source, patterns))
        found = cur.fetchone()
        if found is None:
            pytest.skip("no linked pattern calls at a station with a second platform")
        pattern, stop_index, other_point = found
        target = copy_version(cur, source, [pattern])
        platform = copy_version(cur, source, [pattern], fill="d")
        newer = copy_version(cur, source, [pattern], fill="c")
        cur.execute(
            "UPDATE trip_pattern_stop SET stop_point_id = %s"
            " WHERE feed_version_id = %s AND trip_pattern_id = %s AND stop_index = %s",
            (other_point, platform, pattern, stop_index),
        )
        good = shape_of(cur, source, pattern)
        cur.execute(SHIFTED_SHAPE_SQL, ("f" * 64, good))
        for version, shape_hash in ((platform, good), (newer, "f" * 64)):
            link_copy(cur, source, version, pattern, shape_hash)
    report = reuse_shapes(conn, target, [platform, newer], max_stop_m=80.0)
    with conn.cursor() as cur:
        cur.execute(
            "SELECT shape_hash, metrics->'reused_from'->>'how',"
            " (metrics->'reused_from'->>'feed_version_id')::int FROM trip_pattern_shape"
            " WHERE feed_version_id = %s",
            (target,),
        )
        linked_to = cur.fetchall()
    assert report["reused_alternate"] == 1
    assert linked_to == [(good, "same_places", platform)]


@pytest.mark.db
def test_an_alternate_gets_no_slack_from_its_own_loose_gating(linked):
    """The older shape runs about 110 m beside the stops but was gated at 200 m: as a first choice
    that slack would let it pass, as an alternate it must meet every stop within 80 m."""
    from gerlines_rail_graph.reuse import reuse_shapes  # noqa: PLC0415

    conn, source, patterns = linked
    pattern = patterns[0]
    with conn.cursor() as cur:
        target = copy_version(cur, source, [pattern])
        newer = copy_version(cur, source, [pattern], fill="d")
        good = shape_of(cur, source, pattern)
        cur.execute(SHIFTED_SHAPE_SQL.replace("0.003", "0.001"), ("a" * 64, good))
        cur.execute(SHIFTED_SHAPE_SQL, ("f" * 64, good))
        cur.execute(
            "UPDATE trip_pattern_shape SET shape_hash = %s,"
            " metrics = jsonb_set(metrics - 'stop_m', '{max_stop_m}', '200')"
            " WHERE feed_version_id = %s AND trip_pattern_id = %s",
            ("a" * 64, source, pattern),
        )
        link_copy(cur, source, newer, pattern, "f" * 64)
    loose_first = reuse_shapes(conn, target, [source], max_stop_m=80.0)
    assert loose_first["new_patterns"] == 0
    with conn.cursor() as cur:
        cur.execute("DELETE FROM trip_pattern_shape WHERE feed_version_id = %s", (target,))
    as_alternate = reuse_shapes(conn, target, [source, newer], max_stop_m=80.0)
    assert as_alternate["new_pattern_ids"] == [pattern]
    assert as_alternate["reused_alternate"] == 0

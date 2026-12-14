import math
import re
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import numpy as np
import polars as pl
import pytest

from gerlines_predict.outlook import (
    archive,
    artefact,
    cells,
    durations,
    lines,
    passages,
    protocol,
    punctuality,
    second,
    stats,
    transfers,
)
from gerlines_predict.outlook.walk import (
    MEDIAN,
    Forecast,
    quantile_sorted,
    walk,
    weighted_interval_score,
)

REPOSITORY = Path(__file__).resolve().parents[3]
T0 = datetime(2026, 3, 2, 8, 0, tzinfo=UTC)


def at(minutes: int) -> datetime:
    return T0 + timedelta(minutes=minutes)


def declaration_body(source: str, declaration: str, closing: str) -> str:
    assert source.count(declaration) == 1, declaration
    return source.split(declaration, 1)[1].split(closing, 1)[0]


def test_the_cause_map_is_the_committed_one_without_its_neutral_and_quality_codes():
    persons = (REPOSITORY / "packages/schema/src/signals/persons.ts").read_text()
    causes = (REPOSITORY / "services/ingest/src/signals/causes.ts").read_text()
    neutral_list = declaration_body(persons, "export const NEUTRAL_IRIS_CODES = [", "] as const;")
    neutral = {int(code) for code in re.findall(r"\d+", neutral_list)}
    harmless = dict(
        re.findall(
            r"^\s*(\d+): (\"[a-z_.]+\"|null),",
            declaration_body(causes, "const HARMLESS_IRIS_CODE_MAP: ", "\n};"),
            re.MULTILINE,
        )
    )
    composition = declaration_body(causes, "export const IRIS_CODE_MAP: ", "\n};")
    kept = {
        int(code): value.strip('"')
        for code, value in harmless.items()
        if value.startswith('"') and not value.startswith('"quality.')
    }
    assert composition.split("= {", 1)[1].split() == [
        "...HARMLESS_IRIS_CODE_MAP,",
        "...neutralEntries(NEUTRAL_IRIS_CODES),",
    ]
    assert neutral.isdisjoint(int(code) for code in harmless)
    assert neutral | {int(code) for code in harmless} == set(range(100))
    assert neutral == protocol.NEUTRAL_IRIS_CODES
    assert kept == protocol.IRIS_CAUSE
    assert "external.emergency" not in protocol.IRIS_CAUSE.values()


def test_a_passage_never_carries_a_neutral_code():
    rows = pl.DataFrame(
        {
            "trip_id": [1, 1, 2, 3],
            "stop_id": [8000105, 8000105, 8000105, 8000105],
            "is_arrival": [True, False, True, True],
            "time_real": [at(0), at(2), at(5), at(9)],
            "is_final": [True, True, True, True],
            "is_cancelled": [False, False, False, False],
            "message_codes": [[34, 2], [34], [7, 19, 67], [0, 43, 43]],
        },
        schema_overrides={"message_codes": pl.List(pl.Int16)},
    )

    found = passages.passages_of(rows)

    assert found.select("trip_key", "cause", "at").rows() == [
        ("1", "infrastructure.signal", at(0)),
        ("3", "operational.preceding_train", at(9)),
    ]


def test_a_nationwide_holiday_is_a_sunday():
    assert protocol.weekday_index(date(2026, 10, 3)) == 6
    assert protocol.day_type(date(2026, 5, 1)) == "sunday"
    assert protocol.day_type(date(2026, 10, 2)) == "workday"
    assert protocol.day_type(date(2026, 10, 10)) == "saturday"


def test_the_quantile_of_a_sorted_list_is_numpys():
    values = sorted(math.sin(index) for index in range(61))
    for share in (0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95):
        assert quantile_sorted(values, share) == pytest.approx(float(np.quantile(values, share)))


def series(days: int, seed: int = 7) -> dict[date, float]:
    rng = np.random.default_rng(seed)
    first = date(2025, 11, 3)
    level = 0.0
    out = {}
    for offset in range(days):
        day = first + timedelta(days=offset)
        level = 0.6 * level + rng.normal(0, 0.15)
        weekend = 0.3 if day.weekday() >= 5 else 0.0
        out[day] = stats.expit(1.4 + weekend + level)
    return out


def test_a_forecast_reads_nothing_after_its_origin():
    shares = series(260)
    cut = date(2026, 5, 1)
    changed = {day: (0.5 if day > cut else share) for day, share in shares.items()}

    def made(forecasts: list[Forecast]) -> list[tuple]:
        return [
            (f.origin, f.horizon, f.model, f.naive, f.usual, f.worse_chance, f.worse_base)
            for f in forecasts
            if f.origin <= cut
        ]

    assert made(walk(shares)) == made(walk(changed))


def test_the_fan_is_ordered_and_missing_days_are_neither_origin_nor_target():
    shares = series(260)
    gap = date(2026, 4, 14)
    del shares[gap]

    forecasts = walk(shares)

    assert all(f.origin != gap for f in forecasts)
    assert all(f.actual is None for f in forecasts if f.target == gap)
    fans = [f.model for f in forecasts if f.model is not None]
    assert fans
    assert all(list(fan) == sorted(fan) for fan in fans)
    assert all(fan[0] > 0 and fan[-1] < 1 for fan in fans)
    last = max(shares)
    beyond = [f for f in forecasts if f.origin == last]
    assert [f.horizon for f in beyond] == list(protocol.NETWORK_HORIZONS)
    assert all(f.actual is None for f in beyond)


def test_the_seasonal_naive_forecast_is_the_last_same_weekday_known():
    shares = series(260)
    forecasts = {(f.origin, f.horizon): f for f in walk(shares) if f.naive is not None}
    origin = date(2026, 6, 10)
    for horizon, lag in ((1, 7), (7, 7), (8, 14), (14, 14)):
        forecast = forecasts[origin, horizon]
        source = forecast.target - timedelta(days=lag)
        assert source <= origin
        assert forecast.naive[MEDIAN] == pytest.approx(shares[source], abs=0.05)


def test_the_interval_score_charges_a_miss_and_rewards_a_narrow_fan():
    narrow = (0.78, 0.79, 0.795, 0.80, 0.805, 0.81, 0.82)
    wide = (0.60, 0.65, 0.72, 0.80, 0.88, 0.95, 0.99)
    assert weighted_interval_score(narrow, 0.80) < weighted_interval_score(wide, 0.80)
    assert weighted_interval_score(narrow, 0.60) > weighted_interval_score(wide, 0.60)


def test_the_order_statistic_range_covers_at_least_its_share():
    values = np.sort(np.arange(26, dtype=float))
    low, high = stats.order_statistic_range(values, (0.1, 0.9))
    assert (low, high) == (1.0, 24.0)
    assert (24 - 2 + 1 - 1) / 27 >= 0.8
    assert stats.order_statistic_range(np.arange(8, dtype=float), (0.1, 0.9)) is None


def test_an_interval_across_days_widens_when_days_hang_together():
    rng = np.random.default_rng(3)
    independent = rng.normal(0, 1, 120)
    walked = np.cumsum(rng.normal(0, 1, 120)) / 5
    narrow = stats.mean_interval(independent)
    wide = stats.mean_interval(walked - walked.mean() + independent.mean())
    assert narrow["high"] - narrow["low"] < wide["high"] - wide["low"]
    ratio = stats.ratio_interval([1, 2, 3, 4], [2, 4, 6, 8])
    assert ratio["value"] == pytest.approx(0.5)
    assert ratio["low"] == pytest.approx(0.5)


def test_the_three_gate_outcomes():
    passing = {"value": -0.2, "low": -0.3, "high": -0.1, "p": 0.01, "days": 40}
    assert stats.below_zero(passing) == stats.PASSED
    assert stats.below_zero({**passing, "high": 0.05}) == stats.FAILED
    assert stats.below_zero({**passing, "days": 20}) == stats.NOT_ENOUGH
    cover = {"value": 0.8, "low": 0.76, "high": 0.84, "p": None, "days": 120}
    assert stats.inside(cover, (0.75, 0.85), (0.70, 0.90), 100) == stats.PASSED
    assert (
        stats.inside(
            {**cover, "value": 0.6, "low": 0.55, "high": 0.65}, (0.75, 0.85), (0.7, 0.9), 100
        )
        == stats.FAILED
    )
    assert stats.inside({**cover, "low": 0.66}, (0.75, 0.85), (0.70, 0.90), 100) == stats.NOT_ENOUGH


def stop(
    trip: str, line: str | None, group: str, arrive: int | None, depart: int | None, **more
) -> dict:
    late_in, late_out = more.get("late_in", 0), more.get("late_out", 0)
    return {
        "trip_key": trip,
        "line_name": line,
        "group": group,
        "eva": more.get("eva", 8000105),
        "stop_index": 1,
        "scheduled_arrival": None if arrive is None else at(arrive),
        "scheduled_departure": None if depart is None else at(depart),
        "final_arrival": None if arrive is None or more.get("no_final") else at(arrive + late_in),
        "final_departure": None if depart is None else at(depart + late_out),
        "arrival_delay_s": None if arrive is None else late_in * 60,
        "cancelled": more.get("cancelled", False),
    }


STOP_TYPES = {
    "scheduled_arrival": pl.Datetime("us", "UTC"),
    "scheduled_departure": pl.Datetime("us", "UTC"),
    "final_arrival": pl.Datetime("us", "UTC"),
    "final_departure": pl.Datetime("us", "UTC"),
    "eva": pl.Int32,
    "arrival_delay_s": pl.Int32,
}


def test_transfer_pairs_follow_the_rule_of_question_q2():
    stops = pl.DataFrame(
        [
            stop("a", "RE1", "regional", 0, 2, late_in=4),
            stop("b", "S1", "sbahn", 3, 6, late_out=1),
            stop("c", "S2", "sbahn", 8, 10, cancelled=True),
            stop("d", "RE1", "regional", 2, 5),
            stop("e", "ICE", "long_distance", 1, 31, no_final=True),
            stop("f", "S3", "sbahn", None, 40),
            stop("g", "S4", "sbahn", 0, 7, eva=8000001),
        ],
        schema_overrides=STOP_TYPES,
    )

    pairs = cells.transfer_pairs(stops)
    from_a = {
        (row["slack"], row["to_group"]): (row["cancelled"], row["gap"])
        for row in pairs.filter(pl.col("from_group") == "regional").iter_rows(named=True)
    }

    assert from_a[6, "sbahn"] == (False, 3)
    assert from_a[10, "sbahn"] == (True, 6)
    assert pairs.filter(pl.col("eva") == 8000001).is_empty()
    slacks = pairs["slack"].to_list()
    assert min(slacks) >= 1
    assert max(slacks) <= 30
    same_line = pairs.filter(
        (pl.col("from_group") == "regional") & (pl.col("to_group") == "regional")
    )
    assert same_line.is_empty()
    sizes = pl.DataFrame({"eva": [8000105], "size": ["hub"]}, schema_overrides={"eva": pl.Int32})
    counted = cells.transfer_counts(pairs, sizes)
    assert set(counted["state"].to_list()) == {"gap", "cancelled", "void"}
    assert counted["pairs"].sum() == pairs.height


def test_the_isotonic_fit_pools_violators_by_weight():
    assert transfers.isotonic([0.2, 0.5, 0.4, 0.9], [1, 1, 3, 1]) == pytest.approx(
        [0.2, 0.425, 0.425, 0.9]
    )
    assert transfers.isotonic([0.9, 0.1], [1, 1]) == pytest.approx([0.5, 0.5])


def test_the_transfer_table_shrinks_thin_cells_and_never_falls_with_more_slack():
    rows = []
    for slack in range(1, 31):
        base = min(0.95, 0.2 + 0.03 * slack)
        for size, pairs_count in (("hub", 50_000), ("small", 40)):
            held = round(pairs_count * (base if size == "hub" else 0.0))
            rows.append((date(2026, 1, 5), "regional", "sbahn", size, slack, pairs_count, held))
    pairs = pl.DataFrame(
        rows,
        schema=["day", "from_group", "to_group", "size", "slack", "n", "k"],
        orient="row",
    ).with_columns(transfers.band_of(pl.col("slack")).alias("band"))

    table, reference = transfers.fit(pairs, date(2026, 1, 1), date(2026, 1, 31))

    for size in ("hub", "small"):
        chance = table.filter(pl.col("size") == size).sort("slack")["chance"].to_list()
        assert chance == sorted(chance)
    thin = table.filter((pl.col("size") == "small") & (pl.col("slack") == 20))["chance"][0]
    assert 0.5 < thin < 0.8
    assert reference.height == len(protocol.TRANSFER_BANDS)


def test_episodes_chain_passages_within_an_hour_and_need_three_trains():
    rows = pl.DataFrame(
        {
            "eva": [1, 1, 1, 1, 1, 1, 2, 2, 2],
            "trip": [10, 11, 12, 12, 13, 14, 20, 21, 22],
            "at": [at(0), at(50), at(100), at(100), at(400), at(430), at(0), at(61), at(62)],
        },
        schema_overrides={"eva": pl.Int32, "trip": pl.UInt64},
    )

    found = durations.episodes_of(rows, "infrastructure.signal")

    assert found.select("eva", "start", "end", "trains", "minutes").rows() == [
        (1, at(0), at(100), 3, 100)
    ]


def test_an_episode_beside_a_missing_day_is_dropped():
    episodes = pl.DataFrame(
        {
            "eva": [1, 1],
            "start": [
                datetime(2025, 9, 1, 22, 30, tzinfo=UTC),
                datetime(2025, 8, 20, 9, 0, tzinfo=UTC),
            ],
            "end": [
                datetime(2025, 9, 1, 23, 30, tzinfo=UTC),
                datetime(2025, 8, 20, 10, 0, tzinfo=UTC),
            ],
        },
        schema_overrides={"start": pl.Datetime("us", "UTC"), "end": pl.Datetime("us", "UTC")},
    )
    kept = durations.drop_touching(episodes, {date(2025, 9, 2)})
    assert kept["start"].to_list() == [datetime(2025, 8, 20, 9, 0, tzinfo=UTC)]


def test_the_served_description_of_completed_runs_holds_no_chance():
    minutes = np.array([10, 40, 70, 100, 130, 300])
    assert durations.within(minutes, 0) == (6, 2)
    assert durations.within(minutes, 30) == (5, 2)
    served = durations.curve(np.repeat(minutes, 50))
    assert set(served) == {"episodes", "quantiles", "survival"}
    assert served["quantiles"] == {"p25": 40, "p50": 70, "p75": 130, "p90": 300}
    assert [point["share"] for point in served["survival"][:2]] == [1.0, 0.8333]


def test_a_line_is_the_runs_of_one_name_that_share_a_station():
    roots = lines.components([(1, 2), (2, 3), (10, 11), (3, 4)])
    assert roots[4] == roots[1] == 1
    assert roots[11] == 10


def test_the_chance_of_a_thin_cell_leans_on_its_parents_and_a_small_cell_is_not_served():
    calendar = punctuality.calendar_frame(date(2026, 3, 2), date(2026, 5, 31))
    rows = []
    for day, weekday in zip(calendar["day"], calendar["weekday"], strict=True):
        rows.append((day, 1, "regional", 8, 20, 18 if weekday < 5 else 10))
        rows.append((day, 1, "regional", 9, 20, 16))
        if weekday == 0 and day.day < 8:
            rows.append((day, 2, "regional", 8, 2, 0))
        rows.append((day, 2, "regional", 9, 10, 9))
    frame = pl.DataFrame(
        rows, schema=["day", "entity", "group", "hour", "n_obs", "n_lt6"], orient="row"
    )
    frame = frame.with_columns(pl.col("entity").cast(pl.Int32))
    window = punctuality.window_of(frame.lazy(), date(2026, 3, 2), date(2026, 5, 31))

    fitted = punctuality.fit(window, (100,))
    cell = {
        (row["entity"], row["weekday"], row["hour"]): row for row in fitted.iter_rows(named=True)
    }

    busy, thin = cell[1, 0, 8], cell[2, 0, 8]
    assert busy["served"]
    assert 0.88 < busy["p100"] < 0.9
    assert busy["days"] == 11
    assert busy["low"] is None
    tuesday = cell[1, 1, 8]
    assert tuesday["days"] == 13
    assert tuesday["low"] == tuesday["high"] == pytest.approx(0.9)
    assert not thin["served"]
    assert 0.3 < thin["p100"] < 0.95
    assert thin["low"] is None
    assert cell[1, 6, 8]["p100"] < busy["p100"]


def test_a_report_keeps_ten_significant_figures_so_a_rerun_writes_the_same_bytes(tmp_path):
    first = {"brier": 0.1 + 0.2, "bins": [{"gap": 1 / 3}], "pairs": 7, "none": None}
    second = {"brier": 0.3, "bins": [{"gap": 0.33333333333333337}], "pairs": 7, "none": None}
    one = artefact.write_json(tmp_path / "a.json", first)
    assert one == artefact.write_json(tmp_path / "b.json", second)
    assert artefact.canonical({"x": 0.123456789012345})["x"] == 0.123456789


def test_the_third_train_is_where_a_run_is_read_and_what_remains_is_counted_from_it():
    rows = pl.DataFrame(
        {
            "eva": [1, 1, 1, 1, 1, 1],
            "trip": [10, 11, 12, 13, 20, 21],
            "at": [at(0), at(20), at(50), at(90), at(400), at(430)],
        },
        schema_overrides={"eva": pl.Int32, "trip": pl.UInt64},
    )

    found = second.third_runs(rows, "infrastructure.signal")

    assert found.select("start", "third", "end", "trains", "remaining").rows() == [
        (at(0), at(50), at(90), 4, 40)
    ]
    assert second.third_reading(found) == {
        "runs": 1,
        "within60": 1.0,
        "remaining": {"p50": 40, "p75": 40, "p90": 40},
    }


def test_the_vector_interval_score_is_the_scalar_one():
    rng = np.random.default_rng(5)
    fans = np.sort(rng.uniform(0.3, 0.95, size=(40, 7)), axis=1)
    actual = rng.uniform(0.2, 1.0, size=40)
    scored = second.interval_scores(fans, actual)
    for row, value, got in zip(fans, actual, scored, strict=True):
        assert got == pytest.approx(weighted_interval_score(tuple(row), float(value)))


def many_lines(count: int, days: int) -> dict[int, dict[date, float]]:
    return {line: series(days, seed=100 + line) for line in range(count)}


def test_a_pooled_fan_reads_no_error_of_a_target_after_its_origin():
    origin = date(2025, 11, 3)
    records = second.line_records(many_lines(12, 220), origin)
    cut = 180
    changed = records.with_columns(
        pl.when(pl.col("target") > cut).then(0.5).otherwise(pl.col("actual")).alias("actual")
    )

    before = second.pooled_fans(records).filter(pl.col("origin") <= cut)
    after = second.pooled_fans(changed).filter(pl.col("origin") <= cut)

    assert before.height > 0
    assert before.equals(after)
    one = before.row(0, named=True)
    assert one["model_q"] == sorted(one["model_q"])
    pool = records.filter(
        (pl.col("horizon") == one["horizon"])
        & pl.col("target").is_between(one["origin"] - protocol.LINE_V2_POOL_DAYS + 1, one["origin"])
    )
    assert pool.height >= protocol.LINE_V2_MIN_ERRORS


def final_row(trip: int, stop: int, arrival: bool, minute: int, **more) -> dict:
    late = more.get("late", 0)
    return {
        "trip_id": trip,
        "stop_sequence": stop,
        "stop_id": more.get("eva", 8000105),
        "is_arrival": arrival,
        "is_final": True,
        "time_schedule": at(minute),
        "time_real": at(minute + late),
        "update_timestamp": None if more.get("plan_only") else at(minute + late),
        "is_cancelled": more.get("cancelled", False),
        "category": more.get("category", "RE"),
        "line": more.get("line", "RE1"),
        "initial_stop_id": 8000001,
    }


def test_archive_final_rows_become_stops_the_counting_code_reads():
    rows = pl.DataFrame(
        [
            final_row(1, 2, True, 10, late=7),
            final_row(1, 2, False, 12, late=6),
            final_row(2, 5, True, 30, plan_only=True),
            final_row(2, 5, False, 31, cancelled=True),
            final_row(3, 1, False, 40, category="Bus", line="100"),
        ],
        schema_overrides={
            "time_schedule": pl.Datetime("us", "UTC"),
            "time_real": pl.Datetime("us", "UTC"),
            "update_timestamp": pl.Datetime("us", "UTC"),
        },
    )

    stops = archive.stops_of(rows).sort("trip_key")

    assert stops["trip_key"].to_list() == [1, 2]
    first, second_stop = stops.rows(named=True)
    assert first["group"] == "regional"
    assert first["origin_eva"] == 8000001
    assert first["arrival_delay_s"] == 420
    assert first["final_departure"] == at(18)
    assert second_stop["final_arrival"] is None
    assert second_stop["arrival_delay_s"] is None
    assert second_stop["cancelled"] is False
    assert second_stop["departure_cancelled"] is True
    counted = cells.station_hours(cells.arrivals(stops))
    assert counted["n_obs"].sum() == 1
    assert counted["n_lt6"].sum() == 0

from datetime import UTC, date, datetime, timedelta

import polars as pl
import pytest

from gerlines_predict.pairs import served_stops, stop_pairs
from gerlines_predict.quantiles import EVA_BASE
from gerlines_predict.scorer import examples, piebro, references


@pytest.fixture
def table(tmp_path, table_writer):
    return references.ServedTable.read(
        table_writer(
            tmp_path / "table.json.gz",
            {
                "train": [(("reg", 4711, 8000105, 1, 0), 25, 1, 3)],
                "stop": [(("reg", 0, 8000105, 1, 1), 40, 2, 5)],
                "category": [
                    (("reg", 0, EVA_BASE, 1, 0), 900, 0, 2),
                    (("reg", 0, EVA_BASE, 1, 1), 900, 1, 4),
                    (("reg", 0, EVA_BASE, 0, 0), 900, 0, 1),
                ],
            },
        )
    )


def test_lookup_answers_like_the_api(table, examples_of):
    frame = examples_of(
        6,
        ahead=[1, 2, 3, 4, 1, 1],
        current_delay_s=[130, 130, 130, 130, -20, 130],
        train_number=["4711", "4711", "4711", "4711", "4711", "S1"],
        feed_delay_s=[None, 300, None, 600, None, 600],
        eva=[8000105, 8000105, 8000207, 8000105, 8000105, 8000105],
    )
    out = table.lookup(frame, 60)
    assert out["b1_level"].to_list() == ["train", "stop", "category", None, "category", None]
    assert out["b1"].to_list() == [3, 4, 3, None, -1, None]
    assert out["b1_q80"].to_list() == [5, 7, 6, None, 0, None]
    assert out["card"].to_list() == [3, 5, 3, None, 0, None]
    assert out["card_q80"].to_list() == [5, 8, 6, None, 1, None]
    assert out["basis"].to_list() == ["b1", "feed_plus_spread", "b1", None, "b1", None]
    assert table.lookup(frame, 1)["b1"].to_list()[:2] == [180, 240]


def test_card_reproduces_the_served_minutes_of_an_early_train(table, examples_of):
    """D-092 and D-145: the card truncates the start and the feed toward zero and adds the change
    to the shown start; B1 stays the method as trained, on the start rounded down."""
    frame = examples_of(
        4,
        ahead=[1, 1, 1, 1],
        current_delay_s=[-20, -20, -90, 130],
        train_number=["4711", "4711", "4711", "4711"],
        feed_delay_s=[None, -30, None, -61],
        eva=[8000105, 8000105, 8000105, 8000105],
    )
    out = table.lookup(frame, 60)
    assert out["b1"].to_list() == [-1, -1, -2, 3]
    assert out["card"].to_list() == [0, 0, -1, -1]
    assert out["card_q80"].to_list() == [1, 1, 0, 1]
    assert out["basis"].to_list() == ["b1", "feed_plus_spread", "b1", "feed_plus_spread"]


def test_table_is_known_at_the_end_of_the_day_after_its_last_day(table):
    assert table.known_at == datetime(2026, 9, 1, 22, 0, tzinfo=UTC)


def test_climatology_is_known_at_its_latest_final_arrival():
    rows = pl.DataFrame(
        {
            "final_arrival": [
                datetime(2026, 8, 31, 22, 0, tzinfo=UTC),
                datetime(2026, 9, 1, 12, 55, tzinfo=UTC),
                None,
            ]
        }
    )
    assert references.Climatology.latest_arrival(rows.lazy()) == datetime(
        2026, 9, 1, 12, 55, tzinfo=UTC
    )


def test_climatology_quantiles_chances_and_fallback(as_of):
    rows = pl.DataFrame(
        {
            "category": ["reg"] * 6 + ["sbahn"] * 2,
            "scheduled_arrival": [as_of] * 6 + [as_of + timedelta(hours=3)] * 2,
            "final_delay_s": [0, 60, 120, 400, 1000, None, 0, 30],
            "cancelled": [False] * 5 + [True] + [False] * 2,
        }
    )
    counts = references.Climatology.counts(rows.lazy()).collect()
    spec = references.ClimatologySpec(min_count=3)
    known = datetime(2026, 9, 7, 11, 0, tzinfo=UTC)
    clim = references.Climatology.fit(counts, (date(2026, 9, 1), date(2026, 9, 6)), spec, known)
    reg = clim.table.filter((pl.col("category") == "reg") & pl.col("hour").is_not_null()).row(
        0, named=True
    )
    assert reg["observed"] == 5
    assert reg["cancelled"] == 1
    assert reg["q50"] == 2
    assert reg["p6"] == pytest.approx(3 / 6)
    assert reg["p16"] == pytest.approx(2 / 6)
    void = references.Climatology.fit(
        counts,
        (date(2026, 9, 1), date(2026, 9, 6)),
        references.ClimatologySpec("void", min_count=3),
        known,
    )
    assert void.table.filter(pl.col("category") == "reg")["p6"].to_list()[0] == pytest.approx(2 / 5)
    frame = pl.DataFrame(
        {
            "category": ["reg", "sbahn", "hsr"],
            "scheduled_arrival": [as_of, as_of, as_of],
        },
        schema_overrides={"scheduled_arrival": examples.UTC_MS},
    )
    applied = clim.apply(frame, 60)
    assert applied["clim"].to_list() == [2, 0, None]
    assert applied["clim_p6"].to_list()[1] == 0.0
    assert clim.known_at == known


def test_piebro_examples_equal_the_backtest_pairs(tmp_path, day_frames):
    stops, trips = day_frames
    stops_file, trips_file = tmp_path / "stops.parquet", tmp_path / "trips.parquet"
    stops.write_parquet(stops_file)
    trips.write_parquet(trips_file)
    out = piebro.day_examples(stops_file, trips_file)
    legacy = stop_pairs(
        served_stops(pl.scan_parquet(stops_file), pl.scan_parquet(trips_file)).collect()
    )
    assert out.height == legacy.height
    assert sorted(
        out.select(pl.col("ahead").cast(pl.Int64), pl.col("final_delay_s") // 60).rows()
    ) == sorted(
        legacy.select(pl.col("ahead").cast(pl.Int64), pl.col("target_min").cast(pl.Int64)).rows()
    )
    first = (
        out.filter((pl.col("trip_id") == "a") & (pl.col("ahead") == 1))
        .sort("stop_index")
        .row(0, named=True)
    )
    assert first["as_of"] == datetime(2026, 10, 5, 6, 1, tzinfo=UTC)
    assert first["current_known_at"] == first["as_of"]
    halves = [piebro.day_examples(stops_file, trips_file, shard, 2).height for shard in (0, 1)]
    assert sum(halves) == out.height


def test_a_stop_the_feed_shows_cancelled_is_a_certain_late_chance(examples_of, as_of):
    from gerlines_predict.scorer import knowntime, slices  # noqa: PLC0415

    frame = examples_of(
        3,
        feed_delay_s=[None, 400, 0],
        feed_cancelled=[True, False, None],
        final_known_at=[as_of - timedelta(minutes=1), as_of + timedelta(minutes=9), None],
    )
    late = frame.select(*references.feed(frame, 60, (6, 16)))
    assert late["feed"].to_list() == [None, 6, 0]
    assert late["feed_p6"].to_list() == [1.0, 1.0, 0.0]
    assert late["feed_p16"].to_list() == [1.0, 0.0, 0.0]
    void = frame.select(*references.feed(frame, 60, (6,), "void"))
    assert void["feed_p6"].to_list() == [None, 1.0, 0.0]
    assert frame.select(slices.final_known().alias("known"))["known"].to_list() == [
        "known_by_as_of",
        "after_as_of",
        None,
    ]
    assert knowntime.check(frame, {})["columns"]["feed_known_at"]["values"] == 3
    leaked = frame.with_columns(
        pl.when(pl.col("stop_index") == 0)
        .then(pl.col("as_of") + timedelta(seconds=1))
        .otherwise(pl.col("feed_known_at"))
        .alias("feed_known_at")
    )
    with pytest.raises(knowntime.KnownTimeError, match="feed_known_at"):
        knowntime.check(leaked, {})
    assert "final_known_at" not in examples.without_outcomes(frame).columns


def test_the_feed_age_and_crawl_gap_slices(examples_of, as_of):
    from gerlines_predict.scorer import slices  # noqa: PLC0415

    ages = [30, 60, 299, 300, 14 * 60, 45 * 60, 3600, 7200]
    frame = examples_of(
        len(ages) + 1,
        feed_known_at=[*(as_of - timedelta(seconds=age) for age in ages), None],
        crawl_gap=[True, False, None, *[False] * (len(ages) - 2)],
    )
    labelled = slices.labelled(frame, ["feed_age", "crawl_gap"])
    assert labelled["slice_feed_age"].to_list() == [
        "0_1",
        "1_5",
        "1_5",
        "5_15",
        "5_15",
        "30_60",
        "over_60",
        "over_60",
        "unknown",
    ]
    assert labelled["slice_crawl_gap"].to_list()[:3] == ["in_gap", "no_gap", "unknown"]
    assert sorted(["unknown", "over_60", "0_1"], key=lambda v: slices.sort_key("feed_age", v)) == [
        "0_1",
        "over_60",
        "unknown",
    ]

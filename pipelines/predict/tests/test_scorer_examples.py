from datetime import timedelta

import polars as pl
import pytest

from gerlines_predict.scorer import examples, knowntime


def test_conform_orders_types_and_fills_optional_columns(examples_of):
    frame = examples_of(3).select(list(examples.REQUIRED))
    conformed = examples.conform(frame).collect()
    assert conformed.columns == list(examples.COLUMNS)
    assert conformed.schema["ahead"] == pl.Int16
    assert conformed["current_delay_s"].null_count() == 3


def test_conform_rejects_missing_required_columns(examples_of):
    with pytest.raises(examples.ExampleError, match="feed_known_at"):
        examples.conform(examples_of(2).drop("feed_known_at"))


def test_key_nulls_are_rejected(examples_of):
    frame = examples_of(2).with_columns(pl.lit(None, dtype=pl.String).alias("trip_id"))
    with pytest.raises(examples.ExampleError, match="trip_id"):
        examples.check_keys(frame)


def test_read_round_trips_parquet(tmp_path, examples_of):
    path = tmp_path / "day.parquet"
    examples_of(4).write_parquet(path)
    assert examples.read([path]).equals(examples_of(4))


def test_references_never_see_outcomes(examples_of):
    visible = examples.without_outcomes(examples_of(2))
    assert not set(examples.OUTCOMES) & set(visible.columns)


def test_known_time_passes_when_every_input_precedes_the_forecast(examples_of, as_of):
    counts = knowntime.check(examples_of(5), {"b1": as_of - timedelta(days=3)})
    assert counts == {
        "rows": 5,
        "values_checked": 10,
        "artefacts_checked": 1,
        "columns": {
            "feed_known_at": {"values": 5, "known_at_equals_as_of": 0},
            "current_known_at": {"values": 5, "known_at_equals_as_of": 0},
        },
    }


def test_a_seeded_leak_fails_the_run(examples_of):
    leaked = examples_of(5).with_columns(
        pl.when(pl.col("stop_index") == 3)
        .then(pl.col("as_of") + timedelta(minutes=1))
        .otherwise(pl.col("feed_known_at"))
        .alias("feed_known_at")
    )
    with pytest.raises(knowntime.KnownTimeError, match=r"feed_known_at.*1 row") as caught:
        knowntime.check(leaked, {})
    assert caught.value.violations[0]["stop_index"] == 3


def test_a_value_without_a_known_time_fails(examples_of):
    frame = examples_of(2).with_columns(pl.lit(None, dtype=examples.UTC_MS).alias("feed_known_at"))
    with pytest.raises(knowntime.KnownTimeError, match="feed_known_at"):
        knowntime.check(frame, {})


def test_an_artefact_known_after_a_forecast_fails(examples_of, as_of):
    with pytest.raises(knowntime.KnownTimeError, match="b1"):
        knowntime.check(examples_of(2), {"b1": as_of + timedelta(hours=1)})


def test_a_missing_value_needs_no_known_time(examples_of):
    frame = examples_of(2).with_columns(
        pl.lit(None, dtype=pl.Int32).alias("feed_delay_s"),
        pl.lit(None, dtype=examples.UTC_MS).alias("feed_known_at"),
    )
    assert knowntime.check(frame, {})["values_checked"] == 2


def test_timestamps_without_a_zone_are_refused(examples_of):
    naive = examples_of(2).with_columns(pl.col("feed_known_at").dt.replace_time_zone(None))
    with pytest.raises(examples.ExampleError, match="feed_known_at has no time zone"):
        examples.conform(naive)


def test_other_zones_are_converted_to_utc(examples_of, as_of):
    berlin = examples_of(1).with_columns(pl.col("as_of").dt.convert_time_zone("Europe/Berlin"))
    assert examples.conform(berlin).collect()["as_of"].to_list() == [as_of]


def test_parts_below_a_millisecond_are_refused(examples_of):
    finer = examples_of(2).with_columns(
        (pl.col("feed_known_at").dt.cast_time_unit("us") + timedelta(microseconds=900)).alias(
            "feed_known_at"
        )
    )
    with pytest.raises(examples.ExampleError, match="finer than a millisecond"):
        examples.check_precision(finer)
    examples.check_precision(examples_of(2).with_columns(pl.col("as_of").dt.cast_time_unit("us")))


def test_copied_known_times_prove_nothing(examples_of):
    copied = examples_of(4).with_columns(pl.col("as_of").alias("feed_known_at"))
    assert knowntime.copies_feed_time(copied)
    assert not knowntime.copies_feed_time(examples_of(4))
    verdict = knowntime.verdicts(
        knowntime.check(copied, {}), {"current_known_at": "the producer copies as_of"}
    )
    assert verdict["feed_known_at"]["proves_nothing"]
    assert verdict["feed_known_at"]["why"] == "every known time equals as_of"
    assert verdict["current_known_at"]["proves_nothing"]
    assert verdict["current_known_at"]["why"] == "the producer copies as_of"
    without_feed = examples_of(3).with_columns(
        pl.lit(None, dtype=pl.Int32).alias("feed_delay_s"),
        pl.lit(None, dtype=examples.UTC_MS).alias("feed_known_at"),
    )
    empty = knowntime.verdicts(knowntime.check(without_feed, {}))["feed_known_at"]
    assert empty["proves_nothing"]
    assert empty["why"] == "no values in this column"


def test_the_leak_alarm_flags_a_copied_final(examples_of):
    finals = [400 + i for i in range(200)]
    honest = examples_of(200, feed_delay_s=120, final_delay_s=finals)
    copied = examples_of(200, feed_delay_s=finals, final_delay_s=finals)
    assert knowntime.leak_alarm(knowntime.leak_counts(honest))["flagged"] == []
    alarm = knowntime.leak_alarm(knowntime.leak_counts(copied))
    assert alarm["flagged"] == ["31_60"]
    shares = {b["bucket"]: (b["share"], b["late_pairs"]) for b in alarm["buckets"]}
    assert shares["16_30"] == (1.0, 60)
    assert alarm["thresholds"] == knowntime.LEAK_THRESHOLDS
    on_time = examples_of(200, feed_delay_s=0, final_delay_s=0)
    assert knowntime.leak_counts(on_time).height == 0


def far_ahead(examples_of, as_of, copied_share: float, count: int = 300):
    finals = [400 + 7 * i for i in range(count)]
    copied = int(copied_share * count)
    return examples_of(
        count,
        scheduled_arrival=[as_of + timedelta(minutes=180)] * count,
        final_arrival=[as_of + timedelta(minutes=185)] * count,
        final_delay_s=finals,
        feed_delay_s=[f if i < copied else f - 120 for i, f in enumerate(finals)],
    )


def test_a_partial_copy_far_ahead_is_flagged(examples_of, as_of):
    seeded = knowntime.leak_alarm(knowntime.leak_counts(far_ahead(examples_of, as_of, 0.30)))
    assert seeded["flagged"] == ["over_120"]
    bucket = next(b for b in seeded["buckets"] if b["bucket"] == "over_120")
    assert (bucket["late_pairs"], bucket["share"], bucket["threshold"]) == (300, 0.3, 0.03)
    natural = knowntime.leak_alarm(knowntime.leak_counts(far_ahead(examples_of, as_of, 0.02)))
    assert natural["flagged"] == []

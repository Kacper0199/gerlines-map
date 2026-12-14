import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import polars as pl
import pytest

from gerlines_predict.e1 import keys, reader, table, vectors

FIXTURE = Path(__file__).parent / "fixtures" / "e1"
GROUPS = [*keys.GROUPS, "bus"]


@pytest.fixture(scope="module")
def synthetic() -> table.Table:
    return vectors.synthetic()


@pytest.mark.parametrize("seed", [1, 2, 3, vectors.SEED])
@pytest.mark.parametrize("rule", [reader.LATE, reader.VOID])
def test_chances_and_bound_never_fall_when_the_feed_delay_rises(seed, rule):
    read = reader.Reader(vectors.synthetic(seed), rule)
    for category in GROUPS:
        for minutes in (5, 20, 45, 90, 200):
            previous = None
            for seconds in range(-80 * 60, 90 * 60, 30):
                answer = read.answer(category, minutes, seconds)
                if answer.p6 is None:
                    previous = None
                    continue
                assert answer.p16 <= answer.p6
                assert reader.CHANCE_LOW <= answer.p16 <= answer.p6 <= reader.CHANCE_HIGH
                if previous is not None:
                    assert answer.p6 >= previous.p6
                    assert answer.p16 >= previous.p16
                    if answer.bound is not None and previous.bound is not None:
                        assert answer.bound >= previous.bound
                previous = answer


def test_the_synthetic_table_reaches_every_branch(synthetic):
    read = reader.Reader(synthetic)
    levels = {read.answer(g, m, s).level for g in GROUPS for m in (5, 200) for s in (0, 400, 1200)}
    assert levels == set(keys.LEVELS)
    empty = read.answer("long_distance", 200, 1200)
    assert empty.bound is None
    assert empty.p6 == reader.CHANCE_HIGH
    assert reader.Reader(synthetic, reader.VOID).answer("long_distance", 200, 1200).p6 is None
    large = keys.leaf_row(*vectors.LARGE_LEAF)
    assert 5 * int(synthetic.observed[large]) > 2**32
    assert read.answer_row[large] == large
    offsets = {read.offset(row) for row in range(keys.ROWS)}
    assert {keys.GRID_LOW - 1, keys.GRID_HIGH} <= offsets
    assert read.raw_breaks()


def test_the_floor_holds_the_lower_band_where_the_table_falls(synthetic):
    read = reader.Reader(synthetic)
    breaks = [b for b in read.raw_breaks() if b["output"] == "p6" and b["group"] != "none"]
    assert breaks
    case = breaks[0]
    group = keys.GROUPS.index(case["group"])
    bucket = keys.BUCKETS.index(case["bucket"])
    edge = int(case["edge"].split()[0])
    below = read.chance(group, bucket, edge, 6)
    above = read.chance(group, bucket, edge + 1, 6)
    assert case["above"] < case["below"]
    assert above >= below
    assert above >= reader.clamp(case["below"])
    assert reader.clamp(case["above"]) < above


def test_vectorised_answers_equal_the_scalar_reader(synthetic):
    asked = vectors.queries(3000, seed=99)
    as_of = datetime(2025, 11, 4, 8, tzinfo=UTC)
    seconds = [*asked["feed_delay_s"], None, None]
    minutes = [*asked["minutes_ahead"], 10.0, 200.0]
    categories = [*asked["category"], "reg", None]
    frame = pl.DataFrame(
        {
            "category": categories,
            "as_of": [as_of] * len(seconds),
            "scheduled_arrival": [as_of + timedelta(seconds=round(m * 60)) for m in minutes],
            "feed_delay_s": seconds,
        },
        schema_overrides={
            "as_of": pl.Datetime("ms", "UTC"),
            "scheduled_arrival": pl.Datetime("ms", "UTC"),
            "feed_delay_s": pl.Int32,
        },
    )
    for rule in (reader.LATE, reader.VOID):
        read = reader.Reader(synthetic, rule)
        got = reader.answers(read, frame)
        for index, (category, minute, second) in enumerate(
            zip(categories, minutes, seconds, strict=True)
        ):
            row = got.row(index, named=True)
            if second is None:
                assert row["bound"] is None
                assert row["p6"] is None
                continue
            expected = read.answer(category, round(minute * 60) / 60, second)
            assert row["bound"] == expected.bound
            assert row["p6"] == expected.p6
            assert row["p16"] == expected.p16
            assert row["level"] == expected.level
            assert row["runs"] == expected.runs


def test_the_committed_vectors_are_the_readers_answers():
    document = vectors.load(FIXTURE / "vectors.json.gz")
    fitted, header = table.read(FIXTURE)
    assert document["table"]["body_sha256"] == header["body"]["sha256"]
    assert document["count"] == len(document["queries"]["category"]) == vectors.COUNT
    assert document["queries"] == vectors.queries(document["count"], document["seed"])
    assert document["answers"] == vectors.answered(fitted, document["queries"])
    assert np.array_equal(fitted.ge, vectors.synthetic(document["seed"]).ge)


def test_the_committed_fixture_is_the_synthetic_table_written_again(tmp_path):
    """The body byte for byte; the header by content, as the repository's JSON formatter lays
    the committed copy out its own way."""
    hashes = table.write(vectors.synthetic(), tmp_path)
    assert hashes["e1.bin"] == table.sha256_of(FIXTURE / "e1.bin")
    written = json.loads((tmp_path / "e1.json").read_text())
    assert json.loads((FIXTURE / "e1.json").read_text()) == written


def test_the_bucket_only_reader_answers_every_key_from_its_bucket(synthetic):
    full = reader.Reader(synthetic)
    simple = reader.Reader(synthetic, bucket_only=True)
    for category in ("hsr", "reg", "sbahn", "bus"):
        for minutes in (5, 20, 45, 90, 200):
            for seconds in (-400, 0, 200, 600, 1500):
                answer = simple.answer(category, minutes, seconds)
                assert answer.level == "bucket"
                assert answer == full.answer("bus", minutes, seconds)

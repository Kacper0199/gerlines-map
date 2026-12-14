import json
from datetime import UTC, datetime, timedelta

import numpy as np
import polars as pl
import pytest

from gerlines_predict.e1 import keys, reader, table, vectors


def histogram(rows: list[tuple]) -> pl.DataFrame:
    return pl.DataFrame(
        rows,
        schema={
            "group": pl.Int32,
            "bucket": pl.Int32,
            "band": pl.Int32,
            "error": pl.Int32,
            "cancelled": pl.Boolean,
            "count": pl.Int64,
        },
        orient="row",
    )


def runs_of(leaf: dict[tuple[int, int, int], int], extra_bucket: int = 0) -> dict:
    frame = pl.DataFrame(
        [(*key, value) for key, value in leaf.items()],
        schema={"group": pl.Int32, "bucket": pl.Int32, "band": pl.Int32, "runs": pl.Int64},
        orient="row",
    )
    group = frame.group_by("group", "bucket").agg(pl.col("runs").sum())
    bucket = group.group_by("bucket").agg(pl.col("runs").sum() + extra_bucket)
    return {"bucket": bucket, "group_bucket": group, "group_bucket_band": frame}


def test_whole_minutes_truncate_toward_zero_and_the_edges_are_inclusive():
    assert [keys.whole_minutes(s) for s in (-90, -60, -59, -30, 0, 59, 359, 360, 959, 960)] == [
        -1,
        -1,
        0,
        0,
        0,
        0,
        5,
        6,
        15,
        16,
    ]
    assert [keys.bucket_of(m) for m in (-5, 0, 15, 15.01, 30, 31, 60, 120, 120.5)] == [
        0,
        0,
        0,
        1,
        1,
        2,
        2,
        3,
        4,
    ]
    assert [keys.band_of(f) for f in (-3, 0, 1, 5, 6, 15, 16)] == [0, 0, 1, 1, 2, 2, 3]
    assert keys.group_of("hsr") == keys.group_of("long_distance") == 0
    assert keys.group_of("bus") is None
    assert keys.group_of(None) is None


def test_rows_follow_the_documented_order_and_parents():
    rows = keys.row_keys()
    assert len(rows) == keys.ROWS == 80
    assert rows[keys.bucket_row(3)] == (0, keys.NONE, 3, keys.NONE)
    assert rows[keys.group_row(2, 4)] == (1, 2, 4, keys.NONE)
    assert rows[keys.leaf_row(1, 2, 3)] == (2, 1, 2, 3)
    assert keys.parent(keys.leaf_row(1, 2, 3)) == keys.group_row(1, 2)
    assert keys.parent(keys.group_row(1, 2)) == keys.bucket_row(2)
    assert keys.parent(keys.bucket_row(2)) is None


def test_polars_keys_equal_the_scalar_rules():
    as_of = datetime(2025, 11, 4, 8, tzinfo=UTC)
    minutes = [-3.0, 0.0, 15.0, 15.5, 30.0, 59.9, 60.0, 120.0, 121.0, 400.0]
    seconds = [-91, -30, 0, 59, 300, 359, 360, 900, 959, 960]
    frame = pl.DataFrame(
        {
            "category": ["hsr", "reg", "sbahn", "bus", "ld", "rfast", "night", "reg", "x", "sbahn"],
            "as_of": [as_of] * 10,
            "scheduled_arrival": [as_of + timedelta(minutes=m) for m in minutes],
            "feed_delay_s": seconds,
        },
        schema_overrides={
            "as_of": pl.Datetime("ms", "UTC"),
            "scheduled_arrival": pl.Datetime("ms", "UTC"),
        },
    )
    f = keys.feed_minutes_expr()
    got = frame.select(
        keys.group_expr().alias("g"),
        keys.bucket_expr().alias("m"),
        f.alias("f"),
        keys.band_expr(f).alias("b"),
    )
    assert got["g"].to_list() == [keys.group_of(c) for c in frame["category"]]
    assert got["m"].to_list() == [keys.bucket_of(m) for m in minutes]
    assert got["f"].to_list() == [keys.whole_minutes(s) for s in seconds]
    assert got["b"].to_list() == [keys.band_of(keys.whole_minutes(s)) for s in seconds]


def test_counts_become_survival_counts_with_cancellations_and_fallbacks():
    rows = [
        (0, 0, 0, -20, False, 2),
        (0, 0, 0, -16, False, 1),
        (0, 0, 0, 0, False, 5),
        (0, 0, 0, 3, False, 4),
        (0, 0, 0, 61, False, 1),
        (0, 0, 0, None, True, 3),
        (None, 0, 0, 2, False, 7),
    ]
    clipped = histogram(
        [(g, m, b, None if e is None else min(max(e, -16), 61), c, n) for g, m, b, e, c, n in rows]
    )
    fitted = table.from_counts(clipped, runs_of({(0, 0, 0): 25, (0, 0, 1): 3}, extra_bucket=1), {})
    leaf = keys.leaf_row(0, 0, 0)
    assert fitted.observed[leaf] == 13
    assert fitted.cancelled[leaf] == 3
    ge = dict(zip(range(keys.GRID_LOW, keys.GRID_HIGH + 1), fitted.ge[leaf].tolist(), strict=True))
    assert ge[-15] == 10
    assert ge[0] == 10
    assert ge[1] == 5
    assert ge[4] == 1
    assert ge[60] == 1
    assert fitted.observed[keys.bucket_row(0)] == 20
    assert fitted.observed[keys.group_row(0, 0)] == 13
    answer = fitted.answer
    assert answer[leaf] == leaf
    assert answer[keys.leaf_row(0, 0, 1)] == keys.group_row(0, 0)
    assert answer[keys.leaf_row(1, 0, 0)] == keys.bucket_row(0)
    assert fitted.runs[keys.group_row(0, 0)] == 28


def test_offsets_and_chances_are_the_empirical_ones():
    rng = np.random.default_rng(5)
    errors = np.clip(rng.integers(-25, 70, 4000), -16, 61)
    cancelled = 120
    values, counts = np.unique(errors, return_counts=True)
    rows = [(1, 2, 1, int(v), False, int(c)) for v, c in zip(values, counts, strict=True)]
    rows.append((1, 2, 1, None, True, cancelled))
    fitted = table.from_counts(histogram(rows), runs_of({(1, 2, 1): 40}), {})
    read = reader.Reader(fitted)
    row = keys.leaf_row(1, 2, 1)
    expected = int(np.sort(errors)[int(np.ceil(0.8 * errors.size)) - 1])
    assert read.offset(row) == expected
    for f in (1, 3, 5):
        for t in (6, 16):
            late = int((f + errors >= t).sum())
            assert read.raw_chance(row, t, f) == (late + cancelled) / (errors.size + cancelled)
            void = reader.Reader(fitted, reader.VOID)
            assert void.raw_chance(row, t, f) == late / errors.size


def test_a_write_is_deterministic_and_a_tampered_body_is_refused(tmp_path):
    fitted = vectors.synthetic(11)
    first = table.write(fitted, tmp_path / "a")
    second = table.write(vectors.synthetic(11), tmp_path / "b")
    assert first == second
    loaded, header = table.read(tmp_path / "a")
    assert np.array_equal(loaded.ge, fitted.ge)
    assert header["body"]["bytes"] == (tmp_path / "a" / "e1.bin").stat().st_size
    assert all(column["offset"] % 8 == 0 for column in header["columns"])
    body = bytearray((tmp_path / "a" / "e1.bin").read_bytes())
    body[-1] ^= 1
    (tmp_path / "a" / "e1.bin").write_bytes(bytes(body))
    with pytest.raises(table.TableError, match="sha256"):
        table.read(tmp_path / "a")


def test_a_stored_answer_that_breaks_the_rule_is_refused(tmp_path):
    table.write(vectors.synthetic(11), tmp_path / "t")
    header = json.loads((tmp_path / "t" / "e1.json").read_text())
    entry = next(c for c in header["columns"] if c["name"] == "answer")
    body = bytearray((tmp_path / "t" / "e1.bin").read_bytes())
    leaf = keys.leaf_row(0, 0, 0)
    body[entry["offset"] + 2 * leaf] = keys.bucket_row(0)
    body[entry["offset"] + 2 * leaf + 1] = 0
    (tmp_path / "t" / "e1.bin").write_bytes(bytes(body))
    header["body"]["sha256"] = table.hashlib.sha256(bytes(body)).hexdigest()
    (tmp_path / "t" / "e1.json").write_text(table.canonical(header))
    with pytest.raises(table.TableError, match="answer"):
        table.read(tmp_path / "t")


def test_counts_over_32_bits_are_refused():
    rows = [(0, 0, 0, 0, False, 2**32)]
    with pytest.raises(table.TableError, match="32 bits"):
        table.from_counts(histogram(rows), runs_of({(0, 0, 0): 30}), {})

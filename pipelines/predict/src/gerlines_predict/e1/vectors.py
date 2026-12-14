"""Seeded query vectors with the Python reader's answers, the parity check for a TypeScript reader,
and the synthetic table they are answered from.

The committed fixture (``tests/fixtures/e1/``) is a synthetic table built from seeded counts, not
from the archive, so it carries no third-party data; it is shaped to reach every branch of the
reader: keys that fall back to their group and bucket and to the bucket, a key whose questions
were all cancelled (no bound, a certain chance under the default rule, none under DB's), offsets
at both ends of the grid, bands whose raw chances fall across an edge, and a key of about two
billion questions (regional, 31 to 60 minutes, 1 to 5), so ``5 * observed`` exceeds 32 bits and a
reader must not multiply counts in 32-bit integers. The vectors file holds
the queries and both rules' answers as columns; floats are written in the shortest form that reads
back to the same double, so a reader in another language compares them exactly.
"""

import gzip
import json
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_predict.e1 import keys, reader, table

SEED = 20261113
COUNT = 10_000
CATEGORIES = (
    "hsr",
    "ld",
    "night",
    "rfast",
    "reg",
    "sbahn",
    "long_distance",
    "regional",
    "bus",
    None,
)
MINUTE_EDGES = (
    -30.0,
    -1.0,
    0.0,
    15.0,
    15.5,
    16.0,
    30.0,
    30.01,
    31.0,
    60.0,
    60.5,
    120.0,
    120.5,
    121.0,
)
SECOND_EDGES = (
    -3601,
    -960,
    -91,
    -90,
    -89,
    -61,
    -60,
    -59,
    -31,
    -30,
    -1,
    0,
    1,
    59,
    60,
    61,
    299,
    300,
    301,
    359,
    360,
    361,
    899,
    900,
    901,
    959,
    960,
    961,
    1259,
    1260,
    1861,
    1920,
    3600,
)
EMPTY_LEAF = (0, 4, 3)
THIN_GROUP = (2, 4)
LARGE_LEAF = (1, 2, 1)
LARGE_COUNT = 2_000_000_000


def synthetic(seed: int = SEED) -> table.Table:
    """A table of seeded counts that reaches every branch of the reader."""
    rng = np.random.default_rng(seed)
    histogram = []
    runs_leaf = []
    for group in (*range(len(keys.GROUPS)), None):
        for bucket in range(len(keys.BUCKETS)):
            for band in range(len(keys.BANDS)):
                n = int(rng.integers(50, 3000))
                cancelled = int(rng.integers(0, n // 15 + 1))
                if group is not None and (group, bucket, band) == EMPTY_LEAF:
                    n, cancelled = 0, 30
                shift = (2.0, 1.5, -2.5, -7.0)[band] + bucket
                spread = 1.5 + 2.5 * bucket
                errors = np.rint(rng.normal(shift, spread, n)).astype(np.int64)
                if bucket == len(keys.BUCKETS) - 1 and band == 0:
                    errors = errors + 70
                if bucket == 0 and band == len(keys.BANDS) - 1:
                    errors = errors - 40
                errors = np.clip(errors, keys.GRID_LOW - 1, keys.GRID_HIGH + 1)
                values, counts = np.unique(errors, return_counts=True)
                if group is not None and (group, bucket, band) == LARGE_LEAF:
                    scale = LARGE_COUNT // n
                    counts, cancelled = counts * scale, cancelled * scale
                for value, count in zip(values.tolist(), counts.tolist(), strict=True):
                    histogram.append((group, bucket, band, value, False, count))
                if cancelled:
                    histogram.append((group, bucket, band, None, True, cancelled))
                if group is not None:
                    runs = int(rng.integers(0, 60))
                    if (group, bucket) == THIN_GROUP:
                        runs = int(rng.integers(0, 4))
                    if (group, bucket, band) in {EMPTY_LEAF, LARGE_LEAF}:
                        runs = 25
                    runs_leaf.append((group, bucket, band, runs))
    frame = pl.DataFrame(
        histogram,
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
    leaf = pl.DataFrame(
        runs_leaf,
        schema={"group": pl.Int32, "bucket": pl.Int32, "band": pl.Int32, "runs": pl.Int64},
        orient="row",
    )
    group_runs = leaf.group_by("group", "bucket").agg(pl.col("runs").sum()).sort("group", "bucket")
    bucket_runs = group_runs.group_by("bucket").agg(pl.col("runs").sum() + 40).sort("bucket")
    meta = {
        "model_version": "e1-synthetic",
        "fit": {
            "first_day": None,
            "last_day": None,
            "days": [],
            "known_at": None,
            "synthetic": f"seeded counts, numpy default_rng({seed}); no third-party data",
        },
        "rules": {"cancelled_stop": "late, and void for the second answers"},
    }
    return table.from_counts(
        frame, {"bucket": bucket_runs, "group_bucket": group_runs, "group_bucket_band": leaf}, meta
    )


def queries(count: int = COUNT, seed: int = SEED) -> dict[str, list]:
    rng = np.random.default_rng(seed + 1)
    category = [CATEGORIES[i] for i in rng.integers(0, len(CATEGORIES), count)]
    minutes = []
    seconds = []
    for _ in range(count):
        kind = rng.integers(0, 3)
        if kind == 0:
            minutes.append(float(MINUTE_EDGES[rng.integers(0, len(MINUTE_EDGES))]))
        elif kind == 1:
            minutes.append(float(rng.integers(-10, 400)))
        else:
            minutes.append(round(float(rng.uniform(-10, 400)), 2))
        kind = rng.integers(0, 3)
        if kind == 0:
            seconds.append(int(SECOND_EDGES[rng.integers(0, len(SECOND_EDGES))]))
        elif kind == 1:
            seconds.append(int(rng.integers(-60 * 70, 60 * 45)))
        else:
            seconds.append(int(rng.integers(-60 * 200, 60 * 300)))
    return {"category": category, "minutes_ahead": minutes, "feed_delay_s": seconds}


def answered(fitted: table.Table, asked: dict[str, list]) -> dict[str, list]:
    out: dict[str, list] = {}
    for rule in (reader.LATE, reader.VOID):
        read = reader.Reader(fitted, rule)
        suffix = "" if rule == reader.LATE else "_void"
        for cat, minutes, seconds in zip(
            asked["category"], asked["minutes_ahead"], asked["feed_delay_s"], strict=True
        ):
            answer = read.answer(cat, minutes, seconds)
            if rule == reader.LATE:
                for name in ("feed_minutes", "bucket", "band", "level", "runs", "bound"):
                    out.setdefault(name, []).append(getattr(answer, name))
            for name in ("p6", "p16"):
                out.setdefault(f"{name}{suffix}", []).append(getattr(answer, name))
    return out


def write(folder: Path, out: Path, count: int = COUNT, seed: int = SEED) -> dict:
    """Answers ``count`` seeded queries from the table in ``folder`` into ``out``."""
    fitted, header = table.read(folder)
    asked = queries(count, seed)
    document = {
        "about": (
            "Queries and the answers of gerlines_predict.e1.reader; a reader in another language "
            "must give the same bound and level exactly and the same chances to the bit"
        ),
        "table": {
            "body_sha256": header["body"]["sha256"],
            "model_version": header.get("model_version"),
        },
        "seed": seed,
        "count": count,
        "queries": asked,
        "answers": answered(fitted, asked),
    }
    text = json.dumps(document, indent=None, sort_keys=True, separators=(",", ":")) + "\n"
    raw = text.encode("utf-8")
    if out.suffix == ".gz":
        raw = gzip.compress(raw, compresslevel=9, mtime=0)
    out.write_bytes(raw)
    return {"bytes": out.stat().st_size, "sha256": table.sha256_of(out)}


def load(path: Path) -> dict:
    raw = path.read_bytes()
    if path.suffix == ".gz":
        raw = gzip.decompress(raw)
    return json.loads(raw)

"""Seeded query vectors for format version 2 with the Python reader's answers, the parity check for
a TypeScript reader, and the synthetic table they are answered from.

The committed fixture (``tests/fixtures/e1-v2/``) is built from seeded counts through the real fit
path (:func:`curves.curves_of`: joining thin keys, pool adjacent violators, filling), not from the
archive, so it carries no third-party data. It reaches every branch of the reader: a group cell
with too few runs that answers from its bucket cell, a cell whose questions were all cancelled (no
bound and no chance under DB's rule, a certain chance under the default rule), keys without a
question inside the keys, thin keys joined, raw values that fall and are pooled, and feed delays
beyond both ends of the keys (the bound shifted, the chances held).
"""

import gzip
import json
from pathlib import Path

import numpy as np

from gerlines_predict.e1 import curve_reader, curves, keys
from gerlines_predict.e1.vectors import CATEGORIES, MINUTE_EDGES, SECOND_EDGES

SEED = 20261114
COUNT = 10_000
THIN_CELL = (2, 4)
CANCELLED_CELL = (0, 4)


def synthetic(seed: int = SEED) -> curves.Table:
    rng = np.random.default_rng(seed)
    shape = (curves.CELLS, curves.KEYS)
    observed = np.zeros(shape, dtype=np.int64)
    cancelled = np.zeros(shape, dtype=np.int64)
    late6 = np.zeros(shape, dtype=np.int64)
    late16 = np.zeros(shape, dtype=np.int64)
    finals = np.zeros((*shape, curves.FINALS), dtype=np.int64)
    key_runs = np.zeros(shape, dtype=np.int64)
    cell_runs = np.zeros(curves.CELLS, dtype=np.int64)
    for row, (level, group, bucket) in enumerate(curves.row_keys()):
        cell = None if level == 0 else (group, bucket)
        for index in range(curves.KEYS):
            k = index + curves.KEY_LOW
            weight = np.exp(-abs(k) / (4.0 + bucket))
            n = int(rng.poisson(4000 * weight)) if rng.random() > 0.08 else 0
            if n == 0:
                continue
            shift = rng.normal(0.5 + bucket - 0.15 * k, 1.5)
            spread = 1.5 + 2.0 * bucket + 0.05 * abs(k)
            final = np.rint(k + rng.normal(shift, spread, n)).astype(np.int64)
            final = np.clip(final, curves.FINAL_LOW, curves.FINAL_HIGH)
            dropped = int(rng.integers(0, n // 12 + 1))
            if cell == CANCELLED_CELL:
                final, dropped = final[:0], n
            observed[row, index] = final.size
            cancelled[row, index] = dropped
            late6[row, index] = int((final >= 6).sum())
            late16[row, index] = int((final >= 16).sum())
            np.add.at(finals[row, index], final - curves.FINAL_LOW, 1)
            key_runs[row, index] = max(1, (final.size + dropped) // int(rng.integers(3, 40)))
        cell_runs[row] = 10 if cell == THIN_CELL else max(20, int(key_runs[row].sum() // 2))
    counts = curves.Counts(observed, cancelled, late6, late16, finals, key_runs, cell_runs)
    meta = {
        "model_version": "e1v2-synthetic",
        "fit": {"synthetic": True, "seed": seed, "known_at": "2025-01-01T03:00:00+00:00"},
        "source": {"id": "synthetic", "licence": "none", "credit": "seeded counts, no data"},
    }
    return curves.curves_of(counts, meta)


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
        kind = rng.integers(0, 4)
        if kind == 0:
            seconds.append(int(SECOND_EDGES[rng.integers(0, len(SECOND_EDGES))]))
        elif kind == 1:
            seconds.append(int(rng.integers(-60 * 20, 60 * 65)))
        elif kind == 2:
            edge = int(rng.choice([-16, -15, -14, 59, 60, 61]))
            seconds.append(60 * edge + int(rng.integers(-59, 60)))
        else:
            seconds.append(int(rng.integers(-60 * 200, 60 * 300)))
    return {"category": category, "minutes_ahead": minutes, "feed_delay_s": seconds}


def answered(stored: curves.Stored, asked: dict[str, list]) -> dict[str, list]:
    out: dict[str, list] = {}
    for rule in (curve_reader.LATE, curve_reader.VOID):
        read = curve_reader.CurveReader(stored, rule)
        suffix = "" if rule == curve_reader.LATE else "_void"
        for cat, minutes, seconds in zip(
            asked["category"], asked["minutes_ahead"], asked["feed_delay_s"], strict=True
        ):
            answer = read.answer(cat, minutes, seconds)
            if rule == curve_reader.LATE:
                for name in ("feed_minutes", "bucket", "key", "level", "runs", "bound"):
                    out.setdefault(name, []).append(getattr(answer, name))
            for name in ("p6", "p16"):
                out.setdefault(f"{name}{suffix}", []).append(getattr(answer, name))
    return out


def write(folder: Path, out: Path, count: int = COUNT, seed: int = SEED) -> dict:
    """Answers ``count`` seeded queries from the version 2 table in ``folder`` into ``out``."""
    stored = curves.read(folder)
    asked = queries(count, seed)
    document = {
        "about": (
            "Queries and the answers of gerlines_predict.e1.curve_reader (format version 2); a "
            "reader in another language must give the same bound, key and level exactly and the "
            "same chances to the bit"
        ),
        "table": {
            "body_sha256": stored.header["body"]["sha256"],
            "model_version": stored.header.get("model_version"),
        },
        "seed": seed,
        "count": count,
        "queries": asked,
        "answers": answered(stored, asked),
    }
    text = json.dumps(document, indent=None, sort_keys=True, separators=(",", ":")) + "\n"
    raw = text.encode("utf-8")
    if out.suffix == ".gz":
        raw = gzip.compress(raw, compresslevel=9, mtime=0)
    out.write_bytes(raw)
    return {"bytes": out.stat().st_size, "sha256": curves.sha256_of(out)}


def reach(stored: curves.Stored, asked: dict[str, list]) -> dict[str, int]:
    """How many queries reach each branch of the reader."""
    read = curve_reader.CurveReader(stored, curve_reader.VOID)
    out = dict.fromkeys(
        (
            "bucket_fallback",
            "unknown_category",
            "below_keys",
            "above_keys",
            "bound_missing",
            "void_missing",
            "filled_key",
        ),
        0,
    )
    questions = stored.values["questions"]
    for cat, minutes, seconds in zip(
        asked["category"], asked["minutes_ahead"], asked["feed_delay_s"], strict=True
    ):
        group = keys.group_of(cat)
        bucket = keys.bucket_of(minutes)
        own = curves.cell_row(group, bucket)
        row = read.row(group, bucket)
        f = keys.whole_minutes(seconds)
        answer = read.answer(cat, minutes, seconds)
        out["bucket_fallback"] += int(group is not None and row != own)
        out["unknown_category"] += int(group is None)
        out["below_keys"] += int(f < curves.KEY_LOW)
        out["above_keys"] += int(f > curves.KEY_HIGH)
        out["bound_missing"] += int(answer.bound is None)
        out["void_missing"] += int(answer.p6 is None)
        out["filled_key"] += int(questions[row][answer.key - curves.KEY_LOW] == 0)
    return out

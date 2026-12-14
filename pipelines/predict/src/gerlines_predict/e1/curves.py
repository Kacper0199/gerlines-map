"""E1 version 2: per cell, the chances and the bound as non-decreasing curves over the feed's
delay in whole minutes (docs/forecasting.md, E1 version 2; format version 2 in section 11).

Cells: the 5 minutes-ahead buckets (every category) and the 15 category group and bucket cells; a
group cell with fewer than ``MIN_RUNS`` runs answers from its bucket cell. Keys: every whole
minute of the feed's delay from ``KEY_LOW`` to ``KEY_HIGH``; a question outside them enters the end
key, its final delay shifted by the same amount for the bound (the error is kept) and taken as it
is for the chances. Inside a cell, keys with too few runs are joined first (:func:`pava.join_thin`),
then each output is made non-decreasing by pool adjacent violators: the chances of 6 and 16
minutes under the contract's rule (a cancelled stop counts as late) and under DB's rule (cancelled
stops left out), and the bound, the lower 0.8 quantile of the final delay. A key without a value
takes the nearest lower key's, else the nearest upper key's.

On disk a version is a folder with ``e1.json`` (the header) and ``e1.bin`` (the columns, little
endian, each starting at a multiple of 8 bytes): per row ``level``, ``group``, ``bucket``,
``answer``, ``runs``, ``observed``, ``cancelled``; per row and key ``p6_late``, ``p16_late``,
``p6_void``, ``p16_void`` (doubles, NaN where missing), ``bound`` (whole minutes, ``MISSING_BOUND``
where missing), ``questions`` and ``key_runs``. Two fits of the same window with the same code
write the same bytes.
"""

import hashlib
import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_predict.e1 import fit, keys, pava
from gerlines_predict.scorer import manifest, questions
from gerlines_predict.scorer.slices import CATEGORY_GROUPS

FORMAT = "gerlines-e1"
FORMAT_VERSION = 2
HEADER = "e1.json"
BODY = "e1.bin"
ALIGN = 8
KEY_LOW = -15
KEY_HIGH = 60
KEYS = KEY_HIGH - KEY_LOW + 1
FINAL_LOW = KEY_LOW - 16
FINAL_HIGH = KEY_HIGH + 61
FINALS = FINAL_HIGH - FINAL_LOW + 1
MIN_RUNS = keys.MIN_RUNS
CELLS = keys.BUCKET_ROWS + keys.GROUP_ROWS
LEVELS = ("bucket", "group_bucket")
MISSING_BOUND = -32768
CHANCES = ("p6_late", "p16_late", "p6_void", "p16_void")
ROW_COLUMNS: tuple[tuple[str, str], ...] = (
    ("level", "<u1"),
    ("group", "<u1"),
    ("bucket", "<u1"),
    ("answer", "<u2"),
    ("runs", "<u4"),
    ("observed", "<u4"),
    ("cancelled", "<u4"),
)
KEY_COLUMNS: tuple[tuple[str, str], ...] = (
    *((name, "<f8") for name in CHANCES),
    ("bound", "<i2"),
    ("questions", "<u4"),
    ("key_runs", "<u4"),
)
TYPED_ARRAYS = {
    "u1": "Uint8Array",
    "u2": "Uint16Array",
    "u4": "Uint32Array",
    "i2": "Int16Array",
    "f8": "Float64Array",
}
UINT32_MAX = 2**32 - 1


class TableError(ValueError):
    """The artefact is not a valid E1 table of format version 2."""


def cell_row(group: int | None, bucket: int) -> int:
    return bucket if group is None else keys.BUCKET_ROWS + group * len(keys.BUCKETS) + bucket


def row_keys() -> list[tuple[int, int, int]]:
    """``(level, group, bucket)`` of every row in table order; ``keys.NONE`` for no group."""
    out = [(0, keys.NONE, bucket) for bucket in range(len(keys.BUCKETS))]
    out += [(1, g, m) for g in range(len(keys.GROUPS)) for m in range(len(keys.BUCKETS))]
    return out


@dataclass
class Sums:
    histogram: list[pl.DataFrame] = field(default_factory=list)
    key_runs: list[pl.DataFrame] = field(default_factory=list)
    cell_runs: list[pl.DataFrame] = field(default_factory=list)
    counts: dict[str, int] = field(default_factory=lambda: dict.fromkeys(fit.COUNTS, 0))
    groups: list[pl.DataFrame] = field(default_factory=list)
    latest_outcome: datetime | None = None


def keyed(frame: pl.DataFrame) -> pl.DataFrame:
    f = keys.feed_minutes_expr()
    key = f.clip(KEY_LOW, KEY_HIGH)
    cancelled = pl.col("cancelled").fill_null(value=False)
    final = questions.whole(pl.col("final_delay_s"), 60)
    return frame.select(
        fit.berlin_day().alias("day"),
        pl.col("trip_id"),
        pl.col("category").cast(pl.String),
        pl.col("final_known_at"),
        keys.group_expr().alias("group"),
        keys.bucket_expr().alias("bucket"),
        key.cast(pl.Int32).alias("key"),
        cancelled.alias("cancelled"),
        pl.when(cancelled)
        .then(pl.lit(None, dtype=pl.Int32))
        .otherwise((final - (f - key)).clip(FINAL_LOW, FINAL_HIGH).cast(pl.Int32))
        .alias("final"),
        (~cancelled & (pl.col("final_delay_s") >= 360)).alias("late6"),
        (~cancelled & (pl.col("final_delay_s") >= 960)).alias("late16"),
    )


def shard_sums(frame: pl.DataFrame, sums: Sums, build: datetime) -> None:
    used, counts = fit.used_rows(frame, build)
    rows = keyed(used)
    for name, value in counts.items():
        sums.counts[name] += value
    cancelled = int(rows["cancelled"].sum())
    sums.counts["cancelled"] += cancelled
    sums.counts["observed"] += rows.height - cancelled
    sums.histogram.append(
        rows.group_by("group", "bucket", "key", "cancelled", "final", "late6", "late16").agg(
            pl.len().cast(pl.Int64).alias("count")
        )
    )
    grouped = rows.filter(pl.col("group").is_not_null())
    trips = pl.col("trip_id").n_unique().cast(pl.Int64).alias("runs")
    sums.key_runs.append(
        pl.concat(
            [
                grouped.group_by("day", "group", "bucket", "key").agg(trips),
                rows.group_by("day", "bucket", "key")
                .agg(trips)
                .with_columns(pl.lit(None, dtype=pl.Int32).alias("group"))
                .select("day", "group", "bucket", "key", "runs"),
            ]
        )
    )
    sums.cell_runs.append(
        pl.concat(
            [
                grouped.group_by("day", "group", "bucket").agg(trips),
                rows.group_by("day", "bucket")
                .agg(trips)
                .with_columns(pl.lit(None, dtype=pl.Int32).alias("group"))
                .select("day", "group", "bucket", "runs"),
            ]
        )
    )
    sums.groups.append(rows.group_by("category").agg(pl.len().cast(pl.Int64).alias("n")))
    latest = rows["final_known_at"].max() if rows.height else None
    if latest is not None and (sums.latest_outcome is None or latest > sums.latest_outcome):
        sums.latest_outcome = latest


def accumulate(
    files: Sequence[Path],
    days: Sequence[date],
    shards: int = fit.SHARDS,
    log: Callable[[str], None] = lambda _line: None,
) -> Sums:
    """Streams the files, keeping the rows whose Berlin service day is one of ``days``."""
    sums = Sums()
    wanted = sorted(set(days))
    build = fit.built_at(max(wanted))
    for path in files:
        scan = pl.scan_parquet(path).select(fit.COLUMNS)
        on_days = scan.filter(fit.berlin_day().is_in(wanted))
        other = scan.select(pl.len()).collect().item() - on_days.select(pl.len()).collect().item()
        sums.counts["other_day"] += other
        for shard in range(shards):
            part = on_days
            if shards > 1:
                part = on_days.filter(pl.col("trip_id").hash(seed=0) % shards == shard)
            shard_sums(part.collect(), sums, build)
        log(f"{path.name}: read")
    return sums


@dataclass(frozen=True)
class Counts:
    """Per row and key: observed and cancelled questions, observed late by 6 and 16 minutes, the
    histogram of the (shifted) final delay and the runs; per row the runs of the cell."""

    observed: np.ndarray
    cancelled: np.ndarray
    late6: np.ndarray
    late16: np.ndarray
    finals: np.ndarray
    key_runs: np.ndarray
    cell_runs: np.ndarray


def counts_of(sums: Sums) -> Counts:
    observed = np.zeros((CELLS, KEYS), dtype=np.int64)
    cancelled = np.zeros((CELLS, KEYS), dtype=np.int64)
    late6 = np.zeros((CELLS, KEYS), dtype=np.int64)
    late16 = np.zeros((CELLS, KEYS), dtype=np.int64)
    finals = np.zeros((CELLS, KEYS, FINALS), dtype=np.int64)
    key_runs = np.zeros((CELLS, KEYS), dtype=np.int64)
    cell_runs = np.zeros(CELLS, dtype=np.int64)
    histogram = (
        pl.concat(sums.histogram)
        .group_by("group", "bucket", "key", "cancelled", "final", "late6", "late16")
        .agg(pl.col("count").sum())
        .sort("group", "bucket", "key", "cancelled", "final", "late6", "late16", nulls_last=True)
    )
    for row in histogram.iter_rows(named=True):
        k = row["key"] - KEY_LOW
        targets = [cell_row(None, row["bucket"])]
        if row["group"] is not None:
            targets.append(cell_row(row["group"], row["bucket"]))
        for target in targets:
            if row["cancelled"]:
                cancelled[target, k] += row["count"]
                continue
            observed[target, k] += row["count"]
            late6[target, k] += row["count"] if row["late6"] else 0
            late16[target, k] += row["count"] if row["late16"] else 0
            finals[target, k, row["final"] - FINAL_LOW] += row["count"]
    runs = pl.concat(sums.key_runs).group_by("group", "bucket", "key").agg(pl.col("runs").sum())
    for row in runs.iter_rows(named=True):
        key_runs[cell_row(row["group"], row["bucket"]), row["key"] - KEY_LOW] += row["runs"]
    cells = pl.concat(sums.cell_runs).group_by("group", "bucket").agg(pl.col("runs").sum())
    for row in cells.iter_rows(named=True):
        cell_runs[cell_row(row["group"], row["bucket"])] += row["runs"]
    return Counts(observed, cancelled, late6, late16, finals, key_runs, cell_runs)


def filled(values: list[float | None]) -> list[float | None]:
    """Each missing value takes the nearest lower present one, else the nearest upper one."""
    out = list(values)
    last = None
    for index, value in enumerate(out):
        if value is None:
            out[index] = last
        else:
            last = value
    first = next((value for value in out if value is not None), None)
    return [first if value is None else value for value in out]


def share_curve(blocks: list[list[int]], top: np.ndarray, bottom: np.ndarray) -> list[float | None]:
    """Pool adjacent violators of ``top / bottom`` over the support blocks with a positive
    ``bottom``; the share of each key, filled."""
    used = [block for block in blocks if int(bottom[block].sum()) > 0]
    pooled = pava.pooled_shares(
        [int(top[block].sum()) for block in used], [int(bottom[block].sum()) for block in used]
    )
    values: list[float | None] = [None] * KEYS
    for t, b, positions in pooled:
        for position in positions:
            for key in used[position]:
                values[key] = t / b
    return filled(values)


def bound_curve(blocks: list[list[int]], finals: np.ndarray) -> list[int | None]:
    """Pool adjacent violators of the lower 0.8 quantile of the final delay over the support
    blocks with an observed stop; the bound of each key in whole minutes, filled."""
    used = [block for block in blocks if int(finals[block].sum()) > 0]
    pooled = pava.pooled_quantiles([finals[block].sum(axis=0) for block in used])
    values: list[int | None] = [None] * KEYS
    for index, _, positions in pooled:
        for position in positions:
            for key in used[position]:
                values[key] = index + FINAL_LOW
    return filled(values)


def support_blocks(counts: Counts, row: int) -> list[list[int]]:
    """The keys of a row holding a question, joined until each block has ``MIN_RUNS`` runs."""
    present = [k for k in range(KEYS) if counts.observed[row, k] + counts.cancelled[row, k] > 0]
    joined = pava.join_thin([int(counts.key_runs[row, k]) for k in present], MIN_RUNS)
    return [[present[position] for position in block] for block in joined]


@dataclass(frozen=True)
class Table:
    """The fitted curves and the counts behind them, rows in :func:`row_keys` order."""

    counts: Counts
    chances: dict[str, np.ndarray]
    bound: np.ndarray
    meta: dict = field(default_factory=dict)

    @property
    def answer(self) -> np.ndarray:
        out = np.arange(CELLS, dtype=np.int64)
        for row, (level, _, bucket) in enumerate(row_keys()):
            if level == 1 and self.counts.cell_runs[row] < MIN_RUNS:
                out[row] = cell_row(None, bucket)
        return out

    def columns(self) -> dict[str, np.ndarray]:
        rows = np.array(row_keys(), dtype=np.int64)
        c = self.counts
        return {
            "level": rows[:, 0],
            "group": rows[:, 1],
            "bucket": rows[:, 2],
            "answer": self.answer,
            "runs": c.cell_runs,
            "observed": c.observed.sum(axis=1),
            "cancelled": c.cancelled.sum(axis=1),
            **self.chances,
            "bound": self.bound,
            "questions": c.observed + c.cancelled,
            "key_runs": c.key_runs,
        }


def curves_of(counts: Counts, meta: dict) -> Table:
    """The curves of every row from the counts."""
    chances = {name: np.full((CELLS, KEYS), np.nan) for name in CHANCES}
    bound = np.full((CELLS, KEYS), MISSING_BOUND, dtype=np.int64)
    for row in range(CELLS):
        blocks = support_blocks(counts, row)
        obs, canc = counts.observed[row], counts.cancelled[row]
        for threshold, late in ((6, counts.late6[row]), (16, counts.late16[row])):
            for rule, top, bottom in (("late", canc + late, obs + canc), ("void", late, obs)):
                curve = share_curve(blocks, top, bottom)
                chances[f"p{threshold}_{rule}"][row] = [np.nan if v is None else v for v in curve]
        curve = bound_curve(blocks, counts.finals[row])
        bound[row] = [MISSING_BOUND if v is None else v for v in curve]
    return Table(counts, chances, bound, meta)


def layout() -> list[dict]:
    offset = 0
    out = []
    for name, dtype, length, shape in [
        *((n, d, CELLS, [CELLS]) for n, d in ROW_COLUMNS),
        *((n, d, CELLS * KEYS, [CELLS, KEYS]) for n, d in KEY_COLUMNS),
    ]:
        size = np.dtype(dtype).itemsize * length
        out.append(
            {
                "name": name,
                "dtype": dtype.lstrip("<"),
                "offset": offset,
                "length": length,
                "shape": shape,
                "bytes": size,
            }
        )
        offset += size + (-size) % ALIGN
    return out


def body_of(table: Table) -> bytes:
    values = table.columns()
    dtypes = dict((*ROW_COLUMNS, *KEY_COLUMNS))
    parts = []
    for place in layout():
        name = place["name"]
        dtype = np.dtype(dtypes[name])
        array = np.ascontiguousarray(values[name]).reshape(place["length"])
        if dtype.kind in "iu":
            info = np.iinfo(dtype)
            if array.min(initial=0) < info.min or array.max(initial=0) > info.max:
                msg = f"column {name} does not fit {dtypes[name]}"
                raise TableError(msg)
        raw = array.astype(dtype).tobytes()
        parts.append(raw + b"\x00" * ((-len(raw)) % ALIGN))
    return b"".join(parts)


NOTES = {
    "missing": (
        "a chance is NaN where its row holds no question for its rule (for void, no observed "
        f"stop); the bound is {MISSING_BOUND} where its row holds no observed stop; a missing "
        "value at the query's own row and key makes that answer missing"
    ),
    "outside_keys": (
        f"a feed delay below {KEY_LOW} or above {KEY_HIGH} whole minutes reads the end key: the "
        "chances as stored, the bound plus the distance from the end key"
    ),
    "monotone": (
        "within a row every chance and the bound are non-decreasing in the key by construction "
        "(pool adjacent violators), with no running maximum at read time"
    ),
    "doubles": "chances are stored as the IEEE double of one division of two integer sums",
}


def header_of(table: Table, body: bytes) -> dict:
    return {
        "format": FORMAT,
        "format_version": FORMAT_VERSION,
        "byte_order": "little",
        "body": {"file": BODY, "bytes": len(body), "sha256": hashlib.sha256(body).hexdigest()},
        "columns": [{**entry, "typed_array": TYPED_ARRAYS[entry["dtype"]]} for entry in layout()],
        "rows": CELLS,
        "row_order": (
            "5 bucket rows (bucket), then 15 group_bucket rows (5 + group * 5 + bucket); 255 marks "
            "no group; key columns are row-major, value[row * keys.size + key - keys.first_minute]"
        ),
        "levels": list(LEVELS),
        "groups": list(keys.GROUPS),
        "categories": dict(sorted(CATEGORY_GROUPS.items())),
        "buckets": [
            {"label": label, "upper_minutes": upper}
            for label, upper in zip(keys.BUCKETS, (*keys.BUCKET_UPPER, None), strict=True)
        ],
        "keys": {
            "first_minute": KEY_LOW,
            "last_minute": KEY_HIGH,
            "size": KEYS,
            "key": "the feed's delay in whole minutes truncated toward zero, clamped to the keys",
        },
        "min_runs": MIN_RUNS,
        "answer": (
            "the row that answers for a row: a group_bucket row with min_runs runs answers "
            "itself, else its bucket row; a bucket row answers itself"
        ),
        "rails": {"chance_low": 0.005, "chance_high": 0.995},
        "notes": NOTES,
        **table.meta,
    }


def canonical(document: dict) -> str:
    return json.dumps(document, indent=1, sort_keys=True, allow_nan=False) + "\n"


def sha256_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write(table: Table, folder: Path) -> dict[str, str]:
    folder.mkdir(parents=True, exist_ok=True)
    body = body_of(table)
    (folder / BODY).write_bytes(body)
    (folder / HEADER).write_text(canonical(header_of(table, body)), encoding="utf-8")
    return {name: sha256_of(folder / name) for name in (HEADER, BODY)}


META_KEYS = ("fit", "rules", "code", "model_version", "source")


@dataclass(frozen=True)
class Stored:
    """A table as read from disk: its columns by name and its header."""

    values: dict[str, np.ndarray]
    header: dict

    @property
    def answer(self) -> np.ndarray:
        return self.values["answer"]


def read(folder: Path) -> Stored:
    """The columns and header; refuses a body whose sha256 or layout differs from the header, a
    curve that falls, or stored answer rows that break the rule."""
    header = json.loads((folder / HEADER).read_text(encoding="utf-8"))
    if header.get("format") != FORMAT or header.get("format_version") != FORMAT_VERSION:
        msg = f"{folder}: not an E1 table of format version {FORMAT_VERSION}"
        raise TableError(msg)
    body = (folder / BODY).read_bytes()
    if hashlib.sha256(body).hexdigest() != header["body"]["sha256"]:
        msg = f"{folder / BODY}: sha256 differs from the header"
        raise TableError(msg)
    if header["rows"] != CELLS or header["keys"]["size"] != KEYS:
        msg = f"{folder}: {header['rows']} rows and {header['keys']['size']} keys"
        raise TableError(msg)
    values = {}
    for entry in header["columns"]:
        dtype = np.dtype("<" + entry["dtype"])
        array = np.frombuffer(body, dtype=dtype, count=entry["length"], offset=entry["offset"])
        values[entry["name"]] = array.reshape(entry["shape"])
    stored = np.stack([values[name] for name in ("level", "group", "bucket")], axis=1)
    if [tuple(int(v) for v in row) for row in stored] != row_keys():
        msg = f"{folder}: rows are not in the order of the format"
        raise TableError(msg)
    runs = values["runs"]
    for row, (level, _, bucket) in enumerate(row_keys()):
        expected = cell_row(None, bucket) if level == 1 and runs[row] < MIN_RUNS else row
        if int(values["answer"][row]) != expected:
            msg = f"{folder}: the stored answer rows break the rule of {MIN_RUNS} runs"
            raise TableError(msg)
    for name in (*CHANCES, "bound"):
        curve = values[name].astype(np.float64)
        if name == "bound":
            curve = np.where(values[name] == MISSING_BOUND, np.nan, curve)
        steps = np.diff(curve, axis=1)
        if np.any(steps[~np.isnan(steps)] < 0):
            msg = f"{folder}: {name} falls along the keys"
            raise TableError(msg)
    return Stored(values, header)


RULES = {
    **fit.RULES,
    "keys": (
        f"every whole minute of the feed's delay from {KEY_LOW} to {KEY_HIGH}; outside, the end "
        "key, with the final delay shifted by the same amount for the bound and as it is for "
        "the chances"
    ),
    "support": (
        f"keys with a question are joined to their thinner neighbour until each block holds "
        f"{MIN_RUNS} runs (runs summed over the keys joined); a group cell with fewer than "
        f"{MIN_RUNS} runs answers from its bucket cell"
    ),
    "monotone": (
        "weighted isotonic regression by pool adjacent violators per row and output: chances on "
        "the Brier loss (pooled share), the bound on the pinball loss at 0.8 (pooled lower 0.8 "
        "quantile of the final delay); a key without a value takes the nearest lower key's, else "
        "the nearest upper key's"
    ),
    "bound": "the lower empirical 0.8 quantile of the final delay in whole minutes",
    "chances": (
        "late by 6 and 16 minutes: final delay of 360 and 960 seconds or more; late rule: a "
        "cancelled stop counts as late (weights observed plus cancelled); void rule: cancelled "
        "stops left out (weights observed)"
    ),
}


def fitted(
    files: Sequence[Path],
    days: Sequence[date],
    describe: dict,
    shards: int = fit.SHARDS,
    log: Callable[[str], None] = lambda _line: None,
) -> tuple[Table, dict]:
    """The version 2 table of ``days`` from ``files`` and a fit report."""
    sums = accumulate(files, days, shards, log)
    if sums.latest_outcome is None:
        msg = "no row of the fit days holds an outcome"
        raise ValueError(msg)
    first, last = min(days), max(days)
    meta = {
        "model_version": f"e1v2-{first.isoformat()}_{last.isoformat()}",
        "fit": {
            "first_day": first.isoformat(),
            "last_day": last.isoformat(),
            "days": [day.isoformat() for day in sorted(days)],
            "service_day": "service_date_berlin (the scorer's service day)",
            "known_at": fit.built_at(last).isoformat(),
            "latest_outcome_used": sums.latest_outcome.isoformat(),
            "counts": dict(sums.counts),
            "inputs": [manifest.file_entry(path) for path in files],
            "sample": describe,
        },
        "rules": RULES,
        "code": {
            key: value
            for key, value in manifest.code_version().items()
            if key in {"package", "version", "commit", "package_files_changed"}
        },
        "source": describe.get("source"),
    }
    counts = counts_of(sums)
    for name in ("observed", "cancelled"):
        if getattr(counts, name).sum(axis=1).max(initial=0) > UINT32_MAX:
            msg = f"{name} exceeds 32 bits"
            raise TableError(msg)
    table = curves_of(counts, meta)
    shares = pl.concat(sums.groups).group_by("category").agg(pl.col("n").sum()).sort("category")
    report = {
        "counts": dict(sums.counts),
        "categories": {row["category"]: row["n"] for row in shares.iter_rows(named=True)},
        "blocks": block_report(counts),
    }
    return table, report


def block_report(counts: Counts) -> list[dict]:
    """Per row: its runs, questions, the support blocks (key ranges) and their runs."""
    out = []
    for row, (level, group, bucket) in enumerate(row_keys()):
        blocks = support_blocks(counts, row)
        out.append(
            {
                "row": row,
                "level": LEVELS[level],
                "group": None if group == keys.NONE else keys.GROUPS[group],
                "bucket": keys.BUCKETS[bucket],
                "runs": int(counts.cell_runs[row]),
                "questions": int((counts.observed[row] + counts.cancelled[row]).sum()),
                "support_blocks": [
                    [
                        block[0] + KEY_LOW,
                        block[-1] + KEY_LOW,
                        int(counts.key_runs[row, block].sum()),
                    ]
                    for block in blocks
                ],
            }
        )
    return out

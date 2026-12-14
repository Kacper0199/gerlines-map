"""The E1 table in memory and on disk.

On disk a version is a folder with ``e1.json`` (the header) and ``e1.bin`` (the columns). The
body is little-endian, each column starts at a multiple of 8 bytes and is zero-padded to it, so a
TypeScript reader maps every column straight into a typed array of the header's ``dtype`` at its
``offset``. ``ge`` is a matrix of ``rows`` by ``grid.size`` in row-major order: ``ge[r][k + 15]``
is the number of observed errors of row ``r`` at or above ``k`` whole minutes, for ``k`` from -15
to +60. The header holds the keys, the minute grid, the fit window, the row counts and the sha256
of the inputs and of the body; nothing in it depends on the clock, so two fits of the same window
with the same code write the same bytes.
"""

import hashlib
import json
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_predict.e1 import keys
from gerlines_predict.scorer.slices import CATEGORY_GROUPS

FORMAT = "gerlines-e1"
FORMAT_VERSION = 1
HEADER = "e1.json"
BODY = "e1.bin"
ALIGN = 8
COLUMNS: tuple[tuple[str, str, int], ...] = (
    ("level", "<u1", 1),
    ("group", "<u1", 1),
    ("bucket", "<u1", 1),
    ("band", "<u1", 1),
    ("answer", "<u2", 1),
    ("runs", "<u4", 1),
    ("observed", "<u4", 1),
    ("cancelled", "<u4", 1),
    ("ge", "<u4", keys.GRID),
)
UINT32_MAX = 2**32 - 1
NOTES = {
    "missing": (
        "a value missing at the row of the query's own band (no observed error for the bound, no "
        "question for a chance) makes that whole answer missing; a lower band whose value is "
        "missing is skipped by the running maximum"
    ),
    "monotone_bias": (
        "the running maximum (reader rule 5) is biased upward where the table falls across a band "
        "edge. Measured on the WP-16.3a backtest (fold tables fitted on 2025-10-27 to 11-08, 11-15 "
        "and 11-29, 21 test days): it changed the chance of 6 minutes on 1.76 % of test pairs and "
        "raised it by 3.2 points on average; on those pairs the held value was 98.7 %, the "
        "observed share 96.6 %, the raw table 95.6 %; S-Bahn, 61 to 120 minutes ahead, feed "
        "delay 16 to 20 minutes: held 94.3 %, observed 73.8 %. The rule stays in format version 1; "
        "the next fit "
        "replaces it (docs/forecasting.md, Before the next fit)"
    ),
    "integers": "counts reach 2**32 - 1; 5 * observed needs 64-bit or double arithmetic",
}


class TableError(ValueError):
    """The artefact is not a valid E1 table."""


@dataclass(frozen=True)
class Table:
    """Counts per row (``keys.row_keys`` order) and the fit's description."""

    runs: np.ndarray
    observed: np.ndarray
    cancelled: np.ndarray
    ge: np.ndarray
    meta: dict = field(default_factory=dict)

    @property
    def answer(self) -> np.ndarray:
        return answer_rows(self.runs)

    def columns(self) -> dict[str, np.ndarray]:
        rows = np.array(keys.row_keys(), dtype=np.int64)
        return {
            "level": rows[:, 0],
            "group": rows[:, 1],
            "bucket": rows[:, 2],
            "band": rows[:, 3],
            "answer": self.answer,
            "runs": self.runs,
            "observed": self.observed,
            "cancelled": self.cancelled,
            "ge": self.ge,
        }


def answer_rows(runs: np.ndarray, min_runs: int = keys.MIN_RUNS) -> np.ndarray:
    """The row that answers for each row: itself from ``min_runs`` runs, else its parent's
    answer; a bucket answers with any count."""
    out = np.zeros(keys.ROWS, dtype=np.int64)
    for row in range(keys.ROWS):
        current = row
        while runs[current] < min_runs and keys.parent(current) is not None:
            current = keys.parent(current)
        out[row] = current
    return out


def from_counts(histogram: pl.DataFrame, runs: dict[str, pl.DataFrame], meta: dict) -> Table:
    """The table from summed counts. ``histogram``: ``group`` (null outside the three groups),
    ``bucket``, ``band``, ``error`` (whole minutes clipped to one minute beyond each end of the
    grid), ``cancelled`` and ``count``; ``runs``: per level (``bucket``, ``group_bucket``,
    ``group_bucket_band``) a frame of its key columns and ``runs``."""
    row_of = {key[1:]: index for index, key in enumerate(keys.row_keys())}
    observed = np.zeros(keys.ROWS, dtype=np.int64)
    cancelled = np.zeros(keys.ROWS, dtype=np.int64)
    at = np.zeros((keys.ROWS, keys.GRID + 2), dtype=np.int64)
    for row in histogram.iter_rows(named=True):
        group = keys.NONE if row["group"] is None else row["group"]
        targets = [row_of[(keys.NONE, row["bucket"], keys.NONE)]]
        if group != keys.NONE:
            targets += [
                row_of[(group, row["bucket"], keys.NONE)],
                row_of[(group, row["bucket"], row["band"])],
            ]
        for target in targets:
            if row["cancelled"]:
                cancelled[target] += row["count"]
            else:
                observed[target] += row["count"]
                at[target, row["error"] - (keys.GRID_LOW - 1)] += row["count"]
    tail = np.cumsum(at[:, ::-1], axis=1)[:, ::-1]
    ge = tail[:, 1 : keys.GRID + 1]
    counted = np.zeros(keys.ROWS, dtype=np.int64)
    for level, frame in runs.items():
        for row in frame.iter_rows(named=True):
            key = (
                keys.NONE if level == "bucket" else row["group"],
                row["bucket"],
                row["band"] if level == "group_bucket_band" else keys.NONE,
            )
            counted[row_of[key]] += row["runs"]
    for name, values in (("observed", observed), ("cancelled", cancelled), ("ge", ge)):
        if values.max(initial=0) > UINT32_MAX:
            msg = f"{name} exceeds 32 bits; the format holds counts up to {UINT32_MAX}"
            raise TableError(msg)
    return Table(counted, observed, cancelled, ge, meta)


def layout() -> list[dict]:
    offset = 0
    out = []
    for name, dtype, width in COLUMNS:
        length = keys.ROWS * width
        size = np.dtype(dtype).itemsize * length
        shape = [keys.ROWS, width] if width > 1 else [keys.ROWS]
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


TYPED_ARRAYS = {"u1": "Uint8Array", "u2": "Uint16Array", "u4": "Uint32Array"}


def body_of(table: Table) -> bytes:
    parts = []
    values = table.columns()
    for (name, dtype, width), place in zip(COLUMNS, layout(), strict=True):
        array = np.ascontiguousarray(values[name], dtype=np.int64)
        if array.min(initial=0) < 0 or array.max(initial=0) > np.iinfo(np.dtype(dtype)).max:
            msg = f"column {name} does not fit {dtype}"
            raise TableError(msg)
        raw = array.reshape(keys.ROWS * width).astype(dtype).tobytes()
        parts.append(raw + b"\x00" * ((-len(raw)) % ALIGN))
        if len(raw) != place["bytes"]:
            raise TableError(name)
    return b"".join(parts)


def header_of(table: Table, body: bytes) -> dict:
    return {
        "format": FORMAT,
        "format_version": FORMAT_VERSION,
        "byte_order": "little",
        "body": {"file": BODY, "bytes": len(body), "sha256": hashlib.sha256(body).hexdigest()},
        "columns": [{**entry, "typed_array": TYPED_ARRAYS[entry["dtype"]]} for entry in layout()],
        "rows": keys.ROWS,
        "row_order": (
            "5 bucket rows (bucket), then 15 group_bucket rows (group * 5 + bucket), then 60 "
            "group_bucket_band rows ((group * 5 + bucket) * 4 + band); 255 marks no group or band"
        ),
        "levels": list(keys.LEVELS),
        "groups": list(keys.GROUPS),
        "categories": dict(sorted(CATEGORY_GROUPS.items())),
        "buckets": [
            {"label": label, "upper_minutes": upper}
            for label, upper in zip(keys.BUCKETS, (*keys.BUCKET_UPPER, None), strict=True)
        ],
        "bands": [
            {"label": label, "upper_minutes": upper}
            for label, upper in zip(keys.BANDS, (*keys.BAND_UPPER, None), strict=True)
        ],
        "grid": {
            "first_minute": keys.GRID_LOW,
            "last_minute": keys.GRID_HIGH,
            "size": keys.GRID,
            "ge": "ge[row][k - first_minute]: observed errors of the row at or above k minutes",
        },
        "min_runs": keys.MIN_RUNS,
        "answer": (
            "the row that answers for a row: itself from min_runs runs, else its parent's answer "
            "(group_bucket_band to group_bucket to bucket); a bucket answers with any count"
        ),
        "notes": NOTES,
        **table.meta,
    }


def canonical(document: dict) -> str:
    return json.dumps(document, indent=1, sort_keys=True, allow_nan=False) + "\n"


def write(table: Table, folder: Path) -> dict[str, str]:
    """Writes ``e1.bin`` and ``e1.json`` into ``folder``; returns their sha256."""
    folder.mkdir(parents=True, exist_ok=True)
    body = body_of(table)
    (folder / BODY).write_bytes(body)
    (folder / HEADER).write_text(canonical(header_of(table, body)), encoding="utf-8")
    return {name: sha256_of(folder / name) for name in (HEADER, BODY)}


def sha256_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(folder: Path) -> tuple[Table, dict]:
    """The table and its header; refuses a body whose sha256, size or layout differs from the
    header, or a stored answer that breaks the rule."""
    header = json.loads((folder / HEADER).read_text(encoding="utf-8"))
    if header.get("format") != FORMAT or header.get("format_version") != FORMAT_VERSION:
        msg = f"{folder}: not an E1 table of format version {FORMAT_VERSION}"
        raise TableError(msg)
    body = (folder / BODY).read_bytes()
    if hashlib.sha256(body).hexdigest() != header["body"]["sha256"]:
        msg = f"{folder / BODY}: sha256 differs from the header"
        raise TableError(msg)
    if header["rows"] != keys.ROWS or header["grid"]["size"] != keys.GRID:
        msg = f"{folder}: {header['rows']} rows and a grid of {header['grid']['size']}"
        raise TableError(msg)
    values = {}
    for entry in header["columns"]:
        dtype = np.dtype("<" + entry["dtype"])
        array = np.frombuffer(body, dtype=dtype, count=entry["length"], offset=entry["offset"])
        values[entry["name"]] = array.astype(np.int64).reshape(entry["shape"])
    stored = np.stack([values[name] for name in ("level", "group", "bucket", "band")], axis=1)
    if [tuple(int(v) for v in row) for row in stored] != keys.row_keys():
        msg = f"{folder}: rows are not in the order of the format"
        raise TableError(msg)
    meta = {name: value for name, value in header.items() if name in META_KEYS}
    table = Table(values["runs"], values["observed"], values["cancelled"], values["ge"], meta)
    if not np.array_equal(table.answer, values["answer"]):
        msg = f"{folder}: the stored answer rows break the rule of {keys.MIN_RUNS} runs"
        raise TableError(msg)
    return table, header


META_KEYS = ("fit", "rules", "code", "model_version", "source")

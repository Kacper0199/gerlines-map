"""The sums of a run on disk: written when the examples are read, before any table is rendered,
so a failure in rendering is rerun from them (``--from-sums``) instead of from the examples.

A folder holds, per block, the sums, medians and trip counts of each slice as Parquet, the run's
counts as ``tally.json`` and the leak counts as ``leaks.parquet``, ``code.json`` and
``fingerprint.json``: the command's arguments, the input files with their sha256, and every file
of the folder with its sha256 and a digest per column. Sums are read back only for the same
arguments and inputs, and only when every file and column is the one written, every count column
an integer without gaps; the code may differ (a rendering fix), and the manifest
records both versions.
"""

import hashlib
import json
from dataclasses import fields
from pathlib import Path

import polars as pl

from gerlines_predict.scorer import engine, run
from gerlines_predict.scorer.manifest import sha256

KINDS = ("sums", "medians", "trips")
FINGERPRINT = "fingerprint.json"
LEAK_SCHEMA = {"bucket": pl.String, "pairs": pl.Int64, "equal": pl.Int64}
COUNTS = {"count", "error", "trips", "pairs", "equal"}
COMMAND = ("arguments", "inputs")


class SumsError(ValueError):
    """The sums do not belong to this command, or were changed after they were written."""


def canonical(document: dict) -> str:
    return json.dumps(document, indent=1, sort_keys=True, default=str) + "\n"


def column_digest(series: pl.Series) -> str:
    digest = hashlib.sha256(str(series.dtype).encode())
    if series.dtype.is_numeric() and series.null_count() == 0:
        digest.update(series.to_numpy().tobytes())
    else:
        digest.update("\x1f".join("" if v is None else str(v) for v in series.to_list()).encode())
    return digest.hexdigest()


def parquet_files(folder: Path) -> list[Path]:
    return sorted(path for path in folder.rglob("*.parquet"))


def file_entry(folder: Path, path: Path) -> dict:
    entry = {"sha256": sha256(path)}
    if path.suffix == ".parquet":
        frame = pl.read_parquet(path)
        entry["columns"] = {name: column_digest(frame[name]) for name in frame.columns}
    return entry


def save(
    folder: Path, parts: dict[str, engine.Partial], tally: run.Tally, print_: dict, code: dict
) -> None:
    """Writes the parts, the counts and the code version of a run into ``folder``, then the
    fingerprint with every file's sha256 and column digests."""
    folder.mkdir(parents=True, exist_ok=True)
    for block, partial in parts.items():
        for kind in KINDS:
            frames: dict[str, pl.DataFrame] = getattr(partial, kind)
            target = folder / block / kind
            target.mkdir(parents=True, exist_ok=True)
            for name, frame in frames.items():
                frame.write_parquet(target / f"{name}.parquet")
    counts = {
        item.name: getattr(tally, item.name)
        for item in fields(tally)
        if item.name not in {"leaks", "seen_days"}
    }
    counts["seen_days"] = sorted(tally.seen_days)
    (folder / "tally.json").write_text(canonical(counts), encoding="utf-8")
    leaks = pl.concat(tally.leaks) if tally.leaks else pl.DataFrame(schema=LEAK_SCHEMA)
    leaks.write_parquet(folder / "leaks.parquet")
    (folder / "code.json").write_text(canonical(code), encoding="utf-8")
    written = [*parquet_files(folder), folder / "tally.json", folder / "code.json"]
    files = {path.relative_to(folder).as_posix(): file_entry(folder, path) for path in written}
    (folder / FINGERPRINT).write_text(canonical({**print_, "files": files}), encoding="utf-8")


def code_of(folder: Path) -> dict:
    return json.loads((folder / "code.json").read_text(encoding="utf-8"))


def differences(written: dict, expected: dict) -> list[str]:
    out = []
    for key in sorted(set(written) | set(expected)):
        mine, theirs = written.get(key), expected.get(key)
        if mine == theirs:
            continue
        if isinstance(mine, dict) and isinstance(theirs, dict):
            out += [
                f"{key}.{inner}"
                for inner in sorted(set(mine) | set(theirs))
                if mine.get(inner) != theirs.get(inner)
            ]
        else:
            out.append(key)
    return out


def is_count(name: str) -> bool:
    return engine.is_stat(name) or name in COUNTS


def check_columns(name: str, frame: pl.DataFrame) -> None:
    """Every count column is a 64-bit integer without nulls; names the file and column."""
    for column, dtype in frame.schema.items():
        if not is_count(column):
            continue
        if dtype != pl.Int64:
            series = frame[column]
            bad = ""
            if dtype.is_float():
                bad = f", {series.is_infinite().sum() + series.is_nan().sum()} values not finite"
            msg = f"sums file {name}, column {column}: {dtype}, not Int64{bad}"
            raise SumsError(msg)
        if frame[column].null_count():
            msg = f"sums file {name}, column {column}: {frame[column].null_count()} nulls"
            raise SumsError(msg)


def check_file(folder: Path, name: str, entry: dict) -> None:
    """The file is the one written: its sha256, else the first column whose digest changed."""
    path = folder / name
    if not path.exists():
        msg = f"sums file {name} is missing"
        raise SumsError(msg)
    if path.suffix == ".parquet":
        frame = pl.read_parquet(path)
        check_columns(name, frame)
        if sorted(frame.columns) != sorted(entry["columns"]):
            msg = f"sums file {name}: columns {frame.columns}, written {sorted(entry['columns'])}"
            raise SumsError(msg)
        for column in frame.columns:
            if column_digest(frame[column]) != entry["columns"][column]:
                msg = f"sums file {name}, column {column}: changed after it was written"
                raise SumsError(msg)
    if sha256(path) != entry["sha256"]:
        msg = f"sums file {name}: sha256 differs from the one written"
        raise SumsError(msg)


def verify(folder: Path, print_: dict) -> None:
    """Raises :class:`SumsError` unless the folder was written by this command from these files
    and holds exactly the files written, unchanged."""
    written = json.loads((folder / FINGERPRINT).read_text(encoding="utf-8"))
    command = {key: written.get(key) for key in COMMAND}
    differ = differences(command, json.loads(canonical(print_)))
    if differ:
        msg = f"the sums in {folder} were made by another command or from other files: {differ}"
        raise SumsError(msg)
    files = written.get("files", {})
    present = {path.relative_to(folder).as_posix() for path in parquet_files(folder)}
    extra = sorted(present - set(files))
    if extra:
        msg = f"sums folder {folder} holds files not written with it: {extra}"
        raise SumsError(msg)
    for name, entry in sorted(files.items()):
        check_file(folder, name, entry)


def load(folder: Path, print_: dict) -> tuple[dict[str, engine.Partial], run.Tally]:
    """The parts and counts saved in ``folder``, after :func:`verify`."""
    verify(folder, print_)
    parts = {}
    for block in sorted(path.name for path in folder.iterdir() if path.is_dir()):
        loaded = {
            kind: {
                path.stem: pl.read_parquet(path)
                for path in sorted((folder / block / kind).glob("*.parquet"))
            }
            for kind in KINDS
        }
        parts[block] = engine.Partial(**loaded)
    counts = json.loads((folder / "tally.json").read_text(encoding="utf-8"))
    counts["seen_days"] = set(counts["seen_days"])
    leaks = pl.read_parquet(folder / "leaks.parquet")
    return parts, run.Tally(**counts, leaks=[leaks])

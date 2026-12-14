"""The run manifest and deterministic output files.

A manifest names everything a result depends on: the code (package version, git commit and
whether the package's files differ from it), the inputs and artefacts (bytes and sha256), the
window and the days it excludes with their reasons, the question rules, the bootstrap seed and
replicates, and the row counts. Outputs carry no clock time, so a rerun of the same manifest
writes the same bytes; timings go to standard error only.
"""

import hashlib
import json
import math
import platform
import subprocess
from collections.abc import Sequence
from datetime import date
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_predict import __version__

PACKAGE = Path(__file__).resolve().parents[3]


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as body:
        for chunk in iter(lambda: body.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def file_entry(path: Path) -> dict:
    return {"name": path.name, "bytes": path.stat().st_size, "sha256": sha256(path)}


def git(*args: str) -> str | None:
    try:
        done = subprocess.run(  # noqa: S603
            ["git", *args],  # noqa: S607
            cwd=PACKAGE,
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout.strip()


def code_version() -> dict:
    status = git("status", "--porcelain", "--", ".")
    return {
        "package": "gerlines-predict",
        "version": __version__,
        "commit": git("rev-parse", "HEAD"),
        "package_files_changed": None if status is None else bool(status),
        "python": platform.python_version(),
        "polars": pl.__version__,
        "numpy": np.__version__,
    }


def excluded_days(excluded: dict[date, list[str]]) -> list[dict]:
    return [{"day": day.isoformat(), "reasons": reasons} for day, reasons in excluded.items()]


def build(profile: str, inputs: Sequence[Path], sections: dict, code: dict) -> dict:
    """The manifest: profile, the code version read when the run started, input files, then
    ``sections`` (artefacts, window, rules, bootstrap, counts)."""
    return {
        "profile": profile,
        "code": code,
        "inputs": [file_entry(path) for path in inputs],
        **sections,
    }


class NonFiniteError(ValueError):
    """A number that is not finite reached the writer."""


def step(path: str, key: str) -> str:
    return f"{path}.{key}" if path else key


def non_finite(value, path: str = "") -> str | None:
    """The path of the first infinite or NaN number in ``value``; a row of a table is named by
    its cell's labels."""
    if isinstance(value, float):
        return None if math.isfinite(value) else path or "<document>"
    if isinstance(value, dict):
        for key, item in value.items():
            found = non_finite(item, step(path, str(key)))
            if found:
                return found
    if isinstance(value, list | tuple):
        for index, item in enumerate(value):
            name = str(index)
            if isinstance(item, dict) and isinstance(item.get("cell"), dict):
                name = ", ".join(map(str, item["cell"].values())) or "all"
            found = non_finite(item, f"{path}[{name}]")
            if found:
                return found
    return None


def dumps(document: dict) -> str:
    """The document as JSON; raises :class:`NonFiniteError` naming the cell and field when a
    number is infinite or NaN (a value that cannot be computed is written as null with its
    reason, by the code that computes it)."""
    found = non_finite(document)
    if found:
        msg = f"a non-finite number would be written at {found}; it must be null with its reason"
        raise NonFiniteError(msg)
    return json.dumps(document, indent=1, sort_keys=True, allow_nan=False, default=str) + "\n"


def write(folder: Path, report: dict, manifest_: dict, extra: dict[str, str] | None = None) -> dict:
    """Writes ``manifest.json``, ``report.json`` and the extra text files; returns their
    sha256."""
    folder.mkdir(parents=True, exist_ok=True)
    files = {"manifest.json": dumps(manifest_), "report.json": dumps(report), **(extra or {})}
    hashes = {}
    for name, text in files.items():
        path = folder / name
        path.write_text(text, encoding="utf-8")
        hashes[name] = sha256(path)
    return hashes

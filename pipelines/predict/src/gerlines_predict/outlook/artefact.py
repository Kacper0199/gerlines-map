"""Reports and served artefacts of the outlook producers, written without clock time so a rerun
on the same inputs gives the same bytes (the model registry pins a served file by its sha256)."""

import json
import math
from pathlib import Path

from gerlines_predict.scorer import manifest

PRECISION = 10


def canonical(value):
    """The value with every float at ten significant figures: sums of floats taken in parallel
    differ in their last bits from run to run, and a report's bytes must not."""
    if isinstance(value, float):
        return float(f"{value:.{PRECISION}g}") if math.isfinite(value) else value
    if isinstance(value, dict):
        return {key: canonical(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [canonical(item) for item in value]
    return value


def write_json(path: Path, document: dict) -> str:
    """A report, indented and key-sorted, floats at ten significant figures; returns its sha256."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(manifest.dumps(canonical(document)), encoding="utf-8")
    return manifest.sha256(path)


def file_entry(path: Path, name: str) -> dict:
    return {"file": name, "sha256": manifest.sha256(path)}


def served_text(document: dict) -> str:
    found = manifest.non_finite(document)
    if found:
        msg = f"a non-finite number would be served at {found}"
        raise manifest.NonFiniteError(msg)
    return json.dumps(document, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n"


def write_served(target: Path, relative: str, document: dict) -> dict:
    """A served artefact below ``target`` at the registry's relative path, compact, keys sorted."""
    path = target / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(served_text(document), encoding="utf-8")
    return {"path": relative, "bytes": path.stat().st_size, "sha256": manifest.sha256(path)}

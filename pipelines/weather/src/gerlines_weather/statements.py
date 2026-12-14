"""The served artefact of weather against delay (docs/weather-delay.md).

It holds the statements the method allows, each in its fixed sentence with its numbers at the
precision of the method note, the primary bins that are not shown with the gates each fails, the
exploratory classes, the window, the row counts and the sha256 of every file read. It is written
from the pipeline's own outputs only (``<curves>/curves.csv``, ``<curves>/run.json``,
``plan/plan.json``; ``<curves>`` is ``curves`` or the pooled ``curves-second-year``), carries no
time stamp, and is checked against ``weather_delay.schema.json``
before it is written, so a rerun on the same files gives the same bytes.

Differences are in more late arrivals per 100 arrivals (percentage points), rounded to one decimal
as the note gives them; the Holm p-value keeps two significant digits; effective days and
effective episodes stay as the curve table holds them. A statement is written only for a row the
table marks ``allowed``, of the primary set, with a fixed wording for its bin and its reference
bin; an allowed row without one stops the command, so no new sentence is ever made up here.
"""

import csv
import hashlib
import json
import os
import tempfile
from importlib import resources
from pathlib import Path

from gerlines_weather.curves import GATES, PLACEBO_SHIFT
from gerlines_weather.sources import BY_NAME, PRIMARY_BINS
from gerlines_weather.validate import validate

FORMAT = "gerlines-weather-delay"
FORMAT_VERSION = 1
MODEL = {"id": "weather-delay", "version": 2}
FILE_NAME = "weather-delay.json"
SERVED_MODE = 0o644
CURVES = "curves"
LABEL = "An association in past data, not a forecast and not a cause."
UNIT = "more late arrivals per 100 arrivals"
OUTCOME_SECONDS = 360
SCOPE = "DE"

GATE_IDS = {name: ("minimum_sample" if name == "shown" else name) for name in GATES}
GROUP_WORDS = {"long_distance": "long-distance", "regional": "regional", "sbahn": "S-Bahn"}
STRATA_WORDS = {"half-month": "half month", "month": "month"}
WEATHER_WORDS = {
    ("temperature", "30 and above"): "30 °C or more",
    ("precipitation", "5 to 14.9"): "5 to 14.9 mm of rain",
    ("snow", "5 to 14"): "5 to 14 cm of snow",
}
REFERENCE_WORDS = {
    ("temperature", "10 to 15"): "hours with 10 to 15 °C",
    ("precipitation", "dry"): "dry hours",
    ("snow", "none"): "hours without snow",
}
MARKS = {
    ("temperature", "30 and above"): "three summers, 2024 to 2026",
    ("precipitation", "5 to 14.9"): "one year, 2025-11-03 to 2026-10-31",
    ("snow", "5 to 14"): "three winters, most of it January to February 2026",
}
EXPLORATORY = (
    "laender",
    "late16",
    "late6_or_cancelled",
    "cancelled",
    "median",
    "bins_outside_the_primary_set",
    "gust_24h",
    "snow_next",
)
GATE = "diff_late6_adjusted"


def schema() -> dict:
    """The JSON Schema of format version 1."""
    text = (
        resources.files("gerlines_weather")
        .joinpath("weather_delay.schema.json")
        .read_text(encoding="utf-8")
    )
    return json.loads(text)


def points(fraction: float) -> float:
    """A share difference as more late arrivals per 100, to one decimal; never minus zero."""
    return float(f"{fraction * 100:.1f}") + 0.0


def two_digits(p: float) -> float:
    return float(f"{p:.1e}")


def _rows(folder: Path, curves: str) -> list[dict[str, str]]:
    with (folder / curves / "curves.csv").open(encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle))


def _flag(text: str) -> bool:
    if text not in {"true", "false"}:
        msg = f"expected true or false, got {text!r}"
        raise ValueError(msg)
    return text == "true"


def _bin(variable: str, label: str) -> dict:
    labels = BY_NAME[variable].bin_labels
    return {"index": labels.index(label), "label": label}


def _base(row: dict[str, str]) -> dict:
    variable = row["variable"]
    return {
        "id": f"{SCOPE}.{row['group']}.{variable}.{row['bin']}",
        "scope": SCOPE,
        "group": row["group"],
        "variable": variable,
        "unit": row["unit"],
        "bin": _bin(variable, row["bin_label"]),
        "reference": _bin(variable, row["reference_bin"]),
    }


def _primary(row: dict[str, str]) -> bool:
    return (
        row["scope"] == SCOPE
        and _flag(row["primary"])
        and int(row["bin"]) in PRIMARY_BINS.get(row["variable"], ())
    )


def _words(row: dict[str, str]) -> tuple[str, str]:
    key = (row["variable"], row["bin_label"])
    reference = (row["variable"], row["reference_bin"])
    if key not in WEATHER_WORDS or reference not in REFERENCE_WORDS:
        msg = (
            f"no fixed wording for {row['variable']} {row['bin_label']}"
            f" against {row['reference_bin']}"
        )
        raise ValueError(msg)
    return WEATHER_WORDS[key], REFERENCE_WORDS[reference]


def _sentence(row: dict[str, str], estimate: float, strata: str) -> str:
    weather, reference = _words(row)
    return (
        f"In hours with {weather} at the nearest DWD station, {estimate} more in 100"
        f" {GROUP_WORDS[row['group']]} arrivals were 6 or more minutes late than in"
        f" {reference} at the same time of day, weekday type and {STRATA_WORDS[strata]}."
        f" {LABEL}"
    )


def _window(row: dict[str, str], run: dict) -> dict:
    """The service days a statement rests on: its row's own window where the table holds one."""
    if row.get("window_first"):
        return {
            "firstDay": row["window_first"],
            "lastDay": row["window_last"],
            "days": int(row["window_days"]),
        }
    return {"firstDay": run["first_day"], "lastDay": run["last_day"], "days": run["days"]}


def _statement(row: dict[str, str], reference: dict[str, str], strata: str, run: dict) -> dict:
    difference = points(float(row[GATE]))
    key = (row["variable"], row["bin_label"])
    if key not in MARKS:
        msg = f"no mark for {row['variable']} {row['bin_label']}"
        raise ValueError(msg)
    return {
        **_base(row),
        "outcome": "late6",
        "difference": {
            "estimate": difference,
            "low": points(float(row[f"{GATE}_nw_low"])),
            "high": points(float(row[f"{GATE}_nw_high"])),
        },
        "blocks": {
            "low": points(float(row[f"{GATE}_block_low"])),
            "high": points(float(row[f"{GATE}_block_high"])),
        },
        "paired": {
            "estimate": points(float(row[f"paired_{GATE}"])),
            "low": points(float(row[f"paired_{GATE}_nw_low"])),
            "high": points(float(row[f"paired_{GATE}_nw_high"])),
            "blockLow": points(float(row[f"paired_{GATE}_block_low"])),
            "blockHigh": points(float(row[f"paired_{GATE}_block_high"])),
        },
        "holmP": two_digits(float(row["holm_p"])),
        "counts": {
            "planned": int(row["planned"]),
            "observed": int(row["observed"]),
            "days": int(row["days"]),
            "effectiveDays": float(row["kish_days"]),
            "spells": int(row["spells"]),
            "episodes": int(row["episodes"]),
            "effectiveEpisodes": float(row["effective_episodes"]),
        },
        "referenceCounts": {"observed": int(reference["observed"]), "days": int(reference["days"])},
        "sentence": _sentence(row, difference, strata),
        "window": _window(row, run),
        "mark": MARKS[key],
    }


def _gates_failed(row: dict[str, str]) -> list[str]:
    failed = row["gates_failed"].split()
    unknown = set(failed) - set(GATE_IDS)
    if unknown or not failed:
        msg = f"{_base(row)['id']}: not allowed, gates failed {failed!r}"
        raise ValueError(msg)
    return [GATE_IDS[name] for name in GATES if name in failed]


def _file_entry(folder: Path, name: str) -> dict:
    data = (folder / name).read_bytes()
    return {"file": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def build(folder: Path, curves: str = CURVES) -> dict:
    """The artefact for the weather folder ``folder`` (``data/weather``) from the curve folder
    ``curves``, checked by its schema."""
    names = (f"{curves}/curves.csv", f"{curves}/run.json", "plan/plan.json")
    inputs = [_file_entry(folder, name) for name in names]
    run = json.loads((folder / curves / "run.json").read_text(encoding="utf-8"))
    plan = json.loads((folder / "plan" / "plan.json").read_text(encoding="utf-8"))
    strata = run["season_period"]
    if strata not in STRATA_WORDS:
        msg = f"unknown season period {strata!r}"
        raise ValueError(msg)
    rows = _rows(folder, curves)
    references = {
        (row["group"], row["variable"], row["bin_label"]): row
        for row in rows
        if row["scope"] == SCOPE
    }
    statements, not_shown = [], []
    for row in rows:
        allowed = _flag(row["allowed"])
        if allowed and not _primary(row):
            msg = f"{_base(row)['id']} is allowed but not in the primary set"
            raise ValueError(msg)
        if not (row["scope"] == SCOPE and _flag(row["primary"])):
            continue
        if allowed:
            _words(row)
            reference = references.get((row["group"], row["variable"], row["reference_bin"]))
            if reference is None:
                msg = f"{_base(row)['id']}: no row of its reference bin"
                raise ValueError(msg)
            statements.append(_statement(row, reference, strata, run))
        else:
            not_shown.append({**_base(row), "gatesFailed": _gates_failed(row)})
    document = {
        "format": FORMAT,
        "formatVersion": FORMAT_VERSION,
        "model": dict(MODEL),
        "label": LABEL,
        "method": {
            "outcome": "late6",
            "outcomeSeconds": OUTCOME_SECONDS,
            "unit": UNIT,
            "strata": strata,
            "replicates": run["replicates"],
            "seed": run["seed"],
            "blockDays": run["block_days"],
            "placeboShiftDays": PLACEBO_SHIFT,
            "withoutTimetableChange": run["without_timetable_change"],
            "germanyOnly": run["germany_only"],
        },
        "window": {
            "firstDay": run["first_day"],
            "lastDay": run["last_day"],
            "days": run["days"],
            "daysLeftOut": list(run["days_left_out"]),
        },
        "rows": {
            "planned": run["rows_planned"],
            "observed": run["rows_observed"],
            "cancelled": run["rows_cancelled"],
        },
        "stations": {
            "stations": plan["stations"],
            "evaNumbers": plan["eva_numbers"],
            "perLand": plan["per_land"],
        },
        "statements": statements,
        "notShown": {"primary": not_shown, "exploratory": list(EXPLORATORY)},
        "inputs": inputs,
    }
    validate(document, schema())
    return document


def render(document: dict) -> bytes:
    return (json.dumps(document, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def write(folder: Path, target: Path, curves: str = CURVES) -> Path:
    """Builds the artefact and writes ``target/weather-delay.json`` through a temporary file,
    readable by all (0644), so a server running as another user can read it."""
    data = render(build(folder, curves))
    target.mkdir(parents=True, exist_ok=True)
    path = target / FILE_NAME
    handle, temporary = tempfile.mkstemp(dir=target, prefix=f".{FILE_NAME}.")
    try:
        with os.fdopen(handle, "wb") as out:
            out.write(data)
        Path(temporary).chmod(SERVED_MODE)
        Path(temporary).replace(path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise
    return path

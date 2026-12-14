import copy
import csv
import hashlib
import io
import json
import shutil
import stat
from pathlib import Path

import pytest

from gerlines_weather.cli import main
from gerlines_weather.statements import (
    EXPLORATORY,
    FILE_NAME,
    build,
    render,
    schema,
    write,
)
from gerlines_weather.validate import SchemaError, validate

FIXTURE = Path(__file__).parent / "fixtures" / "weather-delay"
ROOT = Path(__file__).resolve().parents[3]
SERVED = ROOT / "apps" / "api" / "test" / "fixtures" / "weather-delay.json"
REGISTRY = ROOT / "packages" / "schema" / "src" / "model-registry.json"
CURVES = "curves-second-year"
INPUTS = (f"{CURVES}/curves.csv", f"{CURVES}/run.json", "plan/plan.json")

HEAT_LONG_DISTANCE = (
    "In hours with 30 °C or more at the nearest DWD station, 10.4 more in 100 long-distance"
    " arrivals were 6 or more minutes late than in hours with 10 to 15 °C at the same time of day,"
    " weekday type and half month. An association in past data, not a forecast and not a cause."
)
RAIN_REGIONAL = (
    "In hours with 5 to 14.9 mm of rain at the nearest DWD station, 5.4 more in 100 regional"
    " arrivals were 6 or more minutes late than in dry hours at the same time of day, weekday type"
    " and half month. An association in past data, not a forecast and not a cause."
)


def _copy(tmp_path: Path) -> Path:
    folder = tmp_path / "weather"
    shutil.copytree(FIXTURE, folder)
    return folder


def _edit_rows(folder: Path, change) -> None:
    path = folder / CURVES / "curves.csv"
    rows = list(csv.DictReader(io.StringIO(path.read_text(encoding="utf-8"))))
    for row in rows:
        change(row)
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=list(rows[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    path.write_text(out.getvalue(), encoding="utf-8")


def test_statements_are_the_allowed_rows_at_the_precision_of_the_method_note():
    document = build(FIXTURE, CURVES)

    ids = [statement["id"] for statement in document["statements"]]
    assert ids == [
        "DE.long_distance.temperature.9",
        "DE.regional.temperature.9",
        "DE.sbahn.temperature.9",
        "DE.sbahn.snow.2",
        "DE.long_distance.precipitation.3",
        "DE.regional.precipitation.3",
    ]
    heat = document["statements"][0]
    assert heat["bin"] == {"index": 9, "label": "30 and above"}
    assert heat["reference"] == {"index": 5, "label": "10 to 15"}
    assert heat["difference"] == {"estimate": 10.4, "low": 7.7, "high": 13.0}
    assert heat["blocks"] == {"low": 6.2, "high": 13.0}
    assert heat["paired"] == {
        "estimate": 10.5,
        "low": 7.3,
        "high": 13.7,
        "blockLow": 5.5,
        "blockHigh": 13.4,
    }
    assert heat["holmP"] == 5e-13
    assert heat["counts"] == {
        "planned": 108992,
        "observed": 95803,
        "days": 134,
        "effectiveDays": 56.3,
        "spells": 40,
        "episodes": 11,
        "effectiveEpisodes": 4.75,
    }
    assert heat["sentence"] == HEAT_LONG_DISTANCE
    assert heat["window"] == {"firstDay": "2024-01-02", "lastDay": "2026-10-31", "days": 992}
    assert heat["mark"] == "three summers, 2024 to 2026"
    snow = document["statements"][3]
    assert snow["mark"] == "three winters, most of it January to February 2026"
    rain = document["statements"][5]
    assert rain["sentence"] == RAIN_REGIONAL
    assert rain["window"] == {"firstDay": "2025-11-03", "lastDay": "2026-10-31", "days": 363}


def test_the_reference_bin_counts_stand_beside_each_statement():
    document = build(FIXTURE, CURVES)
    rows = list(csv.DictReader((FIXTURE / CURVES / "curves.csv").open(encoding="utf-8")))
    reference = next(
        row
        for row in rows
        if (row["scope"], row["group"], row["variable"], row["bin"])
        == ("DE", "long_distance", "temperature", "5")
    )

    counts = document["statements"][0]["referenceCounts"]

    assert counts == {"observed": int(reference["observed"]), "days": int(reference["days"])}


def test_every_other_primary_bin_is_listed_as_not_shown_with_its_failed_gates_and_no_number():
    document = build(FIXTURE, CURVES)

    primary = document["notShown"]["primary"]

    assert len(primary) == 27
    by_id = {entry["id"]: entry for entry in primary}
    assert by_id["DE.sbahn.precipitation.3"]["gatesFailed"] == ["placebo_blocks"]
    assert by_id["DE.long_distance.snow.2"]["gatesFailed"] == ["effective_episodes"]
    assert by_id["DE.regional.snow.3"]["gatesFailed"] == ["robustness"]
    assert by_id["DE.regional.temperature.0"]["gatesFailed"] == ["effective_days"]
    assert by_id["DE.long_distance.snow.4"]["gatesFailed"][0] == "minimum_sample"
    for entry in primary:
        assert set(entry) == {"id", "scope", "group", "variable", "unit", "bin", "reference"} | {
            "gatesFailed"
        }
    assert document["notShown"]["exploratory"] == list(EXPLORATORY)


def test_rows_window_method_and_stations_come_from_the_run_report_and_the_plan():
    document = build(FIXTURE, CURVES)

    window = document["window"]
    assert (window["firstDay"], window["lastDay"], window["days"]) == (
        "2024-01-02",
        "2026-10-31",
        992,
    )
    assert len(window["daysLeftOut"]) == 38
    assert "2025-09-15" in window["daysLeftOut"]
    assert document["rows"] == {"planned": 162405272, "observed": 154331313, "cancelled": 7272334}
    assert document["stations"] == {"stations": 616, "evaNumbers": 653, "perLand": 40}
    assert document["method"]["strata"] == "half-month"
    assert document["method"]["replicates"] == 400
    assert document["method"]["seed"] == 20261112
    assert document["label"] == "An association in past data, not a forecast and not a cause."


def test_inputs_name_each_file_read_with_its_bytes_and_sha256():
    document = build(FIXTURE, CURVES)

    assert [entry["file"] for entry in document["inputs"]] == list(INPUTS)
    for entry in document["inputs"]:
        data = (FIXTURE / entry["file"]).read_bytes()
        assert entry["bytes"] == len(data)
        assert entry["sha256"] == hashlib.sha256(data).hexdigest()


def test_a_rerun_writes_the_same_bytes(tmp_path):
    first = write(FIXTURE, tmp_path / "one", CURVES)
    second = write(FIXTURE, tmp_path / "two", CURVES)

    assert first.name == FILE_NAME
    assert first.read_bytes() == second.read_bytes()


def test_the_document_passes_its_schema_and_a_changed_one_does_not():
    document = build(FIXTURE, CURVES)
    validate(document, schema())

    extra = copy.deepcopy(document)
    extra["statements"][0]["adjustedShare"] = 0.58
    with pytest.raises(SchemaError, match="adjustedShare"):
        validate(extra, schema())
    wrong = copy.deepcopy(document)
    wrong["statements"][0]["difference"]["estimate"] = "11.6"
    with pytest.raises(SchemaError, match="estimate"):
        validate(wrong, schema())
    missing = copy.deepcopy(document)
    del missing["window"]
    with pytest.raises(SchemaError, match="window"):
        validate(missing, schema())


def test_an_allowed_bin_without_a_fixed_wording_is_refused(tmp_path):
    folder = _copy(tmp_path)

    def allow_snow(row: dict) -> None:
        if (row["scope"], row["group"], row["variable"], row["bin"]) == (
            "DE",
            "regional",
            "snow",
            "3",
        ):
            row["allowed"] = "true"
            row["gates_failed"] = ""

    _edit_rows(folder, allow_snow)

    with pytest.raises(ValueError, match="no fixed wording"):
        build(folder, CURVES)


def test_an_allowed_row_outside_the_primary_set_is_refused(tmp_path):
    folder = _copy(tmp_path)

    def allow_mild(row: dict) -> None:
        if (row["scope"], row["group"], row["variable"], row["bin"]) == (
            "DE",
            "regional",
            "temperature",
            "8",
        ):
            row["allowed"] = "true"

    _edit_rows(folder, allow_mild)

    with pytest.raises(ValueError, match="primary set"):
        build(folder, CURVES)


def test_the_artefact_is_readable_by_a_server_running_as_another_user(tmp_path):
    path = write(FIXTURE, tmp_path / "served", CURVES)

    assert stat.S_IMODE(path.stat().st_mode) == 0o644


def test_a_missing_input_fails_before_anything_is_written(tmp_path):
    folder = _copy(tmp_path)
    (folder / "plan" / "plan.json").unlink()

    with pytest.raises(FileNotFoundError):
        write(folder, tmp_path / "target", CURVES)
    assert not (tmp_path / "target" / FILE_NAME).exists()


def test_the_command_writes_the_artefact_where_it_is_told(tmp_path, capsys):
    code = main(
        [
            "statements",
            "--out",
            str(FIXTURE),
            "--curves",
            CURVES,
            "--target",
            str(tmp_path / "served"),
        ]
    )

    assert code == 0
    written = tmp_path / "served" / FILE_NAME
    summary = json.loads(capsys.readouterr().out)
    assert summary["statements"] == 6
    assert summary["sha256"] == hashlib.sha256(written.read_bytes()).hexdigest()


def test_the_api_fixture_is_this_build_of_the_real_rows_but_for_the_input_files():
    served = json.loads(SERVED.read_text(encoding="utf-8"))
    built = build(FIXTURE, CURVES)

    validate(served, schema())
    assert {key: value for key, value in served.items() if key != "inputs"} == {
        key: value for key, value in built.items() if key != "inputs"
    }
    assert [entry["file"] for entry in served["inputs"]] == list(INPUTS)


def test_the_api_fixture_is_the_artefact_byte_for_byte_that_the_model_registry_pins():
    data = SERVED.read_bytes()
    registry = json.loads(REGISTRY.read_text(encoding="utf-8"))
    entry = next(
        item
        for item in registry["entries"]
        if item["id"] == "weather-delay" and item["version"] == 2
    )

    assert data == render(json.loads(data))
    assert hashlib.sha256(data).hexdigest() == entry["artefact"]["sha256"]
    served = json.loads(data)
    assert entry["artefact"]["evidence"] == [
        {"file": item["file"], "sha256": item["sha256"]} for item in served["inputs"]
    ]

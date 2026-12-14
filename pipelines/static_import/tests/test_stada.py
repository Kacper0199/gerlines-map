import hashlib
import json
import os
import shutil
import struct
import subprocess
from datetime import date
from pathlib import Path

import pytest

from gerlines_static_import.stada import (
    STADA_SOURCE,
    StadaError,
    parse_stada,
    read_recorded_stada,
    read_stada_file,
    recorded_objects,
)
from gerlines_static_import.station_tiers import StadaStation

FIXTURE = Path(__file__).parent / "fixtures" / "stada-2026-11-12-excerpt.json"
RECORDED = Path(__file__).parent / "fixtures" / "recorded-stada"


def zstd_policy(environ: dict[str, str], found: str | None) -> str:
    """Run with the command; without it fail where tests are required (CI, database tests
    required), else skip."""
    if found is not None:
        return "run"
    required = environ.get("GERLINES_DB_TESTS") == "required" or environ.get("CI") in {"1", "true"}
    return "fail" if required else "skip"


@pytest.fixture
def zstd_command() -> None:
    policy = zstd_policy(dict(os.environ), shutil.which("zstd"))
    if policy == "fail":
        pytest.fail("the zstd command is missing; it is a prerequisite (docs/development.md)")
    if policy == "skip":
        pytest.skip("needs the zstd command")


needs_zstd = pytest.mark.usefixtures("zstd_command")


@pytest.mark.parametrize(
    ("environ", "found", "expected"),
    [
        ({}, "/usr/bin/zstd", "run"),
        ({}, None, "skip"),
        ({"CI": "true"}, None, "fail"),
        ({"CI": "1"}, None, "fail"),
        ({"GERLINES_DB_TESTS": "required"}, None, "fail"),
        ({"GERLINES_DB_TESTS": "optional"}, None, "skip"),
    ],
)
def test_missing_zstd_fails_where_tests_are_required(
    environ: dict[str, str], found: str | None, expected: str
) -> None:
    assert zstd_policy(environ, found) == expected


def test_parse_maps_every_eva_number_and_the_ifopt_to_the_station() -> None:
    index, stations = parse_stada(FIXTURE.read_bytes())
    assert stations == 6
    leipzig = StadaStation(number=3631, price_class=1, category=1, ifopt="de:14713:8010205")
    assert index.by_eva[8010205] == leipzig
    assert index.by_eva[8089318] == leipzig
    assert index.by_ifopt["de:14713:8010205"] == leipzig
    kassel = StadaStation(number=3124, price_class=2, category=2, ifopt="de:06611:200001")
    assert index.by_eva[8000193] == kassel
    assert index.by_eva[8098549].price_class == 1
    assert len(index.by_ifopt) == 6


def test_parse_keeps_stations_without_a_price_class_and_the_best_per_number() -> None:
    payload = {
        "result": [
            {"number": 1, "priceCategory": None, "evaNumbers": [{"number": 8000001}]},
            {"number": 2, "priceCategory": 9, "category": 3, "evaNumbers": [{"number": 8000002}]},
            {"number": 3, "priceCategory": 5, "evaNumbers": [{"number": 8000003}]},
            {"number": 4, "priceCategory": 4, "evaNumbers": [{"number": 8000003}]},
            {"number": 5, "priceCategory": 6, "evaNumbers": [{"number": "x"}]},
            {"number": 6, "priceCategory": None, "evaNumbers": [{"number": 8000004}]},
            {"number": 7, "priceCategory": 7, "evaNumbers": [{"number": 8000004}]},
            {"number": 8, "priceCategory": 5, "ifopt": "DE:01054:66926", "evaNumbers": []},
            {"number": 9, "priceCategory": 6, "ifopt": "de:05", "evaNumbers": []},
        ]
    }
    index, stations = parse_stada(json.dumps(payload).encode())
    assert stations == 9
    assert index.by_ifopt == {
        "de:01054:66926": StadaStation(
            number=8, price_class=5, category=None, ifopt="de:01054:66926"
        )
    }
    assert index.by_eva == {
        8000001: StadaStation(number=1, price_class=None, category=None),
        8000002: StadaStation(number=2, price_class=None, category=3),
        8000003: StadaStation(number=4, price_class=4, category=None),
        8000004: StadaStation(number=7, price_class=7, category=None),
    }


def test_parse_refuses_a_payload_without_a_result_list() -> None:
    with pytest.raises(StadaError, match="result"):
        parse_stada(b'{"errNo": 401}')


def test_file_input_names_its_bytes() -> None:
    payload = read_stada_file(FIXTURE)
    assert payload.sha256 == hashlib.sha256(FIXTURE.read_bytes()).hexdigest()
    assert payload.stations == 6
    assert payload.origin == str(FIXTURE)
    assert payload.observed_at is None


def _zstd(payload: bytes, tmp: Path, base: bytes | None = None) -> bytes:
    source = tmp / "in.bin"
    source.write_bytes(payload)
    command = ["zstd", "-q", "-f", "-c", "--long=27"]
    if base is not None:
        (tmp / "base.bin").write_bytes(base)
        command.append(f"--patch-from={tmp / 'base.bin'}")
    command.append(str(source))
    return subprocess.run(command, check=True, capture_output=True).stdout  # noqa: S603


def _header() -> bytes:
    body = json.dumps(
        {
            "format": "gerlines-segment",
            "version": 1,
            "source": STADA_SOURCE,
            "writer": "live",
            "createdAt": "2026-11-12T05:40:01.905Z",
        }
    ).encode()
    return struct.pack("<II", 0x184D2A50, len(body)) + body


def _line(  # noqa: PLR0913, PLR0917
    day: str, seq: int, base: int | None, offset: int, frame: bytes, payload: bytes
) -> dict:
    return {
        "v": 1,
        "type": "fetch",
        "source": STADA_SOURCE,
        "observedAt": f"{day}T05:40:0{seq}.000Z",
        "status": 200,
        "outcome": "stored",
        "sha256": hashlib.sha256(payload).hexdigest(),
        "bytes": len(payload),
        "object": {
            "key": f"{STADA_SOURCE}/{day}/day/{seq:05d}",
            "encoding": "zstd-patch-v1",
            "file": f"{STADA_SOURCE}/{day}/day.seg.zst",
            "seq": seq,
            "base": base,
            "offset": offset,
            "length": len(frame),
        },
    }


def write_recordings(root: Path, tmp: Path, payloads: dict[str, list[bytes]]) -> None:
    """A recordings folder in the recorder's layout: per day one segment of patch frames."""
    for day, items in payloads.items():
        folder = root / STADA_SOURCE / day
        folder.mkdir(parents=True)
        segment = bytearray(_header())
        lines = []
        previous = None
        for seq, payload in enumerate(items):
            frame = _zstd(payload, tmp, previous)
            lines.append(
                _line(day, seq, None if previous is None else seq - 1, len(segment), frame, payload)
            )
            segment += frame
            previous = payload
        (folder / "day.seg.zst").write_bytes(bytes(segment))
        unchanged = {"v": 1, "type": "fetch", "outcome": "unchanged", "sameAs": "x"}
        text = "\n".join(json.dumps(line) for line in [*lines, unchanged])
        (folder / "day.jsonl").write_text(text + "\n")


def stada_bytes(price_class: int) -> bytes:
    data = json.loads(FIXTURE.read_text())
    data["result"][0]["priceCategory"] = price_class
    return json.dumps(data, ensure_ascii=False).encode()


@needs_zstd
@pytest.mark.parametrize(
    ("near", "day", "price_class"),
    [
        (None, "2026-11-12", 5),
        (date(2026, 11, 9), "2026-11-08", 2),
        (date(2026, 11, 11), "2026-11-10", 3),
        (date(2026, 11, 12), "2026-11-12", 5),
        (date(2026, 10, 19), "2026-11-08", 2),
        (date(2026, 11, 10), "2026-11-10", 3),
    ],
)
def test_picks_the_payload_observed_nearest_the_publication_day(
    tmp_path: Path, near: date | None, day: str, price_class: int
) -> None:
    root = tmp_path / "recordings"
    days = {"2026-11-08": [stada_bytes(2)], "2026-11-10": [stada_bytes(3)]}
    write_recordings(root, tmp_path, days | {"2026-11-12": [stada_bytes(5)]})
    payload = read_recorded_stada(root, near=near)
    assert payload.origin == f"{STADA_SOURCE}/{day}/day/00000"
    assert payload.observed_at == f"{day}T05:40:00.000Z"
    assert payload.index.by_eva[8000128].price_class == price_class


@needs_zstd
def test_reads_the_newest_recorded_payload_through_its_patch_chain(tmp_path: Path) -> None:
    root = tmp_path / "recordings"
    first, second, third = stada_bytes(2), stada_bytes(3), stada_bytes(4)
    write_recordings(root, tmp_path, {"2026-11-11": [first], "2026-11-12": [second, third]})
    objects = recorded_objects(root)
    assert [o.key for o in objects] == [
        f"{STADA_SOURCE}/2026-11-11/day/00000",
        f"{STADA_SOURCE}/2026-11-12/day/00000",
        f"{STADA_SOURCE}/2026-11-12/day/00001",
    ]
    payload = read_recorded_stada(root)
    assert payload.sha256 == hashlib.sha256(third).hexdigest()
    assert payload.origin == f"{STADA_SOURCE}/2026-11-12/day/00001"
    assert payload.observed_at == "2026-11-12T05:40:01.000Z"
    assert payload.index.by_eva[8000128].price_class == 4


@needs_zstd
def test_decodes_through_an_invalid_frame_the_recorder_wrote() -> None:
    """The fixture was written by the recorder's own PayloadStore: a keyframe, a
    truncated payload stored with outcome invalid, then a stored payload patched against it."""
    objects = recorded_objects(RECORDED)
    assert [(o.seq, o.base, o.outcome) for o in objects] == [
        (0, None, "stored"),
        (1, 0, "invalid"),
        (2, 1, "stored"),
    ]
    payload = read_recorded_stada(RECORDED)
    assert payload.origin == f"{STADA_SOURCE}/2026-11-12/day/00002"
    assert payload.index.by_eva[8000128].price_class == 4
    assert payload.skipped == ()


@needs_zstd
def test_falls_back_to_the_newest_payload_that_decodes(tmp_path: Path) -> None:
    root = tmp_path / "recordings"
    older, newer = stada_bytes(3), stada_bytes(5)
    write_recordings(root, tmp_path, {"2026-11-11": [older], "2026-11-12": [newer]})
    sidecar = root / STADA_SOURCE / "2026-11-12" / "day.jsonl"
    lines = sidecar.read_text().splitlines()
    record = json.loads(lines[0])
    record["sha256"] = "0" * 64
    sidecar.write_text("\n".join([json.dumps(record), *lines[1:]]) + "\n")
    payload = read_recorded_stada(root)
    assert payload.sha256 == hashlib.sha256(older).hexdigest()
    assert payload.index.by_eva[8000128].price_class == 3
    assert len(payload.skipped) == 1
    assert payload.skipped[0].startswith(f"{STADA_SOURCE}/2026-11-12/day/00000: ")
    assert "sha256" in payload.skipped[0]


@needs_zstd
def test_refuses_a_payload_whose_bytes_differ_from_the_sidecar(tmp_path: Path) -> None:
    root = tmp_path / "recordings"
    write_recordings(root, tmp_path, {"2026-11-12": [stada_bytes(2)]})
    sidecar = root / STADA_SOURCE / "2026-11-12" / "day.jsonl"
    lines = sidecar.read_text().splitlines()
    record = json.loads(lines[0])
    record["sha256"] = "0" * 64
    sidecar.write_text("\n".join([json.dumps(record), *lines[1:]]) + "\n")
    with pytest.raises(StadaError, match="sha256"):
        read_recorded_stada(root)


def test_refuses_an_object_outside_the_recordings_folder(tmp_path: Path) -> None:
    root = tmp_path / "recordings"
    folder = root / STADA_SOURCE / "2026-11-12"
    folder.mkdir(parents=True)
    line = _line("2026-11-12", 0, None, 10, b"x", b"y")
    line["object"]["file"] = "../../outside.seg.zst"
    (folder / "day.jsonl").write_text(json.dumps(line) + "\n")
    with pytest.raises(StadaError, match="outside"):
        read_recorded_stada(root)


def test_says_so_when_nothing_was_recorded(tmp_path: Path) -> None:
    with pytest.raises(StadaError, match="no stored"):
        read_recorded_stada(tmp_path)

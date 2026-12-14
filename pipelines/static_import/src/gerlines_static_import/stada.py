"""DB StaDa price classes by EVA number, from a full list file or from the recordings.

The recorder stores the daily StaDa full list (``GET /stations``) under
``<recordings>/db-stada-stations/<UTC day>/``: a segment ``day.seg.zst`` of zstd frames, each
payload patched against the one before it in the same segment (``services/ingest/README.md``,
Storage format), and a sidecar ``day.jsonl`` with one line per fetch. Python 3.13 has no zstd
module and the workspace adds none, so frames are decoded with the ``zstd`` command (1.4 or
newer); every decoded payload is checked against the sha256 and length its sidecar line recorded.
"""

import hashlib
import json
import shutil
import struct
import subprocess
import tempfile
from dataclasses import dataclass
from datetime import UTC, date, datetime, time
from pathlib import Path

from gerlines_static_import.station_tiers import StadaIndex, StadaStation, normal_dhid

STADA_SOURCE = "db-stada-stations"
PATCH_ENCODING = "zstd-patch-v1"
IDENTITY_ENCODING = "identity"
SEGMENT_MAGIC = 0x184D2A50
SEGMENT_FORMAT = "gerlines-segment"
MAX_PAYLOAD_BYTES = 256 * 1024 * 1024
_CLASSES = range(1, 8)


class StadaError(RuntimeError):
    """A StaDa payload is missing, damaged or cannot be read."""


@dataclass(frozen=True, slots=True)
class StadaPayload:
    index: StadaIndex
    stations: int
    sha256: str
    origin: str
    observed_at: str | None
    skipped: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class RecordedObject:
    key: str
    outcome: str
    file: str
    encoding: str
    seq: int
    base: int | None
    offset: int
    length: int
    sha256: str
    size: int
    observed_at: str


def _class(value: object) -> int | None:
    return value if isinstance(value, int) and value in _CLASSES else None


def parse_stada(data: bytes) -> tuple[StadaIndex, int]:
    """The station behind every EVA number a StaDa station lists, with its price class
    (``priceCategory`` 1 to 7, ``None`` when missing or out of range) and older ``category``, and
    the number of stations; where two stations list one number the better price class wins."""
    try:
        records = json.loads(data)["result"]
    except (ValueError, KeyError, TypeError) as error:
        msg = "not a StaDa full list: no result list"
        raise StadaError(msg) from error
    if not isinstance(records, list):
        msg = "not a StaDa full list: no result list"
        raise StadaError(msg)
    by_eva: dict[int, StadaStation] = {}
    by_ifopt: dict[str, StadaStation] = {}
    for record in records:
        price_class = _class(record.get("priceCategory"))
        number = record.get("number")
        if not isinstance(number, int):
            continue
        ifopt = normal_dhid(record.get("ifopt") if isinstance(record.get("ifopt"), str) else None)
        found = StadaStation(number, price_class, _class(record.get("category")), ifopt)
        if ifopt is not None and (ifopt not in by_ifopt or _rank(found) < _rank(by_ifopt[ifopt])):
            by_ifopt[ifopt] = found
        for entry in record.get("evaNumbers") or []:
            eva = entry.get("number") if isinstance(entry, dict) else None
            if not isinstance(eva, int):
                continue
            known = by_eva.get(eva)
            if known is None or _rank(found) < _rank(known):
                by_eva[eva] = found
    return StadaIndex(by_eva, by_ifopt), len(records)


def _rank(station: StadaStation) -> tuple[int, int]:
    return (station.price_class or len(_CLASSES) + 1, station.number)


def read_stada_file(path: Path) -> StadaPayload:
    data = path.read_bytes()
    index, stations = parse_stada(data)
    return StadaPayload(index, stations, hashlib.sha256(data).hexdigest(), str(path), None)


def _inside(root: Path, relative: str) -> Path:
    path = (root / relative).resolve()
    if not path.is_relative_to(root.resolve()):
        msg = f"{relative} lies outside the recordings folder"
        raise StadaError(msg)
    return path


def recorded_objects(recordings: Path, source: str = STADA_SOURCE) -> list[RecordedObject]:
    """Every payload of a source that has a frame or file, oldest first: ``stored`` ones and the
    ``invalid`` ones the recorder keeps too, which later frames of a segment may be patched
    against."""
    found = []
    for sidecar in sorted((recordings / source).glob("*/*.jsonl")):
        for raw in sidecar.read_text().splitlines():
            try:
                line = json.loads(raw)
            except ValueError:
                continue
            item = line.get("object") if isinstance(line, dict) else None
            if line.get("type") != "fetch" or not item:
                continue
            found.append(
                RecordedObject(
                    key=str(item["key"]),
                    outcome=str(line.get("outcome") or ""),
                    file=str(item.get("file") or item["key"]),
                    encoding=str(item.get("encoding") or IDENTITY_ENCODING),
                    seq=int(item.get("seq") or 0),
                    base=None if item.get("base") is None else int(item["base"]),
                    offset=int(item.get("offset") or 0),
                    length=int(item.get("length") or 0),
                    sha256=str(line["sha256"]),
                    size=int(line["bytes"]),
                    observed_at=str(line.get("observedAt") or line.get("startedAt") or ""),
                )
            )
    return sorted(found, key=lambda o: (o.observed_at, o.file, o.seq))


def _zstd_decode(frame: bytes, base: bytes | None) -> bytes:
    command = shutil.which("zstd")
    if command is None:
        msg = "reading the recordings needs the zstd command; pass a decoded file with --stada"
        raise StadaError(msg)
    with tempfile.TemporaryDirectory(prefix="gerlines-stada-") as folder:
        frame_path = Path(folder) / "frame.zst"
        frame_path.write_bytes(frame)
        args = [command, "-d", "-q", "-c", "--long=31"]
        if base is not None:
            base_path = Path(folder) / "base.bin"
            base_path.write_bytes(base)
            args.append(f"--patch-from={base_path}")
        args.append(str(frame_path))
        done = subprocess.run(args, capture_output=True, check=False)  # noqa: S603
    if done.returncode != 0:
        msg = f"zstd could not decode the frame: {done.stderr.decode(errors='replace').strip()}"
        raise StadaError(msg)
    return done.stdout


def _check_header(segment: bytes, name: str) -> None:
    if len(segment) < 8 or struct.unpack_from("<I", segment)[0] != SEGMENT_MAGIC:
        msg = f"{name} does not start with a GerLines segment header"
        raise StadaError(msg)
    length = struct.unpack_from("<I", segment, 4)[0]
    try:
        header = json.loads(segment[8 : 8 + length])
    except ValueError as error:
        msg = f"{name} has an unreadable segment header"
        raise StadaError(msg) from error
    if header.get("format") != SEGMENT_FORMAT or int(header.get("version", 0)) > 1:
        msg = f"{name} is not a version 1 GerLines segment"
        raise StadaError(msg)


def _verified(item: RecordedObject, payload: bytes) -> bytes:
    if len(payload) != item.size or hashlib.sha256(payload).hexdigest() != item.sha256:
        msg = f"{item.key}: decoded bytes differ from the sha256 and length of the sidecar"
        raise StadaError(msg)
    return payload


def decode_recorded(
    recordings: Path, target: RecordedObject, objects: list[RecordedObject]
) -> bytes:
    """The payload of one stored object, decoding its segment from the keyframe before it."""
    path = _inside(recordings, target.file)
    if target.encoding == IDENTITY_ENCODING:
        return _verified(target, path.read_bytes())
    if target.encoding != PATCH_ENCODING:
        msg = f"{target.key}: unknown storage encoding {target.encoding}"
        raise StadaError(msg)
    segment = path.read_bytes()
    _check_header(segment, target.file)
    chain = sorted(
        (o for o in objects if o.file == target.file and o.seq <= target.seq),
        key=lambda o: o.seq,
    )
    keyframes = [i for i, o in enumerate(chain) if o.base is None]
    if not keyframes:
        msg = f"{target.key}: no keyframe before it in {target.file}"
        raise StadaError(msg)
    start = keyframes[-1]
    previous: tuple[int, bytes] | None = None
    for item in chain[start:]:
        if item.length <= 0 or item.offset + item.length > len(segment):
            msg = f"{item.key}: frame lies outside {target.file}"
            raise StadaError(msg)
        if item.size > MAX_PAYLOAD_BYTES:
            msg = f"{item.key}: payload of {item.size} B is larger than the reader allows"
            raise StadaError(msg)
        if item.base is not None and (previous is None or previous[0] != item.base):
            msg = f"{item.key}: base {item.base} was not decoded before it"
            raise StadaError(msg)
        frame = segment[item.offset : item.offset + item.length]
        payload = _zstd_decode(frame, None if item.base is None else previous[1])
        previous = (item.seq, _verified(item, payload))
    if previous is None or previous[0] != target.seq:
        msg = f"{target.key}: not found in its segment"
        raise StadaError(msg)
    return previous[1]


def _observed(item: RecordedObject) -> datetime:
    return datetime.fromisoformat(item.observed_at)


def read_recorded_stada(recordings: Path, *, near: date | None = None) -> StadaPayload:
    """The stored StaDa full list observed nearest ``near`` (a feed's publication day, at 00:00
    UTC; the newest when ``None``) that decodes and parses. Equal distances take the later
    payload; nearer ones that fail are named in ``skipped`` with the reason."""
    objects = recorded_objects(recordings)
    candidates = [o for o in objects if o.outcome == "stored"]
    if not candidates:
        msg = f"no stored StaDa payload under {recordings / STADA_SOURCE}"
        raise StadaError(msg)
    if near is None:
        ordered = list(reversed(candidates))
    else:
        anchor = datetime.combine(near, time(), tzinfo=UTC)
        ordered = sorted(
            candidates, key=lambda o: (abs(_observed(o) - anchor), -_observed(o).timestamp())
        )
    skipped: list[str] = []
    for item in ordered:
        try:
            index, stations = parse_stada(decode_recorded(recordings, item, objects))
        except StadaError as error:
            skipped.append(f"{item.key}: {error}")
            continue
        return StadaPayload(
            index, stations, item.sha256, item.key, item.observed_at, tuple(skipped)
        )
    msg = "no stored StaDa payload decodes: " + "; ".join(skipped)
    raise StadaError(msg)

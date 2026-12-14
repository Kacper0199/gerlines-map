"""Polite downloads pinned in a manifest: one JSON line per file with URL, time, size and sha256.

A file already listed in the manifest with a matching size and digest on disk is not fetched again,
so a rerun reads exactly the files the first run pinned. Requests carry the project User-Agent and
wait ``pause`` seconds between them.
"""

import hashlib
import json
import time
import urllib.request
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path

from gerlines_common.user_agent import user_agent_from_env
from gerlines_weather import __version__

MANIFEST = "MANIFEST.jsonl"
TIMEOUT_S = 60
ENV_KEYS = ("APP_NAME", "APP_CONTACT")

Getter = Callable[[str, dict[str, str]], bytes]


class ManifestError(RuntimeError):
    """A pinned file is missing or differs from its manifest entry."""


@dataclass(frozen=True, slots=True)
class Pinned:
    url: str
    path: str
    fetched_at: str
    bytes: int
    sha256: str
    licence: str


def env_settings(env_file: Path | None) -> dict[str, str]:
    """``APP_NAME`` and ``APP_CONTACT`` from a dotenv file; no other key is read."""
    if env_file is None or not env_file.is_file():
        return {}
    settings: dict[str, str] = {}
    for line in env_file.read_text().splitlines():
        key, sep, value = line.partition("=")
        if sep and key.strip() in ENV_KEYS:
            settings[key.strip()] = value.strip().strip('"').strip("'")
    return settings


def user_agent(env_file: Path | None, environ: dict[str, str]) -> str:
    merged = {**env_settings(env_file), **{k: environ[k] for k in ENV_KEYS if environ.get(k)}}
    return user_agent_from_env(__version__, merged)


def urllib_getter(url: str, headers: dict[str, str]) -> bytes:
    if not url.startswith("https://"):
        msg = f"refusing a non-https URL: {url}"
        raise ValueError(msg)
    request = urllib.request.Request(url, headers=headers)  # noqa: S310
    with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:  # noqa: S310
        return response.read()


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_manifest(folder: Path) -> dict[str, Pinned]:
    """The latest entry per URL."""
    manifest = folder / MANIFEST
    if not manifest.is_file():
        return {}
    entries: dict[str, Pinned] = {}
    for line in manifest.read_text().splitlines():
        if line.strip():
            entry = Pinned(**json.loads(line))
            entries[entry.url] = entry
    return entries


def local_path(folder: Path, url: str, base: str) -> Path:
    if not url.startswith(base):
        msg = f"{url} is not under {base}"
        raise ValueError(msg)
    relative = url.removeprefix(base).split("?", 1)[0].strip("/")
    return folder / relative


def verified_bytes(folder: Path, entry: Pinned) -> bytes:
    """The bytes of a pinned file, read once and checked against its manifest entry."""
    path = folder / entry.path
    if not path.is_file():
        msg = f"{entry.path} is listed in the manifest but missing"
        raise ManifestError(msg)
    data = path.read_bytes()
    if len(data) != entry.bytes or hashlib.sha256(data).hexdigest() != entry.sha256:
        msg = f"{entry.path} differs from its manifest entry"
        raise ManifestError(msg)
    return data


def verified(folder: Path, entry: Pinned) -> Path:
    path = folder / entry.path
    if not path.is_file():
        msg = f"{entry.path} is listed in the manifest but missing"
        raise ManifestError(msg)
    if path.stat().st_size != entry.bytes or sha256_of(path) != entry.sha256:
        msg = f"{entry.path} differs from its manifest entry"
        raise ManifestError(msg)
    return path


@dataclass(slots=True)
class Fetcher:
    folder: Path
    user_agent: str
    licence: str
    pause_s: float = 0.3
    getter: Getter = urllib_getter
    sleep: Callable[[float], None] = time.sleep
    requests: int = 0

    def fetch(self, url: str, relative: str, accept: str | None = None) -> Pinned:
        """Download ``url`` to ``folder/relative`` unless the manifest already pins it."""
        known = read_manifest(self.folder).get(url)
        if known is not None:
            verified(self.folder, known)
            return known
        if self.requests:
            self.sleep(self.pause_s)
        headers = {"User-Agent": self.user_agent}
        if accept:
            headers["Accept"] = accept
        body = self.getter(url, headers)
        self.requests += 1
        path = self.folder / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
        entry = Pinned(
            url=url,
            path=relative,
            fetched_at=datetime.now(UTC).isoformat(timespec="seconds"),
            bytes=len(body),
            sha256=hashlib.sha256(body).hexdigest(),
            licence=self.licence,
        )
        with (self.folder / MANIFEST).open("a") as handle:
            handle.write(json.dumps(asdict(entry)) + "\n")
        return entry


def total_bytes(entries: Iterable[Pinned]) -> int:
    return sum(entry.bytes for entry in entries)

"""Download the DWD reference files once into a dated folder and pin each by size and sha256.

The WFS pages carry a request time stamp and session-bound feature ids, so the pages are pinned as
fetched and their features are also written as one canonical GeoJSON per layer (sorted by cell id,
feature ids and paging fields dropped); the build reads the canonical files. The site lists are kept
byte for byte.
"""

import hashlib
import http.client
import json
import shutil
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from pathlib import Path

from gerlines_signals.cells import Cell, credit_licence, outline_drawable, parse_cells
from gerlines_signals.sites import parse_site_list
from gerlines_signals.sources import (
    CELL_GEOMETRY_NOTE,
    CELL_LAYERS,
    DWD_ATTRIBUTION,
    DWD_LICENCE,
    SITE_LISTS,
    WFS_PAGE,
    WFS_URL,
    CellLayer,
    SiteList,
)

MANIFEST = "SOURCE.json"
MANIFEST_FORMAT = "gerlines-dwd-reference"
TIMEOUT_SECONDS = 120
PAUSE_SECONDS = 0.5
SERVER_ERROR = 500


class FetchError(RuntimeError):
    """A download failed or a pinned file on disk does not match its manifest."""


@dataclass(frozen=True, slots=True)
class Response:
    body: bytes
    last_modified: str | None


HttpGet = Callable[[str], Response]


def urllib_get(user_agent: str, attempts: int = 4) -> HttpGet:
    """GET over HTTPS with the project User-Agent, retrying dropped connections and 5xx."""

    def get(url: str) -> Response:
        if not url.startswith("https://"):
            msg = f"refusing a non-HTTPS source: {url}"
            raise FetchError(msg)
        request = urllib.request.Request(url, headers={"User-Agent": user_agent})  # noqa: S310
        for attempt in range(attempts):
            try:
                with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:  # noqa: S310
                    return Response(response.read(), response.headers.get("Last-Modified"))
            except urllib.error.HTTPError as error:
                if error.code < SERVER_ERROR or attempt == attempts - 1:
                    msg = f"{url}: HTTP {error.code}"
                    raise FetchError(msg) from error
            except (http.client.HTTPException, urllib.error.URLError, OSError) as error:
                if attempt == attempts - 1:
                    msg = f"{url}: {type(error).__name__} {error}"
                    raise FetchError(msg) from error
            time.sleep(2.0 * 2**attempt)
        msg = f"{url}: no response"
        raise FetchError(msg)

    return get


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def page_url(layer: CellLayer, start: int, count: int = WFS_PAGE) -> str:
    query = urllib.parse.urlencode(
        {
            "service": "WFS",
            "version": "2.0.0",
            "request": "GetFeature",
            "typeNames": layer.type_name,
            "outputFormat": "application/json",
            "sortBy": "WARNCELLID,FID",
            "count": count,
            "startIndex": start,
        }
    )
    return f"{WFS_URL}?{query}"


def canonical_cells(features: list[dict]) -> bytes:
    """The features without ids, sorted by cell id and FID, as compact sorted-key JSON."""
    rows = sorted(
        (
            {"type": "Feature", "properties": f["properties"], "geometry": f["geometry"]}
            for f in features
        ),
        key=lambda f: (f["properties"]["WARNCELLID"], f["properties"].get("FID") or 0),
    )
    document = {"type": "FeatureCollection", "features": rows}
    text = json.dumps(document, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return (text + "\n").encode()


def fetch_layer(
    get: HttpGet, layer: CellLayer, count: int = WFS_PAGE, pause: float = PAUSE_SECONDS
) -> tuple[bytes, list[dict], int]:
    """Page through one WFS layer; the canonical file, the pages as fetched, the feature count."""
    features: list[dict] = []
    pages: list[dict] = []
    seen: set[object] = set()
    matched: int | None = None
    while matched is None or len(features) < matched:
        if pages:
            time.sleep(pause)
        url = page_url(layer, len(features), count)
        response = get(url)
        pages.append({"url": url, "bytes": len(response.body), "sha256": sha256(response.body)})
        document = json.loads(response.body)
        batch = document.get("features") or []
        matched = int(document.get("numberMatched", len(batch)))
        if not batch:
            break
        ids = [f.get("properties", {}).get("WARNCELLID") for f in batch]
        repeated = sorted({str(i) for i in ids if i in seen} | _repeated(ids))
        if repeated:
            msg = (
                f"{layer.type_name}: page {len(pages)} repeats cell ids {', '.join(repeated[:5])};"
                " the server's paging is not stable"
            )
            raise FetchError(msg)
        seen.update(ids)
        features.extend(batch)
    if matched is None or len(features) != matched:
        msg = f"{layer.type_name}: {len(features)} features fetched, the server matched {matched}"
        raise FetchError(msg)
    return canonical_cells(features), pages, matched


def cell_licences(cells: list[Cell]) -> dict:
    """Every licence the credits of a layer name, the cells whose credit names none, the counts."""
    by_credit = Counter(c.credit for c in cells)
    rows = [
        {
            "credit": credit,
            "licence": credit_licence(credit),
            "outline_drawable": outline_drawable(credit),
            "cells": count,
        }
        for credit, count in sorted(by_credit.items(), key=lambda item: (-item[1], item[0]))
    ]
    named = sorted({r["licence"] for r in rows if r["licence"]})
    return {
        "licence": " AND ".join([DWD_LICENCE, *named]),
        "licences_found": named,
        "cells_without_named_licence": sum(r["cells"] for r in rows if r["licence"] is None),
        "geometry_credits": rows,
    }


def _repeated(ids: list[object]) -> set[str]:
    return {str(i) for i in ids if ids.count(i) > 1}


def _release_date(last_modified: str | None, now: datetime) -> str:
    if last_modified:
        return parsedate_to_datetime(last_modified).astimezone(UTC).date().isoformat()
    return now.astimezone(UTC).date().isoformat()


def _write(folder: Path, name: str, data: bytes) -> None:
    partial = folder / f"{name}.part"
    partial.write_bytes(data)
    partial.replace(folder / name)


def fetch_reference(
    folder: Path,
    get: HttpGet,
    now: datetime,
    tool: str,
    pause: float = PAUSE_SECONDS,
) -> dict:
    """Download every layer and site list, check them, and pin them in ``folder``.

    Files go to ``<folder>.part`` first; the folder appears only when every layer parsed with
    unique cell ids, every count equals the server's and every site list parsed. An existing
    folder is never overwritten.
    """
    if folder.exists():
        msg = f"{folder} exists; a pinned release is never overwritten, pass another --out"
        raise FetchError(msg)
    work = folder.with_name(f"{folder.name}.part")
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)
    try:
        manifest = _fetch_into(work, get, now, tool, pause)
    except Exception:
        shutil.rmtree(work, ignore_errors=True)
        raise
    work.rename(folder)
    return manifest


def _fetch_into(work: Path, get: HttpGet, now: datetime, tool: str, pause: float) -> dict:
    fetched = now.astimezone(UTC)
    files: list[dict] = []
    for layer in CELL_LAYERS:
        data, pages, count = fetch_layer(get, layer, pause=pause)
        cells = parse_cells(data, layer.kind)
        if len(cells) != count:
            msg = f"{layer.type_name}: {len(cells)} cells parsed, the server matched {count}"
            raise FetchError(msg)
        _write(work, layer.filename, data)
        files.append(
            {
                "name": layer.filename,
                "kind": "cells",
                "area_kind": layer.kind.value,
                "type_name": layer.type_name,
                "url": WFS_URL,
                "pages": pages,
                "features": count,
                "bytes": len(data),
                "sha256": sha256(data),
                "release_date": fetched.date().isoformat(),
                **cell_licences(cells),
                "attribution": f"{DWD_ATTRIBUTION}; {CELL_GEOMETRY_NOTE}",
            }
        )
    for site_list in SITE_LISTS:
        time.sleep(pause)
        response = get(site_list.url)
        parse_site_list(response.body)
        _write(work, site_list.filename, response.body)
        files.append(_site_entry(site_list, response, fetched))
    manifest = {
        "format": MANIFEST_FORMAT,
        "version": 1,
        "tool": tool,
        "fetched_at": fetched.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "release_date": fetched.date().isoformat(),
        "files": files,
    }
    text = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    _write(work, MANIFEST, text.encode())
    return manifest


def _site_entry(site_list: SiteList, response: Response, fetched: datetime) -> dict:
    return {
        "name": site_list.filename,
        "kind": "sites",
        "group": site_list.group.value,
        "resolution": site_list.resolution.value,
        "url": site_list.url,
        "last_modified": response.last_modified,
        "bytes": len(response.body),
        "sha256": sha256(response.body),
        "release_date": _release_date(response.last_modified, fetched),
        "licence": DWD_LICENCE,
        "attribution": DWD_ATTRIBUTION,
    }


def read_manifest(folder: Path) -> dict:
    """The manifest of ``folder`` after checking that every file matches its size and sha256."""
    path = folder / MANIFEST
    if not path.is_file():
        msg = f"{path} is missing; run gerlines-signals fetch-reference first"
        raise FetchError(msg)
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if manifest.get("format") != MANIFEST_FORMAT or manifest.get("version") != 1:
        msg = f"{path} is not a version 1 {MANIFEST_FORMAT} manifest"
        raise FetchError(msg)
    names = {entry["name"] for entry in manifest["files"]}
    expected = {layer.filename for layer in CELL_LAYERS} | {s.filename for s in SITE_LISTS}
    if missing := sorted(expected - names):
        msg = f"{path} lists no entry for {', '.join(missing)}"
        raise FetchError(msg)
    for entry in manifest["files"]:
        file = folder / entry["name"]
        data = file.read_bytes() if file.is_file() else None
        if data is None or len(data) != entry["bytes"] or sha256(data) != entry["sha256"]:
            msg = f"{file} does not match the size and sha256 pinned in {MANIFEST}"
            raise FetchError(msg)
    return manifest


def latest_release(root: Path) -> Path | None:
    """The newest dated folder under ``root`` that holds a manifest."""
    folders = sorted(p.parent for p in root.glob(f"*/{MANIFEST}"))
    return folders[-1] if folders else None

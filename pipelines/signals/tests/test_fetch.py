import json
import urllib.parse
from datetime import UTC, datetime
from pathlib import Path

import pytest

from gerlines_signals.cells import CellError
from gerlines_signals.fetch import (
    MANIFEST,
    FetchError,
    Response,
    canonical_cells,
    fetch_layer,
    fetch_reference,
    latest_release,
    page_url,
    read_manifest,
)
from gerlines_signals.sources import CELL_LAYERS, SITE_LISTS, AreaKind

FIXTURES = Path(__file__).parent / "fixtures" / "dwd-reference-saarland"
NOW = datetime(2026, 11, 12, 19, 30, tzinfo=UTC)
LAST_MODIFIED = "Thu, 12 Nov 2026 19:20:01 GMT"


class FakeWfs:
    """Serves the fixture layers in pages, as GeoServer does: session ids, a time stamp, paging."""

    def __init__(self, matched_offset: int = 0, overlap: int = 0) -> None:
        self.calls: list[str] = []
        self.matched_offset = matched_offset
        self.overlap = overlap
        self.layers = {
            layer.type_name: json.loads((FIXTURES / layer.filename).read_text(encoding="utf-8"))
            for layer in CELL_LAYERS
        }

    def __call__(self, url: str) -> Response:
        self.calls.append(url)
        if url.endswith(".txt"):
            name = next(s.filename for s in SITE_LISTS if s.url == url)
            return Response((FIXTURES / name).read_bytes(), LAST_MODIFIED)
        query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
        features = self.layers[query["typeNames"]]["features"]
        start, count = int(query["startIndex"]), int(query["count"])
        start = max(0, start - self.overlap) if start else start
        page = [
            {**f, "id": f"fid-{len(self.calls)}-{i}"}
            for i, f in enumerate(reversed(features[start : start + count]))
        ]
        body = {
            "type": "FeatureCollection",
            "features": page,
            "numberMatched": len(features) + self.matched_offset,
            "numberReturned": len(page),
            "timeStamp": f"2026-11-12T19:{len(self.calls):02d}:00Z",
        }
        return Response(json.dumps(body).encode(), None)


def test_page_url_sorts_by_cell_id_and_asks_for_geojson() -> None:
    url = page_url(CELL_LAYERS[0], 4000)
    query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
    assert query["typeNames"] == "dwd:Warngebiete_Gemeinden"
    assert query["sortBy"] == "WARNCELLID,FID"
    assert query["outputFormat"] == "application/json"
    assert query["startIndex"] == "4000"


def test_pages_through_a_layer_and_writes_a_canonical_file_that_does_not_depend_on_paging() -> None:
    layer = CELL_LAYERS[0]
    small, pages, count = fetch_layer(FakeWfs(), layer, count=4, pause=0)
    large, one_page, _ = fetch_layer(FakeWfs(), layer, count=100, pause=0)
    assert count == 13
    assert len(pages) == 4
    assert len(one_page) == 1
    assert small == large
    document = json.loads(small)
    ids = [f["properties"]["WARNCELLID"] for f in document["features"]]
    assert ids == sorted(ids)
    assert all("id" not in f for f in document["features"])
    assert set(document) == {"type", "features"}
    assert small == canonical_cells(list(reversed(document["features"])))


def test_refuses_a_layer_whose_count_differs_from_what_the_server_matched() -> None:
    with pytest.raises(FetchError, match="matched"):
        fetch_layer(FakeWfs(matched_offset=1), CELL_LAYERS[0], count=100, pause=0)


def test_fetches_a_release_pins_every_file_and_reads_it_back(tmp_path: Path) -> None:
    server = FakeWfs()
    manifest = fetch_reference(tmp_path / "2026-11-12", server, NOW, "test/1", pause=0)
    assert manifest["release_date"] == "2026-11-12"
    assert manifest["fetched_at"] == "2026-11-12T19:30:00Z"
    names = {entry["name"] for entry in manifest["files"]}
    assert names == {layer.filename for layer in CELL_LAYERS} | {s.filename for s in SITE_LISTS}
    municipal = next(e for e in manifest["files"] if e.get("area_kind") == AreaKind.MUNICIPALITY)
    assert municipal["features"] == 13
    assert municipal["licence"] == "CC-BY-4.0 AND DL-DE-BY-2.0"
    assert municipal["licences_found"] == ["DL-DE-BY-2.0"]
    assert municipal["cells_without_named_licence"] == 0
    assert municipal["geometry_credits"] == [
        {
            "credit": "© GeoBasis-DE / BKG 2021 (Daten modifiziert)",
            "licence": "DL-DE-BY-2.0",
            "outline_drawable": True,
            "cells": 13,
        }
    ]
    site = next(e for e in manifest["files"] if e["kind"] == "sites")
    assert site["release_date"] == "2026-11-12"
    assert site["last_modified"] == LAST_MODIFIED
    assert read_manifest(tmp_path / "2026-11-12") == manifest
    assert not list((tmp_path / "2026-11-12").glob("*.part"))


def test_a_changed_file_breaks_the_pin(tmp_path: Path) -> None:
    folder = tmp_path / "2026-11-12"
    fetch_reference(folder, FakeWfs(), NOW, "test/1", pause=0)
    target = folder / SITE_LISTS[0].filename
    target.write_bytes(target.read_bytes().replace(b"Berus", b"Borus"))
    with pytest.raises(FetchError, match="sha256"):
        read_manifest(folder)


def test_a_manifest_without_every_file_is_refused(tmp_path: Path) -> None:
    folder = tmp_path / "2026-11-12"
    manifest = fetch_reference(folder, FakeWfs(), NOW, "test/1", pause=0)
    manifest["files"] = manifest["files"][1:]
    (folder / MANIFEST).write_text(json.dumps(manifest), encoding="utf-8")
    with pytest.raises(FetchError, match="no entry"):
        read_manifest(folder)
    with pytest.raises(FetchError, match="missing"):
        read_manifest(tmp_path / "nowhere")


def test_latest_release_is_the_newest_folder_with_a_manifest(tmp_path: Path) -> None:
    assert latest_release(tmp_path) is None
    for day in ("2026-11-10", "2026-11-12"):
        (tmp_path / day).mkdir()
        (tmp_path / day / MANIFEST).write_text("{}", encoding="utf-8")
    (tmp_path / "2026-11-13").mkdir()
    assert latest_release(tmp_path) == tmp_path / "2026-11-12"


def test_refuses_a_layer_whose_pages_repeat_a_cell(tmp_path: Path) -> None:
    with pytest.raises(FetchError, match="repeats cell ids"):
        fetch_layer(FakeWfs(overlap=1), CELL_LAYERS[0], count=4, pause=0)


def test_a_release_with_a_repeated_cell_is_not_pinned(tmp_path: Path) -> None:
    class Repeating(FakeWfs):
        def __call__(self, url: str) -> Response:
            response = super().__call__(url)
            if url.endswith(".txt"):
                return response
            document = json.loads(response.body)
            document["features"].append(document["features"][0])
            document["numberMatched"] += 1
            return Response(json.dumps(document).encode(), None)

    folder = tmp_path / "2026-11-12"
    with pytest.raises(FetchError, match="repeats cell ids"):
        fetch_reference(folder, Repeating(), NOW, "test/1", pause=0)
    assert not folder.exists()
    assert not (tmp_path / "2026-11-12.part").exists()


def test_a_cell_file_that_does_not_parse_is_not_pinned(tmp_path: Path) -> None:
    class BadId(FakeWfs):
        def __call__(self, url: str) -> Response:
            response = super().__call__(url)
            if url.endswith(".txt"):
                return response
            document = json.loads(response.body)
            document["features"][0]["properties"]["WARNCELLID"] = 42
            return Response(json.dumps(document).encode(), None)

    folder = tmp_path / "2026-11-12"
    with pytest.raises(CellError):
        fetch_reference(folder, BadId(), NOW, "test/1", pause=0)
    assert not folder.exists()


def test_a_pinned_folder_is_never_overwritten(tmp_path: Path) -> None:
    folder = tmp_path / "2026-11-12"
    first = fetch_reference(folder, FakeWfs(), NOW, "test/1", pause=0)
    with pytest.raises(FetchError, match="never overwritten"):
        fetch_reference(folder, FakeWfs(), NOW, "test/2", pause=0)
    assert read_manifest(folder) == first

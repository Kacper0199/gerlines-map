import json
from pathlib import Path

import pytest

from gerlines_catalog import commons, photo_commands
from gerlines_catalog.photo_commands import CANDIDATES_FILE, add_candidates, decide
from gerlines_catalog.photos import PHOTOS_FILE, PhotoError, read_photos


def page(title: str, **info: object) -> dict:
    name = title.removeprefix("File:").replace(" ", "_")
    return {
        "title": title,
        "retrieved_at": "2026-12-08T02:00:00+00:00",
        "imageinfo": [
            {
                "url": f"https://upload.wikimedia.org/wikipedia/commons/a/ab/{name}",
                "thumburl": f"https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/{name}/330px-{name}",
                "width": 5184,
                "height": 3456,
                "mime": "image/jpeg",
                "sha1": "b" * 40,
                "extmetadata": {
                    "Artist": {"value": "Rail Fan"},
                    "License": {"value": "cc0"},
                    "LicenseShortName": {"value": "CC0"},
                    "ImageDescription": {"value": "143 925 at Köln Hbf"},
                },
                **info,
            }
        ],
    }


@pytest.fixture
def pages(monkeypatch: pytest.MonkeyPatch) -> dict[str, dict]:
    known = {
        "File:143 925 Köln.jpg": page("File:143 925 Köln.jpg"),
        "File:143 small.jpg": page("File:143 small.jpg", width=640, height=480),
    }

    def file_pages(_cache: object, titles: list[str], **_kwargs: object) -> dict[str, dict]:
        return {title: known[title] for title in titles if title in known}

    monkeypatch.setattr(commons, "file_pages", file_pages)
    return known


@pytest.fixture
def folders(catalog_copy: Path, tmp_path: Path) -> tuple[Path, Path]:
    photos = tmp_path / "photos"
    photos.mkdir()
    document = {
        "retrieved_at": "2026-11-08T02:00:00+00:00",
        "series": [{"series_id": "db-403", "candidates": [], "left_out": {}}],
    }
    (photos / CANDIDATES_FILE).write_text(json.dumps(document))
    (catalog_copy / PHOTOS_FILE).unlink(missing_ok=True)
    return catalog_copy, photos


def candidates_of(photos: Path, series_id: str) -> list[dict]:
    document = json.loads((photos / CANDIDATES_FILE).read_text())
    entry = next(e for e in document["series"] if e["series_id"] == series_id)
    return entry["candidates"]


def test_a_named_file_becomes_a_candidate_of_a_series_without_category(
    folders: tuple[Path, Path], pages: dict, capsys: pytest.CaptureFixture[str]
) -> None:
    catalog, photos = folders
    status = add_candidates(None, catalog, photos, "db-143", ["File:143_925_Köln.jpg"])
    assert status == 0
    [added] = candidates_of(photos, "db-143")
    assert added["file_title"] == "File:143 925 Köln.jpg"
    assert added["found_by"] == "commons-file"
    assert added["licence"]["licence_id"] == "CC0-1.0"
    assert json.loads(capsys.readouterr().out)["added"] == ["File:143 925 Köln.jpg"]
    record = decide(
        catalog, photos, series_id="db-143", file_title="File:143 925 Köln.jpg",
        decision="approve", reason="143 925 in red with double-deck coaches", by="pick:PHOTOS",
    )  # fmt: skip
    assert record.found_by == "commons-file"
    assert read_photos(catalog / PHOTOS_FILE)[0].series_id == "db-143"


def test_adding_twice_keeps_one_candidate(folders: tuple[Path, Path], pages: dict) -> None:
    catalog, photos = folders
    add_candidates(None, catalog, photos, "db-403", ["File:143 925 Köln.jpg"])
    add_candidates(None, catalog, photos, "db-403", ["File:143 925 Köln.jpg"])
    assert len(candidates_of(photos, "db-403")) == 1


def test_files_the_rules_leave_out_are_reported_not_added(
    folders: tuple[Path, Path], pages: dict, capsys: pytest.CaptureFixture[str]
) -> None:
    catalog, photos = folders
    status = add_candidates(
        None, catalog, photos, "db-143", ["File:143 small.jpg", "File:Not there.jpg"]
    )
    assert status == 1
    report = json.loads(capsys.readouterr().out)
    assert report["left_out"] == {
        "File:143 small.jpg": "narrower than 960 px",
        "File:Not there.jpg": "file missing",
    }
    assert candidates_of(photos, "db-143") == []


def test_an_unknown_series_is_refused(folders: tuple[Path, Path], pages: dict) -> None:
    catalog, photos = folders
    with pytest.raises(PhotoError, match="unknown series db-999"):
        add_candidates(None, catalog, photos, "db-999", ["File:143 925 Köln.jpg"])


def test_a_new_candidate_search_keeps_the_named_files(
    folders: tuple[Path, Path], pages: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    catalog, photos = folders
    add_candidates(None, catalog, photos, "db-143", ["File:143 925 Köln.jpg"])
    monkeypatch.setattr(
        commons,
        "collect",
        lambda _cache, series, **_kwargs: [
            commons.SeriesCandidates(series_id, qid, category, None)
            for series_id, qid, category in series
        ],
    )
    photo_commands.candidates(None, catalog, photos, refresh=False)
    assert [c["file_title"] for c in candidates_of(photos, "db-143")] == ["File:143 925 Köln.jpg"]


def test_a_new_candidate_search_reads_the_named_files_again(
    folders: tuple[Path, Path], pages: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    catalog, photos = folders
    add_candidates(None, catalog, photos, "db-143", ["File:143 925 Köln.jpg"])
    meta = pages["File:143 925 Köln.jpg"]["imageinfo"][0]["extmetadata"]
    meta["License"] = {"value": "cc-by-nd-4.0"}
    monkeypatch.setattr(
        commons,
        "collect",
        lambda _cache, series, **_kwargs: [
            commons.SeriesCandidates(series_id, qid, category, None)
            for series_id, qid, category in series
        ],
    )
    photo_commands.candidates(None, catalog, photos, refresh=False)
    assert candidates_of(photos, "db-143") == []
    document = json.loads((photos / CANDIDATES_FILE).read_text())
    entry = next(e for e in document["series"] if e["series_id"] == "db-143")
    assert entry["left_out"] == {"licence not allowed: cc-by-nd-4.0": 1}

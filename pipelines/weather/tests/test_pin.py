import urllib.error
from pathlib import Path

from gerlines_weather import fetch as fetching
from gerlines_weather.obs import GUST_OBS, TEMPERATURE_OBS
from gerlines_weather.pin import pin_files, relative_path


def fake_fetcher(folder: Path, answers: dict[str, object], sleeps: list[float]) -> fetching.Fetcher:
    def getter(url: str, headers: dict[str, str]) -> bytes:
        assert headers["User-Agent"] == "GerLines/0.1.0 (+test)"
        answer = answers[url]
        if isinstance(answer, int):
            raise urllib.error.HTTPError(url, answer, "status", {}, None)
        return answer

    return fetching.Fetcher(
        folder,
        "GerLines/0.1.0 (+test)",
        "CC BY 4.0",
        pause_s=1.0,
        getter=getter,
        sleep=sleeps.append,
    )


def test_pinning_skips_a_missing_file_and_stops_at_once_on_a_busy_server(tmp_path):
    files = [(TEMPERATURE_OBS, 1), (TEMPERATURE_OBS, 2), (GUST_OBS, 3), (GUST_OBS, 4)]
    answers = {
        TEMPERATURE_OBS.url(1): b"zip one",
        TEMPERATURE_OBS.url(2): 404,
        GUST_OBS.url(3): 503,
        GUST_OBS.url(4): b"never asked",
    }
    sleeps: list[float] = []
    report = pin_files(fake_fetcher(tmp_path, answers, sleeps), files, budget_bytes=1_000)
    manifest = fetching.read_manifest(tmp_path)
    assert report.pinned == {"temperature": 1}
    assert [entry["site_id"] for entry in report.without_file] == [2]
    assert report.stopped == {"reason": "HTTP 503", "url": GUST_OBS.url(3)}
    assert report.left == {"gust": 2}
    assert list(manifest) == [TEMPERATURE_OBS.url(1)]
    assert manifest[TEMPERATURE_OBS.url(1)].path == relative_path(TEMPERATURE_OBS.url(1))
    assert sleeps == [1.0, 1.0]


def test_pinning_stops_at_the_byte_budget(tmp_path):
    files = [(TEMPERATURE_OBS, 1), (TEMPERATURE_OBS, 2)]
    answers = {TEMPERATURE_OBS.url(1): b"x" * 50, TEMPERATURE_OBS.url(2): b"y" * 50}
    report = pin_files(fake_fetcher(tmp_path, answers, []), files, budget_bytes=40)
    assert report.pinned == {"temperature": 1}
    assert report.stopped == {"reason": "budget reached", "bytes": 50}
    assert report.left == {"temperature": 1}

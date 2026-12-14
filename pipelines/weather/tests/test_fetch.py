import hashlib

import pytest

from gerlines_weather.fetch import (
    MANIFEST,
    Fetcher,
    ManifestError,
    env_settings,
    read_manifest,
    user_agent,
)


class Recorder:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, str]]] = []
        self.sleeps: list[float] = []

    def get(self, url: str, headers: dict[str, str]) -> bytes:
        self.calls.append((url, headers))
        return f"body of {url}".encode()

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)


def _fetcher(tmp_path, recorder: Recorder) -> Fetcher:
    return Fetcher(
        tmp_path,
        "gerlines/0.1.0 (+https://example.org)",
        "CC BY 4.0",
        pause_s=0.5,
        getter=recorder.get,
        sleep=recorder.sleep,
    )


def test_a_fetch_is_pinned_with_size_digest_and_time(tmp_path):
    recorder = Recorder()
    entry = _fetcher(tmp_path, recorder).fetch("https://example.org/a.zip", "x/a.zip")
    body = b"body of https://example.org/a.zip"
    assert (tmp_path / "x" / "a.zip").read_bytes() == body
    assert entry.bytes == len(body)
    assert entry.sha256 == hashlib.sha256(body).hexdigest()
    assert entry.fetched_at.endswith("+00:00")
    assert read_manifest(tmp_path)["https://example.org/a.zip"] == entry
    assert recorder.calls[0][1]["User-Agent"] == "gerlines/0.1.0 (+https://example.org)"


def test_a_pinned_file_is_not_fetched_again_and_requests_pause(tmp_path):
    recorder = Recorder()
    fetcher = _fetcher(tmp_path, recorder)
    fetcher.fetch("https://example.org/a.zip", "a.zip")
    fetcher.fetch("https://example.org/a.zip", "a.zip")
    fetcher.fetch("https://example.org/b.zip", "b.zip")
    assert [url for url, _ in recorder.calls] == [
        "https://example.org/a.zip",
        "https://example.org/b.zip",
    ]
    assert recorder.sleeps == [0.5]
    assert len((tmp_path / MANIFEST).read_text().splitlines()) == 2


def test_a_changed_pinned_file_is_refused(tmp_path):
    recorder = Recorder()
    fetcher = _fetcher(tmp_path, recorder)
    fetcher.fetch("https://example.org/a.zip", "a.zip")
    (tmp_path / "a.zip").write_bytes(b"changed")
    with pytest.raises(ManifestError):
        fetcher.fetch("https://example.org/a.zip", "a.zip")


def test_only_the_two_user_agent_keys_are_read_from_the_env_file(tmp_path):
    env = tmp_path / ".env"
    env.write_text('APP_NAME=gerlines\nAPP_CONTACT="https://example.org"\nSECRET=do-not-read\n')
    assert env_settings(env) == {"APP_NAME": "gerlines", "APP_CONTACT": "https://example.org"}
    assert user_agent(env, {}) == "gerlines/0.1.0 (+https://example.org)"

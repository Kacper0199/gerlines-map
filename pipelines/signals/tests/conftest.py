import hashlib
import json
import os
import secrets
from collections.abc import Callable, Iterator
from pathlib import Path

import psycopg
import pytest
from psycopg.conninfo import make_conninfo

from gerlines_common import migration_statements
from gerlines_signals.fetch import MANIFEST, MANIFEST_FORMAT
from gerlines_signals.sources import CELL_LAYERS, SITE_LISTS

ROOT = Path(__file__).resolve().parents[3]
MIGRATIONS = ROOT / "packages" / "db" / "migrations"
MAINTENANCE_DATABASE = "postgres"
FIXTURES = Path(__file__).parent / "fixtures" / "dwd-reference-saarland"


def admin_url() -> str:
    """The server's maintenance database, never an application database such as ``gerlines``."""
    url = os.environ.get("DATABASE_URL")
    if url:
        return make_conninfo(url, dbname=MAINTENANCE_DATABASE)
    return make_conninfo(
        host=os.environ.get("POSTGRES_HOST", "127.0.0.1"),
        port=os.environ.get("POSTGRES_PORT", "5433"),
        user=os.environ.get("POSTGRES_USER", "gerlines"),
        password=os.environ.get("POSTGRES_PASSWORD", "change-me-locally"),
        dbname=MAINTENANCE_DATABASE,
    )


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    for item in items:
        if "database_url" in set(getattr(item, "fixturenames", ())):
            item.add_marker(pytest.mark.db)


def run_file(url: str, path: Path) -> None:
    with psycopg.connect(url, autocommit=True) as conn:
        for statement in migration_statements(path.read_text()):
            conn.execute(statement)


def migrate(url: str) -> None:
    """Apply every up migration; the scheduler stops once 0001 made the extension."""
    with psycopg.connect(url, autocommit=True) as conn:
        for path in sorted(MIGRATIONS.glob("*.up.sql")):
            for statement in migration_statements(path.read_text()):
                conn.execute(statement)
            if path.name.startswith("0001_"):
                conn.execute("SELECT _timescaledb_functions.stop_background_workers()")


@pytest.fixture
def database_url() -> Iterator[str]:
    """A throwaway database with every migration applied."""
    server = admin_url()
    required = os.environ.get("GERLINES_DB_TESTS") == "required" or os.environ.get("CI") in {
        "1",
        "true",
    }
    try:
        admin = psycopg.connect(server, autocommit=True, connect_timeout=3)
    except psycopg.OperationalError as error:
        if required:
            raise
        pytest.skip(f"no database server answers ({error.__class__.__name__}); run pnpm infra:up")
    name = f"gerlines_test_signals_{secrets.token_hex(5)}"
    with admin:
        admin.execute(f'CREATE DATABASE "{name}" TEMPLATE template0')
        try:
            url = make_conninfo(server, dbname=name)
            migrate(url)
            yield url
        finally:
            admin.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


@pytest.fixture
def file_runner() -> Callable[[str, Path], None]:
    return run_file


def write_release(folder: Path, changes: dict[str, bytes] | None = None) -> dict:
    """The Saarland fixture files as a release folder with its manifest, files replaced by
    ``changes`` first."""
    folder.mkdir(parents=True, exist_ok=True)
    files = []
    for layer in CELL_LAYERS:
        data = (changes or {}).get(layer.filename) or (FIXTURES / layer.filename).read_bytes()
        (folder / layer.filename).write_bytes(data)
        files.append(
            {
                "name": layer.filename,
                "kind": "cells",
                "area_kind": layer.kind.value,
                "url": "https://maps.dwd.de/geoserver/wfs",
                "features": len(json.loads(data)["features"]),
                "bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
                "release_date": "2026-11-12",
            }
        )
    for site_list in SITE_LISTS:
        data = (changes or {}).get(site_list.filename) or (
            FIXTURES / site_list.filename
        ).read_bytes()
        (folder / site_list.filename).write_bytes(data)
        files.append(
            {
                "name": site_list.filename,
                "kind": "sites",
                "url": site_list.url,
                "bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
                "release_date": "2026-11-12",
            }
        )
    manifest = {
        "format": MANIFEST_FORMAT,
        "version": 1,
        "tool": "test",
        "fetched_at": "2026-11-12T19:30:00Z",
        "release_date": "2026-11-12",
        "files": files,
    }
    (folder / MANIFEST).write_text(json.dumps(manifest), encoding="utf-8")
    return manifest


@pytest.fixture
def release_writer() -> Callable[..., dict]:
    return write_release

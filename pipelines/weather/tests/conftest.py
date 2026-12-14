import hashlib
import io
import json
import os
import secrets
import zipfile
from collections.abc import Callable, Iterator
from pathlib import Path

import psycopg
import pytest
from psycopg.conninfo import make_conninfo

from gerlines_common import migration_statements
from gerlines_weather.fetch import MANIFEST
from gerlines_weather.obs import BY_PRODUCT
from gerlines_weather.sources import CDC

ROOT = Path(__file__).resolve().parents[3]
MIGRATIONS = ROOT / "packages" / "db" / "migrations"
FIXTURES = Path(__file__).parent / "fixtures"
MAINTENANCE_DATABASE = "postgres"
SPAN = "20250511_20261111"
FETCHED_AT = "2026-11-12T20:05:00+00:00"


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
    name = f"gerlines_test_weather_{secrets.token_hex(5)}"
    with admin:
        admin.execute(f'CREATE DATABASE "{name}" TEMPLATE template0')
        try:
            url = make_conninfo(server, dbname=name)
            migrate(url)
            yield url
        finally:
            admin.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


CUTS: dict[tuple[str, int], tuple[str, str, dict[str, str]]] = {
    ("temperature", 1072): ("dwd-produkt-tu-01072.txt", f"produkt_tu_stunde_{SPAN}_01072.txt", {}),
    ("temperature", 5426): (
        "dwd-produkt-tu-05426.txt",
        f"produkt_tu_stunde_{SPAN}_05426.txt",
        {
            f"Metadaten_Fehlwerte_05426_{SPAN}.txt": "dwd-fehlwerte-tu-05426.txt",
            f"Metadaten_Fehldaten_05426_{SPAN}.txt": "dwd-fehldaten-tu-05426.txt",
        },
    ),
    ("precipitation", 5426): (
        "dwd-produkt-rr-05426.txt",
        f"produkt_rr_stunde_{SPAN}_05426.txt",
        {},
    ),
    ("gust", 5426): ("dwd-produkt-fx-05426.txt", f"produkt_fx_stunde_{SPAN}_05426.txt", {}),
    ("snow_depth", 5426): (
        "dwd-produkt-nieder-tag-05426.txt",
        f"produkt_nieder_tag_{SPAN}_05426.txt",
        {"Metadaten_Parameter_nieder_tag_05426.txt": "dwd-parameter-nieder-tag-05426.txt"},
    ),
    ("gust", 1757): ("dwd-produkt-fx-01757.txt", f"produkt_fx_stunde_{SPAN}_01757.txt", {}),
    ("snow_depth", 917): (
        "dwd-produkt-nieder-tag-00917.txt",
        f"produkt_nieder_tag_{SPAN}_00917.txt",
        {"Metadaten_Parameter_nieder_tag_00917.txt": "dwd-parameter-nieder-tag-00917.txt"},
    ),
}


def station_zip(product_text: bytes, member: str, extras: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, data in extras.items():
            archive.writestr(name, data)
        archive.writestr(member, product_text)
    return buffer.getvalue()


def relative_path(url: str) -> str:
    return "dwd/" + url.removeprefix(CDC + "/")


def pin_files(
    folder: Path,
    changes: dict[tuple[str, int], bytes] | None = None,
    fetched_at: str = FETCHED_AT,
) -> dict[tuple[str, int], str]:
    """The fixture cuts as pinned station zips with a manifest; ``changes`` replaces a product
    text. Returns the URL per product and site."""
    folder.mkdir(parents=True, exist_ok=True)
    urls = {}
    lines = []
    for (product, site), (fixture, member, extras) in CUTS.items():
        text = (changes or {}).get((product, site)) or (FIXTURES / fixture).read_bytes()
        data = station_zip(
            text, member, {name: (FIXTURES / f).read_bytes() for name, f in extras.items()}
        )
        url = BY_PRODUCT[product].url(site)
        path = folder / relative_path(url)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        urls[(product, site)] = url
        lines.append(
            json.dumps(
                {
                    "url": url,
                    "path": relative_path(url),
                    "fetched_at": fetched_at,
                    "bytes": len(data),
                    "sha256": hashlib.sha256(data).hexdigest(),
                    "licence": "CC BY 4.0",
                }
            )
        )
    (folder / MANIFEST).write_text("\n".join(lines) + "\n")
    return urls


@pytest.fixture
def pin() -> Callable[..., dict[tuple[str, int], str]]:
    return pin_files


@pytest.fixture
def cut_text() -> Callable[[str, int], bytes]:
    def read(product: str, site: int) -> bytes:
        return (FIXTURES / CUTS[(product, site)][0]).read_bytes()

    return read

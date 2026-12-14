"""Pin the DWD station files of the sites that serve stop places but have no pinned file yet.

Products in a fixed order (temperature, precipitation, gusts, then snow depth of the precipitation
sites), sites that serve stop places before nearest-only sites, at most one request a second, a
byte budget for the run. A site listed without a file (404) is recorded and skipped; any other
error, and above all a 429 or 503 from the server, stops the run at once.
"""

import urllib.error
from dataclasses import dataclass, field

import psycopg

from gerlines_weather import fetch as fetching
from gerlines_weather.history import site_needs
from gerlines_weather.obs import PRODUCTS, Product
from gerlines_weather.sources import CDC

PIN_ORDER: tuple[str, ...] = ("temperature", "precipitation", "gust", "snow_depth")
PAUSE_S = 1.0


def relative_path(url: str) -> str:
    if not url.startswith(CDC + "/"):
        msg = f"unexpected URL {url}"
        raise ValueError(msg)
    return "dwd/" + url.removeprefix(CDC + "/")


@dataclass(slots=True)
class PinReport:
    budget_bytes: int
    bytes_fetched: int = 0
    requests: int = 0
    pinned: dict[str, int] = field(default_factory=dict)
    without_file: list[dict] = field(default_factory=list)
    stopped: dict | None = None
    left: dict[str, int] = field(default_factory=dict)


def wanted(cur: psycopg.Cursor, feed_version_id: int, manifest: dict) -> list[tuple[Product, int]]:
    """Unpinned station files in pin order: serving sites first, then nearest-only sites."""
    needs = site_needs(cur, feed_version_id)
    by_name = {product.name: product for product in PRODUCTS}
    out: list[tuple[Product, int]] = []
    for name in PIN_ORDER:
        product = by_name[name]
        serving = needs.serving.get(name, {})
        ordered = sorted(serving, key=lambda site: (-serving[site], site)) + sorted(
            needs.nearest_only.get(name, set())
        )
        out.extend((product, site) for site in ordered if product.url(site) not in manifest)
    return out


def pin_files(
    fetcher: fetching.Fetcher, files: list[tuple[Product, int]], budget_bytes: int
) -> PinReport:
    report = PinReport(budget_bytes)
    for index, (product, site) in enumerate(files):
        if report.bytes_fetched >= budget_bytes:
            report.stopped = {"reason": "budget reached", "bytes": report.bytes_fetched}
            _left(report, files[index:])
            return report
        url = product.url(site)
        try:
            entry = fetcher.fetch(url, relative_path(url))
        except urllib.error.HTTPError as error:
            report.requests = fetcher.requests
            if error.code == 404:
                fetcher.requests += 1
                report.without_file.append({"product": product.name, "site_id": site, "url": url})
                continue
            report.stopped = {"reason": f"HTTP {error.code}", "url": url}
            _left(report, files[index:])
            return report
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            report.stopped = {"reason": f"{type(error).__name__}: {error}", "url": url}
            _left(report, files[index:])
            return report
        report.requests = fetcher.requests
        report.bytes_fetched += entry.bytes
        report.pinned[product.name] = report.pinned.get(product.name, 0) + 1
    return report


def _left(report: PinReport, files: list[tuple[Product, int]]) -> None:
    for product, _ in files:
        report.left[product.name] = report.left.get(product.name, 0) + 1

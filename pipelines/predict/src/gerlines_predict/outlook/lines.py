"""Line identity in the converted piebro months, which carry a line name but no operator or
route: a line is a connected component of stations among the runs of one name (two runs of a name
belong together when they share a station). Timetable structure only, no outcome is read.
"""

from pathlib import Path

import polars as pl

FILE = "lines.parquet"
ORIGINS = "line_origins.parquet"
MIN_RUNS = 30


def components(pairs: list[tuple[int, int]]) -> dict[int, int]:
    """Union-find over station pairs: every station to the smallest station of its component."""
    parent: dict[int, int] = {}

    def find(node: int) -> int:
        root = node
        while parent.setdefault(root, root) != root:
            root = parent[root]
        while parent[node] != root:
            parent[node], node = root, parent[node]
        return root

    for a, b in pairs:
        ra, rb = find(a), find(b)
        if ra != rb:
            low, high = sorted((ra, rb))
            parent[high] = low
    return {node: find(node) for node in parent}


def build(out: Path) -> pl.DataFrame:
    """Writes ``lines.parquet`` (one row per line: ``line_id``, ``key``, ``line_name``, ``group``,
    busiest station, its two most frequent end stations, stations, runs) and
    ``line_origins.parquet`` (``line_name``, ``origin_eva`` to ``line_id``)."""
    served = (
        pl.scan_parquet(out / "line_station" / "*.parquet")
        .group_by("line_name", "origin_eva", "eva", "group")
        .agg(pl.col("arrivals", "ends", "runs").sum())
        .collect()
    )
    rows = []
    origins = []
    for (name,), frame in served.group_by(["line_name"], maintain_order=False):
        root = components(
            list(zip(frame["origin_eva"].to_list(), frame["eva"].to_list(), strict=True))
        )
        rooted = frame.with_columns(
            pl.col("eva").replace_strict(root, return_dtype=pl.Int32).alias("root")
        )
        for (component,), part in rooted.group_by(["root"]):
            by_station = part.group_by("eva").agg(pl.col("arrivals").sum(), pl.col("ends").sum())
            runs = int(part.group_by("origin_eva").agg(pl.col("runs").max())["runs"].sum())
            busiest = by_station.sort(["arrivals", "eva"], descending=[True, False])["eva"][0]
            ends = by_station.filter(pl.col("ends") > 0).sort(
                ["ends", "eva"], descending=[True, False]
            )
            group = (
                part.group_by("group")
                .agg(pl.col("arrivals").sum())
                .sort(["arrivals", "group"], descending=[True, False])["group"][0]
            )
            rows.append(
                {
                    "key": f"{name}@{busiest}",
                    "line_name": name,
                    "group": group,
                    "busiest_eva": int(busiest),
                    "end_a": int(ends["eva"][0]) if ends.height > 0 else None,
                    "end_b": int(ends["eva"][1]) if ends.height > 1 else None,
                    "stations": by_station.height,
                    "runs": runs,
                    "component": int(component),
                }
            )
            origins.extend(
                {"line_name": name, "origin_eva": int(origin), "key": f"{name}@{busiest}"}
                for origin in part["origin_eva"].unique().to_list()
            )
    lines = pl.DataFrame(rows).filter(pl.col("runs") >= MIN_RUNS).sort("key")
    lines = lines.with_row_index("line_id").with_columns(pl.col("line_id").cast(pl.Int32))
    lines.write_parquet(out / FILE)
    mapping = pl.DataFrame(origins).join(lines.select("key", "line_id"), on="key").drop("key")
    mapping.with_columns(pl.col("origin_eva").cast(pl.Int32)).sort(
        "line_name", "origin_eva"
    ).write_parquet(out / ORIGINS)
    return lines


def line_days(out: Path) -> pl.LazyFrame:
    """``line_hour`` keyed by ``line_id``."""
    mapping = pl.scan_parquet(out / ORIGINS)
    return (
        pl.scan_parquet(out / "line_hour" / "*.parquet")
        .join(mapping, on=["line_name", "origin_eva"], how="inner")
        .group_by("day", "line_id", "group", "hour")
        .agg(pl.col("n_obs", "n_lt3", "n_lt6", "n_lt16", "n_lt60", "n_cancelled").sum())
    )

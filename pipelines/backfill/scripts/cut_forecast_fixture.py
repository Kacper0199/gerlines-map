"""Cut the forecast-sample fixture from a real daily member: every row and column of a few trips,
each chosen by a rule (the smallest trip id among those with the fewest rows that meet it).

Usage: ``uv run python pipelines/backfill/scripts/cut_forecast_fixture.py <year.tar> <day>``.
"""

import sys
from datetime import date
from pathlib import Path

import polars as pl

from gerlines_backfill import bahnvorhersage

OUT = Path(__file__).resolve().parents[1] / "tests" / "fixtures"
EVENT = ["trip_id", "stop_sequence"]


def events(rows: pl.DataFrame) -> pl.DataFrame:
    arrivals = rows.filter(pl.col("is_arrival"))
    final = arrivals.filter(pl.col("is_final")).select(
        *EVENT,
        pl.col("is_cancelled").alias("final_cancelled"),
        pl.col("delay").alias("final_delay"),
        (pl.col("time_real") - pl.col("update_timestamp")).dt.total_minutes().alias("early_min"),
    )
    seen = arrivals.group_by(EVENT).agg(
        pl.col("update_timestamp").is_not_null().any().alias("realtime"),
        pl.col("is_cancelled").any().alias("any_cancelled"),
        pl.len().alias("updates"),
    )
    return seen.join(final, on=EVENT)


def trips(rows: pl.DataFrame) -> pl.DataFrame:
    stops = (
        events(rows)
        .group_by("trip_id")
        .agg(
            pl.len().alias("arrivals"),
            pl.col("realtime").sum().alias("realtime"),
            pl.col("final_cancelled").sum().alias("cancelled"),
            (pl.col("any_cancelled") & ~pl.col("final_cancelled")).sum().alias("withdrawn"),
            (pl.col("early_min") >= 10).sum().alias("stale_finals"),
            pl.col("final_delay").max().alias("max_delay"),
            pl.col("updates").max().alias("max_updates"),
        )
    )
    kinds = rows.group_by("trip_id").agg(pl.col("category").first(), pl.len().alias("rows"))
    return stops.join(kinds, on="trip_id")


RULES: dict[str, pl.Expr] = {
    "ICE with at least 8 arrivals and 15 updates at one stop": (pl.col("category") == "ICE")
    & (pl.col("arrivals") >= 8)
    & (pl.col("max_updates") >= 15),
    "rail trip with a cancelled stop and at least 4 served": (pl.col("category") != "Bus")
    & (pl.col("cancelled") >= 1)
    & (pl.col("arrivals") - pl.col("cancelled") >= 4),
    "a cancellation withdrawn before the end": (pl.col("category") != "Bus")
    & (pl.col("withdrawn") >= 1),
    "stops without any realtime row beside stops with one": (pl.col("category") != "Bus")
    & (pl.col("realtime") >= 2)
    & (pl.col("realtime") < pl.col("arrivals")),
    "a final received at least 10 minutes before the arrival it reports": (
        pl.col("category") != "Bus"
    )
    & (pl.col("stale_finals") >= 1),
    "RE 20 minutes late or more": (pl.col("category") == "RE") & (pl.col("max_delay") >= 1200),
    "S-Bahn with at least 6 arrivals": (pl.col("category") == "S") & (pl.col("arrivals") >= 6),
    "a bus": pl.col("category") == "Bus",
}


def main(archive: Path, day: date) -> None:
    rows = bahnvorhersage.read_day(bahnvorhersage.members(archive)[day]).rows()
    table = trips(rows)
    chosen: list[int] = []
    for name, rule in RULES.items():
        pick = table.filter(rule & ~pl.col("trip_id").is_in(chosen)).sort(["rows", "trip_id"])
        trip = pick["trip_id"][0]
        chosen.append(trip)
        print(f"{trip}: {name}")
    cut = rows.filter(pl.col("trip_id").is_in(chosen)).sort(
        ["trip_id", "stop_sequence", "is_arrival", "update_timestamp"], nulls_last=True
    )
    path = OUT / f"bahn-vorhersage-{day.isoformat()}.parquet"
    cut.write_parquet(path, compression="zstd", statistics=True)
    print(f"{path.name}: {cut.height} rows, {path.stat().st_size} bytes")


if __name__ == "__main__":
    main(Path(sys.argv[1]), date.fromisoformat(sys.argv[2]))

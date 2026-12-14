"""Affected passages from the Bahn-Vorhersage archive: one row per train, plan station and
non-neutral delay cause, at the train's final time there.

Each daily member is read by its byte range and never unpacked (``gerlines_backfill``); only final
rows at the plan's stations are decoded. The neutral codes of the persons rule are dropped while
the codes are mapped, before anything is grouped or written (docs/forecasting.md, section 15).
"""

import json
from datetime import date
from pathlib import Path

import polars as pl

from gerlines_backfill.bahnvorhersage import archive_for, members, read_day
from gerlines_predict.outlook import protocol

READ_COLUMNS = (
    "trip_id",
    "stop_id",
    "is_arrival",
    "time_real",
    "is_final",
    "is_cancelled",
    "message_codes",
)
PASSAGE_SCHEMA = {
    "eva": pl.Int32(),
    "trip_key": pl.String(),
    "cause": pl.String(),
    "at": pl.Datetime("us", "UTC"),
}


def plan_evas(plan_stations: Path) -> list[int]:
    return pl.read_csv(plan_stations, columns=["eva"])["eva"].unique().sort().to_list()


def passages_of(rows: pl.DataFrame) -> pl.DataFrame:
    """One row per train, station and cause from the final rows of a member: the arrival's final
    time where the train arrives, else the departure's."""
    if rows.is_empty():
        return pl.DataFrame(schema=PASSAGE_SCHEMA)
    coded = (
        rows.filter(pl.col("message_codes").is_not_null() & ~pl.col("is_cancelled"))
        .explode("message_codes", empty_as_null=True)
        .filter(pl.col("message_codes").is_in(list(protocol.IRIS_CAUSE)))
        .with_columns(
            pl.col("message_codes")
            .replace_strict(protocol.IRIS_CAUSE, return_dtype=pl.String)
            .alias("cause")
        )
    )
    return (
        coded.sort("is_arrival", descending=True)
        .group_by("trip_id", "stop_id", "cause", maintain_order=True)
        .agg(pl.col("time_real").first().alias("at"))
        .select(
            pl.col("stop_id").cast(pl.Int32).alias("eva"),
            pl.col("trip_id").cast(pl.String).alias("trip_key"),
            "cause",
            pl.col("at").dt.cast_time_unit("us"),
        )
        .filter(pl.col("at").is_not_null())
        .sort("eva", "cause", "at", "trip_key")
    )


def build(archives: Path, plan_stations: Path, out: Path, first: date, last: date) -> dict:
    """Writes ``passages/<day>.parquet`` per archive member of the window and a manifest of the
    members read; a member already written is kept."""
    evas = plan_evas(plan_stations)
    found: dict[date, object] = {}
    for year in range(first.year, last.year + 1):
        found.update(members(archive_for(archives, date(year, 1, 1))))
    folder = out / "passages"
    folder.mkdir(parents=True, exist_ok=True)
    entries = []
    for day in protocol.days(first, last):
        member = found.get(day)
        target = folder / f"{day.isoformat()}.parquet"
        note = folder / f"{day.isoformat()}.json"
        if member is None:
            entries.append({"day": day.isoformat(), "member": None})
            continue
        if target.exists() and note.exists():
            entries.append(json.loads(note.read_text()))
            continue
        read = read_day(member)
        rows = read.rows(READ_COLUMNS, where=pl.col("is_final") & pl.col("stop_id").is_in(evas))
        frame = passages_of(rows)
        frame.write_parquet(target, compression="zstd")
        entry = {
            "day": day.isoformat(),
            "member": f"{member.archive.name}:{member.name}",
            "bytes": member.size,
            "sha256": read.sha256,
            "final_rows_at_plan_stations": rows.height,
            "passages": frame.height,
        }
        note.write_text(json.dumps(entry, sort_keys=True) + "\n")
        entries.append(entry)
    manifest = {
        "source": "Bahn-Vorhersage parsed train delays (ODbL), DB Timetables (IRIS) as crawled",
        "plan_stations": len(evas),
        "window": [first.isoformat(), last.isoformat()],
        "members": entries,
    }
    (out / "passages-manifest.json").write_text(
        json.dumps(manifest, indent=1, sort_keys=True) + "\n"
    )
    return {"members": sum(entry.get("member") is not None for entry in entries)}

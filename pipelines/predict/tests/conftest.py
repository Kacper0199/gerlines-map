import gzip
import json
from datetime import UTC, date, datetime, timedelta

import polars as pl
import pytest

DAY = date(2026, 10, 5)
START = datetime(2026, 10, 5, 6, 0, tzinfo=UTC)

STOP_SCHEMA = {
    "service_date": pl.Date,
    "trip_key": pl.String,
    "stop_index": pl.Int16,
    "eva": pl.Int32,
    "scheduled_arrival": pl.Datetime("us", "UTC"),
    "scheduled_departure": pl.Datetime("us", "UTC"),
    "final_arrival": pl.Datetime("us", "UTC"),
    "final_departure": pl.Datetime("us", "UTC"),
    "arrival_delay_s": pl.Int32,
    "departure_delay_s": pl.Int32,
    "final_quality": pl.String,
    "cancelled": pl.Boolean,
    "additional": pl.Boolean,
    "has_plan_record": pl.Boolean,
    "trip_start": pl.Datetime("us", "UTC"),
}

TRIP_SCHEMA = {
    "service_date": pl.Date,
    "trip_key": pl.String,
    "train_type": pl.String,
    "train_number": pl.String,
    "line_name": pl.String,
    "category_code": pl.String,
    "category_rule": pl.String,
    "origin_eva": pl.Int32,
    "origin_departure": pl.Datetime("us", "UTC"),
    "replacement": pl.Boolean,
    "stops": pl.Int32,
}


def run_rows(
    key: str,
    evas: list[int],
    arrival_min: list[int | None],
    departure_min: list[int | None],
    cancelled: list[bool] | None = None,
) -> list[dict]:
    """Stops of one run in the converted layout, ten minutes apart: no arrival at the first, no
    departure at the last."""
    rows = []
    last = len(evas) - 1
    for index, eva in enumerate(evas):
        planned = START + timedelta(minutes=10 * index)
        arrival = arrival_min[index] if index > 0 else None
        departure = departure_min[index] if index < last else None
        rows.append(
            {
                "service_date": DAY,
                "trip_key": key,
                "stop_index": index,
                "eva": eva,
                "scheduled_arrival": planned if index > 0 else None,
                "scheduled_departure": planned + timedelta(minutes=1) if index < last else None,
                "final_arrival": None,
                "final_departure": None,
                "arrival_delay_s": None if arrival is None else arrival * 60,
                "departure_delay_s": None if departure is None else departure * 60,
                "final_quality": "final_only",
                "cancelled": bool(cancelled and cancelled[index]),
                "additional": False,
                "has_plan_record": True,
                "trip_start": START,
            }
        )
    return rows


def trip_row(key: str, number: str, category: str, stops: int) -> dict:
    return {
        "service_date": DAY,
        "trip_key": key,
        "train_type": "RE",
        "train_number": number,
        "line_name": None,
        "category_code": category,
        "category_rule": "train_type",
        "origin_eva": 8000001,
        "origin_departure": START,
        "replacement": False,
        "stops": stops,
    }


AS_OF = datetime(2026, 9, 7, 8, 0, tzinfo=UTC)


def example_rows(count: int, **columns) -> pl.DataFrame:
    """``count`` valid scorer examples on one day; keyword arguments replace columns (a list or a
    scalar)."""
    from gerlines_predict.scorer import examples  # noqa: PLC0415

    base = {
        "service_date": AS_OF.date(),
        "trip_id": [f"t{i % 7}" for i in range(count)],
        "stop_index": list(range(count)),
        "category": "reg",
        "as_of": AS_OF,
        "scheduled_arrival": [AS_OF + timedelta(minutes=10 + i % 50) for i in range(count)],
        "feed_delay_s": 120,
        "feed_known_at": AS_OF - timedelta(seconds=30),
        "final_delay_s": 150,
        "final_arrival": [AS_OF + timedelta(minutes=12 + i % 50) for i in range(count)],
        "cancelled": False,
        "cancelled_known_at": None,
        "eva": 8000105,
        "train_number": "4711",
        "ahead": [1 + i % 12 for i in range(count)],
        "current_delay_s": 90,
        "current_known_at": AS_OF - timedelta(minutes=1),
        "source": "delfi-gtfs-rt",
        "land": None,
    }
    base.update(columns)
    data = {
        name: value if isinstance(value, list) else [value] * count for name, value in base.items()
    }
    return examples.conform(pl.DataFrame(data, schema_overrides=examples.COLUMNS)).collect()


@pytest.fixture
def examples_of():
    return example_rows


@pytest.fixture
def as_of() -> datetime:
    return AS_OF


@pytest.fixture
def day_frames() -> tuple[pl.DataFrame, pl.DataFrame]:
    stops = [
        *run_rows("a", [8000001, 8000002, 8000003, 8000004], [None, 2, 4, 3], [0, 2, 5, None]),
        *run_rows(
            "b",
            [8000001, 8000002, 8000003, 8000004],
            [None, 7, 9, 20],
            [1, 8, 9, None],
            cancelled=[False, False, True, False],
        ),
        *run_rows("bus", [8000001, 8000002], [None, 0], [0, None]),
    ]
    trips = [
        trip_row("a", "4711", "reg", 4),
        trip_row("b", "4712", "reg", 4),
        trip_row("bus", "9001", "bus", 2),
    ]
    return pl.DataFrame(stops, schema=STOP_SCHEMA), pl.DataFrame(trips, schema=TRIP_SCHEMA)


def packed_key(key: tuple, level: str) -> int:
    from gerlines_predict.quantiles import EVA_BASE, FIELDS, LEVELS, RAIL_CATEGORIES  # noqa: PLC0415

    category, number, eva, band, horizon = key
    values = {
        "category": RAIL_CATEGORIES.index(category),
        "train_number": number,
        "eva": eva - EVA_BASE,
        "band": band,
        "horizon": horizon,
    }
    return sum(values[f] * 2 ** FIELDS[f][0] for f in LEVELS[level])


def write_table(path, rows: dict[str, list[tuple]], shipped=(1, 2, 3), trained_to="2026-08"):
    """A served B1 table (format 2) with the given rows, as ``gerlines-predict table`` writes."""
    from gerlines_predict.quantiles import EVA_BASE, FIELDS, LEVELS, RAIL_CATEGORIES  # noqa: PLC0415
    from gerlines_predict.table import (  # noqa: PLC0415
        BAND_UPPER_MINUTES,
        HORIZON_UPPER_STOPS,
        SOURCE,
    )

    document = {
        "format": 2,
        "meta": {
            "method": "b1-change",
            "variant": "change",
            "trainedFrom": "2026-06",
            "trainedTo": trained_to,
            "minRuns": 20,
            "maxAhead": 30,
            "shippedAhead": list(shipped),
            "bandUpperMinutes": list(BAND_UPPER_MINUTES),
            "horizonUpperStops": list(HORIZON_UPPER_STOPS),
            "key": {
                "categories": list(RAIL_CATEGORIES),
                "evaBase": EVA_BASE,
                "fields": {f: list(p) for f, p in FIELDS.items()},
                "levels": {k: list(v) for k, v in LEVELS.items()},
            },
            "source": SOURCE,
        },
    }
    for level in ("train", "stop", "category"):
        entries = sorted(
            (packed_key(key, level), runs, median, p80) for key, runs, median, p80 in rows[level]
        )
        document[level] = {
            "key": [float(e[0]) for e in entries],
            "runs": [e[1] for e in entries],
            "median": [e[2] for e in entries],
            "p80": [e[3] for e in entries],
        }
    path.write_bytes(gzip.compress(json.dumps(document).encode(), mtime=0))
    return path


@pytest.fixture
def table_writer():
    return write_table

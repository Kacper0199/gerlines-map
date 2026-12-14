"""Forecast-history sample: the feed's arrival forecasts as they stood at fixed minutes before
each stop, written as as-of examples for the scorer (``gerlines-predict score``, WP-16.1 contract).

The archive stores one row per stop event and received update (``update_timestamp``, the crawl
time); a station is polled about every 2 minutes and a row is stored when its record changed, so
the last row known by ``t`` is the value in force at ``t`` to within one poll. For each rail
arrival event seen in realtime and each horizon ``h``, ``as_of`` is the planned arrival minus
``h``, and every feature is taken from rows with ``update_timestamp <= as_of``:

- ``feed_delay_s``, ``feed_known_at``: the event's last row known by ``as_of``; a row that says
  cancelled gives no delay (``feed_cancelled``). ``feed_or_plan_delay_s`` is that value where the
  feed has a row, and 0 (the plan) where it has none, which ``feed_from_plan`` says.
- ``current_delay_s``, ``current_known_at``, ``ahead``: the last stop the train had passed by
  ``as_of`` as the feed knew it (a row in force when its event minute had ended), its delay, and the
  stops from it to the target by archive sequence. A passed status later withdrawn by a newer row
  is not withdrawn here (the frontier only advances). ``current_or_plan_delay_s`` is that delay
  while the train has passed a stop before the target, 0 (the plan) before it has passed any
  (``current_from_plan``), and null once it is at or past the target.

Outcomes come from the event's ``is_final`` row only, which no feature reads: ``final_delay_s``
and ``final_arrival`` when it was received in realtime and is not cancelled, ``cancelled`` from
its flag, ``final_known_at`` its update time, and for a cancelled stop ``cancelled_known_at``, the
update time of the first row of the unbroken run of cancelled rows that ends in the final one (an
earlier cancellation that was withdrawn does not count). Delays stay in whole seconds as the
archive gives them (whole minutes times 60). An event without any realtime row has only its plan
and gives no example. A day is built in shards of whole trips, in trip id order, so the output is
sorted by trip, stop and horizon whatever the shard count. ``crawl_gap`` is added when the day
is written, from the network clock of the members around it (``crawl_gaps``).
"""

from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta

import polars as pl

from gerlines_backfill.bahnvorhersage import SOURCE_ID
from gerlines_backfill.categories import classify

HORIZONS_MIN: tuple[int, ...] = (5, 10, 15, 25, 45, 90, 180)
READ_COLUMNS = (
    "trip_id",
    "stop_sequence",
    "is_arrival",
    "time_schedule",
    "time_real",
    "update_timestamp",
    "delay",
    "is_final",
    "is_cancelled",
    "category",
    "line",
    "number",
    "stop_id",
)
TRIP_COLUMNS = ("category", "line", "number")
TRIP_READ = ("trip_id", *TRIP_COLUMNS, "initial_scheduled_departure", "time_schedule")
FEATURE_COLUMNS = tuple(name for name in READ_COLUMNS if name not in {"is_final", *TRIP_COLUMNS})
BERLIN = "Europe/Berlin"
EVENT = ("trip_id", "stop_sequence")
STOP_EVENT = ("trip_id", "stop_sequence", "is_arrival")
EVA_FIRST, EVA_LAST = 8_000_000, 8_999_999
EVENT_PRECISION = timedelta(minutes=1)
EXCLUDED_CATEGORIES = ("bus",)
UTC_MS = pl.Datetime("ms", "UTC")
SCHEMA: dict[str, pl.DataType] = {
    "service_date": pl.Date(),
    "service_date_berlin": pl.Date(),
    "trip_id": pl.String(),
    "stop_index": pl.Int32(),
    "category": pl.String(),
    "as_of": UTC_MS,
    "scheduled_arrival": UTC_MS,
    "feed_delay_s": pl.Int32(),
    "feed_known_at": UTC_MS,
    "final_delay_s": pl.Int32(),
    "final_arrival": UTC_MS,
    "cancelled": pl.Boolean(),
    "eva": pl.Int32(),
    "train_number": pl.String(),
    "ahead": pl.Int16(),
    "current_delay_s": pl.Int32(),
    "current_known_at": UTC_MS,
    "source": pl.String(),
    "cancelled_known_at": UTC_MS,
    "horizon_min": pl.Int16(),
    "feed_cancelled": pl.Boolean(),
    "feed_or_plan_delay_s": pl.Int32(),
    "feed_from_plan": pl.Boolean(),
    "current_or_plan_delay_s": pl.Int32(),
    "current_from_plan": pl.Boolean(),
    "final_known_at": UTC_MS,
    "arrival_only_cancelled": pl.Boolean(),
    "train_type": pl.String(),
    "crawl_gap": pl.Boolean(),
}
BUILT = {name: dtype for name, dtype in SCHEMA.items() if name != "crawl_gap"}
OUTCOMES = (
    "final_delay_s",
    "final_arrival",
    "cancelled",
    "cancelled_known_at",
    "final_known_at",
    "arrival_only_cancelled",
)
KNOWN_AT = {
    "feed_known_at": ("feed_delay_s", "feed_cancelled"),
    "current_known_at": ("current_delay_s", "ahead"),
}
EVENT_COUNTS = (
    "arrival_events",
    "arrival_events_without_realtime",
    "arrival_events_without_one_final",
    "arrival_events_cancelled",
    "arrival_events_arrival_only_cancelled",
    "arrival_events_final_observed",
    "arrival_events_final_before_arrival",
)


def ordered(rows: pl.DataFrame) -> pl.DataFrame:
    """Rows in a fixed order: trip, stop, departure before arrival, oldest update first, rows
    without an update time last."""
    return rows.sort([*STOP_EVENT, "update_timestamp"], nulls_last=True, maintain_order=True)


def trips(rows: pl.DataFrame) -> pl.DataFrame:
    """One row per trip, in trip id order: archive train type, line and number (the first value
    in file order), the GerLines category, and the Berlin date of the trip's first planned
    departure (the archive's ``initial_scheduled_departure``, else its earliest planned time)."""
    first_departure = pl.coalesce(
        pl.col("initial_scheduled_departure").drop_nulls().first(), pl.col("time_schedule").min()
    )
    table = (
        rows.group_by("trip_id", maintain_order=True)
        .agg(
            pl.col("category").drop_nulls().first().alias("train_type"),
            pl.col("line").drop_nulls().first().alias("line"),
            pl.col("number").drop_nulls().first().alias("train_number"),
            first_departure.dt.convert_time_zone(BERLIN).dt.date().alias("service_date_berlin"),
        )
        .sort("trip_id")
    )
    pairs = table.select("train_type", "line").unique(maintain_order=True)
    codes = [classify(kind, line)[0] for kind, line in pairs.iter_rows()]
    mapped = pairs.with_columns(pl.Series("category", codes, dtype=pl.String))
    return table.join(
        mapped, on=["train_type", "line"], how="left", nulls_equal=True, maintain_order="left"
    )


def events(rows: pl.DataFrame) -> pl.DataFrame:
    """One row per arrival event: its plan and its outcome from the ``is_final`` row, and whether
    only the arrival is cancelled while the departure at the same stop runs (the run was cut back
    and starts there; piebro's conversion and the rollups built from it count such a stop as
    served)."""
    arrivals = rows.filter(pl.col("is_arrival"))
    known = pl.col("update_timestamp")
    open_until = known.filter(~pl.col("is_cancelled")).max()
    seen = arrivals.group_by(EVENT, maintain_order=True).agg(
        pl.col("time_schedule").last().alias("scheduled_arrival"),
        pl.col("stop_id").last(),
        known.is_not_null().any().alias("realtime"),
        pl.col("is_final").sum().alias("finals"),
        known.filter(pl.col("is_cancelled") & (open_until.is_null() | (known > open_until)))
        .min()
        .alias("cancelled_since"),
    )
    final = (
        arrivals.filter(pl.col("is_final"))
        .unique(EVENT, keep="last", maintain_order=True)
        .select(
            *EVENT,
            pl.col("is_cancelled").alias("cancelled"),
            pl.col("delay").alias("final_delay_s"),
            pl.col("time_real").alias("final_arrival"),
            pl.col("update_timestamp").alias("final_known_at"),
        )
    )
    departure = (
        rows.filter(~pl.col("is_arrival") & pl.col("is_final"))
        .unique(EVENT, keep="last", maintain_order=True)
        .select(*EVENT, pl.col("is_cancelled").alias("departure_cancelled"))
    )
    observed = pl.col("final_known_at").is_not_null() & ~pl.col("cancelled")
    runs_on = pl.col("departure_cancelled").is_not_null() & ~pl.col("departure_cancelled")
    return (
        seen.join(final, on=list(EVENT), how="left", maintain_order="left")
        .join(departure, on=list(EVENT), how="left", maintain_order="left")
        .with_columns(
            pl.col("cancelled").fill_null(value=False),
            pl.when(observed).then(pl.col("final_delay_s")).alias("final_delay_s"),
            pl.when(observed).then(pl.col("final_arrival")).alias("final_arrival"),
            pl.when(pl.col("cancelled"))
            .then(pl.col("cancelled_since"))
            .alias("cancelled_known_at"),
            (pl.col("cancelled").fill_null(value=False) & runs_on).alias("arrival_only_cancelled"),
        )
    )


def grid(events_: pl.DataFrame, horizons: Sequence[int]) -> pl.DataFrame:
    minutes = pl.DataFrame({"horizon_min": list(horizons)}, schema={"horizon_min": pl.Int16})
    return events_.join(minutes, how="cross").with_columns(
        (
            pl.col("scheduled_arrival") - pl.duration(minutes=pl.col("horizon_min").cast(pl.Int64))
        ).alias("as_of")
    )


def feed_rows(rows: pl.DataFrame) -> pl.DataFrame:
    """Every realtime row of an arrival event, as the value it said and the time it was known."""
    return (
        rows.filter(pl.col("is_arrival") & pl.col("update_timestamp").is_not_null())
        .select(
            *EVENT,
            pl.col("update_timestamp").alias("feed_known_at"),
            pl.col("delay").alias("feed_delay_s"),
            pl.col("is_cancelled").alias("feed_cancelled"),
        )
        .sort("feed_known_at", maintain_order=True)
    )


def frontier(rows: pl.DataFrame) -> pl.DataFrame:
    """Per trip, the instants at which the feed's last passed stop advanced or was restated.

    Event times are whole minutes (DB drops the seconds), so an event reported at ``T`` happened
    somewhere in ``[T, T + 1 min)``. A row says its stop event has happened from
    ``max(update time, T + 1 min)``, the end of the reported minute, if it is still the event's
    row in force then; departures rank after the arrival of the same stop. Records that do not
    move the trip's frontier forward are dropped."""
    following = pl.col("update_timestamp").shift(-1).over(STOP_EVENT)
    ended = pl.col("time_real") + EVENT_PRECISION
    passing = (
        rows.filter(pl.col("update_timestamp").is_not_null())
        .with_columns(following.alias("replaced_at"))
        .filter(
            ~pl.col("is_cancelled")
            & (pl.col("replaced_at").is_null() | (ended < pl.col("replaced_at")))
        )
        .select(
            "trip_id",
            pl.max_horizontal(pl.col("update_timestamp"), ended).alias("current_known_at"),
            (
                pl.col("stop_sequence").cast(pl.Int32) * 2 + (~pl.col("is_arrival")).cast(pl.Int32)
            ).alias("rank"),
            pl.col("stop_sequence").cast(pl.Int32).alias("current_stop"),
            pl.col("delay").alias("current_delay_s"),
            "update_timestamp",
        )
        .sort(["trip_id", "current_known_at", "rank", "update_timestamp"], maintain_order=True)
    )
    advancing = passing.filter(pl.col("rank") >= pl.col("rank").cum_max().over("trip_id"))
    return (
        advancing.unique(["trip_id", "current_known_at"], keep="last", maintain_order=True)
        .drop("update_timestamp")
        .sort("current_known_at", maintain_order=True)
    )


def features(rows: pl.DataFrame, examples: pl.DataFrame) -> pl.DataFrame:
    """The examples with the feed's and the train's state as of each ``as_of``, from ``rows``
    without their ``is_final`` flag."""
    visible = rows.select(FEATURE_COLUMNS)
    with_feed = examples.sort("as_of", maintain_order=True).join_asof(
        feed_rows(visible),
        left_on="as_of",
        right_on="feed_known_at",
        by=list(EVENT),
        strategy="backward",
        check_sortedness=False,
    )
    with_current = with_feed.join_asof(
        frontier(visible),
        left_on="as_of",
        right_on="current_known_at",
        by="trip_id",
        strategy="backward",
        check_sortedness=False,
    )
    before = pl.col("rank") < pl.col("stop_sequence").cast(pl.Int32) * 2
    not_started = pl.col("rank").is_null()
    silent = pl.col("feed_known_at").is_null()
    feed = pl.when(~pl.col("feed_cancelled")).then(pl.col("feed_delay_s"))
    return with_current.with_columns(
        feed.alias("feed_delay_s"),
        pl.when(silent).then(pl.lit(0)).otherwise(feed).alias("feed_or_plan_delay_s"),
        silent.alias("feed_from_plan"),
        pl.when(not_started)
        .then(pl.lit(0))
        .when(before)
        .then(pl.col("current_delay_s"))
        .alias("current_or_plan_delay_s"),
        not_started.alias("current_from_plan"),
        pl.when(before).then(pl.col("current_delay_s")).alias("current_delay_s"),
        pl.when(before).then(pl.col("current_known_at")).alias("current_known_at"),
        pl.when(before)
        .then(pl.col("stop_sequence").cast(pl.Int32) - pl.col("current_stop"))
        .alias("ahead"),
    )


def conform(frame: pl.DataFrame, day: date) -> pl.DataFrame:
    """The examples in the contract's columns, order and types."""
    eva = pl.col("stop_id")
    out = frame.with_columns(
        pl.lit(day, dtype=pl.Date).alias("service_date"),
        pl.col("trip_id").cast(pl.String),
        pl.col("stop_sequence").alias("stop_index"),
        pl.when(eva.is_between(EVA_FIRST, EVA_LAST)).then(eva).alias("eva"),
        pl.lit(SOURCE_ID).alias("source"),
    )
    return out.select(pl.col(name).cast(dtype, strict=True) for name, dtype in BUILT.items())


def event_counts(stops: pl.DataFrame) -> dict[str, int]:
    seen = stops.filter(pl.col("realtime"))
    early = (pl.col("final_known_at") < pl.col("final_arrival")).sum()
    return {
        "arrival_events": stops.height,
        "arrival_events_without_realtime": stops.height - seen.height,
        "arrival_events_without_one_final": int((stops["finals"] != 1).sum()),
        "arrival_events_cancelled": int(seen["cancelled"].sum()),
        "arrival_events_arrival_only_cancelled": int(seen["arrival_only_cancelled"].sum()),
        "arrival_events_final_observed": int(seen["final_delay_s"].is_not_null().sum()),
        "arrival_events_final_before_arrival": int(seen.select(early).item()),
    }


def shard_bounds(trip_ids: pl.Series, shards: int) -> list[int]:
    """Trip ids that start shards 1 to ``shards - 1``: equal counts of trips in id order."""
    ordered_ids = trip_ids.unique().sort()
    count = ordered_ids.len()
    return sorted({ordered_ids[count * part // shards] for part in range(1, shards) if count})


def shard_of(bounds: Sequence[int]) -> pl.Expr:
    index = pl.lit(0, dtype=pl.Int32)
    for bound in bounds:
        index = index + (pl.col("trip_id") >= bound).cast(pl.Int32)
    return index


Reader = Callable[[Sequence[str], pl.Expr | None], pl.DataFrame]
STOP_COLUMNS = (*FEATURE_COLUMNS, "is_final")


def crawl_hours(times: pl.DataFrame, day: date) -> dict[str, list[int]]:
    """Per UTC hour of the service date: rows received (update time) and stop events planned
    (``is_final`` rows by planned time), so hours the crawler missed show in the manifest."""

    def per_hour(column: str, rows: pl.DataFrame) -> list[int]:
        on_day = rows.filter(pl.col(column).dt.date() == day)
        found = on_day.group_by(pl.col(column).dt.hour().alias("hour")).len()
        by_hour = dict(found.iter_rows())
        return [int(by_hour.get(hour, 0)) for hour in range(24)]

    return {
        "updates_by_hour": per_hour("update_timestamp", times),
        "planned_by_hour": per_hour("time_schedule", times.filter(pl.col("is_final"))),
    }


def plan(read: Reader, day: date, shards: int) -> tuple[pl.DataFrame, list[pl.Expr], dict]:
    """The rail trips, one filter per shard (a range of trip ids), and the counts of what was
    read. ``read(columns, where)`` decodes the named columns of the day's rows that match
    ``where``; the trip columns, the final flags and each shard are decoded one after the other,
    so no decoded copy of the whole day is held."""
    trip_table = trips(read(TRIP_READ, None))
    times = read(("is_final", "update_timestamp", "time_schedule"), None)
    counts = {
        "rows_read": times.height,
        "finals_read": int(times["is_final"].sum()),
        "trips": trip_table.height,
        "trips_by_category": {
            str(row["category"]): row["len"]
            for row in trip_table.group_by("category").len().sort("category").iter_rows(named=True)
        },
        **crawl_hours(times, day),
    }
    del times
    kept = trip_table.filter(~pl.col("category").is_in(EXCLUDED_CATEGORIES))
    bounds = shard_bounds(kept["trip_id"], shards)
    rail = pl.col("trip_id").is_in(kept["trip_id"].implode())
    shard = shard_of(bounds)
    filters = [rail & (shard == index) for index in range(len(bounds) + 1)]
    return kept.drop("line"), filters, counts


def shard_examples(
    rows: pl.DataFrame, kept: pl.DataFrame, day: date, horizons: Sequence[int]
) -> tuple[pl.DataFrame, dict[str, int]]:
    rows = ordered(rows)
    stops = events(rows)
    examples = features(rows, grid(stops.filter(pl.col("realtime")), horizons))
    examples = examples.join(kept, on="trip_id", maintain_order="left").sort(
        ["trip_id", "stop_sequence", "horizon_min"], maintain_order=True
    )
    return conform(examples, day), event_counts(stops)


def horizon_counts(out: pl.DataFrame) -> dict[str, dict[str, int]]:
    """Per horizon: coverage of each feature, values without a known time (must be 0), and how
    often the feed's forecast already equals the final delay."""
    feed = pl.col("feed_delay_s")
    final = pl.col("final_delay_s")
    compared = (
        feed.is_not_null() & final.is_not_null() & (pl.col("final_arrival") > pl.col("as_of"))
    )
    equal = compared & (feed == final)
    late = final >= 360
    table = (
        out.group_by("horizon_min")
        .agg(
            pl.len().alias("examples"),
            feed.is_not_null().sum().alias("feed_delay"),
            (feed.is_not_null() & pl.col("feed_known_at").is_null())
            .sum()
            .alias("feed_delay_without_known_at"),
            pl.col("feed_cancelled").fill_null(value=False).sum().alias("feed_cancelled"),
            pl.col("current_delay_s").is_not_null().sum().alias("current_delay"),
            (pl.col("current_delay_s").is_not_null() & pl.col("current_known_at").is_null())
            .sum()
            .alias("current_delay_without_known_at"),
            pl.col("cancelled").sum().alias("cancelled"),
            (pl.col("cancelled") & pl.col("cancelled_known_at").is_null())
            .sum()
            .alias("cancelled_without_known_at"),
            (pl.col("cancelled_known_at") <= pl.col("as_of"))
            .sum()
            .alias("cancelled_known_by_as_of"),
            (pl.col("final_arrival") <= pl.col("as_of")).sum().alias("arrived_before_as_of"),
            (pl.col("final_known_at") <= pl.col("as_of")).sum().alias("final_known_by_as_of"),
            compared.sum().alias("feed_and_final_open"),
            equal.sum().alias("feed_equals_final"),
            (compared & late).sum().alias("feed_and_final_open_late_6"),
            (equal & late).sum().alias("feed_equals_final_late_6"),
        )
        .sort("horizon_min")
    )
    return {
        str(row["horizon_min"]): {k: v for k, v in row.items() if k != "horizon_min"}
        for row in table.iter_rows(named=True)
    }


@dataclass
class Tally:
    """The counts of a day, summed over its shards."""

    horizons: Sequence[int]
    read: dict = field(default_factory=dict)
    events: dict[str, int] = field(default_factory=lambda: dict.fromkeys(EVENT_COUNTS, 0))
    by_horizon: dict[str, dict[str, int]] = field(default_factory=dict)
    examples: int = 0

    def add(self, frame: pl.DataFrame, events_: dict[str, int]) -> None:
        self.examples += frame.height
        for name, value in events_.items():
            self.events[name] += value
        for horizon, values in horizon_counts(frame).items():
            mine = self.by_horizon.setdefault(horizon, dict.fromkeys(values, 0))
            for name, value in values.items():
                mine[name] += value

    def summary(self) -> dict:
        return {
            **self.read,
            **self.events,
            "examples": self.examples,
            "horizons_min": list(self.horizons),
            "by_horizon": {
                str(h): self.by_horizon[str(h)] for h in self.horizons if str(h) in self.by_horizon
            },
        }


def parts(
    read: Reader, day: date, horizons: Sequence[int], shards: int, tally: Tally
) -> Iterator[pl.DataFrame]:
    """The day's examples shard by shard in trip id order, each shard decoded only while its
    examples are made; ``tally`` collects the counts."""
    kept, filters, counts = plan(read, day, shards)
    tally.read = counts
    for where in filters:
        frame, events_ = shard_examples(read(STOP_COLUMNS, where), kept, day, horizons)
        tally.add(frame, events_)
        yield frame


def rows_reader(rows: pl.DataFrame) -> Reader:
    def read(columns: Sequence[str], where: pl.Expr | None) -> pl.DataFrame:
        selected = rows if where is None else rows.filter(where)
        return selected.select(columns)

    return read


def day_examples(
    rows: pl.DataFrame,
    day: date,
    horizons: Sequence[int] = HORIZONS_MIN,
    shards: int = 1,
) -> tuple[pl.DataFrame, dict]:
    """The day's examples from its decoded rows, sorted by trip, stop and horizon, and the counts
    behind them, in memory."""
    tally = Tally(horizons)
    frames = list(parts(rows_reader(rows), day, horizons, shards, tally))
    out = pl.concat(frames, rechunk=False) if frames else pl.DataFrame(schema=BUILT)
    return out, tally.summary()

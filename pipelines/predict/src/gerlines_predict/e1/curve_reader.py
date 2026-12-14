"""The reader of E1 format version 2: one query (category, minutes ahead, the feed's delay) to the
bound and the chances of 6 and 16 minutes late.

The rules, which a TypeScript reader implements to the bit (docs/forecasting.md section 11, format
version 2):

1. ``f`` is the feed's delay in whole minutes, its seconds truncated toward zero; the bucket comes
   from the minutes ahead (at most 15, 30, 60, 120, else over 120; a negative value is 0 to 15).
   The query's own row is its group and bucket row, or its bucket row for a category outside the
   three groups; the row that answers is that row's ``answer``.
2. The key is ``f`` clamped to the keys (-15 to +60); the value index is
   ``row * 76 + key + 15``.
3. A chance is the stored double of the run's rule (``p6_late``, ``p16_late`` under the default
   rule, a cancelled stop counting as late; ``p6_void``, ``p16_void`` under DB's rule), clamped to
   0.5 % and 99.5 %; NaN is missing.
4. The bound is the stored whole minutes plus ``f`` minus the key (0 inside the keys); -32768 is
   missing.
5. The answer names the level of the row that answers and its runs.

Nothing is computed at read time beyond the clamps and one integer addition: the curves are
monotone in the key as stored.
"""

import math
from dataclasses import dataclass

import numpy as np
import polars as pl

from gerlines_predict.e1 import curves, keys

THRESHOLDS = (6, 16)
CHANCE_LOW = 0.005
CHANCE_HIGH = 0.995
LATE = "late"
VOID = "void"


@dataclass(frozen=True)
class Answer:
    feed_minutes: int
    bucket: str
    key: int
    level: str
    runs: int
    bound: int | None
    p6: float | None
    p16: float | None


def clamp(value: float) -> float:
    return min(max(value, CHANCE_LOW), CHANCE_HIGH)


class CurveReader:
    """Answers queries from a stored version 2 table (the scalar reference implementation)."""

    def __init__(self, stored: curves.Stored, rule: str = LATE) -> None:
        if rule not in {LATE, VOID}:
            msg = f"unknown cancelled-stop rule {rule!r}"
            raise ValueError(msg)
        self.rule = rule
        values = stored.values
        self.answer_row = [int(v) for v in values["answer"]]
        self.runs = [int(v) for v in values["runs"]]
        self.levels = [curves.LEVELS[int(v)] for v in values["level"]]
        self.chances = {
            t: [[float(v) for v in row] for row in values[f"p{t}_{rule}"]] for t in THRESHOLDS
        }
        self.bounds = [[int(v) for v in row] for row in values["bound"]]

    def row(self, group: int | None, bucket: int) -> int:
        return self.answer_row[curves.cell_row(group, bucket)]

    def chance(self, row: int, key: int, threshold: int) -> float | None:
        value = self.chances[threshold][row][key - curves.KEY_LOW]
        return None if math.isnan(value) else clamp(value)

    def bound(self, row: int, key: int, feed_minutes: int) -> int | None:
        value = self.bounds[row][key - curves.KEY_LOW]
        return None if value == curves.MISSING_BOUND else value + feed_minutes - key

    def answer(self, category: str | None, minutes_ahead: float, feed_delay_s: int) -> Answer:
        group = keys.group_of(category)
        bucket = keys.bucket_of(minutes_ahead)
        f = keys.whole_minutes(feed_delay_s)
        key = min(max(f, curves.KEY_LOW), curves.KEY_HIGH)
        row = self.row(group, bucket)
        return Answer(
            feed_minutes=f,
            bucket=keys.BUCKETS[bucket],
            key=key,
            level=self.levels[row],
            runs=self.runs[row],
            bound=self.bound(row, key, f),
            p6=self.chance(row, key, 6),
            p16=self.chance(row, key, 16),
        )

    def lookup(self) -> pl.DataFrame:
        """Per group (``None`` for the bucket rows), bucket and key: the answer's chances, the
        stored bound, the level and runs, made by this reader."""
        out = []
        for group in (*range(len(keys.GROUPS)), None):
            for bucket in range(len(keys.BUCKETS)):
                row = self.row(group, bucket)
                out.extend(
                    {
                        "_group": group,
                        "_bucket": bucket,
                        "_key": key,
                        "p6": self.chance(row, key, 6),
                        "p16": self.chance(row, key, 16),
                        "stored_bound": self.bound(row, key, key),
                        "level": self.levels[row],
                        "runs": self.runs[row],
                    }
                    for key in range(curves.KEY_LOW, curves.KEY_HIGH + 1)
                )
        schema = {"_group": pl.Int32, "_bucket": pl.Int32, "_key": pl.Int64}
        return pl.DataFrame(
            out,
            schema_overrides={
                **schema,
                "stored_bound": pl.Int64,
                "p6": pl.Float64,
                "p16": pl.Float64,
            },
        )


def answers(reader: CurveReader, frame: pl.DataFrame) -> pl.DataFrame:
    """The reader's answers for every row of ``frame`` (``category``, ``scheduled_arrival``,
    ``as_of``, ``feed_delay_s``), in row order: ``feed_minutes``, ``bound``, ``p6``, ``p16``,
    ``level`` and ``runs``; null where the feed has no value."""
    f = keys.feed_minutes_expr()
    keyed = frame.select(
        keys.group_expr().alias("_group"),
        keys.bucket_expr().alias("_bucket"),
        f.alias("feed_minutes"),
        f.clip(curves.KEY_LOW, curves.KEY_HIGH).cast(pl.Int64).alias("_key"),
    ).with_row_index("_row")
    joined = keyed.join(
        reader.lookup(), on=["_group", "_bucket", "_key"], how="left", nulls_equal=True
    ).sort("_row")
    has = pl.col("feed_minutes").is_not_null()
    bound = pl.col("stored_bound") + pl.col("feed_minutes") - pl.col("_key")
    return joined.select(
        pl.col("feed_minutes"),
        pl.when(has).then(bound).alias("bound"),
        pl.when(has).then(pl.col("p6")).alias("p6"),
        pl.when(has).then(pl.col("p16")).alias("p16"),
        pl.when(has).then(pl.col("level")).alias("level"),
        pl.when(has).then(pl.col("runs")).alias("runs"),
    )


def as_arrays(frame: pl.DataFrame) -> dict[str, np.ndarray]:
    return {name: frame[name].to_numpy() for name in frame.columns}

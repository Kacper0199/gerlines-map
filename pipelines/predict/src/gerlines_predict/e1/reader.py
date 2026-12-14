"""The E1 reader: one query (category group, minutes ahead, the feed's delay) to the bound and the
chances of 6 and 16 minutes late.

The rules, which a TypeScript reader implements to the bit (docs/forecasting.md, E1 artefact):

1. ``f`` is the feed's delay in whole minutes, its seconds truncated toward zero; the bucket comes
   from the minutes ahead (at most 15, 30, 60, 120, else over 120; a negative value is 0 to 15),
   the band from ``f`` (0 or less, 1 to 5, 6 to 15, over 15). A category outside the three groups
   is answered by the bucket row.
2. The row of a key is its ``answer`` row (itself from 20 runs, else its parent's).
3. Raw chance of ``T`` minutes at row ``r`` and feed minutes ``x``: with ``k = T - x`` clamped to
   the grid (-15 to +60), ``(cancelled[r] + ge[r][k]) / (observed[r] + cancelled[r])`` under the
   default cancelled-stop rule (``late``: a cancelled stop counts as late, the scorer's default),
   ``ge[r][k] / observed[r]`` under DB's rule (``void``). Below the grid the value is a lower
   bound of the table's chance, above it an upper bound.
4. Raw offset of the bound at row ``r``: the smallest ``q`` from -16 to +60 with
   ``5 * (observed[r] - ge[r][q + 1]) >= 4 * observed[r]`` (``ge`` beyond +60 is 0): the lower
   empirical 0.8 quantile of the error; -16 stands for -16 or less, +60 for +60 or more.
5. Monotone in the feed's delay: the chance is the largest raw chance of the query's own band at
   ``f`` and of every lower band at its upper edge (0, 5, 15 minutes); the bound likewise of
   ``f`` plus the own band's offset and each lower band's edge plus its offset. Inside a band the
   raw values already rise with ``f``; across a band edge the table itself may fall, and this
   holds the lower band's value instead.
6. Rails: a chance is clamped to 0.5 % and 99.5 % (docs/forecasting.md section 7).

An answer is missing when the row that answers holds no observed error (the bound) or no question
at all (the chances); with any fitted window every bucket row holds some.
"""

from dataclasses import dataclass

import numpy as np
import polars as pl

from gerlines_predict.e1 import keys
from gerlines_predict.e1.table import Table

THRESHOLDS = (6, 16)
CHANCE_LOW = 0.005
CHANCE_HIGH = 0.995
BOUND_SHARE = (4, 5)
OFFSET_LOW = keys.GRID_LOW - 1
LATE = "late"
VOID = "void"
FEED_LOW = min(THRESHOLDS) - keys.GRID_HIGH
FEED_HIGH = max(THRESHOLDS) - keys.GRID_LOW


@dataclass(frozen=True)
class Answer:
    feed_minutes: int
    bucket: str
    band: str
    level: str
    runs: int
    bound: int | None
    p6: float | None
    p16: float | None


def clamp(value: float) -> float:
    return min(max(value, CHANCE_LOW), CHANCE_HIGH)


class Reader:
    """Answers queries from a :class:`Table` (scalar reference implementation). With
    ``bucket_only`` every key is answered by its bucket row: the feed plus one error table per
    minutes-ahead bucket, the simplest version of E1 and the reference it is judged against
    (D-096)."""

    def __init__(self, table: Table, rule: str = LATE, *, bucket_only: bool = False) -> None:
        if rule not in {LATE, VOID}:
            msg = f"unknown cancelled-stop rule {rule!r}"
            raise ValueError(msg)
        self.rule = rule
        self.observed = [int(v) for v in table.observed]
        self.cancelled = [int(v) for v in table.cancelled]
        self.runs = [int(v) for v in table.runs]
        self.ge = [[int(v) for v in row] for row in table.ge]
        self.answer_row = [int(v) for v in table.answer]
        if bucket_only:
            self.answer_row = [keys.bucket_row(bucket) for _, _, bucket, _ in keys.row_keys()]
        self.levels = [keys.LEVELS[level] for level, *_ in keys.row_keys()]

    def row(self, group: int | None, bucket: int, band: int) -> int:
        if group is None:
            return self.answer_row[keys.bucket_row(bucket)]
        return self.answer_row[keys.leaf_row(group, bucket, band)]

    def at_or_above(self, row: int, minute: int) -> int:
        k = min(max(minute, keys.GRID_LOW), keys.GRID_HIGH)
        return self.ge[row][k - keys.GRID_LOW]

    def raw_chance(self, row: int, threshold: int, feed_minutes: int) -> float | None:
        late = self.at_or_above(row, threshold - feed_minutes)
        if self.rule == LATE:
            total = self.observed[row] + self.cancelled[row]
            return (self.cancelled[row] + late) / total if total else None
        return late / self.observed[row] if self.observed[row] else None

    def offset(self, row: int) -> int | None:
        n = self.observed[row]
        if not n:
            return None
        top, bottom = BOUND_SHARE
        for q in range(OFFSET_LOW, keys.GRID_HIGH):
            if bottom * (n - self.ge[row][q + 1 - keys.GRID_LOW]) >= top * n:
                return q
        return keys.GRID_HIGH

    def chance(self, group: int | None, bucket: int, feed_minutes: int, threshold: int):
        band = keys.band_of(feed_minutes)
        values = [self.raw_chance(self.row(group, bucket, band), threshold, feed_minutes)]
        if values[0] is None:
            return None
        for lower in range(band):
            edge = keys.BAND_UPPER[lower]
            values.append(self.raw_chance(self.row(group, bucket, lower), threshold, edge))
        return clamp(max(v for v in values if v is not None))

    def bound(self, group: int | None, bucket: int, feed_minutes: int) -> int | None:
        band = keys.band_of(feed_minutes)
        own = self.offset(self.row(group, bucket, band))
        if own is None:
            return None
        values = [feed_minutes + own]
        for lower in range(band):
            offset = self.offset(self.row(group, bucket, lower))
            if offset is not None:
                values.append(keys.BAND_UPPER[lower] + offset)
        return max(values)

    def answer(self, category: str | None, minutes_ahead: float, feed_delay_s: int) -> Answer:
        """The answer to one query: ``category`` is a category code or a group name,
        ``minutes_ahead`` the planned arrival minus the as-of moment in minutes, ``feed_delay_s``
        the feed's forecast delay in seconds."""
        group = keys.group_of(category)
        bucket = keys.bucket_of(minutes_ahead)
        f = keys.whole_minutes(feed_delay_s)
        band = keys.band_of(f)
        row = self.row(group, bucket, band)
        return Answer(
            feed_minutes=f,
            bucket=keys.BUCKETS[bucket],
            band=keys.BANDS[band],
            level=self.levels[row],
            runs=self.runs[row],
            bound=self.bound(group, bucket, f),
            p6=self.chance(group, bucket, f, 6),
            p16=self.chance(group, bucket, f, 16),
        )

    def raw_breaks(self) -> list[dict]:
        """Where the table itself falls when the feed's delay crosses a band edge: per group and
        bucket, the edge, the output, and its value on both sides before rule 5."""
        out = []
        for group in (*range(len(keys.GROUPS)), None):
            for bucket in range(len(keys.BUCKETS)):
                for lower, edge in enumerate(keys.BAND_UPPER):
                    below, above = (
                        self.row(group, bucket, lower),
                        self.row(group, bucket, lower + 1),
                    )
                    pairs = {
                        **{
                            f"p{t}": (
                                self.raw_chance(below, t, edge),
                                self.raw_chance(above, t, edge + 1),
                            )
                            for t in THRESHOLDS
                        },
                        "bound": (
                            None if self.offset(below) is None else edge + self.offset(below),
                            None if self.offset(above) is None else edge + 1 + self.offset(above),
                        ),
                    }
                    for output, (left, right) in pairs.items():
                        if left is not None and right is not None and right < left:
                            out.append(
                                {
                                    "group": "none" if group is None else keys.GROUPS[group],
                                    "bucket": keys.BUCKETS[bucket],
                                    "edge": f"{edge} to {edge + 1} minutes",
                                    "output": output,
                                    "below": left,
                                    "above": right,
                                }
                            )
        return out

    def lookups(self) -> tuple[pl.DataFrame, pl.DataFrame]:
        """Frames for the vectorised answers, made by this reader: the chances per group,
        bucket and feed minute from ``FEED_LOW`` to ``FEED_HIGH`` (outside them the chances do not
        change), and per group, bucket and band the bound's own offset and the floor of the lower
        bands, with the level and runs that answer."""
        groups = [*range(len(keys.GROUPS)), None]
        chances = []
        bounds = []
        for group in groups:
            for bucket in range(len(keys.BUCKETS)):
                chances.extend(
                    {
                        "_group": group,
                        "_bucket": bucket,
                        "_feed": f,
                        "p6": self.chance(group, bucket, f, 6),
                        "p16": self.chance(group, bucket, f, 16),
                    }
                    for f in range(FEED_LOW, FEED_HIGH + 1)
                )
                for band in range(len(keys.BANDS)):
                    row = self.row(group, bucket, band)
                    floors = [
                        keys.BAND_UPPER[lower] + offset
                        for lower in range(band)
                        if (offset := self.offset(self.row(group, bucket, lower))) is not None
                    ]
                    bounds.append(
                        {
                            "_group": group,
                            "_bucket": bucket,
                            "_band": band,
                            "offset": self.offset(row),
                            "floor": max(floors) if floors else None,
                            "level": self.levels[row],
                            "runs": self.runs[row],
                        }
                    )
        schema_c = {"_group": pl.Int32, "_bucket": pl.Int32, "_feed": pl.Int64}
        schema_b = {"_group": pl.Int32, "_bucket": pl.Int32, "_band": pl.Int32}
        return (
            pl.DataFrame(chances, schema_overrides=schema_c),
            pl.DataFrame(
                bounds,
                schema_overrides={**schema_b, "offset": pl.Int64, "floor": pl.Int64},
            ),
        )


def answers(reader: Reader, frame: pl.DataFrame) -> pl.DataFrame:
    """The reader's answers for every row of ``frame`` (``category``, ``scheduled_arrival``,
    ``as_of``, ``feed_delay_s``), in row order: ``feed_minutes``, ``bound`` (whole minutes),
    ``p6``, ``p16``, ``level`` and ``runs``; null where the feed has no value."""
    chances, bounds = reader.lookups()
    f = keys.feed_minutes_expr()
    keyed = frame.select(
        keys.group_expr().alias("_group"),
        keys.bucket_expr().alias("_bucket"),
        f.alias("feed_minutes"),
        keys.band_expr(f).alias("_band"),
        f.clip(FEED_LOW, FEED_HIGH).alias("_feed"),
    ).with_row_index("_row")
    joined = (
        keyed.join(chances, on=["_group", "_bucket", "_feed"], how="left", nulls_equal=True)
        .join(bounds, on=["_group", "_bucket", "_band"], how="left", nulls_equal=True)
        .sort("_row")
    )
    has = pl.col("feed_minutes").is_not_null()
    bound = pl.max_horizontal(pl.col("feed_minutes") + pl.col("offset"), pl.col("floor"))
    return joined.select(
        pl.col("feed_minutes"),
        pl.when(has & pl.col("offset").is_not_null()).then(bound).alias("bound"),
        pl.when(has).then(pl.col("p6")).alias("p6"),
        pl.when(has).then(pl.col("p16")).alias("p16"),
        pl.when(has).then(pl.col("level")).alias("level"),
        pl.when(has).then(pl.col("runs")).alias("runs"),
    )


def as_arrays(frame: pl.DataFrame) -> dict[str, np.ndarray]:
    return {name: frame[name].to_numpy() for name in frame.columns}

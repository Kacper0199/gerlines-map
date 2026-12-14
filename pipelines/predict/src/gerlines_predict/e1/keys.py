"""The keys of E1 and the rules that map a question to them.

Three levels, most specific first: category group, minutes-ahead bucket and feed delay band
(``group_bucket_band``); category group and bucket (``group_bucket``); the bucket alone
(``bucket``). The groups are the scorer's (long-distance, regional, S-Bahn), the buckets its
minutes-ahead bins and the bands B1's four, so every key is a cell the scorer reports.

Rows of the table, in this order: the 5 buckets, then the 15 group and bucket keys (group major),
then the 60 group, bucket and band keys (group, then bucket, then band). Whole minutes are seconds
truncated toward zero (D-092: -30 s is 0, -90 s is -1, 359 s is 5).
"""

import polars as pl

from gerlines_predict.scorer import questions
from gerlines_predict.scorer.slices import CATEGORY_GROUPS, MINUTES_AHEAD

GROUPS = ("long_distance", "regional", "sbahn")
BUCKETS = (*(label for label, _ in MINUTES_AHEAD), "over_120")
BUCKET_UPPER = tuple(high for _, high in MINUTES_AHEAD)
BANDS = ("on_time", "1_5", "6_15", "over_15")
BAND_UPPER = (0, 5, 15)
LEVELS = ("bucket", "group_bucket", "group_bucket_band")
GRID_LOW = -15
GRID_HIGH = 60
GRID = GRID_HIGH - GRID_LOW + 1
MIN_RUNS = 20
NONE = 255

BUCKET_ROWS = len(BUCKETS)
GROUP_ROWS = len(GROUPS) * len(BUCKETS)
LEAF_ROWS = GROUP_ROWS * len(BANDS)
ROWS = BUCKET_ROWS + GROUP_ROWS + LEAF_ROWS


def bucket_row(bucket: int) -> int:
    return bucket


def group_row(group: int, bucket: int) -> int:
    return BUCKET_ROWS + group * len(BUCKETS) + bucket


def leaf_row(group: int, bucket: int, band: int) -> int:
    return BUCKET_ROWS + GROUP_ROWS + (group * len(BUCKETS) + bucket) * len(BANDS) + band


def row_keys() -> list[tuple[int, int, int, int]]:
    """``(level, group, bucket, band)`` of every row in table order; ``NONE`` where a level has
    no group or band."""
    out = [(0, NONE, bucket, NONE) for bucket in range(len(BUCKETS))]
    out += [(1, g, m, NONE) for g in range(len(GROUPS)) for m in range(len(BUCKETS))]
    out += [
        (2, g, m, b)
        for g in range(len(GROUPS))
        for m in range(len(BUCKETS))
        for b in range(len(BANDS))
    ]
    return out


def parent(row: int) -> int | None:
    level, group, bucket, _ = row_keys()[row]
    if level == 2:
        return group_row(group, bucket)
    if level == 1:
        return bucket_row(bucket)
    return None


def whole_minutes(seconds: int) -> int:
    """Seconds as whole minutes, truncated toward zero."""
    minutes = abs(int(seconds)) // 60
    return -minutes if seconds < 0 else minutes


def group_of(category: str | None) -> int | None:
    """The group index of a category code (``hsr``, ``reg``, ...) or a group name; ``None``
    for anything else, which the bucket level answers."""
    if category is None:
        return None
    name = CATEGORY_GROUPS.get(category, category)
    return GROUPS.index(name) if name in GROUPS else None


def bucket_of(minutes_ahead: float) -> int:
    """The minutes-ahead bucket: at most 15, 30, 60, 120 minutes, else over 120; a planned time
    already past is 0 to 15, as the scorer's slice."""
    for index, upper in enumerate(BUCKET_UPPER):
        if minutes_ahead <= upper:
            return index
    return len(BUCKET_UPPER)


def band_of(feed_minutes: int) -> int:
    """B1's delay band of the feed's whole minutes: on time (0 or less), 1 to 5, 6 to 15, over
    15."""
    for index, upper in enumerate(BAND_UPPER):
        if feed_minutes <= upper:
            return index
    return len(BAND_UPPER)


def group_expr() -> pl.Expr:
    """:func:`group_of` on the column ``category``."""
    names = sorted({*CATEGORY_GROUPS, *GROUPS})
    return (
        pl.col("category")
        .cast(pl.String)
        .replace_strict(
            names,
            [group_of(name) for name in names],
            default=None,
            return_dtype=pl.Int32,
        )
    )


def minutes_ahead_expr() -> pl.Expr:
    """Planned arrival minus ``as_of`` in minutes, exactly as the scorer's minutes-ahead slice."""
    return (pl.col("scheduled_arrival") - pl.col("as_of")).dt.total_seconds() / 60


def bucket_expr() -> pl.Expr:
    minutes = minutes_ahead_expr()
    expr = pl.lit(len(BUCKET_UPPER), dtype=pl.Int32)
    for index, upper in reversed(list(enumerate(BUCKET_UPPER))):
        expr = pl.when(minutes <= upper).then(pl.lit(index, dtype=pl.Int32)).otherwise(expr)
    return expr


def feed_minutes_expr() -> pl.Expr:
    return questions.whole(pl.col("feed_delay_s"), 60)


def band_expr(minutes: pl.Expr) -> pl.Expr:
    expr = pl.lit(len(BAND_UPPER), dtype=pl.Int32)
    for index, upper in reversed(list(enumerate(BAND_UPPER))):
        expr = pl.when(minutes <= upper).then(pl.lit(index, dtype=pl.Int32)).otherwise(expr)
    return expr

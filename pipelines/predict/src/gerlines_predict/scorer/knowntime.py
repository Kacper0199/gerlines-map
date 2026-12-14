"""The known-time rule: a forecast as of ``t`` uses only inputs known by ``t``.

Every value column of an example has a ``*_known_at`` partner (``feed_delay_s`` and
``feed_known_at``, ``current_delay_s`` and ``current_known_at``). A value whose known time is
after the row's ``as_of``, or a value without a known time, fails the whole run: a leak is an
error, never a skipped row. Times are compared at their stored precision, milliseconds
(``examples.check_precision`` refuses finer parts). Fitted artefacts (the B1 table, a climatology)
carry the time their data was complete; one known after any forecast it serves fails the run too.

The check only sees the times producers write. Where a producer copies ``as_of`` into a known
time, the check proves nothing for that column, and the counts say so. The leak alarm looks at
the values instead: per minutes-ahead bucket, the share of rows with a non-zero final whose feed
value equals the final to the second; a copied final gives nearly all of them.
"""

from collections.abc import Mapping
from datetime import datetime

import polars as pl

from gerlines_predict.scorer import slices

VALUES = {"feed_known_at": "feed_delay_s", "current_known_at": "current_delay_s"}
SHOWN = 5
LEAK_LATE_SECONDS = 360
LEAK_THRESHOLDS = {"0_15": 0.21, "16_30": 0.10, "31_60": 0.06, "61_120": 0.03, "over_120": 0.03}
LEAK_RULE = (
    "per minutes-ahead bucket, on open questions with a feed value whose final is 6 minutes or "
    "more late: the share where the feed equals the final to the second; the threshold is twice "
    "the share of the 38 scored days of the WP-16.2 window (2025-10-27 to 12-07) plus 2 points, "
    "rounded up to a whole percent (shares 9.19, 3.55, 1.53, 0.49 and 0.13 %, single days at most "
    "10.2, 4.2, 2.0, 0.8 and 0.4 %)"
)
LEAK_MIN_PAIRS = 100


class KnownTimeError(RuntimeError):
    """An input known after the forecast it fed."""

    def __init__(self, message: str, violations: list[dict]) -> None:
        super().__init__(message)
        self.violations = violations


def check(
    frame: pl.DataFrame, artefacts: Mapping[str, datetime], values: Mapping[str, str] = VALUES
) -> dict:
    """Raises :class:`KnownTimeError` on the first column with a violation; returns what was
    checked, with the number of known times per column that only copy ``as_of``. ``values`` maps
    each known-time column to its value column (an external producer passes its own)."""
    checked = 0
    columns = {}
    for known, value in values.items():
        if known not in frame.columns or value not in frame.columns:
            continue
        has_value = pl.col(value).is_not_null()
        if known == "feed_known_at" and "feed_cancelled" in frame.columns:
            has_value = has_value | pl.col("feed_cancelled").fill_null(value=False)
        late = has_value & (pl.col(known).is_null() | (pl.col(known) > pl.col("as_of")))
        bad = frame.filter(late)
        if bad.height:
            shown = bad.select("trip_id", "stop_index", "as_of", known).head(SHOWN)
            msg = (
                f"known-time rule broken: {known} after as_of or missing in {bad.height} row"
                f"{'s' if bad.height > 1 else ''}"
            )
            raise KnownTimeError(msg, shown.to_dicts())
        counts = frame.select(
            has_value.sum().alias("values"),
            (has_value & (pl.col(known) == pl.col("as_of"))).sum().alias("equal"),
        ).row(0, named=True)
        checked += counts["values"]
        columns[known] = {"values": counts["values"], "known_at_equals_as_of": counts["equal"]}
    first = frame["as_of"].min() if frame.height else None
    for name, known_at in sorted(artefacts.items()):
        if first is not None and known_at > first:
            msg = (
                f"known-time rule broken: artefact {name} known at {known_at}, "
                f"a forecast at {first}"
            )
            raise KnownTimeError(msg, [{"artefact": name, "known_at": known_at, "as_of": first}])
    return {
        "rows": frame.height,
        "values_checked": checked,
        "artefacts_checked": len(artefacts),
        "columns": columns,
    }


def add(total: dict, part: dict) -> dict:
    """Sums two results of :func:`check` (rows, values, copies per column)."""
    out = {
        "rows": total.get("rows", 0) + part["rows"],
        "values_checked": total.get("values_checked", 0) + part["values_checked"],
        "artefacts_checked": part["artefacts_checked"],
        "columns": dict(total.get("columns", {})),
    }
    for name, counts in part["columns"].items():
        mine = out["columns"].get(name, {"values": 0, "known_at_equals_as_of": 0})
        out["columns"][name] = {key: mine[key] + counts[key] for key in counts}
    return out


def verdicts(result: dict, copied_by_producer: Mapping[str, str] | None = None) -> dict:
    """Per column: whether the check proved anything. It proves nothing where every known time
    equals ``as_of`` or where the producer is known to copy it (``copied_by_producer``, with the
    reason)."""
    out = {}
    for name, counts in result.get("columns", {}).items():
        copied = (copied_by_producer or {}).get(name)
        empty = counts["values"] == 0
        all_equal = not empty and counts["known_at_equals_as_of"] == counts["values"]
        if empty:
            why = "no values in this column"
        elif all_equal:
            why = "every known time equals as_of"
        else:
            why = "known times observed"
        out[name] = {
            **counts,
            "proves_nothing": bool(copied) or empty or all_equal,
            "why": copied or why,
        }
    return out


def copies_feed_time(frame: pl.DataFrame) -> bool:
    """True when the frame has feed values and every one's known time equals ``as_of``: a copy,
    which the contract refuses."""
    counts = frame.select(
        pl.col("feed_delay_s").is_not_null().sum().alias("values"),
        (pl.col("feed_delay_s").is_not_null() & (pl.col("feed_known_at") == pl.col("as_of")))
        .sum()
        .alias("equal"),
    ).row(0, named=True)
    return counts["values"] > 0 and counts["equal"] == counts["values"]


def leak_counts(frame: pl.DataFrame) -> pl.DataFrame:
    """Per minutes-ahead bucket: rows with a feed value whose final is 6 minutes or more late, and
    how many of them have the feed equal to the final to the second (additive over days)."""
    usable = frame.filter(
        pl.col("feed_delay_s").is_not_null()
        & pl.col("final_delay_s").is_not_null()
        & (pl.col("final_delay_s") >= LEAK_LATE_SECONDS)
    )
    return usable.group_by(slices.minutes_bin().alias("bucket")).agg(
        pl.len().cast(pl.Int64).alias("pairs"),
        (pl.col("feed_delay_s") == pl.col("final_delay_s")).sum().cast(pl.Int64).alias("equal"),
    )


def leak_alarm(counts: pl.DataFrame) -> dict:
    """The alarm from summed :func:`leak_counts`: a bucket is flagged when at least
    ``LEAK_MIN_PAIRS`` late rows hold a feed value and more than the bucket's threshold of them
    equal the final (``LEAK_RULE``). Near the stop a high share is expected (the final often is
    the feed's last word); far ahead it is not, so one threshold for all buckets let a partial
    copy through."""
    order = slices.DIMENSIONS["minutes_bin"].order
    totals = counts.group_by("bucket").agg(pl.col("pairs").sum(), pl.col("equal").sum())
    rows = {row["bucket"]: row for row in totals.iter_rows(named=True)}
    buckets = []
    for bucket in order:
        row = rows.get(bucket, {"pairs": 0, "equal": 0})
        share = row["equal"] / row["pairs"] if row["pairs"] else None
        buckets.append(
            {
                "bucket": bucket,
                "late_pairs": row["pairs"],
                "feed_equals_final": row["equal"],
                "share": share,
                "threshold": LEAK_THRESHOLDS[bucket],
                "flagged": bool(
                    row["pairs"] >= LEAK_MIN_PAIRS
                    and share is not None
                    and share > LEAK_THRESHOLDS[bucket]
                ),
            }
        )
    return {
        "rule": LEAK_RULE,
        "thresholds": LEAK_THRESHOLDS,
        "min_pairs": LEAK_MIN_PAIRS,
        "buckets": buckets,
        "flagged": [b["bucket"] for b in buckets if b["flagged"]],
    }

"""E1 as a producer the scorer scores (``run.Producer``).

One or more fitted tables, each serving the Berlin service days of its test week (a walk-forward
fold); a row is answered by the table that serves its day, with that table's known time as the
row's ``e1_known_at``, which the scorer's known-time rule checks against ``as_of``. Columns, in
ticks of the scoring unit: ``e1`` is the feed's value in whole minutes (E1 adds no point value of
its own, D-065, so it carries no point scores), ``e1_q80`` the bound, ``e1_p6`` and ``e1_p16`` the
chances. A row whose feed has no value gets no answer.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path

import polars as pl

from gerlines_predict.e1 import curve_reader, curves, reader, table
from gerlines_predict.scorer import questions, references
from gerlines_predict.scorer.run import ProducedArtefact
from gerlines_predict.scorer.scores import Model

NAME = "e1"
BUCKET_NAME = "e1_bucket"


@dataclass(frozen=True)
class Served:
    """A fitted table and the Berlin service days it answers."""

    folder: Path
    days: tuple[date, ...]

    def load(self) -> tuple[table.Table, dict]:
        return table.read(self.folder)


class E1Producer:
    """E1 from its fold tables; with ``bucket_only`` the same tables answered by their bucket rows
    only (``e1_bucket``), a reference of the scorer's blocks."""

    def __init__(
        self,
        served: list[Served],
        rule: str = reader.LATE,
        name: str = NAME,
        *,
        bucket_only: bool = False,
    ) -> None:
        self.name = name
        self.reference = bucket_only
        self.model = Model(name, point=False, quantiles=(80,), thresholds=reader.THRESHOLDS)
        self.known_columns = {f"{name}_known_at": name}
        self.parts = []
        artefacts = []
        for index, item in enumerate(sorted(served, key=lambda s: s.days[0])):
            fitted, header = item.load()
            known = datetime.fromisoformat(header["fit"]["known_at"])
            label = name if len(served) == 1 else f"{name}_{index + 1}"
            read = reader.Reader(fitted, rule, bucket_only=bucket_only)
            self.parts.append((frozenset(item.days), read, known))
            artefacts.append(
                ProducedArtefact(
                    name=label,
                    first_day=date.fromisoformat(header["fit"]["first_day"]),
                    last_day=date.fromisoformat(header["fit"]["last_day"]),
                    first_served=min(item.days),
                    known_at=known,
                    entry={
                        "kind": "e1, bucket rows only" if bucket_only else "e1",
                        "model_version": header["model_version"],
                        "folder": item.folder.name,
                        "header_sha256": table.sha256_of(item.folder / table.HEADER),
                        "body_sha256": header["body"]["sha256"],
                        "trained_from": header["fit"]["first_day"],
                        "trained_to": header["fit"]["last_day"],
                        "known_at": known.isoformat(),
                        "serves": [day.isoformat() for day in sorted(item.days)],
                        "cancelled_stop": rule,
                    },
                    files=(item.folder / table.HEADER, item.folder / table.BODY),
                )
            )
        self.artefacts = tuple(artefacts)

    def forecasts(self, visible: pl.DataFrame, tick: int) -> pl.DataFrame:
        return produced(self.name, self.parts, visible, tick, reader.answers)


def produced(
    n: str,
    parts: list[tuple[frozenset, object, datetime]],
    visible: pl.DataFrame,
    tick: int,
    answer: Callable[[object, pl.DataFrame], pl.DataFrame],
) -> pl.DataFrame:
    """The producer's columns: each row answered by the part (reader, known time) that serves its
    day; the point column is the feed's value."""
    day = pl.col("service_date")
    has_feed = pl.col("feed_delay_s").is_not_null()
    every_day = sorted({d for days, _, _ in parts for d in days})
    unserved = visible.filter(has_feed & ~day.is_in(every_day))
    if unserved.height:
        msg = f"no E1 table serves the days {sorted(set(unserved['service_date']))}"
        raise ValueError(msg)
    known_type = pl.Datetime("ms", "UTC")
    out = visible.select(
        questions.whole(pl.col("feed_delay_s"), tick).alias(n),
        pl.lit(None, dtype=pl.Int64).alias(f"{n}_q80"),
        pl.lit(None, dtype=pl.Float64).alias(f"{n}_p6"),
        pl.lit(None, dtype=pl.Float64).alias(f"{n}_p16"),
        pl.lit(None, dtype=known_type).alias(f"{n}_known_at"),
    )
    for days, read, known in parts:
        mine = visible.select((day.is_in(sorted(days)) & has_feed).alias("_mine"))
        if not mine["_mine"].any():
            continue
        answers = answer(read, visible).hstack(mine)
        fresh = answers.select(
            references.minutes_to_ticks(pl.col("bound"), tick).alias(f"{n}_q80"),
            pl.col("p6").alias(f"{n}_p6"),
            pl.col("p16").alias(f"{n}_p16"),
            pl.lit(known).cast(known_type).alias(f"{n}_known_at"),
            pl.col("_mine"),
        )
        out = out.hstack(fresh.rename(lambda c: f"_new{c}"))
        out = out.select(
            n,
            *[
                pl.when(pl.col("_new_mine")).then(pl.col(f"_new{c}")).otherwise(pl.col(c)).alias(c)
                for c in (f"{n}_q80", f"{n}_p6", f"{n}_p16", f"{n}_known_at")
            ],
        )
    return out


class CurveProducer:
    """E1 version 2 from its fold tables (format version 2), each serving its test week."""

    reference = False

    def __init__(self, served: list[Served], rule: str = reader.LATE, name: str = NAME) -> None:
        self.name = name
        self.model = Model(name, point=False, quantiles=(80,), thresholds=reader.THRESHOLDS)
        self.known_columns = {f"{name}_known_at": name}
        self.parts = []
        artefacts = []
        for index, item in enumerate(sorted(served, key=lambda s: s.days[0])):
            stored = curves.read(item.folder)
            header = stored.header
            known = datetime.fromisoformat(header["fit"]["known_at"])
            label = name if len(served) == 1 else f"{name}_{index + 1}"
            self.parts.append((frozenset(item.days), curve_reader.CurveReader(stored, rule), known))
            artefacts.append(
                ProducedArtefact(
                    name=label,
                    first_day=date.fromisoformat(header["fit"]["first_day"]),
                    last_day=date.fromisoformat(header["fit"]["last_day"]),
                    first_served=min(item.days),
                    known_at=known,
                    entry={
                        "kind": "e1, format version 2",
                        "model_version": header["model_version"],
                        "folder": f"{item.folder.parent.name}/{item.folder.name}",
                        "header_sha256": curves.sha256_of(item.folder / curves.HEADER),
                        "body_sha256": header["body"]["sha256"],
                        "trained_from": header["fit"]["first_day"],
                        "trained_to": header["fit"]["last_day"],
                        "known_at": known.isoformat(),
                        "serves": [day.isoformat() for day in sorted(item.days)],
                        "cancelled_stop": rule,
                    },
                    files=(item.folder / curves.HEADER, item.folder / curves.BODY),
                )
            )
        self.artefacts = tuple(artefacts)

    def forecasts(self, visible: pl.DataFrame, tick: int) -> pl.DataFrame:
        return produced(self.name, self.parts, visible, tick, curve_reader.answers)


class FeedBound:
    """A reference for the bound: the feed's own value read as the 8 in 10 bound (E1's bound
    with an offset of 0), on the rows where the feed has a value. It is a reference of this
    backtest, not of the scorer: the scorer's card basis (the feed plus B1's spread) cannot be
    applied to the archive's days (docs/forecasting.md, E1)."""

    reference = True

    def __init__(self, name: str = "feed_bound") -> None:
        self.name = name
        self.model = Model(name, point=False, quantiles=(80,))
        self.known_columns: dict[str, str] = {}
        self.artefacts: tuple[ProducedArtefact, ...] = ()

    def forecasts(self, visible: pl.DataFrame, tick: int) -> pl.DataFrame:
        value = questions.whole(pl.col("feed_delay_s"), 60)
        return visible.select(
            questions.whole(pl.col("feed_delay_s"), tick).alias(self.name),
            references.minutes_to_ticks(value, tick).alias(f"{self.name}_q80"),
        )

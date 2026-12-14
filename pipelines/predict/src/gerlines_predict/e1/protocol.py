"""The protocol of E1 version 2, fixed before any score of it was read (2026-11-14).

The sample, the walk-forward fold rule, the test weeks of the gate window, the untouched month and
its weeks, and the scorer runs per week (docs/forecasting.md, E1 version 2). A test week is Monday
to Sunday; its table is fitted on the fit days whose Berlin date lies from 57 days before its
Monday (a Sunday) to 2 days before it (the Saturday), eight weeks, the walk-forward rule of section
10 (train on 8 weeks, test the next week). Fit days are the sample's model days (D-093) that are
not named days of the scorer's calendar. A week counts only when all seven days are model days and
none is a named day; a week that does not count is dropped, not replaced. Every fit and every
scored week also reads the file of the day before its first day, so the first hours of a Berlin
day that lie on the previous UTC date are in.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

from gerlines_predict.e1.sample import Fold, Sample
from gerlines_predict.scorer import calendar, gates

LATE = "late"
VOID = "void"


@dataclass(frozen=True)
class Protocol:
    name: str
    sample: str
    first_day: date
    last_day: date
    fit_weeks: int
    gap_days: int
    window_mondays: tuple[date, ...]
    held_out_month: str
    month_mondays: tuple[date, ...]
    runs: tuple[tuple[str, str], ...]
    fold_min_clusters: int = 7

    def named(self) -> set[date]:
        return set(calendar.excluded(self.first_day, self.last_day))

    def fit_days(self, sample: Sample, monday: date) -> tuple[date, ...]:
        first = monday - timedelta(days=7 * self.fit_weeks + 1)
        last = monday - timedelta(days=self.gap_days)
        named = self.named()
        return tuple(day for day in sample.model_days if first <= day <= last and day not in named)

    def week(self, sample: Sample, monday: date) -> Fold | None:
        if monday.weekday() != 0:
            msg = f"{monday} is not a Monday"
            raise ValueError(msg)
        days = tuple(monday + timedelta(days=offset) for offset in range(7))
        usable = set(sample.model_days) - self.named()
        if any(day not in usable for day in days):
            return None
        return Fold(days, self.fit_days(sample, monday))

    def folds(self, sample: Sample, mondays: tuple[date, ...]) -> list[Fold]:
        return [fold for monday in mondays if (fold := self.week(sample, monday)) is not None]

    def window(self, sample: Sample) -> list[Fold]:
        """The test weeks of the gate window that count."""
        return self.folds(sample, self.window_mondays)

    def month(self, sample: Sample) -> list[Fold]:
        """The test weeks of the untouched month that count, scored once at the end."""
        return self.folds(sample, self.month_mondays)

    def check(self, sample: Sample) -> list[str]:
        """What breaks the protocol on this sample: an empty fit, a fit or a gate-window day
        inside the untouched month, a month week outside it."""
        low, high = gates.month_bounds(self.held_out_month)
        problems = []
        for fold in self.window(sample):
            if not fold.fit_days:
                problems.append(f"{fold.name}: no fit day")
            inside = [d for d in (*fold.fit_days, *fold.test_days) if low <= d <= high]
            if inside:
                problems.append(f"{fold.name}: days of the untouched month {inside[:3]}")
        for fold in self.month(sample):
            if not fold.fit_days:
                problems.append(f"{fold.name}: no fit day")
            if not all(low <= d <= high for d in fold.test_days):
                problems.append(f"{fold.name}: test days outside the untouched month")
        return problems


def files_with_previous(sample: Sample, days: tuple[date, ...] | list[date]) -> list[Path]:
    """The files of ``days`` and of the day before the first of them, when the sample holds it.

    The day before is read even when the sample's day rule left that day out: only its rows of
    the wanted Berlin days are kept (the first hours of the first day), and the rule left out
    the whole day, not those rows. The protocol fixed it this way before any score; in the sample
    2025-04-19 to 08-31 it brings 38,073, 38,473 and 74,814 rows from the files of 04-27, 05-04
    and 06-14 into the fits of the weeks of 06-23, 06-30 and 08-11 (under 0.1 % of each fit, the
    same rows for E1 and its reference) and none into a scored week."""
    wanted = sorted(set(days))
    before = wanted[0] - timedelta(days=1)
    held = set(sample.days)
    return sample.files([before, *wanted] if before in held else wanted)


V2 = Protocol(
    name="e1-v2",
    sample="2025-04-19_2025-08-31",
    first_day=date(2025, 4, 19),
    last_day=date(2025, 8, 31),
    fit_weeks=8,
    gap_days=2,
    window_mondays=(
        date(2025, 6, 16),
        date(2025, 6, 23),
        date(2025, 6, 30),
        date(2025, 7, 7),
        date(2025, 7, 14),
        date(2025, 7, 21),
    ),
    held_out_month="2025-08",
    month_mondays=(date(2025, 8, 4), date(2025, 8, 11), date(2025, 8, 18), date(2025, 8, 25)),
    runs=(("feed", LATE), ("feed", VOID), ("b0", LATE)),
)

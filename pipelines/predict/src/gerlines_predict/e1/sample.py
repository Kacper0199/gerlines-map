"""The forecast-history sample of WP-16.2 as E1 reads it: its days, the days a model may use, its
whole weeks and the walk-forward folds.

The rule for any model scored on the sample (D-093, in the sample's manifest as
``crawl_gaps.model_rule``): rows flagged ``crawl_gap`` are left out, a whole day is left out when
the coverage-hole rule marks it or more than 5 % of its rows are flagged (``model_days_left_out``),
and the whole Monday to Sunday weeks without a day left out (``model_whole_weeks``) serve any gate
that asks for whole weeks. Days are Berlin service days, as the scorer's.
"""

import json
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

from gerlines_predict.scorer import manifest as scorer_manifest

GAP_DAYS = 2


@dataclass(frozen=True)
class Fold:
    """Test on a whole week, fit on every model day up to ``GAP_DAYS`` before it."""

    test_days: tuple[date, ...]
    fit_days: tuple[date, ...]

    @property
    def name(self) -> str:
        return f"test-{self.test_days[0].isoformat()}"


@dataclass(frozen=True)
class Sample:
    folder: Path
    document: dict

    @classmethod
    def read(cls, folder: Path) -> "Sample":
        return cls(folder, json.loads((folder / "manifest.json").read_text(encoding="utf-8")))

    @property
    def days(self) -> list[date]:
        return [date.fromisoformat(day["service_date"]) for day in self.document["days"]]

    @property
    def left_out(self) -> dict[str, list[str]]:
        return dict(self.document["crawl_gaps"]["model_days_left_out"])

    @property
    def model_days(self) -> list[date]:
        out = set(self.left_out)
        return [day for day in self.days if day.isoformat() not in out]

    @property
    def whole_weeks(self) -> list[tuple[date, ...]]:
        days = sorted(
            date.fromisoformat(d) for d in self.document["crawl_gaps"]["model_whole_weeks"]
        )
        weeks: dict[date, list[date]] = {}
        for day in days:
            weeks.setdefault(day - timedelta(days=day.weekday()), []).append(day)
        return [tuple(week) for _, week in sorted(weeks.items()) if len(week) == 7]

    def file(self, day: date) -> Path:
        return self.folder / "examples" / f"{day.isoformat()}.parquet"

    def files(self, days: list[date] | tuple[date, ...]) -> list[Path]:
        return [self.file(day) for day in sorted(days)]

    def folds(self, gap_days: int = GAP_DAYS) -> list[Fold]:
        """One fold per whole week that has model days before it: fit on every model day at
        least ``gap_days`` before its Monday (the gate's distance from an artefact, which also
        keeps the fit's finals known before the week's first forecast)."""
        out = []
        for week in self.whole_weeks:
            cutoff = week[0] - timedelta(days=gap_days)
            fit = tuple(day for day in self.model_days if day <= cutoff)
            if fit:
                out.append(Fold(week, fit))
        return out

    def description(self) -> dict:
        return {
            "folder": self.folder.name,
            "manifest_sha256": scorer_manifest.sha256(self.folder / "manifest.json"),
            "dataset": self.document.get("dataset"),
            "source": {
                key: self.document["source"].get(key) for key in ("id", "licence", "credit")
            },
            "model_rule": self.document["crawl_gaps"]["model_rule"]["rule"],
            "model_days_left_out": sorted(self.left_out),
        }

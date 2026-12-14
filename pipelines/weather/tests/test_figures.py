import importlib
import json
import os
from datetime import date, timedelta

import numpy as np
import polars as pl
import pytest

from gerlines_weather.cells import COUNTS, THRESHOLDS
from gerlines_weather.curves import PLACEBO_SHIFT, estimate
from gerlines_weather.sources import CODE

if os.environ.get("CI"):
    importlib.import_module("matplotlib")
else:
    pytest.importorskip("matplotlib")

from gerlines_weather.figures import draw_all

FIRST = date(2026, 1, 1)
DAYS = 25


def _frame(shift: int) -> pl.DataFrame:
    rng = np.random.default_rng(shift)
    rows = []
    for day in range(DAYS):
        for name in ("temperature", "gust", "precipitation", "snow", "gust_24h"):
            reference = 5 if name == "temperature" else 0
            for bin_index in (reference, reference + 1, reference + 3):
                observed = 500
                share = 0.1 + (0.05 * (bin_index != reference) if shift == 0 else 0)
                row = {
                    "service_date": FIRST + timedelta(days=day),
                    "stratum": day % 2,
                    "land": 3,
                    "group": 1,
                    "variable": CODE[name],
                    "bin": bin_index,
                    "planned": observed + 8,
                    "cancelled": 8,
                    "observed": observed,
                    "school": 0,
                }
                late = int(rng.binomial(observed, share))
                for t in THRESHOLDS:
                    row[f"ge{t}"] = observed if t == 0 else late if t >= 6 else 200
                rows.append(row)
    return pl.DataFrame(rows).select(
        pl.col("service_date"),
        pl.col("stratum").cast(pl.Int16),
        pl.col(["land", "group", "variable", "bin"]).cast(pl.Int8),
        *(pl.col(name).cast(pl.Int32) for name in COUNTS),
    )


def test_draw_all_writes_every_figure(tmp_path):
    frames = {shift: _frame(shift) for shift in (0, PLACEBO_SHIFT)}

    def load(shift: int, group: int, code: int) -> pl.DataFrame:
        return frames[shift].filter((pl.col("group") == group) & (pl.col("variable") == code))

    days = [FIRST + timedelta(days=offset) for offset in range(DAYS)]
    curves = tmp_path / "curves"
    curves.mkdir()
    estimate(load, days, (5, 1, 7)).write_csv(curves / "curves.csv")
    run = {
        "replicates": 5,
        "days": DAYS,
        "first_day": str(days[0]),
        "last_day": str(days[-1]),
        "rows_planned": int(frames[0].filter(pl.col("variable") == 0)["planned"].sum()),
        "rows_observed": int(frames[0].filter(pl.col("variable") == 0)["observed"].sum()),
    }
    (curves / "run.json").write_text(json.dumps(run))
    (tmp_path / "plan").mkdir()
    (tmp_path / "plan" / "plan.json").write_text(json.dumps({"stations": 3, "per_land": 40}))
    result = draw_all(tmp_path)
    assert len(result["figures"]) == 5
    for path in result["figures"]:
        assert (tmp_path / "figures" / path.rsplit("/", 1)[-1]).stat().st_size > 10_000

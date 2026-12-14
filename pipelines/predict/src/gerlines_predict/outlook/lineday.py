"""A line's day ahead: method O (``walk``) on each line's own daily share on time, for the days
with at least 30 observed arrivals, pooled over lines for the gates (the daily score is the mean
over the lines forecast that day), and the served artefact.

Only the horizon bands 1 and 2 to 3 days are run: the network's forecast did not pass beyond two
days, so the longer bands of the protocol are left unjudged and are not shown.
"""

from datetime import date, timedelta
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_predict.outlook import artefact, lines, protocol, punctuality, stats
from gerlines_predict.outlook.walk import MEDIAN, QUANTILES, Forecast, walk, weighted_interval_score

FORMAT = "gerlines-line-outlook"
HORIZONS = (1, 2, 3)
BANDS = ((1, 1), (2, 3))
Q10, Q25, Q75, Q90 = (QUANTILES.index(share) for share in (0.10, 0.25, 0.75, 0.90))
HISTORY_DAYS = 14
MIN_LINES_A_DAY = 20


def series(out: Path, last: date) -> dict[int, dict[date, tuple[float, int]]]:
    """Per line the share on time and the observed arrivals of each day with enough arrivals."""
    rows = (
        punctuality.cell_days(out, "line")
        .filter(pl.col("day").is_between(protocol.PIEBRO_FIRST, last))
        .group_by("entity", "day")
        .agg(pl.col("n_obs").sum(), pl.col("n_lt6").sum())
        .filter(pl.col("n_obs") >= protocol.LINE_MIN_ARRIVALS)
        .collect(engine="streaming")
    )
    found: dict[int, dict[date, tuple[float, int]]] = {}
    for entity, day, observed, on_time in rows.iter_rows():
        found.setdefault(entity, {})[day] = (on_time / observed, observed)
    return found


def day_scores(
    forecasts: list[Forecast], window: tuple[date, date]
) -> dict[tuple[int, date], list[float]]:
    """Per horizon and target day the sums over lines: lines, absolute errors of the model and
    the naive forecast, both interval scores and the 80 and 50 % hits."""
    sums: dict[tuple[int, date], list[float]] = {}
    for forecast in forecasts:
        if (
            forecast.actual is None
            or forecast.model is None
            or forecast.naive is None
            or not window[0] <= forecast.target <= window[1]
        ):
            continue
        cell = sums.setdefault((forecast.horizon, forecast.target), [0.0] * 7)
        cell[0] += 1
        cell[1] += abs(forecast.model[MEDIAN] - forecast.actual)
        cell[2] += abs(forecast.naive[MEDIAN] - forecast.actual)
        cell[3] += weighted_interval_score(forecast.model, forecast.actual)
        cell[4] += weighted_interval_score(forecast.naive, forecast.actual)
        cell[5] += forecast.model[Q10] <= forecast.actual <= forecast.model[Q90]
        cell[6] += forecast.model[Q25] <= forecast.actual <= forecast.model[Q75]
    return sums


def add(total: dict, part: dict) -> None:
    for key, values in part.items():
        cell = total.setdefault(key, [0.0] * 7)
        for index, value in enumerate(values):
            cell[index] += value


def judge(sums: dict[tuple[int, date], list[float]], band: tuple[int, int], min_days: int) -> dict:
    """The gates of one horizon band: per day the mean over lines and horizons of the band."""
    by_day: dict[date, list[float]] = {}
    for (horizon, day), values in sums.items():
        if band[0] <= horizon <= band[1]:
            cell = by_day.setdefault(day, [0.0] * 7)
            for index, value in enumerate(values):
                cell[index] += value
    days = sorted(day for day, cell in by_day.items() if cell[0] >= MIN_LINES_A_DAY)
    if not days:
        return {"days": 0, "gates": {}}
    table = np.array([by_day[day] for day in days])
    count = table[:, 0]
    lag = stats.horizon_lag(band[1])
    mae = stats.mean_interval((table[:, 1] - table[:, 2]) / count, lag)
    wis = stats.mean_interval((table[:, 3] - table[:, 4]) / count, lag)
    cover80 = stats.mean_interval(table[:, 5] / count, lag)
    cover50 = stats.mean_interval(table[:, 6] / count, lag)
    covered = stats.NOT_ENOUGH
    if len(days) >= min(protocol.FAN_MIN_DAYS, min_days):
        covered = stats.worst(
            [
                stats.inside(cover80, protocol.FAN_80, protocol.FAN_80_INTERVAL, min_days),
                stats.PASSED
                if protocol.FAN_50[0] <= cover50["value"] <= protocol.FAN_50[1]
                else stats.FAILED,
            ]
        )
    mae_model = float(table[:, 1].sum() / count.sum())
    mae_naive = float(table[:, 2].sum() / count.sum())
    return {
        "days": len(days),
        "forecasts": int(count.sum()),
        "mae_model": mae_model,
        "mae_naive": mae_naive,
        "skill": 1 - mae_model / mae_naive,
        "mae_difference": mae,
        "wis_difference": wis,
        "coverage_80": cover80,
        "coverage_50": cover50,
        "gates": {
            "beats_seasonal_naive": stats.below_zero(mae, min_days),
            "fan_beats_naive_fan": stats.below_zero(wis, min_days),
            "fan_coverage": covered,
        },
    }


def served_line(
    row: dict,
    shares: dict[date, tuple[float, int]],
    forecasts: list[Forecast],
    shown: set[int],
    names: dict[int, str],
) -> dict | None:
    last = max(shares)
    latest = {f.horizon: f for f in forecasts if f.origin == last and f.model is not None}
    horizons = [
        {
            "horizon": h,
            "targetDay": (last + timedelta(days=h)).isoformat(),
            "usual": stats.rounded(latest[h].usual, 3),
            "quantiles": [stats.rounded(value, 3) for value in latest[h].model],
        }
        for h in HORIZONS
        if h in shown and h in latest
    ]
    if not horizons:
        return None
    recent = sorted(shares)[-HISTORY_DAYS:]
    return {
        "key": row["key"],
        "name": row["line_name"],
        "group": row["group"],
        "ends": [names[row[end]] for end in ("end_a", "end_b") if names.get(row[end])],
        "lastObserved": {
            "day": last.isoformat(),
            "share": stats.rounded(shares[last][0], 3),
            "arrivals": shares[last][1],
        },
        "horizons": horizons,
        "history": [
            [day.isoformat(), stats.rounded(shares[day][0], 3), shares[day][1]] for day in recent
        ],
    }


def run(args) -> dict:
    out: Path = args.out
    folder = out / "line-outlook"
    last = protocol.PIEBRO_LAST if args.untouched else protocol.NETWORK_TEST_PIEBRO[1]
    found = series(out, last)
    table = pl.read_parquet(out / lines.FILE)
    rows = {row["line_id"]: row for row in table.iter_rows(named=True)}
    groups = {line_id: row["group"] for line_id, row in rows.items()}
    test: dict[str, dict] = {group: {} for group in protocol.GROUPS}
    untouched: dict[str, dict] = {group: {} for group in protocol.GROUPS}
    kept: dict[int, list[Forecast]] = {}
    for line_id, own in sorted(found.items()):
        forecasts = walk({day: share for day, (share, _) in own.items()}, HORIZONS)
        add(test[groups[line_id]], day_scores(forecasts, protocol.NETWORK_TEST_PIEBRO))
        if args.untouched:
            add(untouched[groups[line_id]], day_scores(forecasts, protocol.UNTOUCHED))
            if max(own) == protocol.PIEBRO_LAST:
                kept[line_id] = [f for f in forecasts if f.origin == protocol.PIEBRO_LAST]
    report: dict = {"protocol": "docs/forecasting.md section 15", "lines": len(found), "cells": {}}
    shown: dict[str, set[int]] = {group: set() for group in protocol.GROUPS}
    for group in protocol.GROUPS:
        for band in BANDS:
            block = {"test": judge(test[group], band, protocol.MIN_CLUSTERS)}
            gates = dict(block["test"]["gates"])
            if args.untouched:
                block["untouched"] = judge(untouched[group], band, 28)
                late = block["untouched"]
                ok = (
                    bool(late["days"])
                    and late["mae_difference"]["value"] < 0
                    and late["wis_difference"]["value"] < 0
                )
                gates["untouched"] = stats.PASSED if ok else stats.FAILED
            block["gates"] = gates
            block["shown"] = bool(gates) and all(value == stats.PASSED for value in gates.values())
            if block["shown"]:
                shown[group].update(range(band[0], band[1] + 1))
            report["cells"][f"{group}:{band[0]}-{band[1]}"] = block
    name = "report.json" if args.untouched else "report-test.json"
    artefact.write_json(folder / name, report)
    result = {
        "report": str(folder / name),
        "shown": {group: sorted(values) for group, values in shown.items()},
    }
    if args.untouched and args.target is not None:
        names = dict(
            punctuality.station_names(Path("data/inputs/piebro/2026-11-08"), out).iter_rows()
        )
        served = []
        for line_id, forecasts in sorted(kept.items(), key=lambda item: rows[item[0]]["key"]):
            entry = served_line(
                rows[line_id], found[line_id], forecasts, shown[groups[line_id]], names
            )
            if entry is not None:
                served.append(entry)
        document = {
            "format": FORMAT,
            "formatVersion": 1,
            "model": {"id": "line-outlook", "version": 1},
            "quantiles": list(QUANTILES),
            "minArrivals": protocol.LINE_MIN_ARRIVALS,
            "lastDay": protocol.PIEBRO_LAST.isoformat(),
            "cells": [
                {
                    "group": key.split(":")[0],
                    "horizons": [int(v) for v in key.split(":")[1].split("-")],
                    "shown": block["shown"],
                    "gates": block["gates"],
                }
                for key, block in report["cells"].items()
            ],
            "lines": served,
            "inputs": [artefact.file_entry(folder / name, "line-outlook/" + name)],
        }
        result["artefact"] = artefact.write_served(
            args.target, "line-outlook/v1/line-outlook.json", document
        )
    return result

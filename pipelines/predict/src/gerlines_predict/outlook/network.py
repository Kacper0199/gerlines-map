"""The network's day ahead (question Q3): the share of observed rail arrivals under 6 minutes late
per day for Germany and each category group, 1 to 14 days ahead with a fan, scored against the
seasonal naive forecast under the protocol's gates, and the served artefact.

Two series: the Bahn-Vorhersage arrivals at the 616 plan stations (2024 design, 2025 test A) and
the converted piebro months (test B, the untouched weeks and the served forecasts).
"""

from datetime import date
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_predict.outlook import artefact, protocol, stats
from gerlines_predict.outlook.walk import MEDIAN, QUANTILES, Forecast, walk, weighted_interval_score

ENTITIES = ("germany", *protocol.GROUPS)
Q10, Q25, Q75, Q90 = (QUANTILES.index(share) for share in (0.10, 0.25, 0.75, 0.90))
FORMAT = "gerlines-network-outlook"
GATES = ("beats_seasonal_naive", "fan_beats_naive_fan", "fan_coverage")
SHARE = (
    "observed rail arrivals under 6 minutes late over observed rail arrivals, "
    "by the Berlin day of the planned arrival"
)


def with_germany(by_group: pl.DataFrame) -> pl.DataFrame:
    total = by_group.group_by("day").agg(pl.col("n_obs").sum(), pl.col("n_lt6").sum())
    total = total.with_columns(pl.lit("germany").alias("entity"))
    named = by_group.rename({"group": "entity"})
    return pl.concat([named.select(total.columns), total]).sort("entity", "day")


def archive_series(arrivals: Path) -> pl.DataFrame:
    """Observed arrivals and those under 6 minutes late per Berlin day and entity at the plan
    stations, from the archive's converted arrivals."""
    frames = []
    for month in sorted(path for path in arrivals.iterdir() if path.is_dir()):
        for stops_path in sorted((month / "stops").glob("*.parquet")):
            trips = pl.scan_parquet(month / "trips" / stops_path.name).select(
                "trip_key", "category_code"
            )
            stops = pl.scan_parquet(stops_path).filter(
                pl.col("arrival_delay_s").is_not_null() & ~pl.col("cancelled")
            )
            local = pl.col("scheduled_arrival").dt.convert_time_zone(protocol.BERLIN).dt.date()
            frames.append(
                stops.join(trips.unique("trip_key"), on="trip_key")
                .filter(pl.col("category_code").is_in(list(protocol.CATEGORY_GROUP)))
                .group_by(
                    local.alias("day"),
                    pl.col("category_code").replace_strict(protocol.CATEGORY_GROUP).alias("group"),
                )
                .agg(
                    pl.len().cast(pl.UInt32).alias("n_obs"),
                    (pl.col("arrival_delay_s") < protocol.ON_TIME_S)
                    .sum()
                    .cast(pl.UInt32)
                    .alias("n_lt6"),
                )
            )
    by_group = pl.concat(pl.collect_all(frames)).group_by("day", "group").agg(pl.all().sum())
    return with_germany(by_group)


def piebro_series(out: Path) -> pl.DataFrame:
    by_group = (
        pl.scan_parquet(out / "station_hour" / "*.parquet")
        .group_by("day", "group")
        .agg(pl.col("n_obs").sum(), pl.col("n_lt6").sum())
        .collect()
    )
    return with_germany(by_group)


def shares_of(
    series: pl.DataFrame, entity: str, first: date, last: date, skip: frozenset[date]
) -> dict[date, float]:
    rows = series.filter(
        (pl.col("entity") == entity) & pl.col("day").is_between(first, last) & (pl.col("n_obs") > 0)
    )
    return {
        day: lt6 / observed
        for day, observed, lt6 in zip(rows["day"], rows["n_obs"], rows["n_lt6"], strict=True)
        if day not in skip
    }


def scored(forecasts: list[Forecast], horizon: int, first: date, last: date) -> list[Forecast]:
    return sorted(
        (
            forecast
            for forecast in forecasts
            if forecast.horizon == horizon
            and first <= forecast.target <= last
            and forecast.actual is not None
            and forecast.model is not None
            and forecast.naive is not None
        ),
        key=lambda forecast: forecast.target,
    )


def coverage(rows: list[Forecast], low: int, high: int, lag: int) -> dict:
    return stats.mean_interval(
        [float(row.model[low] <= row.actual <= row.model[high]) for row in rows], lag
    )


def worse_scores(rows: list[Forecast], lag: int) -> dict:
    judged = [row for row in rows if row.worse_chance is not None and row.worse_base is not None]
    if not judged:
        return {"days": 0, "result": stats.NOT_ENOUGH}
    outcome = np.array([float(row.worse) for row in judged])
    chance = np.array([row.worse_chance for row in judged])
    base = np.array([row.worse_base for row in judged])
    difference = stats.mean_interval((chance - outcome) ** 2 - (base - outcome) ** 2, lag)
    bins = []
    calibrated = []
    for low in (0.0, 0.1, 0.3, 0.5, 0.7):
        high = {0.0: 0.1, 0.1: 0.3, 0.3: 0.5, 0.5: 0.7, 0.7: 1.01}[low]
        inside = (chance >= low) & (chance < high)
        count = int(inside.sum())
        if count == 0:
            continue
        gap = float(outcome[inside].mean() - chance[inside].mean())
        bins.append({"from": low, "to": min(high, 1.0), "days": count, "gap": gap})
        if count >= protocol.MIN_CLUSTERS:
            calibrated.append(stats.PASSED if abs(gap) <= 0.10 else stats.FAILED)
    result = stats.worst([stats.below_zero(difference), stats.worst(calibrated)])
    return {
        "days": len(judged),
        "share_worse": float(outcome.mean()),
        "brier": float(((chance - outcome) ** 2).mean()),
        "brier_base": float(((base - outcome) ** 2).mean()),
        "difference": difference,
        "bins": bins,
        "result": result,
    }


def score_horizon(forecasts: list[Forecast], horizon: int, first: date, last: date) -> dict:
    rows = scored(forecasts, horizon, first, last)
    lag = stats.horizon_lag(horizon)
    if not rows:
        return {"horizon": horizon, "days": 0}
    actual = np.array([row.actual for row in rows])
    model = np.abs(np.array([row.model[MEDIAN] for row in rows]) - actual)
    naive = np.abs(np.array([row.naive[MEDIAN] for row in rows]) - actual)
    usual = np.abs(np.array([row.usual_only for row in rows]) - actual)
    persistence = np.abs(np.array([row.persistence for row in rows]) - actual)
    wis_model = np.array([weighted_interval_score(row.model, row.actual) for row in rows])
    wis_naive = np.array([weighted_interval_score(row.naive, row.actual) for row in rows])
    named = protocol.calendar.named_days(first, last)
    plain = np.array([row.target not in named for row in rows])
    mae = stats.mean_interval(model - naive, lag)
    wis = stats.mean_interval(wis_model - wis_naive, lag)
    cover80 = coverage(rows, Q10, Q90, lag)
    cover50 = coverage(rows, Q25, Q75, lag)
    gate_cover = stats.NOT_ENOUGH
    if len(rows) >= protocol.FAN_MIN_DAYS:
        gate_cover = stats.worst(
            [
                stats.inside(
                    cover80, protocol.FAN_80, protocol.FAN_80_INTERVAL, protocol.FAN_MIN_DAYS
                ),
                stats.PASSED
                if protocol.FAN_50[0] <= cover50["value"] <= protocol.FAN_50[1]
                else stats.FAILED,
            ]
        )
    return {
        "horizon": horizon,
        "days": len(rows),
        "first": rows[0].target.isoformat(),
        "last": rows[-1].target.isoformat(),
        "mae_model": float(model.mean()),
        "mae_naive": float(naive.mean()),
        "mae_usual_only": float(usual.mean()),
        "mae_persistence": float(persistence.mean()),
        "mae_difference": mae,
        "mae_difference_without_named_days": float((model - naive)[plain].mean())
        if plain.any()
        else None,
        "skill": float(1 - model.mean() / naive.mean()) if naive.mean() > 0 else None,
        "wis_model": float(wis_model.mean()),
        "wis_naive": float(wis_naive.mean()),
        "wis_difference": wis,
        "coverage_80": cover80,
        "coverage_50": cover50,
        "worse_than_usual": worse_scores(rows, lag),
        "gates": {
            "beats_seasonal_naive": stats.below_zero(mae),
            "fan_beats_naive_fan": stats.below_zero(wis),
            "fan_coverage": gate_cover,
        },
    }


def score_series(
    shares: dict[date, float], window: tuple[date, date]
) -> tuple[list[Forecast], list[dict]]:
    forecasts = walk(shares)
    return forecasts, [score_horizon(forecasts, h, *window) for h in protocol.NETWORK_HORIZONS]


def sign_ok(score: dict) -> bool:
    return score.get("days", 0) > 0 and score["mae_difference"]["value"] < 0


def served_forecast(forecast: Forecast, worse_shown: bool) -> dict:
    chance = None
    if worse_shown and forecast.worse_chance is not None:
        chance = {
            "chance": stats.rounded(forecast.worse_chance, 3),
            "threshold": stats.rounded(forecast.usual - protocol.WORSE_THAN_USUAL_POINTS),
        }
    return {
        "horizon": forecast.horizon,
        "targetDay": forecast.target.isoformat(),
        "dayType": protocol.day_type(forecast.target),
        "usual": stats.rounded(forecast.usual),
        "quantiles": [stats.rounded(value) for value in forecast.model],
        "worseThanUsual": chance,
    }


def served_entity(
    entity: str,
    shares: dict[date, float],
    counts: dict[date, int],
    forecasts: list[Forecast],
    cells: dict[int, dict],
) -> dict:
    """One entity of the served file: the gate state of each horizon, per origin day the forecasts
    of the horizons that may be shown, and every observed day with the forecast made the day
    before it. A route serves the newest origin that was complete before the instant it shows and
    no later day, so nothing known only afterwards leaves."""
    by_origin: dict[date, list[dict]] = {}
    for forecast in forecasts:
        cell = cells[forecast.horizon]
        if forecast.model is not None and cell["shown"]:
            by_origin.setdefault(forecast.origin, []).append(
                served_forecast(forecast, cell["worse_shown"])
            )
    one_day = {f.target: f for f in forecasts if f.horizon == 1 and f.model is not None}
    show_history = cells[1]["shown"]
    history = []
    for day in sorted(shares):
        made = one_day.get(day) if show_history else None
        history.append(
            {
                "day": day.isoformat(),
                "share": stats.rounded(shares[day]),
                "arrivals": counts[day],
                "dayAhead": None
                if made is None
                else {
                    "low": stats.rounded(made.model[Q10]),
                    "median": stats.rounded(made.model[MEDIAN]),
                    "high": stats.rounded(made.model[Q90]),
                },
            }
        )
    return {
        "id": entity,
        "cells": [
            {
                "horizon": h,
                "shown": cells[h]["shown"],
                "gates": cells[h]["gates"],
                "scores": cells[h]["scores"] if cells[h]["shown"] else None,
            }
            for h in protocol.NETWORK_HORIZONS
        ],
        "origins": [
            {
                "day": day.isoformat(),
                "share": stats.rounded(shares[day]),
                "arrivals": counts[day],
                "forecasts": sorted(made, key=lambda item: item["horizon"]),
            }
            for day, made in sorted(by_origin.items())
        ],
        "history": history,
    }


def cell_of(test_b: dict, test_a: dict | None, untouched: dict | None) -> dict:
    gates = dict(test_b.get("gates", {}))
    if not gates:
        gates = dict.fromkeys(GATES, stats.NOT_ENOUGH)
    gates["same_sign_archive_2025"] = (
        stats.NOT_ENOUGH
        if test_a is None or not test_a.get("days")
        else (stats.PASSED if sign_ok(test_a) else stats.FAILED)
    )
    if untouched is not None:
        gates["untouched"] = (
            stats.NOT_ENOUGH
            if not untouched.get("days")
            else (
                stats.PASSED
                if sign_ok(untouched) and untouched["wis_difference"]["value"] < 0
                else stats.FAILED
            )
        )
    worse = test_b.get("worse_than_usual", {}).get("result", stats.NOT_ENOUGH)
    gates["worse_than_usual"] = worse
    needed = [value for name, value in gates.items() if name != "worse_than_usual"]
    shown = all(value == stats.PASSED for value in needed)
    scores = None
    if test_b.get("days"):
        scores = {
            "days": test_b["days"],
            "window": [test_b["first"], test_b["last"]],
            "maeModel": stats.rounded(test_b["mae_model"]),
            "maeNaive": stats.rounded(test_b["mae_naive"]),
            "skill": stats.rounded(test_b["skill"], 3),
            "coverage80": stats.rounded(test_b["coverage_80"]["value"], 3),
        }
    return {
        "gates": gates,
        "shown": shown,
        "worse_shown": shown and worse == stats.PASSED,
        "scores": scores,
    }


def run(args) -> dict:
    out: Path = args.out
    folder = out / "network"
    folder.mkdir(parents=True, exist_ok=True)
    archive_path, piebro_path = folder / "series-archive.parquet", folder / "series-piebro.parquet"
    if not archive_path.exists():
        archive_series(args.archive_arrivals).write_parquet(archive_path)
    piebro_series(out).write_parquet(piebro_path)
    archive, piebro = pl.read_parquet(archive_path), pl.read_parquet(piebro_path)
    report: dict = {"protocol": "docs/forecasting.md section 15", "entities": {}}
    served = []
    design_only = args.design
    for entity in ENTITIES:
        design_shares = shares_of(
            archive, entity, *protocol.NETWORK_DESIGN, protocol.ARCHIVE_THIN_DAYS
        )
        _, design = score_series(design_shares, (date(2024, 7, 1), protocol.NETWORK_DESIGN[1]))
        block: dict = {"design_archive_2024": design}
        if not design_only:
            both = shares_of(
                archive,
                entity,
                protocol.NETWORK_DESIGN[0],
                protocol.NETWORK_TEST_ARCHIVE[1],
                protocol.ARCHIVE_THIN_DAYS,
            )
            _, test_a = score_series(both, protocol.NETWORK_TEST_ARCHIVE)
            last = protocol.PIEBRO_LAST if args.untouched else protocol.NETWORK_TEST_PIEBRO[1]
            shares = shares_of(piebro, entity, protocol.PIEBRO_FIRST, last, frozenset())
            forecasts, test_b = score_series(shares, protocol.NETWORK_TEST_PIEBRO)
            untouched = None
            if args.untouched:
                untouched = [
                    score_horizon(forecasts, h, *protocol.UNTOUCHED)
                    for h in protocol.NETWORK_HORIZONS
                ]
            block.update(
                {"test_archive_2025": test_a, "test_piebro": test_b, "untouched": untouched}
            )
            cells = {
                h: cell_of(test_b[i], test_a[i], None if untouched is None else untouched[i])
                for i, h in enumerate(protocol.NETWORK_HORIZONS)
            }
            block["cells"] = {
                str(h): {
                    "gates": cell["gates"],
                    "shown": cell["shown"],
                    "worse_shown": cell["worse_shown"],
                }
                for h, cell in cells.items()
            }
            rows = piebro.filter((pl.col("entity") == entity) & (pl.col("n_obs") > 0))
            counts = dict(zip(rows["day"], rows["n_obs"], strict=True))
            if args.untouched:
                served.append(served_entity(entity, shares, counts, forecasts, cells))
        report["entities"][entity] = block
    name = (
        "report-design.json"
        if design_only
        else ("report.json" if args.untouched else "report-test.json")
    )
    artefact.write_json(folder / name, report)
    result = {"report": str(folder / name)}
    if served and args.target is not None:
        document = {
            "format": FORMAT,
            "formatVersion": 1,
            "model": {"id": "network-outlook", "version": 1},
            "quantiles": list(QUANTILES),
            "series": {
                "source": "piebro-deutsche-bahn-data",
                "firstDay": protocol.PIEBRO_FIRST.isoformat(),
                "lastDay": protocol.PIEBRO_LAST.isoformat(),
                "share": SHARE,
            },
            "worseThanUsualPoints": protocol.WORSE_THAN_USUAL_POINTS,
            "entities": served,
            "inputs": [artefact.file_entry(folder / name, "network/" + name)],
        }
        result["artefact"] = artefact.write_served(
            args.target, "network-outlook/v1/network-outlook.json", document
        )
    return result

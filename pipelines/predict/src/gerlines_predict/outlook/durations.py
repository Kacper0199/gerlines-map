"""How long a disruption of a cause class lasts at a station (question Q5 as a table), and how
the late share of the trains arriving there decays after it began.

An episode is a chain of affected passages (``passages.build``) of one cause class at one plan
station, at most 60 minutes apart, with at least 3 trains. The class's duration curve is the
empirical survival function of its fit episodes, judged on later episodes under the protocol's
gates (docs/forecasting.md, section 15). The neutral class never enters: its codes are dropped
when the archive is decoded.
"""

import json
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import polars as pl

from gerlines_predict.outlook import artefact, protocol, stats

FORMAT = "gerlines-disruption-duration"
POOLED = "all"
FAMILIES = ("infrastructure", "weather", "external", "operational")
SURVIVAL_GRID = (0, 15, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720, 1440)
DECAY_CLASSES_PER_MONTH = 150
MINUTE_US = 60_000_000


def class_filter(name: str) -> pl.Expr:
    if name in FAMILIES:
        return pl.col("cause").str.starts_with(name + ".")
    return pl.col("cause") == name


def episodes_of(passages: pl.DataFrame, name: str) -> pl.DataFrame:
    """The episodes of one class from its passages (``eva``, ``trip``, ``at``)."""
    gap_us = protocol.EPISODE_GAP_MIN * MINUTE_US
    ordered = passages.unique(["eva", "trip", "at"]).sort("eva", "at")
    stamp = pl.col("at").dt.epoch("us")
    opened = (stamp.diff().over("eva") > gap_us).fill_null(value=True)
    chained = ordered.with_columns(opened.cum_sum().over("eva").alias("episode"))
    local = pl.col("start").dt.convert_time_zone(protocol.BERLIN)
    return (
        chained.group_by("eva", "episode")
        .agg(
            pl.col("at").min().alias("start"),
            pl.col("at").max().alias("end"),
            pl.col("trip").n_unique().alias("trains"),
        )
        .filter(pl.col("trains") >= protocol.EPISODE_MIN_TRAINS)
        .with_columns(
            ((pl.col("end") - pl.col("start")).dt.total_minutes()).cast(pl.Int32).alias("minutes"),
            local.dt.date().alias("day"),
            pl.lit(name).alias("class"),
        )
        .drop("episode")
        .sort("eva", "start")
    )


def bad_days(out: Path) -> set[date]:
    manifest = json.loads((out / "passages-manifest.json").read_text())
    missing = {
        date.fromisoformat(entry["day"])
        for entry in manifest["members"]
        if entry.get("member") is None
    }
    return missing | set(protocol.ARCHIVE_THIN_DAYS)


def drop_touching(episodes: pl.DataFrame, bad: set[date]) -> pl.DataFrame:
    """Without the episodes whose span, widened by the chain gap on both sides, touches a day
    whose member is missing or thin."""
    if episodes.is_empty() or not bad:
        return episodes
    origin = date(2023, 12, 1)
    span = (max(bad) - origin).days + 3
    flags = np.zeros(span + 1, dtype=np.int64)
    for day in bad:
        flags[(day - origin).days] = 1
    running = np.concatenate([[0], np.cumsum(flags)])
    widen = timedelta(minutes=protocol.EPISODE_GAP_MIN)
    first = (episodes["start"] - widen).dt.date().to_list()
    last = (episodes["end"] + widen).dt.date().to_list()
    keep = []
    for low, high in zip(first, last, strict=True):
        a = min(max((low - origin).days, 0), span)
        b = min(max((high - origin).days, 0), span)
        keep.append(running[b + 1] - running[a] == 0)
    return episodes.filter(pl.Series(keep))


def class_names(out: Path) -> list[str]:
    causes = sorted(set(protocol.IRIS_CAUSE.values()) - {"unknown"})
    return [*causes, *FAMILIES]


def build_episodes(out: Path) -> pl.DataFrame:
    """Every kept episode of every class, written to ``duration/episodes.parquet``."""
    scan = pl.scan_parquet(out / "passages" / "*.parquet").select(
        "eva", pl.col("trip_key").hash().alias("trip"), "cause", "at"
    )
    bad = bad_days(out)
    frames = []
    for name in class_names(out):
        own = scan.filter(class_filter(name)).select("eva", "trip", "at").collect()
        frames.append(drop_touching(episodes_of(own, name), bad))
    episodes = pl.concat(frames)
    folder = out / "duration"
    folder.mkdir(parents=True, exist_ok=True)
    episodes.write_parquet(folder / "episodes.parquet", compression="zstd")
    return episodes


def within(minutes: np.ndarray, elapsed: int) -> tuple[int, int]:
    """Episodes still running after ``elapsed`` minutes (all of them at 0) and those of them over
    within the next 60 minutes."""
    running = minutes >= 0 if elapsed == 0 else minutes > elapsed
    ended = running & (minutes <= elapsed + protocol.DURATION_WITHIN)
    return int(running.sum()), int(ended.sum())


def curve(minutes: np.ndarray) -> dict:
    """The served description of a class's completed runs: how many, the quantiles of their
    length and the share longer than each grid minute. A run counts only once it had three
    trains, so none of this is a chance for a fault that has just begun."""
    ordered = np.sort(minutes)
    count = int(ordered.size)
    return {
        "episodes": count,
        "quantiles": {
            f"p{round(100 * share)}": int(np.quantile(ordered, share, method="lower"))
            for share in protocol.DURATION_QUANTILES
        },
        "survival": [
            {"minutes": minute, "share": stats.rounded(float((ordered > minute).mean()), 4)}
            for minute in SURVIVAL_GRID
        ],
    }


def in_window(episodes: pl.DataFrame, window: tuple[date, date]) -> pl.DataFrame:
    return episodes.filter(pl.col("day").is_between(*window))


def judge(fit: np.ndarray, test: pl.DataFrame) -> dict:
    """Gates 1 and 2 of a class: resolved test episodes, and the within-60 chance of the fit
    curve against the test episodes at each judged elapsed time."""
    days = test["day"].n_unique()
    enough = test.height >= protocol.DURATION_MIN_EPISODES and days >= protocol.DURATION_MIN_DAYS
    readings, results = [], []
    for elapsed in protocol.DURATION_JUDGED_ELAPSED:
        running_fit, ended_fit = within(fit, elapsed)
        running = test.filter(
            pl.col("minutes") >= 0 if elapsed == 0 else pl.col("minutes") > elapsed
        )
        entry: dict = {
            "elapsed": elapsed,
            "test_episodes": running.height,
            "fit_episodes": running_fit,
        }
        if (
            running.height < protocol.DURATION_MIN_EPISODES
            or running_fit < protocol.DURATION_MIN_EPISODES
        ):
            entry["result"] = None
            readings.append(entry)
            continue
        chance = ended_fit / running_fit
        ended = (pl.col("minutes") <= elapsed + protocol.DURATION_WITHIN).cast(pl.Float64)
        daily = (
            running.group_by("day").agg(ended.sum().alias("ended"), pl.len().alias("n")).sort("day")
        )
        counts = daily["n"].to_numpy().astype(np.float64)
        gap = stats.ratio_interval(daily["ended"].to_numpy() - chance * counts, counts)
        bound = protocol.DURATION_GAP_INTERVAL
        if abs(gap["value"]) > protocol.DURATION_MAX_GAP:
            result = stats.FAILED
        elif gap["low"] is not None and gap["low"] >= -bound and gap["high"] <= bound:
            result = stats.PASSED
        else:
            result = stats.NOT_ENOUGH
        entry.update(
            {"chance": chance, "observed": chance + gap["value"], "gap": gap, "result": result}
        )
        results.append(result)
        readings.append(entry)
    resolved = stats.PASSED if enough else stats.NOT_ENOUGH
    calibrated = stats.worst(results) if results else stats.NOT_ENOUGH
    return {
        "test_episodes": test.height,
        "test_days": days,
        "readings": readings,
        "gates": {"resolved_states": resolved, "stable_between_years": calibrated},
    }


def pooled_passes(
    pooled: np.ndarray,
    windows: tuple[pl.DataFrame, ...],
    names: list[str],
    elapsed: tuple[int, ...],
) -> int:
    """How many of the classes would pass the stability check on every window with one pooled
    share in place of their own, judging the readings at ``elapsed`` minutes."""
    passed = 0
    for name in names:
        results = [
            reading["result"]
            for window in windows
            for reading in judge(pooled, window.filter(pl.col("class") == name))["readings"]
            if reading["elapsed"] in elapsed and reading.get("result") is not None
        ]
        passed += all(result == stats.PASSED for result in results)
    return passed


def beats_pooled(fit: pl.DataFrame, test: pl.DataFrame) -> dict:
    """Gate 3: the class curves against the pooled curve on the within-60 chance at elapsed 0,
    over the cause classes (families left out, so no episode counts twice)."""
    causes = fit.filter(~pl.col("class").is_in(FAMILIES))
    ended = (pl.col("minutes") <= protocol.DURATION_WITHIN).cast(pl.Float64)
    pooled = float(causes.select(ended.mean()).item())
    by_class = causes.group_by("class").agg(ended.mean().alias("chance"), pl.len().alias("fit_n"))
    scored = (
        test.filter(~pl.col("class").is_in(FAMILIES))
        .join(by_class.filter(pl.col("fit_n") >= protocol.DURATION_MIN_EPISODES), on="class")
        .with_columns(ended.alias("ended"))
        .with_columns(
            ((pl.col("chance") - pl.col("ended")) ** 2 - (pooled - pl.col("ended")) ** 2).alias(
                "d"
            ),
            ((pl.col("chance") - pl.col("ended")) ** 2).alias("brier"),
            ((pooled - pl.col("ended")) ** 2).alias("brier_pooled"),
        )
    )
    daily = scored.group_by("day").agg(pl.col("d").sum(), pl.len().alias("n")).sort("day")
    difference = stats.ratio_interval(
        daily["d"].to_numpy(), daily["n"].to_numpy().astype(np.float64)
    )
    return {
        "pooled_chance": pooled,
        "episodes": scored.height,
        "brier": float(scored["brier"].mean()),
        "brier_pooled": float(scored["brier_pooled"].mean()),
        "difference": difference,
        "result": stats.below_zero(difference),
    }


def notice_check(notices: Path, plan: list[int], curves: dict[str, np.ndarray]) -> list[dict]:
    """Reported only: the same episodes from recorded notices (``station_eva``, ``trip``,
    ``cause_code``, ``scheduled_at`` as CSV, the neutral class already left out by the query),
    against the archive's within-60 chance."""
    rows = pl.read_csv(notices, try_parse_dates=True).filter(pl.col("station_eva").is_in(plan))
    rows = rows.select(
        pl.col("station_eva").cast(pl.Int32).alias("eva"),
        pl.col("trip").hash().alias("trip"),
        pl.col("cause_code").alias("cause"),
        pl.col("scheduled_at").dt.replace_time_zone("UTC").dt.cast_time_unit("us").alias("at"),
    ).filter(pl.col("at").is_not_null())
    checks = []
    for name, fit in sorted(curves.items()):
        own = rows.filter(class_filter(name)).select("eva", "trip", "at")
        found = episodes_of(own, name)
        if found.is_empty():
            continue
        running_fit, ended_fit = within(fit, 0)
        checks.append(
            {
                "class": name,
                "recorded_episodes": found.height,
                "recorded_within_60": stats.rounded(float((found["minutes"] <= 60).mean()), 3),
                "archive_chance": stats.rounded(ended_fit / running_fit, 3),
                "recorded_median_minutes": int(found["minutes"].median()),
                "archive_median_minutes": int(np.quantile(fit, 0.5, method="lower")),
            }
        )
    return checks


def baseline(arrivals: Path, evas: list[int]) -> pl.DataFrame:
    """The late share per plan station, weekday type and hour over the fit window."""
    first, last = protocol.DURATION_FIT
    frames = []
    for month in sorted(path for path in arrivals.iterdir() if path.is_dir()):
        if not first.strftime("%Y-%m") <= month.name <= last.strftime("%Y-%m"):
            continue
        frames.append(
            month_arrivals(month, evas)
            .group_by("eva", "day_type", "hour")
            .agg(pl.col("late").sum(), pl.len().alias("n"))
        )
    total = (
        pl.concat(pl.collect_all(frames)).group_by("eva", "day_type", "hour").agg(pl.all().sum())
    )
    return total.with_columns((pl.col("late") / pl.col("n")).alias("usual")).select(
        "eva", "day_type", "hour", "usual"
    )


def month_arrivals(month: Path, evas: list[int]) -> pl.LazyFrame:
    holidays = [day for year in (2024, 2025) for day in protocol.calendar.holidays(year)]
    local = pl.col("scheduled_arrival").dt.convert_time_zone(protocol.BERLIN)
    weekday = local.dt.weekday()
    day_type = (
        pl.when(local.dt.date().is_in(holidays) | (weekday == 7))
        .then(pl.lit("sunday"))
        .when(weekday == 6)
        .then(pl.lit("saturday"))
        .otherwise(pl.lit("workday"))
    )
    return (
        pl.scan_parquet(month / "stops" / "*.parquet")
        .filter(
            pl.col("arrival_delay_s").is_not_null()
            & ~pl.col("cancelled")
            & pl.col("eva").is_in(evas)
        )
        .select(
            "eva",
            (pl.col("scheduled_arrival") + pl.duration(seconds=pl.col("arrival_delay_s"))).alias(
                "at"
            ),
            (pl.col("arrival_delay_s") >= protocol.ON_TIME_S).cast(pl.Float64).alias("late"),
            day_type.alias("day_type"),
            local.dt.hour().cast(pl.Int8).alias("hour"),
        )
    )


def decay(
    arrivals: Path, episodes: pl.DataFrame, names: list[str], evas: list[int]
) -> dict[str, list[dict]]:
    """Per class: the late share of all arrivals at the episode's station per 15 minute bin
    since its start, minus the station's usual share at that weekday type and hour, with the
    interval across days. At most ``DECAY_CLASSES_PER_MONTH`` episodes per class and month, the
    first by station and start."""
    usual = baseline(arrivals, evas)
    low, high = protocol.DECAY_WINDOW_MIN
    width = protocol.DECAY_BIN_MIN
    chosen = (
        episodes.filter(pl.col("class").is_in(names))
        .with_columns(pl.col("day").dt.strftime("%Y-%m").alias("month"))
        .sort("class", "month", "eva", "start")
        .group_by("class", "month", maintain_order=True)
        .head(DECAY_CLASSES_PER_MONTH)
    )
    sums = []
    for month in sorted(path for path in arrivals.iterdir() if path.is_dir()):
        own = chosen.filter(pl.col("month") == month.name).select("class", "eva", "start", "day")
        if own.is_empty():
            continue
        joined = (
            month_arrivals(month, evas)
            .join(usual.lazy(), on=["eva", "day_type", "hour"])
            .join(own.lazy(), on="eva")
            .with_columns(((pl.col("at") - pl.col("start")).dt.total_minutes()).alias("since"))
            .filter((pl.col("since") >= low) & (pl.col("since") < high))
            .with_columns((pl.col("since") // width * width).cast(pl.Int32).alias("bin"))
            .group_by("class", "bin", "day")
            .agg((pl.col("late") - pl.col("usual")).sum().alias("excess"), pl.len().alias("n"))
        )
        sums.append(joined)
    total = pl.concat(pl.collect_all(sums)).group_by("class", "bin", "day").agg(pl.all().sum())
    curves: dict[str, list[dict]] = {}
    for name in names:
        points = []
        for start in range(low, high, width):
            cell = total.filter((pl.col("class") == name) & (pl.col("bin") == start)).sort("day")
            if cell.is_empty():
                continue
            value = stats.ratio_interval(
                cell["excess"].to_numpy(), cell["n"].to_numpy().astype(np.float64)
            )
            points.append(
                {
                    "fromMinute": start,
                    "lateExcess": stats.rounded(value["value"]),
                    "low": stats.rounded(value["low"]),
                    "high": stats.rounded(value["high"]),
                    "arrivals": int(cell["n"].sum()),
                    "days": cell.height,
                }
            )
        curves[name] = points
    return curves


def served_class(name: str, report: dict, every: pl.DataFrame, third: dict | None) -> dict:
    """One class of the served file: its gates, and when it may be shown the description of its
    completed runs. ``afterThirdTrain`` and ``decay`` are null until each has passed a gate of
    its own (docs/forecasting.md, section 15.2)."""
    visible = name in report["shown"]
    entry = {
        "id": name,
        "level": "family" if name in FAMILIES else "cause",
        "shown": visible,
        "gates": report["classes"][name]["gates"],
    }
    if visible:
        entry.update(curve(every.filter(pl.col("class") == name)["minutes"].to_numpy()))
        read = third is not None and name in third["shown"]
        entry["afterThirdTrain"] = third["classes"][name]["reading"] if read else None
        entry["decay"] = None
    return entry


def served_document(
    out: Path,
    episodes: pl.DataFrame,
    report: dict,
    report_path: Path,
    plan: list[int],
) -> dict:
    """The served file: per class the description of its completed runs over all three windows,
    and the reading at the third train for the classes the second protocol passed."""
    windows = (protocol.DURATION_FIT, protocol.DURATION_TEST, protocol.DURATION_UNTOUCHED)
    every = pl.concat([in_window(episodes, window) for window in windows])
    cause_level = every.filter(~pl.col("class").is_in(FAMILIES))
    second_path = out / "second" / "report.json"
    third = json.loads(second_path.read_text())["third_train"] if second_path.exists() else None
    classes = [served_class(name, report, every, third) for name in class_names(out)]
    inputs = [artefact.file_entry(report_path, "duration/" + report_path.name)]
    third_train = None
    if any(entry.get("afterThirdTrain") for entry in classes):
        inputs.append(artefact.file_entry(second_path, "second/report.json"))
        from gerlines_predict.outlook import second  # noqa: PLC0415

        third_stations = second.eligible_stations(out, plan)
        if len(third_stations) != third["stations"]:
            message = "the stations of the third train reading differ from its report"
            raise ValueError(message)
        third_train = {
            "evas": third["stations"],
            "minArrivalsPerDay": protocol.THIRD_MIN_ARRIVALS_PER_DAY,
            "stations": third_stations,
        }
    family_passed = report["beats_pooled_curve"]["result"] == stats.PASSED
    return {
        "format": FORMAT,
        "formatVersion": 1,
        "model": {"id": "disruption-duration", "version": 1},
        "episode": {
            "gapMinutes": protocol.EPISODE_GAP_MIN,
            "minTrains": protocol.EPISODE_MIN_TRAINS,
            "evas": episodes["eva"].n_unique(),
        },
        "window": {
            "firstDay": protocol.DURATION_FIT[0].isoformat(),
            "lastDay": protocol.DURATION_UNTOUCHED[1].isoformat(),
        },
        "pooled": curve(cause_level["minutes"].to_numpy()) if family_passed else None,
        "classes": classes,
        "notShownByRule": [{"id": "external.emergency", "reason": "persons_rule"}],
        "gates": {"beats_pooled_curve": report["beats_pooled_curve"]["result"]},
        "thirdTrain": third_train,
        "inputs": inputs,
    }


def run(args) -> dict:
    out: Path = args.out
    folder = out / "duration"
    path = folder / "episodes.parquet"
    episodes = pl.read_parquet(path) if path.exists() else build_episodes(out)
    fit = in_window(episodes, protocol.DURATION_FIT)
    test = in_window(episodes, protocol.DURATION_TEST)
    untouched = in_window(episodes, protocol.DURATION_UNTOUCHED)
    names = class_names(out)
    report: dict = {"protocol": "docs/forecasting.md section 15", "classes": {}}
    fits: dict[str, np.ndarray] = {}
    shown: list[str] = []
    pooled_fit = fit.filter(~pl.col("class").is_in(FAMILIES))["minutes"].to_numpy()
    for name in names:
        own_fit = fit.filter(pl.col("class") == name)["minutes"].to_numpy()
        block: dict = {"fit_episodes": int(own_fit.size)}
        if own_fit.size >= protocol.DURATION_MIN_EPISODES:
            fits[name] = own_fit
            block["test"] = judge(own_fit, test.filter(pl.col("class") == name))
            gates = dict(block["test"]["gates"])
            if args.untouched:
                block["untouched"] = judge(own_fit, untouched.filter(pl.col("class") == name))
                gates["untouched"] = stats.worst(list(block["untouched"]["gates"].values()))
            block["gates"] = gates
            if all(value == stats.PASSED for value in gates.values()):
                shown.append(name)
        else:
            block["gates"] = {"resolved_states": stats.NOT_ENOUGH}
        report["classes"][name] = block
    report["beats_pooled_curve"] = beats_pooled(fit, test)
    family_passed = report["beats_pooled_curve"]["result"] == stats.PASSED
    report["shown"] = shown if family_passed else []
    later = (test, untouched) if args.untouched else (test,)
    report["shown_that_pass_with_one_pooled_share"] = {
        "pooled": "the 2024 completed runs of every cause class, families left out",
        "at_the_start_only": pooled_passes(pooled_fit, later, report["shown"], (0,)),
        "at_0_30_and_60_minutes": pooled_passes(
            pooled_fit, later, report["shown"], protocol.DURATION_JUDGED_ELAPSED
        ),
        "windows": len(later),
    }
    evas = sorted(episodes["eva"].unique().to_list())
    if args.notices is not None:
        report["recorded_notices_check"] = notice_check(args.notices, evas, fits)
    name = "report.json" if args.untouched else "report-test.json"
    artefact.write_json(folder / name, report)
    result = {
        "report": str(folder / name),
        "shown": report["shown"],
        "beats_pooled": report["beats_pooled_curve"]["result"],
    }
    if args.untouched and args.target is not None:
        plan = pl.read_csv(args.plan_stations, columns=["eva"])["eva"].unique().sort().to_list()
        document = served_document(out, episodes, report, folder / name, plan)
        result["artefact"] = artefact.write_served(
            args.target, "disruption-duration/v1/disruption-duration.json", document
        )
    return result

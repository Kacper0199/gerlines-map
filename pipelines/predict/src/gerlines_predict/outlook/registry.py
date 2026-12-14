"""The model registry entries of the outlook producers, written from their final reports and
served files: gates as the reports printed them, the state they allow, the display cells shown and
one sentence per producer whose figures are read from the report, never typed.
"""

import json
from pathlib import Path

from gerlines_predict.outlook import protocol, stats
from gerlines_predict.scorer import manifest

METHOD = {"document": "docs/forecasting.md", "section": "15. Outlooks from history"}
INPUT_IDS = {
    "network-outlook": ("piebro-deutsche-bahn-data", "bahn-vorhersage"),
    "line-outlook": ("piebro-deutsche-bahn-data",),
    "punctuality-outlook": ("piebro-deutsche-bahn-data",),
    "transfer-success": ("piebro-deutsche-bahn-data",),
    "disruption-duration": ("bahn-vorhersage",),
}
RULES = {
    "beats_seasonal_naive": "the mean absolute error of the median against the seasonal naive forecast (the same weekday one or two weeks earlier), paired by day on at least 30 days: the whole 95 % Newey-West interval of the difference below zero",
    "fan_beats_naive_fan": "the weighted interval score of the fan (central 50, 80 and 90 % intervals) against the seasonal naive fan, paired by day: the whole 95 % interval of the difference below zero",
    "fan_coverage": "on at least 100 scored days the 80 % interval holds between 75 and 85 % of the outcomes with its interval across days inside 70 to 90 %, and the 50 % interval holds between 42 and 58 %",
    "same_sign_archive_2025": "the same recipe on the Bahn-Vorhersage arrivals of 2025 at the 616 plan stations also has a lower mean absolute error than the seasonal naive forecast",
    "untouched": "the weeks 2026-09-28 to 2026-10-25, read once after every choice: the differences to the reference keep their sign",
    "untouched_months": "October to December 2025, read once after every choice: 200 runs on 30 days and the same check",
    "reliability_by_slack_band": "in every band of planned minutes with 400 test pairs on 20 days the observed share lies within 5 points of the mean chance, its 95 % interval across days inside plus or minus 7.5 points",
    "beats_slack_band_rate": "the Brier score is under that of one rate per band of planned minutes, paired by day: the whole 95 % interval of the difference below zero",
    "calibration": "the calibration gate of section 10 on ten bins of the chance: bins with 1,000 pairs over 20 days hold 90 % of the pairs, each with a gap of at most 3 points and its 95 % interval inside plus or minus 5",
    "beats_usual_rate": "the Brier score against the usual rate of the category group, weekday type and hour, paired by day: the whole 95 % interval below zero and a score at least 2 % better",
    "beats_flat_rate": "the Brier score against one rate per station or line and category group, paired by day: the whole 95 % interval below zero",
    "day_range_coverage": "the 8 in 10 range of the day's share holds between 75 and 90 % of the cell-days, its interval across days inside 70 to 95 %",
    "resolved_states": "at least 200 test episodes on at least 30 days in the class",
    "stable_between_years": "a check of the description, not of a forecast: among completed runs of the class, the share of at most 60 minutes, and of those longer than 30 and than 60 minutes the share over within 60 more, in 2024 lies within 10 points of the later window's, its 95 % interval across days inside plus or minus 15 points",
    "beats_pooled_curve": "the classes differ: over all causes the share of completed runs of at most 60 minutes per class describes later runs better than one share for every cause (Brier score, paired by day, the whole 95 % interval below zero)",
}
RESULT = {
    stats.PASSED: "passed",
    stats.FAILED: "failed",
    stats.NOT_ENOUGH: "not_enough_data",
    "not_run": "not_run",
}
SECOND_RULES = {
    "archive_reliability_by_slack_band": "the second protocol: the same recipe fitted on Bahn-Vorhersage's 2024 and judged on its 2025 at the stations with a size class, in every band of planned minutes the observed share within 5 points of the mean chance, its 95 % interval across days inside plus or minus 7.5 points",
    "archive_beats_slack_band_rate": "the second protocol, archive 2025: the Brier score under that of one rate per band of planned minutes, paired by day, the whole 95 % interval below zero",
    "archive_calibration": "the second protocol, archive 2025: every judged bin of the ten-bin calibration gate passes (bins with 1,000 pairs over 20 days hold 90 % of the pairs, each with a gap of at most 3 points and its 95 % interval inside plus or minus 5); an undecided bin is not a pass. This gate decides in place of the same gate on the piebro window, where one bin was undecided",
    "third_train_within_5_points": "the reading at the third train of a run, at stations the first protocol never read: 200 runs of 2025 on 30 days, and the 2024 chance of ending within 60 more minutes within 5 points of the 2025 share, its 95 % interval across days inside plus or minus 10 points, for every class that carries the reading",
    "third_train_beats_pooled_chance": "over the cause classes the Brier score of the chances per class at the third train is under that of one pooled chance, paired by day, the whole 95 % interval below zero",
    "archive_beats_seasonal_naive": "on Bahn-Vorhersage's 2025, lines of the archive: the mean absolute error of the median under the seasonal naive forecast's, paired by day, the whole 95 % interval below zero",
    "archive_fan_beats_naive_fan": "on Bahn-Vorhersage's 2025: the weighted interval score of the pooled fan under the naive fan's, paired by day, the whole 95 % interval below zero",
    "archive_fan_coverage": "on Bahn-Vorhersage's 2025: the 80 % interval holds between 75 and 85 % of the outcomes with its interval across days inside 70 to 90 %, and the 50 % interval between 42 and 58 %",
    "piebro_untouched_weeks_keep_the_sign": "the same recipe on the piebro series, weeks 2026-09-28 to 2026-10-25, not scored by this producer before: both differences to the seasonal naive forecast below zero",
    "served_file_and_route": "a served file and a route that answers from the last day complete before the instant shown",
}
RULES.update(SECOND_RULES)


def second_report(out: Path) -> dict | None:
    path = out / "second" / "report.json"
    return json.loads(path.read_text()) if path.exists() else None


def points(value: float) -> str:
    return f"{100 * value:.1f}"


def gate_list(results: dict[str, str]) -> list[dict]:
    return [
        {"id": name, "result": RESULT[result], "rule": RULES[name]}
        for name, result in results.items()
    ]


def state_of(results: dict[str, str]) -> str:
    values = set(results.values())
    if values == {stats.PASSED}:
        return "may_be_shown"
    return "not_shown" if stats.FAILED in values else "collecting"


def artefact_of(target: Path, relative: str, fmt: str, report: Path, name: str) -> dict:
    """The registry's pin of a served file; its evidence is every input the file itself names."""
    named = json.loads((target / relative).read_text())["inputs"]
    own = {"file": name, "sha256": manifest.sha256(report)}
    return {
        "path": relative,
        "format": fmt,
        "formatVersion": 1,
        "sha256": manifest.sha256(target / relative),
        "evidence": [own, *(entry for entry in named if entry["file"] != name)],
    }


def network_entry(out: Path, target: Path) -> dict:
    report = json.loads((out / "network" / "report.json").read_text())
    served = json.loads((target / "network-outlook/v1/network-outlook.json").read_text())
    shows = [
        f"DE.outlook.{entity['id']}.{cell['horizon']}"
        for entity in served["entities"]
        for cell in entity["cells"]
        if cell["shown"]
    ]
    names = (
        "beats_seasonal_naive",
        "fan_beats_naive_fan",
        "fan_coverage",
        "same_sign_archive_2025",
        "untouched",
    )
    worst = {
        name: stats.worst(
            [
                report["entities"][entity]["cells"][horizon]["gates"][name]
                for entity, horizon in (statement.split(".")[2:4] for statement in shows)
            ]
        )
        for name in names
    }
    germany = report["entities"]["germany"]["test_piebro"][0]
    archive = report["entities"]["germany"]["test_archive_2025"][0]
    late = report["entities"]["germany"]["untouched"][0]
    words = {"germany": "Germany as a whole", "long_distance": "long-distance trains"}
    words.update({"regional": "regional trains", "sbahn": "S-Bahn trains"})
    two_days = sorted(words[s.split(".")[2]] for s in shows if s.endswith(".2"))
    sentence = (
        f"On {germany['days']} days from {germany['first']} to {germany['last']}, each forecast made from the days "
        "before it in piebro's collection of DB's final delays, the day-ahead forecast of the share of Germany's "
        f"observed rail arrivals under 6 minutes late was off by {points(germany['mae_model'])} points on average, "
        f"against {points(germany['mae_naive'])} for the same weekday a week earlier (difference "
        f"{points(germany['mae_difference']['value'])}, 95 % interval {points(germany['mae_difference']['low'])} to "
        f"{points(germany['mae_difference']['high'])}), and its 8 in 10 range held the outcome on "
        f"{points(germany['coverage_80']['value'])} % of the days; on the four weeks after, kept out of every "
        f"choice, it held {points(late['coverage_80']['value'])} % ({late['days']} days), under the 80 % it "
        "names. The same recipe on Bahn-Vorhersage's arrivals of "
        f"2025 was off by {points(archive['mae_model'])} against {points(archive['mae_naive'])} points on "
        f"{archive['days']} days. Two days ahead only {', '.join(two_days) or 'nothing'} passed every check; "
        "further ahead nothing passed and nothing is shown. The share is of arrivals as DB's own system last "
        "reported them, at DB stations, not of independently measured arrivals. The newest forecast starts from "
        f"{protocol.PIEBRO_LAST.isoformat()}, the last day of the collection we hold."
    )
    return {
        "id": "network-outlook",
        "version": 1,
        "kind": "outlook",
        "title": "The network's day ahead: the share of rail arrivals under 6 minutes late",
        "state": state_of(worst) if shows else "not_shown",
        "sentence": sentence,
        "labels": None,
        "method": METHOD,
        "window": {
            "firstDay": protocol.NETWORK_DESIGN[0].isoformat(),
            "lastDay": protocol.PIEBRO_LAST.isoformat(),
        },
        "gates": gate_list(worst),
        "shows": shows,
        "artefact": artefact_of(
            target,
            "network-outlook/v1/network-outlook.json",
            "gerlines-network-outlook",
            out / "network" / "report.json",
            "network/report.json",
        ),
    }


def duration_entry(out: Path, target: Path) -> dict:
    report = json.loads((out / "duration" / "report.json").read_text())
    served = json.loads((target / "disruption-duration/v1/disruption-duration.json").read_text())
    shown = [entry for entry in served["classes"] if entry["shown"]]
    shows = [f"DE.duration.{entry['id'].replace('.', '_')}.1" for entry in shown]
    results = {
        "resolved_states": stats.worst([entry["gates"]["resolved_states"] for entry in shown]),
        "stable_between_years": stats.worst(
            [entry["gates"]["stable_between_years"] for entry in shown]
        ),
        "untouched_months": stats.worst([entry["gates"]["untouched"] for entry in shown]),
        "beats_pooled_curve": report["beats_pooled_curve"]["result"],
    }
    by_id = {entry["id"]: entry for entry in shown}
    signal, track = by_id.get("infrastructure.signal"), by_id.get("construction")
    pooled = report["beats_pooled_curve"]
    example = ""
    if signal and track:
        example = (
            f" Among the completed runs of a signal failure the median was {signal['quantiles']['p50']} minutes and "
            f"one in ten ran over {signal['quantiles']['p90']} minutes ({signal['episodes']:,} runs); for building "
            f"works {track['quantiles']['p50']} and {track['quantiles']['p90']} minutes."
        )
    gain = 1 - pooled["brier"] / pooled["brier_pooled"]
    third = (second_report(out) or {}).get("third_train")
    carry = [entry for entry in shown if entry.get("afterThirdTrain")]
    third_text = " No chance for a run in progress is served."
    if third and carry:
        results["third_train_within_5_points"] = stats.PASSED
        results["third_train_beats_pooled_chance"] = third["beats_pooled_chance"]["result"]
        example_third = by_id.get("infrastructure.signal", carry[0])
        reading = example_third.get("afterThirdTrain") or carry[0]["afterThirdTrain"]
        named = "a signal failure" if example_third.get("afterThirdTrain") else carry[0]["id"]
        third_text = (
            f" One reading is a chance: taken at the moment the third train of a run has passed, at "
            f"{third['stations']} stations outside the 40 busiest of each Land with 100 or more arrivals a day that "
            "no earlier check had read, and only there, "
            f"the run was over within 60 more minutes in {points(reading['within60'])} % of {reading['runs']:,} "
            f"cases for {named} (half were over within {reading['remaining']['p50']} minutes); for each of the "
            f"{len(carry)} classes that carry it the 2024 chance lay within 5 points of the 2025 share."
        )
    elif third:
        third_text = (
            " A chance read at the third train of a run was judged at "
            f"{third['stations']} stations that no earlier check had read and did not pass, so none is served."
        )
    weak = report["shown_that_pass_with_one_pooled_share"]
    sentence = (
        f"At {served['episode']['evas']} EVA numbers of DB stations, the 40 busiest stations of each Land, in 2024 and "
        "2025, a run is three or more trains that carried one delay cause in DB's messages, never more than 60 "
        f"minutes apart, counted from its first to its last train.{example} These figures describe runs after they "
        "ended. A run counts only once it had three trains, so faults that touched one or two trains are missing, "
        f"and nothing in them is a chance for a fault that has just begun.{third_text} For each of the "
        f"{len(shown)} classes shown the lengths of 2024 resembled those of January to August 2025 and of October to "
        "December 2025 within 10 points on the share of at most 60 minutes, a loose check: "
        f"with one share for every cause in place of a class's own, {weak['at_the_start_only']} of them would pass "
        f"it when only the share of at most 60 minutes is judged, and {weak['at_0_30_and_60_minutes']} when the "
        "runs longer than 30 and than 60 minutes are judged too, and the shares per class describe later runs only "
        f"{100 * gain:.1f} % better than that one "
        f"share (Brier {pooled['brier']:.4f} against {pooled['brier_pooled']:.4f} on {pooled['episodes']:,} runs). "
        "This is how long trains at one station kept reporting a cause, not how long the fault lasted, and a cause "
        "is what DB's message named. Causes that involve persons are left out by rule."
    )
    return {
        "id": "disruption-duration",
        "version": 1,
        "kind": "duration",
        "title": "How long completed runs of trains reporting one delay cause lasted at a station",
        "state": state_of(results) if shows else "not_shown",
        "sentence": sentence,
        "labels": None,
        "method": METHOD,
        "window": {
            "firstDay": protocol.DURATION_FIT[0].isoformat(),
            "lastDay": protocol.DURATION_UNTOUCHED[1].isoformat(),
        },
        "gates": gate_list(results),
        "shows": shows,
        "artefact": artefact_of(
            target,
            "disruption-duration/v1/disruption-duration.json",
            "gerlines-disruption-duration",
            out / "duration" / "report.json",
            "duration/report.json",
        ),
    }


def transfer_entry(out: Path, target: Path) -> dict:
    report = json.loads((out / "transfer" / "report.json").read_text())
    served = json.loads((target / "transfer-success/v1/transfer-success.json").read_text())
    shows = [
        f"DE.transfer.{cell['from']}_to_{cell['to']}_at_{cell['size']}.{index + 1}"
        for cell in served["cells"]
        for index, band in enumerate(cell["bands"])
        if band["shown"]
    ]
    waived = set(report.get("waived", []))
    archive = (
        (second_report(out) or {}).get("transfer")
        if "archive_calibration" in report["gates"]
        else None
    )
    aside = waived | ({"calibration"} if archive else set())
    results = {name: value for name, value in report["gates"].items() if name not in aside}
    test, late = report["test"], report["untouched"]
    widest = max(abs(band["gap"]["value"]) for band in test["bands"])
    undecided = [
        entry for entry in test["calibration"]["bins"] if entry["result"] == stats.NOT_ENOUGH
    ]
    undecided_text = (
        f"{len(undecided)} of the ten calibration bins could not be judged (its gap was "
        f"{points(undecided[0]['gap']['value'])} points, its interval reached past 5)"
        if undecided
        else ""
    )
    if state_of(results) != "may_be_shown":
        verdict = (
            f"{undecided_text}, so the table is not shown yet."
            if undecided
            else "A check did not pass, so the table is not shown."
        )
    elif waived and undecided:
        verdict = f"{undecided_text}; that check was set aside by a recorded decision."
    else:
        verdict = "Every check passed."
    tests = served["tests"]
    if archive and tests:
        again = archive["test"]
        widest_again = max(abs(band["gap"]["value"]) for band in again["bands"])
        judged = [entry for entry in again["calibration"]["bins"] if entry["result"] is not None]
        good = sum(entry["result"] == stats.PASSED for entry in judged)
        outcome = (
            f"so {len(shows)} of 252 cells are shown, those within 5 points on both tests"
            if state_of(results) == "may_be_shown"
            else "so the table is not shown"
        )
        verdict = (
            f"On that window {undecided_text or 'every calibration bin passed'}, so the calibration check was "
            "decided on other data: the same recipe fitted on Bahn-Vorhersage's 2024 and judged on "
            f"{again['pairs'] / 1e6:.0f} million pairs of its 2025, at the stations with a size class "
            f"({points(tests['archiveWithoutSize'])} % of the archive's pairs lay at others and were left out), "
            "kept its mean chance within "
            f"{points(widest_again)} points per band (Brier {again['brier']:.4f} against "
            f"{again['brier_reference']:.4f}), and {good} of its {len(judged)} judged calibration bins passed, "
            f"{outcome}. The archive tested the recipe, the table served is fitted on the piebro months. Over the "
            f"cells shown the mean distance between chance and outcome was {100 * tests['archiveMeanGap']:.2f} "
            f"points on the archive's 2025 and {100 * tests['laterMeanGap']:.2f} points in the summer of 2026, and "
            f"{tests['failedLater']} of the {tests['passedOnArchive']} cells that passed on the archive failed that "
            "summer."
        )
    sentence = (
        f"On {test['pairs'] / 1e6:.0f} million pairs of an arriving and a departing train of different lines at one "
        f"DB station from {protocol.TRANSFER_TEST[0].isoformat()} to {protocol.TRANSFER_TEST[1].isoformat()}, a "
        "table fitted on the months before gave the chance that the departure left at least 3 minutes after the "
        "arrival came, by planned minutes between them, the kinds of the two trains and the size of the station: "
        f"in every band of planned minutes its mean chance lay within {points(widest)} points of the observed "
        f"share, and its Brier score was {test['brier']:.4f} against {test['brier_reference']:.4f} for one rate per "
        f"band; on the four weeks from {protocol.UNTOUCHED[0].isoformat()}, kept out of every choice, "
        f"{late['brier']:.4f} against {late['brier_reference']:.4f}. {verdict} A pair with a cancelled train counts "
        "as failed. Times are DB's own last reported ones in whole minutes; nothing is known about platforms, "
        "walking or whether a train waited for people."
    )
    return {
        "id": "transfer-success",
        "version": 1,
        "kind": "transfer",
        "title": "Transfer success by planned minutes, train kinds and station size",
        "input_ids": ("piebro-deutsche-bahn-data", "bahn-vorhersage") if archive else None,
        "state": state_of(results) if shows or state_of(results) != "may_be_shown" else "not_shown",
        "sentence": sentence,
        "labels": None,
        "method": METHOD,
        "window": {
            "firstDay": protocol.PIEBRO_FIRST.isoformat(),
            "lastDay": protocol.PIEBRO_LAST.isoformat(),
        },
        "gates": gate_list(results),
        "shows": shows,
        "artefact": artefact_of(
            target,
            "transfer-success/v1/transfer-success.json",
            "gerlines-transfer-success",
            out / "transfer" / "report.json",
            "transfer/report.json",
        ),
    }


def punctuality_entry(out: Path) -> dict:
    report = json.loads((out / "punctuality" / "report-test.json").read_text())
    station = report["kinds"]["station"]["test"]
    line = report["kinds"]["line"]["test"]["all"]
    everything = station["all"]
    results = {
        name: stats.worst([everything["gates"][name], line["gates"][name]])
        for name in ("beats_usual_rate", "beats_flat_rate", "calibration", "day_range_coverage")
    }
    first, last = protocol.PUNCTUALITY_TEST
    sentence = (
        f"On {everything['arrivals'] / 1e6:.1f} million observed arrivals from {first.isoformat()} to "
        f"{last.isoformat()}, the chance of an arrival under 6 minutes late per station, weekday, hour and kind of "
        "train, counted over the 26 weeks before each week, had a Brier score of "
        f"{everything['brier']:.4f} against {everything['brier_usual']:.4f} for the usual rate of the hour and "
        f"{everything['brier_flat']:.4f} for one rate per station, and was calibrated over all trains. It is not "
        f"shown: its 8 in 10 range for the day's share held {points(everything['range_coverage']['value'])} % of "
        "the days, the chances for long-distance trains were 5 to 7 points too high in that summer, low chances "
        "for S-Bahn trains were 7 to 25 points too low, and the grid per line failed its calibration check too. "
        "The untouched weeks were not read, so a second version can still be judged on them."
    )
    return {
        "id": "punctuality-outlook",
        "version": 1,
        "kind": "base_rate",
        "title": "Punctuality of a station or a line by weekday, hour and kind of train",
        "state": "not_shown",
        "sentence": sentence,
        "labels": None,
        "method": METHOD,
        "window": {"firstDay": protocol.PIEBRO_FIRST.isoformat(), "lastDay": last.isoformat()},
        "gates": gate_list(results),
        "shows": [],
        "artefact": None,
    }


def line_entry(out: Path) -> dict:
    report = json.loads((out / "line-outlook" / "report-test.json").read_text())
    judged = {key: block["test"] for key, block in report["cells"].items() if block["test"]["days"]}
    results = {
        name: stats.worst([block["gates"][name] for block in judged.values()])
        for name in ("beats_seasonal_naive", "fan_beats_naive_fan", "fan_coverage")
    }
    regional = judged["regional:1-1"]
    sentence = (
        f"For {report['lines']} lines on their days with 30 or more observed arrivals, the day-ahead forecast of a "
        f"regional line's share under 6 minutes late was off by {points(regional['mae_model'])} points on average "
        f"against {points(regional['mae_naive'])} for the same weekday a week earlier, on {regional['days']} days "
        f"to {protocol.NETWORK_TEST_PIEBRO[1].isoformat()}. It is not shown: its 8 in 10 range held only "
        f"{points(regional['coverage_80']['value'])} % of the outcomes, under the 75 % its check asks for. The "
        "untouched weeks were not read, so a second version can still be judged on them."
    )
    return {
        "id": "line-outlook",
        "version": 1,
        "kind": "outlook",
        "title": "A line's day ahead: its share of arrivals under 6 minutes late",
        "state": "not_shown",
        "sentence": sentence,
        "labels": None,
        "method": METHOD,
        "window": {
            "firstDay": protocol.PIEBRO_FIRST.isoformat(),
            "lastDay": protocol.NETWORK_TEST_PIEBRO[1].isoformat(),
        },
        "gates": gate_list(results),
        "shows": [],
        "artefact": None,
    }


def line_v2_entry(out: Path) -> dict | None:
    """Version 2 of a line's day ahead, as the second protocol judged it; none before it ran."""
    second = second_report(out)
    if not second or "line_v2" not in second:
        return None
    judged = {
        key: cell for key, cell in second["line_v2"]["archive_2025"].items() if cell.get("days")
    }
    passed = set(second["line_v2"]["passed_on_archive"])
    confirmed = set(second["line_v2"].get("confirmed") or [])
    results = {
        f"archive_{name}": stats.worst([cell["gates"][name] for cell in judged.values()])
        for name in ("beats_seasonal_naive", "fan_beats_naive_fan", "fan_coverage")
    }
    if passed:
        results["piebro_untouched_weeks_keep_the_sign"] = (
            stats.PASSED if confirmed == passed else stats.FAILED
        )
    everything = all(value == stats.PASSED for value in results.values())
    if everything:
        results["served_file_and_route"] = "not_run"
    regional = judged.get("regional:1-1") or next(iter(judged.values()))
    kinds = {
        "regional": "regional lines",
        "sbahn": "S-Bahn lines",
        "long_distance": "long-distance lines",
    }
    ahead = {"1-1": "one day ahead", "2-3": "two to three days ahead"}
    cover = ", ".join(
        f"{kinds[key.split(':')[0]]} {ahead[key.split(':')[1]]} {points(cell['coverage_80']['value'])} %"
        for key, cell in sorted(judged.items())
    )
    verdict = (
        "Every check on the archive passed and the piebro weeks kept the sign; nothing is shown until a served "
        "file and its route exist."
        if everything
        else (
            f"Passed on the archive: {', '.join(sorted(passed)) or 'no cell'}; confirmed on the piebro weeks: "
            f"{', '.join(sorted(confirmed)) or 'none'}. Nothing is shown. About one line-day in ten is entirely on "
            "time, an outcome a range drawn on the logit scale never reaches: the next version needs a range from "
            "counts."
        )
    )
    sentence = (
        "Version 2 draws the range of a line's day-ahead forecast from the errors of every line of the same kind "
        "over the 56 days before, in place of the line's own few errors. Fitted walking forward through "
        "Bahn-Vorhersage's 2024 and judged on its 2025, on days with 30 or more observed arrivals: for regional "
        f"lines one day ahead the forecast was off by {points(regional['mae_model'])} points against "
        f"{points(regional['mae_naive'])} for the same weekday a week earlier on {regional['days']} days, and the "
        f"8 in 10 range held: {cover}. {verdict} Lines are the runs of one line name that share a station; the "
        "shares are of arrivals as DB's own system last reported them."
    )
    return {
        "id": "line-outlook",
        "version": 2,
        "kind": "outlook",
        "title": "A line's day ahead, version 2: the range from the errors of all lines of its kind",
        "input_ids": ("bahn-vorhersage", "piebro-deutsche-bahn-data"),
        "state": "collecting" if everything else state_of(results),
        "sentence": sentence,
        "labels": None,
        "method": METHOD,
        "window": {
            "firstDay": protocol.ARCHIVE_FIT[0].isoformat(),
            "lastDay": protocol.PIEBRO_LAST.isoformat(),
        },
        "gates": gate_list(results),
        "shows": [],
        "artefact": None,
    }


def run(args) -> dict:
    registry_path: Path = args.registry
    registry = json.loads(registry_path.read_text())
    inputs = {item["id"]: item for entry in registry["entries"] for item in entry["inputs"]}
    entries = [
        network_entry(args.out, args.target),
        line_entry(args.out),
        punctuality_entry(args.out),
        transfer_entry(args.out, args.target),
        duration_entry(args.out, args.target),
    ]
    second_line = line_v2_entry(args.out)
    if second_line is not None:
        entries.insert(2, second_line)
    ours = {entry["id"] for entry in entries}
    kept = [entry for entry in registry["entries"] if entry["id"] not in ours]
    for entry in entries:
        ordered = {
            key: entry[key]
            for key in (
                "id",
                "version",
                "kind",
                "title",
                "state",
                "sentence",
                "labels",
                "method",
                "window",
            )
        }
        ordered["inputs"] = [
            inputs[name] for name in entry.get("input_ids") or INPUT_IDS[entry["id"]]
        ]
        ordered.update({key: entry[key] for key in ("gates", "shows", "artefact")})
        kept.append(ordered)
    registry["entries"] = kept
    registry_path.write_text(
        json.dumps(registry, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return {
        f"{entry['id']} {entry['version']}": {"state": entry["state"], "shows": len(entry["shows"])}
        for entry in entries
    }

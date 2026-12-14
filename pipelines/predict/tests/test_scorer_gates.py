from datetime import date, timedelta

from gerlines_predict.scorer import gates


def bins(gap: float, half: float, n: int = 5000, days: int = 25) -> list[dict]:
    return [
        {
            "bin": f"0.{b}_0.{b + 1}",
            "n": n,
            "clusters": days,
            "status": "ok",
            "gap": gap,
            "gap_low95": gap - half,
            "gap_high95": gap + half,
        }
        for b in range(4)
    ]


def calibration_block(tables: dict[str, list[dict]]) -> dict:
    def cell(slice_name: str, label: str, table: list[dict]) -> dict:
        labels = {} if slice_name == "all" else {slice_name: label}
        return {"cell": labels, "calibration": {"m": {"p6": {"bins": table}}}}

    return {
        "slices": {
            "all": [cell("all", "", tables["all"])],
            "category_group": [
                cell("category_group", k, v) for k, v in tables.items() if k != "all"
            ],
        }
    }


def test_the_calibration_gate_passes_fails_or_lacks_data():
    good = calibration_block({"all": bins(0.01, 0.02), "regional": bins(-0.01, 0.03)})
    assert gates.calibration(good, "m", 6)["result"] == gates.PASSED
    off = calibration_block({"all": bins(0.05, 0.01), "regional": bins(0.0, 0.01)})
    result = gates.calibration(off, "m", 6)
    assert result["result"] == gates.FAILED
    assert result["cells"]["category_group=regional"]["result"] == gates.PASSED
    unsure = calibration_block({"all": bins(0.04, 0.02), "regional": bins(0.0, 0.01)})
    assert gates.calibration(unsure, "m", 6)["result"] == gates.NOT_ENOUGH
    assert gates.bin_result(-0.045, -0.06, -0.031) == gates.FAILED
    assert gates.bin_result(0.031, 0.01, 0.05) == gates.NOT_ENOUGH
    assert gates.bin_result(0.03, 0.0, 0.05) == gates.PASSED
    wide = calibration_block({"all": bins(0.01, 0.06), "regional": bins(0.0, 0.01)})
    assert gates.calibration(wide, "m", 6)["result"] == gates.NOT_ENOUGH
    thin = calibration_block({"all": bins(0.0, 0.01, n=900), "regional": bins(0.0, 0.01)})
    reasons = gates.calibration(thin, "m", 6)["cells"]["all"]["reasons"]
    assert reasons == ["judged bins hold 0.0 % of the pairs, under 90 %"]
    few_days = calibration_block({"all": bins(0.0, 0.01, days=19), "regional": bins(0.0, 0.01)})
    assert gates.calibration(few_days, "m", 6)["result"] == gates.NOT_ENOUGH


def beat_cell(where: str, diff: float, high: float, p: float, skill=0.05):
    slice_name, _, label = where.partition("=")
    labels = {} if slice_name == "all" else {slice_name: label}
    return {
        "cell": labels,
        "point_pairs": 5000,
        "clusters": 28,
        "differences": {"m": {"r": {"mae": [diff, diff - 0.1, high]}}},
        "differences_p": {"m": {"r": {"mae": p}}},
        "skill": {"m": {"r": {"mae": [skill, 0.0, 0.1]}}},
    }


def window(days: int = 28, first: date = date(2026, 9, 2), month: str | None = "2026-12"):
    return gates.Window(
        tuple(first + timedelta(days=i) for i in range(days)),
        {"b1_table": date(2026, 8, 31)},
        {"b1_table": date(2026, 6, 1)},
        month,
    )


def test_beating_the_reference_needs_all_primary_cells_holm_and_the_window():
    block = {
        "slices": {
            "all": [beat_cell("all", -0.2, -0.05, 0.001)],
            "category_group": [
                beat_cell("category_group=regional", -0.2, -0.05, 0.002),
                beat_cell("category_group=sbahn", -0.2, -0.05, 0.02),
            ],
        }
    }
    comparison = gates.Comparison("m", "r", "point")
    result = gates.beats(block, comparison, window())
    assert result["result"] == gates.PASSED
    assert result["cells"]["category_group=sbahn"]["scores"]["mae"]["holm_one_sided_p"] == 0.01
    block["slices"]["category_group"][1] = beat_cell("category_group=sbahn", -0.1, 0.01, 0.06)
    failed = gates.beats(block, comparison, window())
    assert failed["result"] == gates.FAILED
    assert failed["shown_cells"] == []


def display_cell(group: str, bucket: str, p: float, diff: float = -0.2) -> dict:
    cell = beat_cell("all", diff, diff + 0.1, p)
    cell["cell"] = {"category_group": group, "minutes_bin": bucket}
    return cell


def test_a_gate_shows_only_display_cells_that_pass_with_holm_and_only_when_it_passes():
    display = [
        display_cell("regional", "0_15", 0.001),
        display_cell("regional", "16_30", 0.04),
        display_cell("sbahn", "0_15", 0.004),
        display_cell("long_distance", "0_15", 0.0001, diff=0.1),
    ]
    block = {
        "slices": {
            "all": [beat_cell("all", -0.2, -0.05, 0.001)],
            "category_group": [beat_cell("category_group=regional", -0.2, -0.05, 0.002)],
            "category_group+minutes_bin": display,
        }
    }
    comparison = gates.Comparison("m", "r", "point")
    passed = gates.beats(block, comparison, window())
    assert passed["result"] == gates.PASSED
    holm = {
        key: entry["scores"]["mae"]["holm_one_sided_p"]
        for key, entry in passed["display_cells"].items()
    }
    assert holm["category_group=regional, minutes_bin=0_15"] == 0.002
    assert passed["shown_cells"] == [
        "category_group=regional, minutes_bin=0_15",
        "category_group=sbahn, minutes_bin=0_15",
    ]
    assert gates.beats(block, comparison, window(days=30))["shown_cells"] == []


def test_the_window_rules_of_the_beats_gate():
    block = {"slices": {"all": [beat_cell("all", -0.2, -0.05, 0.001)]}}
    comparison = gates.Comparison("m", "r", "point")
    assert gates.beats(block, comparison, window(days=30))["reasons"] == [
        "30 scored days, not at least 28 with each weekday equally often "
        "(mon 4, tue 4, wed 5, thu 5, fri 4, sat 4, sun 4)"
    ]
    weeks = window(days=35).days
    uneven = gates.Window(
        (*(d for d in weeks if d != weeks[0]), weeks[-1] + timedelta(days=2)),
        {"b1_table": date(2026, 8, 31)},
        {"b1_table": date(2026, 6, 1)},
        "2026-12",
    )
    assert len(uneven.days) == 35
    assert gates.window_reasons(uneven)[0].startswith("35 scored days, not at least 28")
    early = gates.beats(block, comparison, window(first=date(2026, 9, 1)))
    assert early["reasons"] == ["the window starts 1 days after b1_table, not 2"]
    assert gates.beats(block, comparison, window(month=None))["result"] == gates.FAILED
    overlap = gates.beats(block, comparison, window(month="2026-09"))["reasons"]
    assert overlap == ["the untouched month 2026-09 overlaps a fit or the window"]
    small = {"slices": {"all": [beat_cell("all", -0.2, -0.05, 0.001, skill=0.01)]}}
    assert gates.beats(small, comparison, window())["reasons"] == [
        "skill on mae in all is under 2 %"
    ]

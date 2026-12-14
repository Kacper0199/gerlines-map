"""The two gates every forecast passes before it is shown (docs/forecasting.md section 10).

Both read a block's tables and answer per cell ``pass``, ``fail`` or ``not_enough_data``; a cell
without enough data never passes. The calibration verdict of the tables is reported, never
gated on.

**Calibration** (each chance, the cell ``all`` and each primary cell): every bin with at least
1,000 pairs over at least 20 days is judged, and the judged bins must hold at least 90 % of the
cell's pairs. A judged bin passes when its gap (observed minus mean forecast) is at most 3
points and its 95 % interval clustered by day lies inside plus or minus 5 points; it fails only
when that whole interval lies outside plus or minus 3 points; anything else is not enough data.

**Beats the reference**: the window starts at least 2 days after the last day of every fitted
artefact, a declared month stays untouched by any choice (outside every artefact and the window),
at least 28 scored days in whole weeks, each weekday equally often; each judged cell
has at least 400 pairs over at least 20 days; the paired difference of each decision score
(MAE for points, weighted interval score and pinball loss at 0.8 for ranges, Brier for chances)
has the upper end of its 95 % interval below
zero in ``all``, and in every primary cell after Holm's correction across the primary cells; the
skill against the reference is at least 2 % in ``all``.

**What may be shown**: nothing unless the gate passes as a whole. Then a model is shown only in
the display's own cells (category group by minutes-ahead bucket, ``DISPLAY_SLICE``): for the
beats gate a display cell with enough data whose decision scores all pass at a one-sided 2.5 %
after Holm's correction across the display cells; for calibration a display cell that passes.
"""

from collections import Counter
from dataclasses import dataclass, field
from datetime import date, timedelta

from gerlines_predict.scorer import multiplicity

PASSED = "pass"
FAILED = "fail"
NOT_ENOUGH = "not_enough_data"

CALIBRATION_MIN_PAIRS = 1000
CALIBRATION_MIN_DAYS = 20
CALIBRATION_JUDGED_SHARE = 0.90
CALIBRATION_MAX_GAP = 0.03
CALIBRATION_BOUND = 0.05

BEAT_MIN_DAYS = 28
BEAT_WEEK = 7
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
BEAT_MIN_PAIRS = 400
BEAT_MIN_CELL_DAYS = 20
ARTEFACT_GAP_DAYS = 2
MIN_SKILL = 0.02
ONE_SIDED = 0.025
DECISION_SCORES = {"point": ("mae",), "range": ("wis", "pinball_q80"), "chance": ("brier",)}
DISPLAY_SLICE = ("category_group", "minutes_bin")
DISPLAY_NAME = "+".join(DISPLAY_SLICE)


def worst(results: list[str]) -> str:
    if FAILED in results:
        return FAILED
    if NOT_ENOUGH in results or not results:
        return NOT_ENOUGH
    return PASSED


def bin_result(gap: float, low: float | None, high: float | None) -> str:
    """Pass: gap at most 3 points and the 95 % interval inside plus or minus 5 points. Fail: the
    whole interval outside plus or minus 3 points. Otherwise not enough data."""
    if low is None or high is None:
        return NOT_ENOUGH
    if low > CALIBRATION_MAX_GAP or high < -CALIBRATION_MAX_GAP:
        return FAILED
    if abs(gap) <= CALIBRATION_MAX_GAP and low >= -CALIBRATION_BOUND and high <= CALIBRATION_BOUND:
        return PASSED
    return NOT_ENOUGH


def calibration_cell(table: dict | None) -> dict:
    """The calibration gate of one cell's table of one chance."""
    if table is None:
        return {"result": NOT_ENOUGH, "reasons": ["no calibration table (too few pairs)"]}
    total = sum(entry["n"] for entry in table["bins"])
    judged = [
        entry
        for entry in table["bins"]
        if entry.get("status") == "ok"
        and entry["n"] >= CALIBRATION_MIN_PAIRS
        and entry["clusters"] >= CALIBRATION_MIN_DAYS
    ]
    share = sum(entry["n"] for entry in judged) / total if total else 0.0
    if share < CALIBRATION_JUDGED_SHARE:
        return {
            "result": NOT_ENOUGH,
            "judged_share": share,
            "reasons": [f"judged bins hold {100 * share:.1f} % of the pairs, under 90 %"],
        }
    bins = []
    for entry in judged:
        low, high = entry.get("gap_low95"), entry.get("gap_high95")
        result = bin_result(entry["gap"], low, high)
        bins.append(
            {"bin": entry["bin"], "gap": entry["gap"], "low": low, "high": high, "result": result}
        )
    return {
        "result": worst([b["result"] for b in bins]),
        "judged_share": share,
        "bins": bins,
    }


def primary_cells(block: dict) -> list[tuple[str, dict]]:
    out = [("all", cell) for cell in block["slices"].get("all", [])]
    for name in multiplicity.PRIMARY_SLICES:
        out += [(name, cell) for cell in block["slices"].get(name, [])]
    return out


def label(slice_name: str, cell: dict) -> str:
    if slice_name == "all":
        return "all"
    return ", ".join(f"{name}={value}" for name, value in cell["cell"].items())


def display_cells(block: dict) -> list[tuple[str, dict]]:
    return [(DISPLAY_NAME, cell) for cell in block["slices"].get(DISPLAY_NAME, [])]


def calibration(block: dict, model: str, threshold: int) -> dict:
    """The calibration gate of a chance over ``all`` and every primary cell."""

    def judged(cells_: list[tuple[str, dict]]) -> dict:
        return {
            label(name, cell): calibration_cell(
                cell["calibration"].get(model, {}).get(f"p{threshold}")
            )
            for name, cell in cells_
        }

    cells = judged(primary_cells(block))
    result = worst([c["result"] for c in cells.values()])
    display = judged(display_cells(block))
    return {
        "gate": "calibration",
        "model": model,
        "chance": f"p{threshold}",
        "result": result,
        "cells": cells,
        "display_cells": display,
        "shown_cells": [
            name for name, c in display.items() if result == PASSED and c["result"] == PASSED
        ],
    }


@dataclass(frozen=True)
class Window:
    """The scored days, the last fitted day of every artefact and the untouched month."""

    days: tuple[date, ...]
    artefact_last_days: dict[str, date] = field(default_factory=dict)
    artefact_first_days: dict[str, date] = field(default_factory=dict)
    held_out_month: str | None = None
    artefact_first_served: dict[str, date] = field(default_factory=dict)


def month_bounds(month: str) -> tuple[date, date]:
    year, number = map(int, month.split("-"))
    first = date(year, number, 1)
    following = date(year + number // 12, number % 12 + 1, 1)
    return first, following - timedelta(days=1)


def window_reasons(window: Window) -> list[str]:
    reasons = []
    weekdays = Counter(day.weekday() for day in window.days)
    even = len(weekdays) == BEAT_WEEK and len(set(weekdays.values())) == 1
    if len(window.days) < BEAT_MIN_DAYS or not even:
        counts = ", ".join(f"{WEEKDAYS[d]} {weekdays.get(d, 0)}" for d in range(BEAT_WEEK))
        reasons.append(
            f"{len(window.days)} scored days, not at least 28 with each weekday equally often "
            f"({counts})"
        )
    first = min(window.days) if window.days else None
    for name, last in sorted(window.artefact_last_days.items()):
        start = window.artefact_first_served.get(name, first)
        if start is not None and (start - last).days < ARTEFACT_GAP_DAYS:
            reasons.append(f"the window starts {(start - last).days} days after {name}, not 2")
    if window.held_out_month is None:
        reasons.append("no month declared as untouched by any choice")
    else:
        low, high = month_bounds(window.held_out_month)
        spans = [
            (window.artefact_first_days.get(name, last), last)
            for name, last in window.artefact_last_days.items()
        ]
        if window.days:
            spans.append((min(window.days), max(window.days)))
        if any(start <= high and low <= end for start, end in spans):
            reasons.append(
                f"the untouched month {window.held_out_month} overlaps a fit or the window"
            )
    return reasons


def one_sided(difference: float, p_two_sided: float | None) -> float | None:
    if p_two_sided is None:
        return None
    return p_two_sided / 2 if difference < 0 else 1 - p_two_sided / 2


@dataclass(frozen=True)
class Comparison:
    """A model against a reference on one question kind (``point``, ``range``, ``chance``)."""

    model: str
    reference: str
    question: str
    threshold: int = 6

    def scores(self) -> list[str]:
        return [
            f"{score}_p{self.threshold}" if self.question == "chance" else score
            for score in DECISION_SCORES[self.question]
        ]

    def pairs_key(self) -> str:
        return f"late_{self.threshold}_pairs" if self.question == "chance" else "point_pairs"

    def lookup(self, cell: dict, field_name: str, score: str):
        return cell.get(field_name, {}).get(self.model, {}).get(self.reference, {}).get(score)


def judge_cells(block: dict, comparison: Comparison) -> tuple[dict, dict]:
    """Per cell its pairs, days and differences; ``all`` judged on its own interval; the primary
    cells' one-sided p-values collected for Holm."""
    cells: dict[str, dict] = {}
    primary: dict[str, list[tuple[str, float]]] = {score: [] for score in comparison.scores()}
    for slice_name, cell in primary_cells(block):
        key = label(slice_name, cell)
        pairs, days = cell[comparison.pairs_key()], cell["clusters"]
        found = {s: comparison.lookup(cell, "differences", s) for s in comparison.scores()}
        enough = pairs >= BEAT_MIN_PAIRS and days >= BEAT_MIN_CELL_DAYS
        if not enough or any(v is None or v[2] is None for v in found.values()):
            cells[key] = {"result": NOT_ENOUGH, "pairs": pairs, "days": days}
            continue
        cells[key] = {"pairs": pairs, "days": days, "scores": {}}
        for score, (value, low, high) in found.items():
            entry = {"difference": value, "low": low, "high": high}
            if slice_name == "all":
                entry["result"] = PASSED if high < 0 else FAILED
            else:
                p = one_sided(value, comparison.lookup(cell, "differences_p", score))
                if p is not None:
                    primary[score].append((key, p))
            cells[key]["scores"][score] = entry
    return cells, primary


def beats(block: dict, comparison: Comparison, window: Window) -> dict:
    """The beats-the-reference gate of a comparison over ``all`` and the primary cells."""
    cells, primary = judge_cells(block, comparison)
    for score, items in primary.items():
        adjusted = multiplicity.holm([p for _, p in items])
        for (key, _), holm_p in zip(items, adjusted, strict=True):
            cells[key]["scores"][score]["holm_one_sided_p"] = holm_p
            cells[key]["scores"][score]["result"] = PASSED if holm_p < ONE_SIDED else FAILED
    for entry in cells.values():
        if "scores" in entry:
            entry["result"] = worst([s.get("result", NOT_ENOUGH) for s in entry["scores"].values()])
    reasons = window_reasons(window)
    everything = block["slices"].get("all", [])
    for score in comparison.scores():
        skill = comparison.lookup(everything[0], "skill", score) if everything else None
        if skill is None or skill[0] is None:
            reasons.append(f"skill on {score} in all is not computed (see skill_missing)")
        elif skill[0] < MIN_SKILL:
            reasons.append(f"skill on {score} in all is under 2 %")
    overall = FAILED if reasons else worst([entry["result"] for entry in cells.values()])
    display = judge_display(block, comparison)
    return {
        "gate": "beats_reference",
        "model": comparison.model,
        "reference": comparison.reference,
        "question": comparison.question,
        "scores": comparison.scores(),
        "result": overall,
        "reasons": reasons,
        "cells": cells,
        "display_cells": display,
        "shown_cells": [
            key for key, entry in display.items() if overall == PASSED and entry["result"] == PASSED
        ],
    }


def judge_display(block: dict, comparison: Comparison) -> dict:
    """Per display cell: not enough data, or pass when every decision score's one-sided p-value
    is under 2.5 % after Holm's correction across the display cells with enough data."""
    cells: dict[str, dict] = {}
    pvalues: dict[str, list[tuple[str, float]]] = {score: [] for score in comparison.scores()}
    for slice_name, cell in display_cells(block):
        key = label(slice_name, cell)
        pairs, days = cell[comparison.pairs_key()], cell["clusters"]
        found = {s: comparison.lookup(cell, "differences", s) for s in comparison.scores()}
        ps = {
            s: one_sided(found[s][0], comparison.lookup(cell, "differences_p", s))
            if found[s] is not None and found[s][0] is not None
            else None
            for s in comparison.scores()
        }
        if pairs < BEAT_MIN_PAIRS or days < BEAT_MIN_CELL_DAYS or None in ps.values():
            cells[key] = {"result": NOT_ENOUGH, "pairs": pairs, "days": days}
            continue
        cells[key] = {"pairs": pairs, "days": days, "scores": {}}
        for score, p in ps.items():
            pvalues[score].append((key, p))
            cells[key]["scores"][score] = {"difference": found[score][0], "one_sided_p": p}
    for score, items in pvalues.items():
        adjusted = multiplicity.holm([p for _, p in items])
        for (key, _), holm_p in zip(items, adjusted, strict=True):
            entry = cells[key]["scores"][score]
            entry["holm_one_sided_p"] = holm_p
            entry["result"] = PASSED if holm_p < ONE_SIDED else FAILED
    for entry in cells.values():
        if "scores" in entry:
            entry["result"] = worst([s["result"] for s in entry["scores"].values()])
    return cells

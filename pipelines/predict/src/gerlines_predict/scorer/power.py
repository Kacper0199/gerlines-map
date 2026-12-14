"""The smallest detectable effect of a planned window (docs/forecasting.md section 10.5).

Computed before a run from an earlier window's report: every paired difference there carries the
long-run variance per day of its delete-one-day pseudo-values, so with ``C`` planned days the
standard error is the root of that variance over ``C``, and the smallest difference the
Newey-West interval detects with power 0.8 at the two-sided 95 % level is about
``(c(0.975) + c(0.80)) * standard error``, with ``c`` the one-sided quantiles of the fixed-b
distribution at ``b = 4 / C`` (the analogue of the usual normal or t sum; the random denominator
of the fixed-b statistic is not modelled further).
"""

import json
import math
from pathlib import Path

from gerlines_predict.scorer import gates, intervals, manifest

POWER = 0.80
LEVEL = 0.95
SCORES = ("mae", "wis", "pinball_q80", "brier_p6", "brier_p16")


def effect(variance: float, days: int) -> float:
    b = intervals.fixed_b(days)
    multiplier = intervals.fixed_b_quantile(LEVEL, b) + intervals.fixed_b_quantile(2 * POWER - 1, b)
    return multiplier * math.sqrt(variance / days)


def smallest_detectable(prior: Path | None, planned_days: int) -> dict:
    """Per block, cell ``all`` and primary cell, comparison and decision score: the smallest
    detectable difference with ``planned_days`` days, from the earlier report ``prior``."""
    if prior is None:
        return {"status": "not computed: no earlier window given (--prior-report)"}
    if planned_days < 3:
        return {"status": f"not computed: {planned_days} planned days"}
    blocks = json.loads(prior.read_text())["blocks"]
    effects = []
    for block_name, block in blocks.items():
        if not isinstance(block, dict) or "slices" not in block:
            continue
        for slice_name, cell in gates.primary_cells(block):
            for model, references in cell.get("differences_lrv", {}).items():
                for reference, scores in references.items():
                    for score, variance in scores.items():
                        if score not in SCORES or variance is None:
                            continue
                        effects.append(
                            {
                                "block": block_name,
                                "cell": gates.label(slice_name, cell),
                                "model": model,
                                "reference": reference,
                                "score": score,
                                "daily_long_run_variance": variance,
                                "smallest_detectable_difference": effect(variance, planned_days),
                            }
                        )
    return {
        "status": "computed before the run",
        "from": manifest.file_entry(prior),
        "planned_days": planned_days,
        "power": POWER,
        "level": LEVEL,
        "effects": effects,
    }

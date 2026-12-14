"""Many comparisons in one report: primary cells with Holm's correction, the rest flagged.

A 30-day run holds about a hundred cells and thousands of paired differences, so some intervals
exclude zero by chance. The primary cells are those of the slices with hard gates in
docs/forecasting.md section 10.7: category group, horizon bucket (minutes ahead), the feed's
delay band and source. For each comparison (model, reference, score) the p-values of its primary
cells get Holm's step-down correction; every other difference gets a Benjamini-Hochberg flag at
the same level across the whole block. A line at the top of every report says how many
comparisons it holds.
"""

from collections.abc import Iterator

PRIMARY_SLICES = ("category_group", "minutes_bin", "feed_band", "source")
LEVEL = 0.05


def holm(pvalues: list[float]) -> list[float]:
    """Holm's adjusted p-values, in the input order."""
    order = sorted(range(len(pvalues)), key=lambda i: pvalues[i])
    adjusted = [0.0] * len(pvalues)
    running = 0.0
    for rank, index in enumerate(order):
        running = max(running, min(1.0, (len(pvalues) - rank) * pvalues[index]))
        adjusted[index] = running
    return adjusted


def benjamini_hochberg(pvalues: list[float]) -> list[float]:
    """Benjamini-Hochberg adjusted p-values (q-values), in the input order."""
    count = len(pvalues)
    order = sorted(range(count), key=lambda i: pvalues[i], reverse=True)
    adjusted = [0.0] * count
    running = 1.0
    for position, index in enumerate(order):
        rank = count - position
        running = min(running, pvalues[index] * count / rank)
        adjusted[index] = running
    return adjusted


def entries(block: dict) -> Iterator[tuple[str, dict, str, str, str, float | None]]:
    for slice_name, cells in block["slices"].items():
        for cell in cells:
            for model, references in cell.get("differences_p", {}).items():
                for reference, scores in references.items():
                    for score, p in scores.items():
                        yield slice_name, cell, model, reference, score, p


def annotate(block: dict, level: float = LEVEL) -> dict:
    """Adds Holm-adjusted p-values to primary cells and BH flags to the rest; returns counts."""
    primary: dict[tuple[str, str, str], list[tuple[dict, str, str, str, float]]] = {}
    rest: list[tuple[dict, str, str, str, float]] = []
    total = with_p = 0
    for slice_name, cell, model, reference, score, p in entries(block):
        total += 1
        if p is None:
            continue
        with_p += 1
        item = (cell, model, reference, score, p)
        if slice_name in PRIMARY_SLICES:
            primary.setdefault((model, reference, score), []).append(item)
        else:
            rest.append(item)
    for items in primary.values():
        for (cell, model, reference, score, _), adjusted in zip(
            items, holm([item[4] for item in items]), strict=True
        ):
            cell.setdefault("differences_holm", {}).setdefault(model, {}).setdefault(reference, {})[
                score
            ] = adjusted
    flags = benjamini_hochberg([item[4] for item in rest]) if rest else []
    for (cell, model, reference, score, _), adjusted in zip(rest, flags, strict=True):
        cell.setdefault("differences_bh", {}).setdefault(model, {}).setdefault(reference, {})[
            score
        ] = adjusted < level
    counts = {
        "comparisons": total,
        "with_p_value": with_p,
        "primary": sum(len(items) for items in primary.values()),
        "primary_families": len(primary),
        "flagged_by_bh": sum(adjusted < level for adjusted in flags),
    }
    block["multiplicity"] = counts
    return counts


def line(counts: dict[str, dict]) -> str:
    """The warning at the top of a report."""
    total = sum(c.get("comparisons", 0) for c in counts.values())
    with_p = sum(c.get("with_p_value", 0) for c in counts.values())
    primary = sum(c.get("primary", 0) for c in counts.values())
    return (
        f"This report holds {total:,} paired comparisons, {with_p:,} with a p-value. The "
        f"{primary:,} in primary cells (category group, minutes ahead, feed delay band, source) "
        f"carry Holm-adjusted p-values per comparison; the rest carry Benjamini-Hochberg flags at "
        f"{100 * LEVEL:.0f} %. Read any other single interval that excludes zero as exploratory."
    )

"""The backtest's summary, read from the scorer's reports (folds and pooled) and the fit reports:
the bound's coverage and pinball loss, the Brier scores of 6 and 16 minutes with their
decomposition and differences to each reference, the calibration bins with the gate's three
outcomes, the gates as the scorer printed them, and the counts of keys, shares and drift.

Every number is copied from a report the scorer wrote; nothing is recomputed here except the
formatting.
"""

import json
from pathlib import Path

from gerlines_predict.e1 import keys
from gerlines_predict.e1.backtest import REFERENCE_SETS

SLICES = ("all", "minutes_bin", "category_group", "feed_band", "final_known")
CHANCE_REFS = {"feed": ("e1_bucket", "feed", "feed_or_plan"), "b0": ("b0",)}
BOUND_REFS = ("e1_bucket", "feed_bound")


def load(folder: Path) -> dict:
    return json.loads((folder / "report.json").read_text(encoding="utf-8"))["blocks"]


def triple(value: list | None, digits: int = 3, scale: float = 1.0) -> str:
    if value is None or value[0] is None:
        return "missing"
    text = f"{value[0] * scale:.{digits}f}"
    if len(value) > 2 and value[1] is not None:
        text += f" ({value[1] * scale:.{digits}f} to {value[2] * scale:.{digits}f})"
    return text


def label(row: dict) -> str:
    return ", ".join(row["cell"].values()) or "all"


def holm(row: dict, model: str, reference: str, score: str) -> str:
    value = row.get("differences_holm", {}).get(model, {}).get(reference, {}).get(score)
    return "" if value is None else f"{value:.2g}"


def bound_rows(blocks: dict) -> list[dict]:
    """The bound of E1 and of each bound reference with their paired differences: the bucket-only
    table (the reference that matters, D-096) and the feed read as a bound (context only: a point
    forecast used as a bound covers about half by construction)."""
    out = []
    point = blocks["point"]
    for name in SLICES:
        for row in point["slices"].get(name, []):
            if row["status"]["point"] != "ok":
                continue
            scores = row["scores"]
            entry = {
                "slice": name,
                "cell": label(row),
                "pairs": row["point_pairs"],
                "days": row["clusters"],
                "e1_cover_q80": scores["e1"].get("cover_q80"),
                "e1_pinball_q80": scores["e1"].get("pinball_q80"),
            }
            for reference in BOUND_REFS:
                diff = row.get("differences", {}).get("e1", {}).get(reference, {})
                entry |= {
                    f"{reference}_cover_q80": scores.get(reference, {}).get("cover_q80"),
                    f"{reference}_pinball_q80": scores.get(reference, {}).get("pinball_q80"),
                    f"e1_minus_{reference}_pinball": diff.get("pinball_q80"),
                    f"e1_minus_{reference}_cover": diff.get("cover_q80"),
                    f"e1_skill_{reference}_pinball": row.get("skill", {})
                    .get("e1", {})
                    .get(reference, {})
                    .get("pinball_q80"),
                    f"e1_holm_{reference}_pinball": holm(row, "e1", reference, "pinball_q80"),
                }
            out.append(entry)
    return out


def chance_rows(blocks: dict, set_name: str) -> list[dict]:
    out = []
    chances = blocks["chances"]
    models = ["e1", *CHANCE_REFS[set_name]]
    for name in SLICES:
        for row in chances["slices"].get(name, []):
            if row["status"].get("p6") != "ok":
                continue
            entry = {
                "slice": name,
                "cell": label(row),
                "pairs": row["late_6_pairs"],
                "days": row["clusters"],
            }
            for model in models:
                scores = row["scores"].get(model, {})
                for t in (6, 16):
                    entry[f"{model}_brier_p{t}"] = scores.get(f"brier_p{t}")
                    for part in ("reliability", "resolution", "uncertainty", "base_rate"):
                        entry[f"{model}_{part}_p{t}"] = scores.get(f"{part}_p{t}")
            for reference in CHANCE_REFS[set_name]:
                for t in (6, 16):
                    key = f"brier_p{t}"
                    entry[f"e1_minus_{reference}_p{t}"] = (
                        row.get("differences", {}).get("e1", {}).get(reference, {}).get(key)
                    )
                    entry[f"e1_skill_{reference}_p{t}"] = (
                        row.get("skill", {}).get("e1", {}).get(reference, {}).get(key)
                    )
                    entry[f"e1_holm_{reference}_p{t}"] = holm(row, "e1", reference, key)
            out.append(entry)
    return out


def calibration(blocks: dict, gates: list[dict]) -> dict:
    """E1's calibration bins in ``all`` with the gate's outcome per bin."""
    out = {}
    row = blocks["chances"]["slices"]["all"][0]
    for t in (6, 16):
        table = row["calibration"].get("e1", {}).get(f"p{t}")
        gate = next(
            (
                g
                for g in gates
                if g["gate"] == "calibration" and g["model"] == "e1" and g["chance"] == f"p{t}"
            ),
            None,
        )
        judged = (
            {}
            if gate is None
            else {b["bin"]: b["result"] for b in gate["cells"].get("all", {}).get("bins", [])}
        )
        out[f"p{t}"] = {
            "gate": None if gate is None else gate["result"],
            "bins": [
                {**entry, "gate": judged.get(entry["bin"], "not judged")}
                for entry in (table or {}).get("bins", [])
            ],
        }
    return out


def gate_rows(report_gates: list[dict]) -> list[dict]:
    return [
        {
            "gate": g["gate"],
            "model": g["model"],
            "against": g.get("reference", ""),
            "question": g.get("question", g.get("chance", "")),
            "result": g["result"],
            "display_cells_shown": f"{len(g['shown_cells'])} of {len(g['display_cells'])}",
            "reasons": "; ".join(g.get("reasons", [])) or "none",
        }
        for g in report_gates
        if g["model"] == "e1"
    ]


def gates_of(folder: Path) -> list[dict]:
    return json.loads((folder / "report.json").read_text(encoding="utf-8"))["blocks"]["gates"]


def collect(out: Path, folds: list[str], sets: tuple[str, ...]) -> dict:
    document: dict = {"pooled": {}, "folds": {}}
    places = [("pooled", out / "pooled", None)] + [
        ("folds", out / "folds" / fold, fold) for fold in folds
    ]
    for kind, base, fold in places:
        for set_name in sets:
            folder = base / set_name
            if not (folder / "report.json").exists():
                continue
            blocks = load(folder)
            gates = blocks["gates"]
            entry = {
                "chances": chance_rows(blocks, set_name),
                "calibration": calibration(blocks, gates),
                "gates": gate_rows(gates),
                "manifest_counts": json.loads((folder / "manifest.json").read_text())["counts"],
            }
            if "feed_bound" in REFERENCE_SETS[set_name]:
                entry["bound"] = bound_rows(blocks)
            if kind == "pooled":
                document["pooled"][set_name] = entry
            else:
                document["folds"].setdefault(fold, {})[set_name] = entry
    return document


def bound_lines(rows: list[dict], slices: tuple[str, ...]) -> list[str]:
    head = [
        "cell",
        "pairs",
        "days",
        "E1 cover",
        "E1 pinball 0.8",
        "bucket table: cover",
        "bucket table: pinball 0.8",
        "E1 minus bucket table, pinball",
        "Holm p",
        "feed as bound (context): cover",
        "feed as bound (context): pinball 0.8",
    ]
    lines = ["| " + " | ".join(head) + " |", "|" + " --- |" * len(head)]
    for row in rows:
        if row["slice"] not in slices:
            continue
        cells = [
            row["cell"],
            f"{row['pairs']:,}",
            str(row["days"]),
            triple(row["e1_cover_q80"], 1, 100),
            triple(row["e1_pinball_q80"]),
            triple(row["e1_bucket_cover_q80"], 1, 100),
            triple(row["e1_bucket_pinball_q80"]),
            triple(row["e1_minus_e1_bucket_pinball"]),
            row["e1_holm_e1_bucket_pinball"],
            triple(row["feed_bound_cover_q80"], 1, 100),
            triple(row["feed_bound_pinball_q80"]),
        ]
        lines.append("| " + " | ".join(cells) + " |")
    return lines


def chance_lines(rows: list[dict], set_name: str, slices: tuple[str, ...], t: int) -> list[str]:
    refs = CHANCE_REFS[set_name]
    head = ["cell", "pairs", "days", f"Brier {t} E1"]
    head += [f"Brier {t} {r}" for r in refs]
    head += [f"E1 minus {r}" for r in refs] + [f"Holm p {r}" for r in refs]
    head += [f"E1 reliability {t}", f"E1 resolution {t}", f"uncertainty {t}"]
    lines = ["| " + " | ".join(head) + " |", "|" + " --- |" * len(head)]
    for row in rows:
        if row["slice"] not in slices:
            continue
        cells = [
            row["cell"],
            f"{row['pairs']:,}",
            str(row["days"]),
            triple(row[f"e1_brier_p{t}"], 4),
        ]
        cells += [triple(row[f"{r}_brier_p{t}"], 4) for r in refs]
        cells += [triple(row[f"e1_minus_{r}_p{t}"], 4) for r in refs]
        cells += [row[f"e1_holm_{r}_p{t}"] for r in refs]
        cells += [
            triple(row[f"e1_reliability_p{t}"], 4),
            triple(row[f"e1_resolution_p{t}"], 4),
            triple(row[f"e1_uncertainty_p{t}"], 4),
        ]
        lines.append("| " + " | ".join(cells) + " |")
    return lines


def calibration_lines(cal: dict) -> list[str]:
    lines = []
    for chance, entry in cal.items():
        lines += [
            f"Calibration of E1's chance {chance[1:]} in all (gate: {entry['gate']}):",
            "",
            "| bin | pairs | days | mean forecast | observed | gap, 95 % | gate |",
            "| --- | --- | --- | --- | --- | --- | --- |",
        ]
        for b in entry["bins"]:
            if b.get("status") != "ok":
                lines.append(f"| {b['bin']} | {b['n']:,} | {b['clusters']} | below minimum | | | |")
                continue
            gap = triple([b["gap"], b.get("gap_low95"), b.get("gap_high95")], 1, 100)
            lines.append(
                f"| {b['bin']} | {b['n']:,} | {b['clusters']} | {100 * b['forecast']:.1f} "
                f"| {100 * b['observed']:.1f} | {gap} | {b['gate']} |"
            )
        lines.append("")
    return lines


def gate_lines(rows: list[dict]) -> list[str]:
    lines = [
        "| gate | model | against | question | result | display cells shown | reasons |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    lines += [
        f"| {g['gate']} | {g['model']} | {g['against']} | {g['question']} | {g['result']} "
        f"| {g['display_cells_shown']} | {g['reasons']} |"
        for g in rows
    ]
    return lines


LEAD = (
    "Evidence, not a gate result: every gate below is printed as the scorer printed it. "
    "Intervals are the scorer's Newey-West intervals across Berlin service days (fixed-b, lag 3): "
    "pooled over 21 days with the decision minimum of 20 days, per fold over 7 days, below that "
    "minimum (wide, for orientation only). Distances are to IRIS's own last reported arrival, "
    "not to independently observed arrivals (D-088)."
)


def table_row(cells: list) -> str:
    return "| " + " | ".join(str(cell) for cell in cells) + " |"


def table_head(names: list[str]) -> list[str]:
    return [table_row(names), "|" + " --- |" * len(names)]


def markdown(document: dict, extra: dict) -> str:
    lines = ["# E1 walk-forward backtest on the forecast-history sample", "", LEAD, ""]
    lines += extra.get("lead", [])
    for set_name, entry in document["pooled"].items():
        lines += [f"## Pooled, reference set {set_name}", ""]
        if "bound" in entry:
            lines += ["### The bound (8 in 10)", ""]
            lines += bound_lines(entry["bound"], SLICES)
            lines.append("")
        for t in (6, 16):
            lines += [f"### Chance of {t} minutes", ""]
            lines += chance_lines(entry["chances"], set_name, SLICES, t)
            lines.append("")
        lines += calibration_lines(entry["calibration"])
        lines += ["### Gates of E1 as the scorer printed them", ""]
        lines += gate_lines(entry["gates"])
        lines.append("")
    for fold, sets in document["folds"].items():
        lines += [f"## Fold {fold}", ""]
        for set_name, entry in sets.items():
            if "bound" in entry:
                lines += [f"Bound, set {set_name}:", ""]
                lines += bound_lines(entry["bound"], ("all", "minutes_bin"))
                lines.append("")
            for t in (6, 16):
                lines += [f"Chance of {t} minutes, set {set_name}:", ""]
                lines += chance_lines(entry["chances"], set_name, ("all", "minutes_bin"), t)
                lines.append("")
    lines += extra.get("tail", [])
    return "\n".join(lines) + "\n"


def keys_lines(fits: dict) -> list[str]:
    lines = ["## Keys that answer from their own rows", ""]
    lines += table_head(
        [
            "table",
            "fit days",
            "leaf keys",
            "own rows",
            "group and bucket",
            "bucket",
            "questions on own rows",
        ]
    )
    for name, report in fits.items():
        k = report["keys"]
        answered = k["answered_by"]
        share = 100 * k["question_shares"].get("group_bucket_band", 0)
        lines.append(
            table_row(
                [
                    name,
                    len(report.get("days", [])),
                    k["leaf_keys"],
                    answered["group_bucket_band"],
                    answered["group_bucket"],
                    answered["bucket"],
                    f"{share:.2f} %",
                ]
            )
        )
    return [*lines, ""]


def shares_lines(shares: dict, name: str) -> list[str]:
    lines = [
        f"## Share of examples per category group (fit of the table {name})",
        "",
        *table_head(["group", "examples", "share"]),
    ]
    lines += [
        table_row(
            [group, f"{shares['groups'][group]:,}", f"{100 * shares['group_shares'][group]:.2f} %"]
        )
        for group in (*keys.GROUPS, "none")
        if group in shares["groups"]
    ]
    return [*lines, ""]


def drift_lines(drift: dict) -> list[str]:
    lines = [
        f"## Drift from the first whole week ({drift['first_week'][0]}) to the last "
        f"({drift['last_week'][0]})",
        "",
        *table_head(
            [
                "level",
                "group",
                "bucket",
                "errors, first",
                "errors, last",
                "largest gap of the survival functions",
                "0.8 offset first",
                "0.8 offset last",
                "last week at or under the first offset",
            ]
        ),
    ]
    lines += [
        table_row(
            [
                row["level"],
                row["group"] or "all",
                row["bucket"],
                f"{row['observed_first']:,}",
                f"{row['observed_last']:,}",
                f"{100 * row['ks']:.1f} points",
                row["offset_first"],
                row["offset_last"],
                f"{100 * row['last_week_covered_by_first_offset']:.1f} %",
            ]
        )
        for row in drift["rows"]
    ]
    return [*lines, ""]


def shown_value(value: float | int) -> str:
    return str(value) if isinstance(value, int) else f"{100 * value:.1f} %"


def breaks_lines(breaks: list[dict], name: str) -> list[str]:
    lines = [
        f"## Where the raw table {name} falls across a band edge (the reader holds the lower "
        "band's value)",
        "",
        *table_head(["group", "bucket", "edge", "output", "below the edge", "above it"]),
    ]
    lines += [
        table_row(
            [
                b["group"],
                b["bucket"],
                b["edge"],
                b["output"],
                shown_value(b["below"]),
                shown_value(b["above"]),
            ]
        )
        for b in breaks
    ]
    return [*lines, ""]


def percent(value: float | None, digits: int = 1) -> str:
    return "missing" if value is None else f"{100 * value:.{digits}f}"


def range_table(rows: list[dict], first: list[str]) -> list[str]:
    lines = table_head(
        [
            *first,
            "pairs",
            "bound covers, %",
            "p6 forecast, %",
            "p6 observed, %",
            "p6 gap, points",
            "p16 forecast, %",
            "p16 observed, %",
            "p16 gap, points",
        ]
    )
    for row in rows:
        lines.append(
            table_row(
                [
                    *(row[name] for name in first),
                    f"{row['pairs']:,}",
                    percent(row["coverage"]),
                    percent(row["p6_forecast"]),
                    percent(row["p6_observed"]),
                    percent(row["p6_gap"]),
                    percent(row["p16_forecast"]),
                    percent(row["p16_observed"]),
                    percent(row["p16_gap"]),
                ]
            )
        )
    return lines


def diagnose_lines(report: dict) -> str:
    bias = report["floor_bias"]
    worst = bias["worst_cell"]
    cover = report["keys_coverage"]
    lines = [
        "# E1 by the feed's delay, the running maximum's bias, coverage per key and per day",
        "",
        report["rows"] + ". Gap = observed minus forecast.",
        "",
        "Tables (body sha256): "
        + "; ".join(f"{name} {sha[:16]}" for name, sha in report["tables"].items())
        + f". Code: {report['code']['commit']}.",
        "",
        "## By the feed's delay in whole minutes, all pairs",
        "",
        *range_table(report["by_range"]["all"], ["range"]),
        "",
        "## By the feed's delay, pairs whose final came after the forecast time",
        "",
        *range_table(report["by_range"]["after_as_of"], ["range"]),
        "",
        "## By minutes ahead and the feed's delay, all pairs",
        "",
        *range_table(report["by_bucket_and_range"], ["bucket", "range"]),
        "",
        "## The running maximum (reader rule 5) on the chance of 6 minutes",
        "",
        f"It changes the chance on {bias['changed_pairs']:,} of {bias['pairs']:,} pairs "
        f"({percent(bias['changed_share'], 2)} %) and raises it by "
        f"{percent(bias['mean_raise'])} points on average. On those pairs the held chance is "
        f"{percent(bias['held_on_changed'])} %, the observed share "
        f"{percent(bias['observed_on_changed'])} %, the raw table "
        f"{percent(bias['raw_on_changed'])} %; Brier there "
        f"{bias['brier_held_on_changed']:.4f} held against {bias['brier_raw_on_changed']:.4f} "
        f"raw, overall {bias['brier_held']:.5f} against {bias['brier_raw']:.5f}.",
        "",
    ]
    if worst:
        lines += [
            f"The largest excess over the observed share in a cell with at least "
            f"{bias['min_changed_pairs_for_a_cell']:,} changed pairs: {worst['group']}, "
            f"{worst['bucket']} minutes ahead, feed delay {worst['range']}: held "
            f"{percent(worst['held'])} %, observed {percent(worst['observed'])} %, raw "
            f"{percent(worst['raw'])} % ({worst['changed_pairs']:,} pairs).",
            "",
        ]
    lines += [
        "## Coverage of the bound per key",
        "",
        f"{cover['keys']} keys: from {percent(cover['lowest']['coverage'])} % "
        f"({cover['lowest']['group']}, {cover['lowest']['bucket']}, {cover['lowest']['band']}, "
        f"{cover['lowest']['observed_pairs']:,} pairs) to {percent(cover['highest']['coverage'])} "
        f"% ({cover['highest']['group']}, {cover['highest']['bucket']}, "
        f"{cover['highest']['band']}, {cover['highest']['observed_pairs']:,} pairs); "
        f"{cover['under_80']} keys under 80 %.",
        "",
        "## Daily coverage of the bound",
        "",
    ]
    for name, entry in report["daily"].items():
        low, high = entry["three_week_interval"]
        lines.append(
            f"- {name}: pooled {percent(entry['pooled'], 2)} %; weekdays "
            f"{percent(entry['weekday'])} % (days {percent(entry['weekday_range'][0])} to "
            f"{percent(entry['weekday_range'][1])}), weekends {percent(entry['weekend'])} % (days "
            f"{percent(entry['weekend_range'][0])} to {percent(entry['weekend_range'][1])}); lag-1 "
            f"autocorrelation of the daily coverage {entry['lag1_autocorrelation']:.2f}; week "
            f"means {', '.join(percent(m) for m in entry['week_means'])}; with the three weeks as "
            f"clusters {percent(low)} to {percent(high)} (plus or minus "
            f"{percent(entry['three_week_half_width'])} points)."
        )
    return "\n".join([*lines, ""])

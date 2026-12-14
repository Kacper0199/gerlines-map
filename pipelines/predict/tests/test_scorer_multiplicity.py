import pytest

from gerlines_predict.scorer import multiplicity


def test_holm_and_benjamini_hochberg_match_the_textbook():
    p = [0.01, 0.04, 0.03, 0.005]
    assert multiplicity.holm(p) == pytest.approx([0.03, 0.06, 0.06, 0.02])
    assert multiplicity.benjamini_hochberg(p) == pytest.approx([0.02, 0.04, 0.04, 0.02])


def cell(label: str, p: float) -> dict:
    return {"cell": {"x": label}, "differences_p": {"m": {"r": {"mae": p, "brier_p6": p}}}}


def test_primary_cells_get_holm_and_the_rest_bh_flags():
    block = {
        "slices": {
            "all": [cell("all", 0.001)],
            "category_group": [cell("regional", 0.01), cell("sbahn", 0.03)],
            "hour": [cell("07", 0.001), cell("08", 0.6)],
        }
    }
    counts = multiplicity.annotate(block)
    assert counts == {
        "comparisons": 10,
        "with_p_value": 10,
        "primary": 4,
        "primary_families": 2,
        "flagged_by_bh": 4,
    }
    regional = block["slices"]["category_group"][0]
    assert regional["differences_holm"]["m"]["r"]["mae"] == pytest.approx(0.02)
    assert block["slices"]["hour"][1]["differences_bh"]["m"]["r"]["mae"] is False
    assert block["slices"]["all"][0]["differences_bh"]["m"]["r"]["mae"] is True
    text = multiplicity.line({"b": counts})
    assert text.startswith("This report holds 10 paired comparisons")

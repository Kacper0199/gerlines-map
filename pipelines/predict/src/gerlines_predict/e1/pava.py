"""Weighted isotonic regression by pool adjacent violators, on integer counts.

E1 version 2 makes each output non-decreasing in the feed's delay this way, in place of version
1's running maximum: the chances on the Brier loss (a pooled block's value is its pooled share,
which weights every key by its questions) and the bound on the pinball loss at 0.8 (a pooled
block's value is the lower 0.8 quantile of its pooled final delays). Both are the solutions of
isotonic regression under their loss (Robertson, Wright and Dykstra 1988, chapter 1), and a pooled
block's value always lies between the values of the blocks it joins. Comparisons and quantiles use
integers only, so a rerun and another language give the same blocks.

Before pooling, keys with too few runs are joined to a neighbour (:func:`join_thin`), so every
value stands on at least ``min_runs`` runs.
"""

from collections.abc import Sequence

import numpy as np

BOUND_SHARE = (4, 5)


def join_thin(runs: Sequence[int], min_runs: int) -> list[list[int]]:
    """Blocks of consecutive positions such that every block holds ``min_runs`` runs, unless
    there is one block: while a block holds fewer, the block with the fewest runs (the first on
    ties) is joined to its neighbour with fewer runs (the lower on ties)."""
    blocks = [[index] for index in range(len(runs))]
    totals = [int(value) for value in runs]
    while len(blocks) > 1 and min(totals) < min_runs:
        thin = totals.index(min(totals))
        if thin == 0:
            other = 1
        elif thin == len(blocks) - 1:
            other = thin - 1
        else:
            other = thin - 1 if totals[thin - 1] <= totals[thin + 1] else thin + 1
        low, high = sorted((thin, other))
        blocks[low : high + 1] = [blocks[low] + blocks[high]]
        totals[low : high + 1] = [totals[low] + totals[high]]
    return blocks


def pooled_shares(top: Sequence[int], bottom: Sequence[int]) -> list[tuple[int, int, list[int]]]:
    """Pool adjacent violators of the shares ``top / bottom`` (every ``bottom`` positive): the
    pooled blocks in order as ``(top, bottom, positions)``, their shares non-decreasing."""
    stack: list[tuple[int, int, list[int]]] = []
    for index, (t, b) in enumerate(zip(top, bottom, strict=True)):
        current = (int(t), int(b), [index])
        while stack and stack[-1][0] * current[1] > current[0] * stack[-1][1]:
            t0, b0, p0 = stack.pop()
            current = (t0 + current[0], b0 + current[1], p0 + current[2])
        stack.append(current)
    return stack


def lower_quantile(histogram: np.ndarray, share: tuple[int, int] = BOUND_SHARE) -> int:
    """The smallest index ``y`` with at least ``share`` of the histogram's count at or under it:
    ``bottom * cumulative[y] >= top * total``."""
    top, bottom = share
    total = int(histogram.sum())
    cumulative = np.cumsum(histogram)
    return int(np.argmax(bottom * cumulative >= top * total))


def pooled_quantiles(
    histograms: Sequence[np.ndarray], share: tuple[int, int] = BOUND_SHARE
) -> list[tuple[int, np.ndarray, list[int]]]:
    """Pool adjacent violators of the lower quantiles of ``histograms`` (each with a positive
    count, all on one grid): the pooled blocks in order as ``(quantile index, histogram,
    positions)``, their quantiles non-decreasing."""
    stack: list[tuple[int, np.ndarray, list[int]]] = []
    for index, histogram in enumerate(histograms):
        merged = np.asarray(histogram, dtype=np.int64)
        current = (lower_quantile(merged, share), merged, [index])
        while stack and stack[-1][0] > current[0]:
            _, h0, p0 = stack.pop()
            merged = h0 + current[1]
            current = (lower_quantile(merged, share), merged, p0 + current[2])
        stack.append(current)
    return stack

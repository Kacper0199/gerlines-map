"""Cluster bootstrap over whole service days (or trips as a second view).

A draw resamples a cell's clusters with replacement and re-adds their sums, so every score of
the cell and every paired difference to a reference come from the same draw. Draw ``r`` takes its
indices from ``polars`` sampling with seed ``seed + r``; for a given number of clusters these are
the indices the existing backtest and shadow check used, so their intervals are reproduced. The
interval is the percentile one, with the cut indices of those modules.
"""

from collections.abc import Iterator
from functools import lru_cache

import numpy as np
import polars as pl

REPLICATES = 2000
SEED = 20261108
BLOCK = 256
CACHED_CELLS = 4_000_000


def indices(clusters: int, seed: int) -> np.ndarray:
    return (
        pl.Series("i", np.arange(clusters, dtype=np.int64))
        .sample(n=clusters, with_replacement=True, seed=seed)
        .to_numpy()
    )


def weight_block(clusters: int, start: int, stop: int, seed: int) -> np.ndarray:
    weights = np.zeros((stop - start, clusters), dtype=np.float64)
    for row, replicate in enumerate(range(start, stop)):
        weights[row] = np.bincount(indices(clusters, seed + replicate), minlength=clusters)
    return weights


@lru_cache(maxsize=8)
def all_weights(clusters: int, replicates: int, seed: int) -> np.ndarray:
    """Every draw's cluster counts; cached, as most cells of a day-cluster run share a count."""
    weights = weight_block(clusters, 0, replicates, seed)
    weights.flags.writeable = False
    return weights


def weights(clusters: int, replicates: int = REPLICATES, seed: int = SEED) -> Iterator[np.ndarray]:
    """The draws' cluster counts in blocks of rows (whole and cached when small)."""
    if clusters * replicates <= CACHED_CELLS:
        yield all_weights(clusters, replicates, seed)
        return
    for start in range(0, replicates, BLOCK):
        yield weight_block(clusters, start, min(start + BLOCK, replicates), seed)


def draws(sums: np.ndarray, replicates: int = REPLICATES, seed: int = SEED) -> np.ndarray:
    """Re-added sums per draw (``replicates`` by statistics) of a clusters by statistics matrix."""
    values = sums.astype(np.float64)
    return np.vstack([block @ values for block in weights(sums.shape[0], replicates, seed)])


def cut(replicates: int, level: float) -> tuple[int, int]:
    tail = (1 - level) / 2
    return int(tail * replicates), int((1 - tail) * replicates) - 1


def interval(values: np.ndarray, level: float = 0.95) -> tuple[float | None, float | None]:
    """The percentile interval of draws; none when a draw is undefined."""
    if values.size == 0 or np.isnan(values).any():
        return (None, None)
    ordered = np.sort(values)
    low, high = cut(values.size, level)
    return (float(ordered[low]), float(ordered[high]))

"""Fixed-b critical values of the Bartlett-kernel t statistic (Kiefer and Vogelsang 2005), by
simulating its limiting distribution.

Under fixed-b asymptotics (bandwidth ``M = b * T`` with ``b`` held fixed) the t statistic of a mean
with the Bartlett long-run variance ``gamma_0 + 2 * sum_{j < M} (1 - j / M) * gamma_j`` (each
autocovariance divided by ``T``, as ``intervals.long_run_variance`` does) converges to a
distribution that depends on ``b`` only. It is simulated here with Gaussian white noise of length
``T = 1000`` (the discretised Brownian motion), ``PATHS`` paths, seed ``SEED``, on ``b = 0.01`` to
``0.50`` by 0.01 and 0.6 to 1.0; the quantiles of ``|t|`` are fitted per level by a quartic in ``b``
whose constant is the normal quantile (Kiefer and Vogelsang fit a cubic of the same form). The
scorer's lag 3 is the bandwidth ``M = 4`` (weights ``1 - j / 4``), so ``b = 4 / C`` for ``C`` days.

Check against the source: ``PUBLISHED`` is the 97.5 % row of Table I of Kiefer and Vogelsang,
"A New Asymptotic Theory for Heteroskedasticity-Autocorrelation Robust Tests", CAE Working Paper
05-08, Cornell, January 2005, page 24 (Bartlett kernel, 50,000 replications of 1,000 deviates;
analytical at ``b = 1``); the script prints the difference at every published ``b``.

Usage: ``uv run python scripts/fixed_b_table.py [paths] > scripts/fixed_b_table.txt``; it also
writes ``scripts/fixed_b_table.json`` (the simulated quantiles and the fitted coefficients;
``pnpm exec biome format --write`` reflows it to the repository's style).
"""

import json
import sys
from pathlib import Path
from statistics import NormalDist

import numpy as np

SEED = 20261113
LENGTH = 1000
PATHS = int(sys.argv[1]) if len(sys.argv) > 1 else 1_000_000
CHUNK = 4000
BANDWIDTHS = np.array([*range(10, 501, 10), 600, 700, 800, 900, 1000])
DEGREE = 4
PUBLISHED = dict(
    zip(
        [round(0.02 * i, 2) for i in range(1, 51)],
        [
            2.018,
            2.072,
            2.125,
            2.179,
            2.235,
            2.296,
            2.355,
            2.417,
            2.481,
            2.553,
            2.617,
            2.678,
            2.736,
            2.805,
            2.878,
            2.930,
            2.999,
            3.067,
            3.129,
            3.192,
            3.253,
            3.318,
            3.382,
            3.447,
            3.514,
            3.567,
            3.636,
            3.684,
            3.740,
            3.783,
            3.834,
            3.880,
            3.934,
            3.995,
            4.054,
            4.101,
            4.153,
            4.208,
            4.260,
            4.312,
            4.367,
            4.417,
            4.470,
            4.524,
            4.568,
            4.617,
            4.664,
            4.713,
            4.764,
            4.771,
        ],
        strict=True,
    )
)
LEVELS = (
    0.5,
    0.6,
    0.7,
    0.8,
    0.85,
    0.9,
    0.925,
    0.95,
    0.96,
    0.97,
    0.975,
    0.98,
    0.985,
    0.99,
    0.995,
    0.999,
)
OUT = Path(__file__).with_suffix(".json")


def statistics(rng: np.random.Generator, paths: int) -> np.ndarray:
    """|t| of ``paths`` white-noise series for every bandwidth (paths by bandwidths)."""
    x = rng.standard_normal((paths, LENGTH))
    mean = x.mean(axis=1, keepdims=True)
    centred = x - mean
    spectrum = np.fft.rfft(centred, n=2 * LENGTH, axis=1)
    gamma = np.fft.irfft(spectrum * spectrum.conj(), n=2 * LENGTH, axis=1)[:, :LENGTH] / LENGTH
    lags = np.arange(LENGTH)
    plain = np.cumsum(gamma[:, 1:], axis=1)
    weighted = np.cumsum(gamma[:, 1:] * lags[1:], axis=1)
    out = np.empty((paths, BANDWIDTHS.size), dtype=np.float32)
    for column, bandwidth in enumerate(BANDWIDTHS):
        upto = bandwidth - 2
        omega = gamma[:, 0].copy()
        if upto >= 0:
            omega += 2 * plain[:, upto] - 2 * weighted[:, upto] / bandwidth
        out[:, column] = np.sqrt(LENGTH) * np.abs(mean[:, 0]) / np.sqrt(np.maximum(omega, 1e-300))
    return out


def main() -> None:
    rng = np.random.default_rng(SEED)
    parts = []
    done = 0
    while done < PATHS:
        size = min(CHUNK, PATHS - done)
        parts.append(statistics(rng, size))
        done += size
    values = np.concatenate(parts)
    b = BANDWIDTHS / LENGTH
    simulated = {level: np.quantile(values, level, axis=0) for level in LEVELS}
    fitted = {}
    print(
        f"paths {PATHS}, T {LENGTH}, seed {SEED}; "
        "|t| quantiles fitted by c(b) = z + a1 b + ... + a4 b^4"
    )
    print("level | z | a1 | a2 | a3 | a4 | largest residual on b <= 0.5 | largest residual")
    design = np.column_stack([b**power for power in range(1, DEGREE + 1)])
    for level, quantiles in simulated.items():
        z = NormalDist().inv_cdf(0.5 + level / 2)
        coefficients, *_ = np.linalg.lstsq(design, quantiles - z, rcond=None)
        residual = quantiles - z - design @ coefficients
        fitted[level] = [z, *map(float, coefficients)]
        print(
            f"{level} | {z:.4f} | "
            + " | ".join(f"{c:.4f}" for c in coefficients)
            + f" | {np.abs(residual[b <= 0.5]).max():.4f} | {np.abs(residual).max():.4f}"
        )
    print(
        "b | published 97.5 % (Table I) | simulated |t| quantile 0.95 | fitted "
        "| simulated minus published"
    )
    differences = []
    for x, published in PUBLISHED.items():
        index = int(np.argmin(np.abs(b - x)))
        if abs(b[index] - x) > 1e-9:
            continue
        fit = sum(c * x**power for power, c in enumerate(fitted[0.95]))
        differences.append((x, simulated[0.95][index] - published))
        gap = simulated[0.95][index] - published
        print(f"{x:.2f} | {published:.3f} | {simulated[0.95][index]:.4f} | {fit:.4f} | {gap:+.4f}")
    small = [d for x, d in differences if x <= 0.2]
    every = [d for _, d in differences]
    print(
        f"simulated minus published: mean {np.mean(small):+.4f}, largest "
        f"{max(map(abs, small)):.4f} on b <= 0.2; mean {np.mean(every):+.4f}, largest "
        f"{max(map(abs, every)):.4f} on all"
    )
    OUT.write_text(
        json.dumps(
            {
                "seed": SEED,
                "length": LENGTH,
                "paths": PATHS,
                "b": [float(x) for x in b],
                "levels": list(LEVELS),
                "simulated": {
                    str(k): [round(float(x), 5) for x in v] for k, v in simulated.items()
                },
                "fitted": {str(k): [round(c, 5) for c in v] for k, v in fitted.items()},
            },
            indent=1,
        )
        + "\n"
    )


if __name__ == "__main__":
    main()

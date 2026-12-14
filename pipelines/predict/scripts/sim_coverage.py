"""Coverage of nominal 95 % intervals for a ratio score over C days with AR(1) day effects, using
the scorer's own functions (daily score sd 0.06, 100,000
pairs a day, within-day sd 1.5)."""

import math
import sys

import numpy as np

from gerlines_predict.scorer import bootstrap, intervals

SIMS = int(sys.argv[1]) if len(sys.argv) > 1 else 2000
MU = 1.9
SD_DAY = 0.06
PER_DAY = 100_000
WITHIN = 1.5
REPLICATES = 1000


def ar1(rng, n, rho, sd):
    u = np.empty(n)
    u[0] = rng.normal(0, sd)
    for i in range(1, n):
        u[i] = rho * u[i - 1] + rng.normal(0, sd * math.sqrt(1 - rho * rho))
    return u


print(f"{SIMS} simulated windows; daily sd {SD_DAY}, {PER_DAY:,} pairs a day; nominal 95 %")
print(
    "days | lag-1 | Newey-West fixed-b lag 3 (decides) | block bootstrap 7 days "
    "| Newey-West t on C - 1 df | independent days"
)
for days in (20, 30, 60):
    for rho in (0.0, 0.4, 0.8):
        rng = np.random.default_rng(7000 + days + int(rho * 10))
        hits = np.zeros(4)
        widths = np.zeros(4)
        block = intervals.block_weights(days, REPLICATES, bootstrap.SEED)
        for _ in range(SIMS):
            daily = (
                MU + ar1(rng, days, rho, SD_DAY) + rng.normal(0, WITHIN / math.sqrt(PER_DAY), days)
            )
            sums = np.column_stack([np.full(days, PER_DAY, dtype=np.float64), daily * PER_DAY])
            estimate = sums[:, 1].sum() / sums[:, 0].sum()
            loo = intervals.without_each_day(sums)
            spans = [intervals.newey_west(estimate, loo[:, 1] / loo[:, 0], 0.95)]
            drawn = block @ sums
            spans.append(bootstrap.interval(drawn[:, 1] / drawn[:, 0], 0.95))
            pseudo = intervals.pseudo_values(estimate, loo[:, 1] / loo[:, 0])
            error = math.sqrt(intervals.long_run_variance(pseudo) / days)
            half = intervals.t_quantile(0.975, days - 1) * error
            spans.append((estimate - half, estimate + half))
            weights = rng.multinomial(days, np.full(days, 1 / days), size=REPLICATES)
            drawn = weights @ sums
            spans.append(bootstrap.interval(drawn[:, 1] / drawn[:, 0], 0.95))
            for i, (low, high) in enumerate(spans):
                hits[i] += low <= MU <= high
                widths[i] += high - low
        cover = " | ".join(f"{100 * h / SIMS:.1f} %" for h in hits)
        print(f"{days} | {rho:.1f} | {cover}")

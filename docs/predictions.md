# Delay predictions B0 and B1 (WP-7.5)

The train card shows, for the stops ahead of a running train, the arrival delay that history makes
likely, labelled as a forecast and never as a measurement. This page defines the models, the
backtest that decides where they ship, its results and the served table. Code:
[pipelines/predict](../pipelines/predict/README.md), `apps/api/src/predictions`,
`apps/web/src/components/train/forecast`. Architecture section 10: B0 and B1 ship with statistics.
What follows them is designed in [forecasting.md](forecasting.md): the scorer (section Scorer below), the feed's
error table E1, and boosted models later and only where they beat E1; weather against delay is
[weather-delay.md](weather-delay.md). Every model around the feed is judged against the feed plus one error table
per minutes-ahead bucket (D-096), not against B0.

## Question and decision

Which of three forecasts of the arrival delay at a later stop is closest to what happened, given the
delay a train has when it leaves its current stop, and at which horizons does the card show B1?

- **Zero**: the train arrives on time (0 minutes) everywhere ahead. A floor, not a candidate.
- **B0, persistence**: the delay at the current stop carries to every stop ahead unchanged.
- **B1, historical quantiles**: for the train number and the stop ahead, the empirical median and
  80th percentile from history of trains that left a stop in the same delay band.

## Definitions

- **Pair.** The moment a train leaves served stop `i` with a known delay, and a later served stop
  `j` of the same run with a known arrival delay. Cancelled stops are removed from the run before
  counting, so **stops ahead** `k = j - i` counts served stops. **Minutes ahead** is the planned
  arrival at `j` minus the planned departure at `i`. Pairs reach up to 30 stops ahead.
- **Current delay** `d_i`: the departure delay at `i`, else its arrival delay; **target** `d_j`: the
  arrival delay at `j`. Both in whole minutes as IRIS gives them (seconds rounded down in the API).
- **Delay band** of `d_i`: on time (0 or less, early included), 1 to 5, 6 to 15, over 15 minutes.
- **Horizon bucket** of `k`: 1, 2 to 3, 4 to 7, 8 or more stops ahead.
- **B1 levels**, most specific first, each keyed also by band and horizon bucket:
  1. train: category, train number, EVA number of `j`;
  2. stop: category, EVA number of `j` (every train of that category at that stop);
  3. category.
  A level answers when its key holds at least 20 **runs** in the training window: distinct service
  days and runs, not pairs, as one run gives a key up to 23 pairs at 8 or more stops ahead (the
  category level answers with any count). The horizon bucket is part of the keys at every level because
  the change from the current delay grows with distance; without it the train level pooled
  1-stop and 10-stop changes and lost to B0 one stop ahead in the first trial (smoke run on two days,
  MAE 0.64 against 0.61).
- **B1 variants.** `level`: quantiles of `d_j` itself. `change`: quantiles of `d_j - d_i`, added to
  the current delay; the point forecast is `d_i + median(d_j - d_i)`, the upper bound
  `d_i + p80(d_j - d_i)`. Both are empirical quantiles of the arrival delay given the band; the
  second keeps the delay within the band.
- **Quantile**: the lower empirical one, the smallest whole minute whose cumulative share reaches
  0.5 or 0.8, exact from counts per minute (values clipped to minus 120 and 899 minutes).

## Backtest

Data: the converted piebro months (docs/history.md), 2025-11 to 2026-10, rail categories only
(rail replacement buses left out), no database. Strict time split: each test month is predicted by
tables built from the three months right before it only; nothing of the test month or later reaches
them. Test months 2026-02 to 2026-10 (nine folds) for `change`; the `level` variant on the last
three folds, 2026-08 to 2026-10 (time). Each run streams day by day in memory with
`POLARS_MAX_THREADS=3` and writes only its sums; the first change run peaked at 2.48 GB RSS, the
fixed code (sort-based merge and ranking, train level in 3 shards) at 1.19 to 1.26 GB, and its
2026-10 fold gave sums identical to the first run. Counting runs per key beside the histograms
raised the peak to 1.98 GB RSS for the nine folds, just under the 2 GB cap.

Metrics per horizon, over every pair of the test months: mean absolute error (MAE) of the point
forecast in minutes, the share within 2 and within 5 minutes, and for B1 the calibration of the
80th percentile (share of actual delays at or under it; 80 % is calibrated).

Shipping rule, fixed before the run: the B1 variant with the lower MAE over all common test pairs
is chosen; it ships at a stops-ahead bin when its MAE is lower than B0's in every test month and the
95 % interval of the MAE difference B1 minus B0 (2,000 bootstrap draws of test days) lies below zero.
Elsewhere the card shows nothing new: B0 is what the feed's own propagated delays already show.

**Selection on the test folds.** The variant and the shipped horizons are picked from the same folds
whose numbers this page reports; there is no held-out month after the choice. The bias this adds is
negligible here: the choice is between two variants far apart (MAE 2.11 for `level` against 1.65
for `change` on the common folds 2026-08 to 2026-10), and every shipped horizon wins in each of
the nine months by 0.13 to 0.32 minutes with intervals a few hundredths wide. The settings were not
tuned on these folds: the horizon buckets came from the smoke run on 2025-12, outside the test
months, and the window, the minimum of 20 and the bands were fixed before the run (the minimum
counted pairs at first and counts runs since, a correction of what is counted, not a
value tuned on the results). A month held out from
both choices (for example 2026-11 once converted) would remove the bias entirely.

## Results (measured)

Run: `gerlines-predict backtest --window 3 --variants change` over test months 2026-02 to 2026-10,
9 folds, 1,042,050,455 pairs, 273 test days; 39 min on the M1 Pro at 1.98 GB peak RSS (with a
level answering from 20 runs). Every pair got a B1 value; 76.8 to 84.4 % of pairs per
month were answered by the train level, 15.6 to 22.7 % by the stop level, at most 0.6 % by the
category level. MAE over all pairs: zero 3.62, B0 1.87, B1 1.65 minutes.

The first run counted 20 stop pairs instead of 20 runs (one run gives a key up to 23 pairs at 8 or
more stops ahead, so a key could rest on one day). Counting runs moves pairs from the train to the
stop level (train level 87.1 to 91.2 % before) and costs 0.004 minutes of MAE overall (1.643
before, 1.647 now), at most 0.010 in one bin (3 stops ahead, 1.061 to 1.070); one stop ahead is
unchanged, as one run gives a key one pair there. Every bin still wins in every month and the
shipped horizons are the same, 1 to 30 stops ahead.

MAE per test month, B0 against B1 (minutes): 2026-02 1.813 and 1.585, 03 1.793 and 1.562, 04 1.763
and 1.537, 05 1.873 and 1.640, 06 2.073 and 1.839, 07 1.930 and 1.712, 08 1.866 and 1.655, 09 1.900
and 1.665, 10 1.834 and 1.633. B1 is lower in every month at every stops-ahead bin.

| stops ahead | pairs | MAE zero | MAE B0 | MAE B1 | within 2 zero | within 2 B0 | within 2 B1 | within 5 zero | within 5 B0 | within 5 B1 | B1 p80 cover |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 113,368,599 | 3.24 | 0.61 | 0.48 | 69.9 | 97.2 | 97.5 | 84.4 | 99.2 | 99.2 | 92.9 |
| 2 | 103,854,228 | 3.34 | 0.95 | 0.81 | 69.0 | 93.2 | 94.0 | 83.8 | 97.8 | 98.0 | 90.8 |
| 3 | 94,668,901 | 3.43 | 1.24 | 1.07 | 68.3 | 89.7 | 91.0 | 83.3 | 96.6 | 96.9 | 86.7 |
| 4 to 5 | 163,567,943 | 3.54 | 1.59 | 1.40 | 67.3 | 85.2 | 87.3 | 82.7 | 94.9 | 95.5 | 87.7 |
| 6 to 10 | 281,720,643 | 3.72 | 2.14 | 1.90 | 65.6 | 77.9 | 80.9 | 81.5 | 91.9 | 93.1 | 85.2 |
| 11 to 20 | 233,870,047 | 3.85 | 2.73 | 2.41 | 63.9 | 70.6 | 74.6 | 80.3 | 87.8 | 90.0 | 82.8 |
| 21 to 30 | 51,000,094 | 4.01 | 3.23 | 2.95 | 63.0 | 66.4 | 69.4 | 79.1 | 84.2 | 86.2 | 78.1 |

| minutes ahead | pairs | MAE zero | MAE B0 | MAE B1 | within 2 zero | within 2 B0 | within 2 B1 | within 5 zero | within 5 B0 | within 5 B1 | B1 p80 cover |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 to 15 | 395,859,792 | 2.87 | 0.79 | 0.65 | 71.1 | 95.2 | 95.9 | 85.8 | 98.8 | 98.9 | 90.6 |
| 16 to 30 | 271,192,100 | 3.26 | 1.61 | 1.41 | 67.7 | 82.9 | 85.9 | 83.5 | 95.2 | 95.9 | 86.1 |
| 31 to 60 | 258,595,002 | 3.87 | 2.47 | 2.21 | 63.8 | 71.3 | 75.2 | 80.1 | 89.3 | 91.1 | 82.9 |
| 61 to 120 | 99,752,773 | 5.63 | 4.14 | 3.74 | 55.0 | 57.2 | 61.1 | 71.9 | 78.2 | 81.7 | 79.5 |
| over 120 | 16,650,788 | 11.13 | 8.86 | 8.05 | 42.2 | 40.2 | 42.4 | 57.6 | 60.1 | 63.6 | 76.9 |

| current delay | pairs | MAE zero | MAE B0 | MAE B1 | within 2 zero | within 2 B0 | within 2 B1 | within 5 zero | within 5 B0 | within 5 B1 | B1 p80 cover |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| on time | 368,829,820 | 1.35 | 1.35 | 1.17 | 86.6 | 86.5 | 89.4 | 94.6 | 94.5 | 95.9 | 87.2 |
| 1 to 5 | 531,362,637 | 2.46 | 1.78 | 1.55 | 68.4 | 83.6 | 85.1 | 90.1 | 94.8 | 95.0 | 86.2 |
| 6 to 15 | 108,397,387 | 9.15 | 3.15 | 2.83 | 8.1 | 62.6 | 68.1 | 24.2 | 83.6 | 87.0 | 84.0 |
| over 15 | 33,460,611 | 29.06 | 4.87 | 4.57 | 1.1 | 55.8 | 57.5 | 1.9 | 75.1 | 77.1 | 82.8 |

| stops ahead | MAE B1 minus B0 | 95 % interval | days | B1 lower every month | ships |
| --- | --- | --- | --- | --- | --- |
| 1 | -0.130 | -0.131 to -0.128 | 273 | yes | yes |
| 2 | -0.140 | -0.142 to -0.137 | 273 | yes | yes |
| 3 | -0.170 | -0.172 to -0.168 | 273 | yes | yes |
| 4 to 5 | -0.189 | -0.193 to -0.185 | 273 | yes | yes |
| 6 to 10 | -0.240 | -0.246 to -0.233 | 273 | yes | yes |
| 11 to 20 | -0.323 | -0.331 to -0.313 | 273 | yes | yes |
| 21 to 30 | -0.281 | -0.288 to -0.273 | 273 | yes | yes |


The `level` variant (quantiles of the arrival delay itself, no current delay added), test months
2026-08 to 2026-10, the same 347,314,649 pairs, run with the first count of 20 pairs: MAE 2.11 against B0 1.87 and the change variant
1.65. It loses to B0 up to 10 stops ahead (1.37 against 0.62 one stop ahead) and wins only from
11 stops on (2.61 against 2.72), because a band of 6 to 15 minutes hides where in the band the
train is. The rule therefore picks `change`.

| stops ahead | MAE B0 | MAE B1 level | B1 level minus B0, 95 % interval |
| --- | --- | --- | --- |
| 1 | 0.62 | 1.37 | +0.726 to +0.774 |
| 2 | 0.96 | 1.57 | +0.582 to +0.623 |
| 3 | 1.25 | 1.72 | +0.446 to +0.482 |
| 4 to 5 | 1.60 | 1.94 | +0.326 to +0.356 |
| 6 to 10 | 2.15 | 2.28 | +0.114 to +0.140 |
| 11 to 20 | 2.72 | 2.61 | -0.130 to -0.096 |
| 21 to 30 | 3.19 | 3.02 | -0.195 to -0.157 |

**Decision.** B1 (change variant) ships at every horizon from 1 to 30 stops ahead: its MAE is lower
than B0's in each of the nine test months and the bootstrap intervals lie well below zero (0.13 to
0.32 minutes better). It is also closer within 2 and 5 minutes at every horizon. Its 80th
percentile covers 92.9 % of arrivals one stop ahead (too wide, because whole minutes tie many
values at the bound) and 78.1 to 90.8 % further out, so the upper bound reads as 8 in 10 under
it, a little fewer at 21 to 30 stops. B2 is not built here.

## Served table

`gerlines-predict table` builds the chosen variant from the latest three months (2026-08 to
2026-10) and writes gzipped JSON (format 2) to `data/predictions/` (git-ignored, like every data
artefact). Each level is four columns sorted by the packed key: `key` (category, train number, EVA
number minus 8,000,000, band and horizon bucket in one integer below 2^48, the packing in
`meta.key`), `runs`, `median` and `p80`; `meta` adds `minRuns`, the stops-ahead values that shipped,
the band and horizon edges, the training months and the source. A train or stop row is kept only
when it has at least 20 runs and its answer differs from what the next level would give, so the
API's lookup answers every key as the full table (tested). The level and run count the card reports
are those of the level that gives the answer: where a train row was pruned because the stop level
gives the same median and p80, the card says Trains of this kind here although this train alone has
20 or more runs with that answer. The forecast is the same either way; only the caption names the
coarser level. The API reads it from `PREDICTION_TABLE` (absolute path) at
start into typed arrays and finds keys by binary search; without it details carry
`forecast: null`.

Measured for `data/predictions/b1-2026-08-2026-10.json.gz` (format 2, sha256 `356d544cb4ce9338…`):
7,753,906 bytes, 42,460,038 bytes of JSON; 1,729,687 train rows (of 7,901,217 keys
before pruning; 2,339,851 when 20 pairs sufficed), 84,890 stop rows (of 129,664), 96 category rows;
built in 231 s at 1.68 GB RSS.

**Memory for the deploy sizing (measured, Node 24 on the M1 Pro).** Loading the table takes 0.48 s
and leaves 13 MB of JavaScript heap and 28 MB of typed arrays, but the process peaks at 529 MB RSS
while it parses the JSON and stays at about 415 MB RSS after a full garbage collection (a bare Node
process with zod is at 60 MB), as V8 and the allocator keep the pages of the parsed arrays. Size the
API host for about 470 MB more than the API needs without `PREDICTION_TABLE`, and keep the table
load at start, before traffic. The table is read once and not reloaded: a new table needs an API
restart. If the host is tight, a binary column file (keys as 64-bit floats, runs as 32-bit, the
quantiles as 16-bit integers, about 28 MB uncompressed) read straight into the typed arrays would
remove the parse peak; that is a format change of the writer, the reader and the fixture, left
for later because the numbers above fit a host with 1 GB or more.

Rebuild:

```sh
uv run gerlines-predict table --converted data/backfill/piebro --first 2026-08 --last 2026-10 \
  --report <backtest folder>/backtest.json --shards 3 --out data/predictions/b1-2026-08-2026-10.json.gz
```

Licence: derived from piebro/deutsche-bahn-data (CC BY 4.0), data from Deutsche Bahn; the table's
`meta.source.attribution` is "Deutsche Bahn train data, collected and processed by piebro, data from
Deutsche Bahn", and the card names the source in the reader's language (message
`predict_attribution_piebro`; another source shows the attribution the table carries) with the licence. The test fixture cut from the table (`apps/api/test/fixtures/b1-table-sample.json`, by
`pipelines/predict/scripts/cut_fixture.py`) and its snapshot carry the same licence in REUSE.toml.

## In the API and on the card

`TrainDetail.forecast` (additive, nullable): from the last passed stop (`progress.lastPassedIndex`)
and its delay (departure, else arrival, in whole minutes truncated toward zero as the card counts them,
D-092; the change variant adds its change to that minute, D-145, and only the table's band lookup keeps the
minute rounded down the table was trained on), for each later served stop
with a planned arrival and an EVA number (from the search index) at a shipped horizon: the stop
index, stops ahead, expected delay, upper delay (p80), the level and its run count. Null when the train
has passed no stop, has no delay there, has no numeric train number, a category the table does not
know (buses, urban), or when no stop qualifies. The card shows up to five of these stops with all
stops open and in the expanded phone sheet: the stop, the expected delay and the p80 as 8 in 10
under it, the level (this train, trains of this kind here, trains of this kind) and a provenance
line (forecast, not measured, the four delay ranges the runs are matched by, method, training
months, source and licence). Its strings load with the lazy card chunk (`@gerlines/i18n/predict`),
not with the entry.

**Anchored on the feed (D-065).** Where the train's realtime feed predicts the stop's
arrival (`predictedArrival` and `arrivalDelaySeconds` set, provenance `realtime`), the expected
delay is the feed's in whole minutes truncated toward zero, and the upper delay adds B1's spread for that
stop's key and horizon (p80 minus median of the same lookup, whose level and runs the stop keeps).
Each stop carries `basis`: `feed_plus_spread` there, `b1` where the feed has no prediction and
both values are B1's as above; a stop without `basis` predates the rule and is `b1`. The card then
titles the block Forecast with a range from history, captions such a stop Live forecast, spread of
this train (or of trains of this kind here, of trains of this kind), and its provenance line says
the typical value is the arrival delay the live data from the feed predicts and the bound adds the
spread of the runs in the same delay range; when the bases mix, it adds that at stops without a
live forecast both values come from those runs. A block of B1 stops only reads as before.

## Live shadow check

**Question.** On our own recorded realtime, does the card's B1 forecast beat the forecast the feed
itself sends at the same moment, and does its 80th percentile hold, before any calibration is
quoted? The backtest above could not answer this: piebro has no forecast history.

**Data.** A replay database (read only): realtime of 2026-11-06 23:00 UTC to
2026-11-07 13:29 UTC from `delfi-gtfs-rt` and `gtfsde-rt`, 1.47 million rows of
`stop_event_forecast` and the live finals of `stop_event`. 2026-11-07 is a Saturday; this is one
morning of one day.

**Method.** At 39 instants, every 15 minutes from 03:00 to 12:30 UTC (04:00 to 13:30 local),
`pipelines/predict/scripts/shadow_details.ts` builds each running train's detail as of the instant
with the live service's own code (`DetailRepository` in history mode and `buildAll`, the path of
`live detail render`) and runs the API's `forecastOf` on it with the served table
`b1-2026-08-2026-10.json.gz`, EVA numbers from `stop_place`. That is what the card would have
shown, with one difference: offline there is no engine tick, so progress comes from the predicted
times (`progressAt`). For every served stop up to 30 ahead of the last passed stop it keeps the
feed's predicted arrival delay at that instant (the chosen source, one source per train as on the
card) and B1's expected delay and p80. `gerlines-predict shadow` joins the live final arrival of
the same source and stop and scores a pair when that final is later than the instant. The three
forecasts:

- **B0**: the current delay at the last passed stop, rounded down to whole minutes;
- **B1**: the API's expected delay, B0 plus the median change;
- **feed**: the predicted arrival delay the source carried for that stop at the instant.

The final and the feed's forecast are rounded down to whole minutes like the current delay (the
table's convention); a variant in seconds is reported below. Intervals are 95 % percentile
intervals of 2,000 bootstrap draws of trip instances, since one run gives pairs at many instants
and stops. Run: 63,928 train states of 14,303 trip instances; 343,332 pairs with a live final after
the instant; B1 answers 85.7 to 92.9 % of them and the feed 99.9 %; **313,863 pairs of 12,184 trip
instances** have all three and are compared below. 64 s for the details (637 MB RSS), 7 s for the
scores (1.39 GB RSS).

### Results (measured)

| stops ahead | pairs | trips | MAE B0 | MAE B1 | MAE feed | within 2 B0 | within 2 B1 | within 2 feed | within 5 B0 | within 5 B1 | within 5 feed | B1 p80 cover |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 39,435 | 11,969 | 1.01 | 1.00 | 0.49 | 91.6 | 91.8 | 95.9 | 97.0 | 97.1 | 98.7 | 81.7 |
| 2 | 35,340 | 11,401 | 1.30 | 1.26 | 0.85 | 87.9 | 88.6 | 91.8 | 95.7 | 95.9 | 97.5 | 84.2 |
| 3 | 31,501 | 10,666 | 1.45 | 1.40 | 1.08 | 85.2 | 86.4 | 89.0 | 94.8 | 95.1 | 96.3 | 80.7 |
| 4 to 5 | 52,105 | 10,142 | 1.64 | 1.58 | 1.33 | 82.3 | 83.5 | 85.8 | 93.6 | 94.2 | 94.9 | 84.5 |
| 6 to 10 | 83,406 | 8,530 | 1.86 | 1.79 | 1.62 | 78.6 | 80.0 | 81.5 | 92.3 | 93.2 | 93.1 | 85.2 |
| 11 to 20 | 60,270 | 5,001 | 2.00 | 1.89 | 1.82 | 75.7 | 78.1 | 78.2 | 91.5 | 92.9 | 91.8 | 86.9 |
| 21 to 30 | 11,806 | 1,470 | 1.99 | 1.93 | 1.83 | 76.6 | 78.8 | 79.6 | 91.9 | 92.8 | 92.3 | 86.1 |

| stops ahead | B1 minus feed, 95 % | B1 minus B0, 95 % | p80 minus median | feed plus that spread, cover |
| --- | --- | --- | --- | --- |
| 1 | +0.51 (+0.47 to +0.56) | -0.01 (-0.02 to +0.01) | 0.53 | 88.6 |
| 2 | +0.41 (+0.37 to +0.46) | -0.03 (-0.05 to -0.01) | 1.10 | 86.3 |
| 3 | +0.32 (+0.29 to +0.36) | -0.05 (-0.07 to -0.03) | 1.03 | 81.8 |
| 4 to 5 | +0.25 (+0.22 to +0.28) | -0.06 (-0.08 to -0.03) | 1.74 | 83.8 |
| 6 to 10 | +0.17 (+0.13 to +0.21) | -0.07 (-0.10 to -0.04) | 2.13 | 82.1 |
| 11 to 20 | +0.07 (+0.02 to +0.12) | -0.11 (-0.14 to -0.07) | 2.50 | 82.0 |
| 21 to 30 | +0.10 (-0.02 to +0.21) | -0.06 (-0.12 to +0.00) | 2.25 | 81.7 |

| minutes ahead | pairs | MAE B0 | MAE B1 | MAE feed | B1 p80 cover |
| --- | --- | --- | --- | --- | --- |
| 0 to 15 | 122,500 | 1.14 | 1.12 | 0.74 | 82.7 |
| 16 to 30 | 76,001 | 1.47 | 1.41 | 1.23 | 85.1 |
| 31 to 60 | 76,943 | 1.96 | 1.87 | 1.74 | 85.7 |
| 61 to 120 | 33,524 | 2.75 | 2.65 | 2.51 | 85.8 |
| over 120 | 4,895 | 4.38 | 3.96 | 3.71 | 90.4 |

Minutes ahead count here from the instant to the planned arrival (the backtest counts from the
planned departure at the current stop). By category, stops ahead grouped (pairs, MAE B0, B1, feed,
B1 p80 cover):

| category | 1 | 2 to 3 | 4 to 10 | 11 to 30 |
| --- | --- | --- | --- | --- |
| hsr (121 trips) | 1,254: 3.20 3.20 1.18, 84.8 | 1,670: 4.47 4.20 2.78, 88.3 | 1,261: 6.91 6.19 6.16, 89.8 | 5 pairs |
| ld (46 trips) | 350: 1.87 1.63 0.65, 84.6 | 481: 2.80 2.68 1.59, 89.2 | 562: 3.73 4.58 2.64, 90.2 | 19 pairs |
| night (3 trips) | 38: 15.79 7.89 2.71, 92.1 | 69: 23.38 17.87 5.64, 98.6 | 51: 17.73 10.65 9.27, 100 | none |
| rfast | 11,271: 1.40 1.38 0.73, 78.7 | 18,377: 1.97 1.89 1.41, 79.9 | 34,027: 2.71 2.60 2.31, 84.1 | 11,239: 3.36 3.13 3.00, 88.9 |
| reg | 13,143: 0.87 0.89 0.45, 80.9 | 21,962: 1.20 1.18 0.89, 81.2 | 42,088: 1.73 1.68 1.53, 82.8 | 17,419: 2.44 2.38 2.34, 84.7 |
| sbahn | 13,379: 0.54 0.55 0.25, 84.7 | 24,282: 0.76 0.76 0.52, 85.3 | 57,522: 1.12 1.08 0.90, 86.8 | 43,394: 1.47 1.39 1.31, 87.1 |

By current delay (MAE B0, B1, feed; B1 p80 cover): on time 1.27, 1.26, 1.07, 85.3 %; 1 to 5 minutes
1.84, 1.74, 1.49, 83.8 %; 6 to 15 minutes 3.84, 3.55, 2.87, 79.5 %; over 15 minutes 6.18, 5.71,
4.35, 79.9 %. By source: DELFI (238,154 pairs) 1.47, 1.40, 1.19; gtfs.de (75,709) 2.18, 2.16, 1.81.
The feed wins where its prediction for the stop is explicit (1.65, 1.54, 1.16) and narrowly where it
is propagated from an earlier stop (1.64, 1.61, 1.45). Every model is early on average (mean error
B1 -0.38 to -0.63 minutes, the feed -0.23 at 1 stop ahead to -1.46 at 11 to 20).

**Sensitivity.** In seconds (the final and the feed in seconds, B0 and B1 as shown) the order is the
same at every horizon (MAE B1 1.04 against the feed 0.49 at 1 stop ahead, 2.01 against 1.86 at 21 to
30); the B1 p80 cover drops to 76.0, 80.4, 76.8, 81.2, 82.3, 83.8 and 80.3 % because a final a few
seconds into the minute above the bound now counts as over it, and the feed-anchored bound covers
88.1 to 80.5 % (corrected 2026-11-12: the figures first published here, 86.4 to 78.7 %, came from a
floating-point comparison in the check that dropped pairs lying exactly on the bound, 668 of them at
1 stop ahead; whole seconds give the corrected figures, see section Scorer). Scored against the other source's live final for the same stop (161,021 pairs where
both sources reported), the feed still wins at every horizon (0.47 against B1 0.89 at 1 stop ahead,
1.50 against 1.68 at 21 to 30) and the B1 p80 cover is 81.0 to 87.6 %.

**Train number and category mapping.** Of 14,303 live trip instances, 76 have a category the table
does not hold (`other`) and none in a table category lacks a numeric train number. Of the other
14,227, **81.2 % have train-level rows** under their category and number (hsr 96.2 %, rfast 87.7 %,
sbahn 81.3 %, reg 77.4 %, ld 60.0 % of 60; DELFI 81.6 %, gtfs.de 80.3 %). The 2,679 without rows,
checked against the converted piebro trips of 2026-08 to 2026-10: 886 (6.2 %) ran on fewer than 20
days there (median 13 days: weekend trains, as the run minimum of 20 in three months excludes a train
that runs only on Saturdays); 1,134 (8.0 %) ran on 20 or more days but every key was under 20 runs or
pruned to the coarser level; 659 (4.6 %) never ran under that category and number, 339 of them
under no category at all and 320 under another one. For those 320, the same number stopped at one
of the same stations in piebro's October under another category for 142 trips (1.0 % of all):
live sbahn against piebro reg 66, rfast against reg 37, reg against rfast 19, rfast against sbahn
8, ld against rfast 7, sbahn against rfast 5. Those lose their train level to the stop level of
the wrong category. The mapping itself is therefore sound; the train level misses mostly on the
run minimum and on pruning. Of the answered pairs, the card names the train level for 45.4 %, the
stop level for 30.1 % and the category level for 24.5 % (pruned rows answer as the level they
equal, see Served table).

### Verdict

- **B1 is worse than the feed's own forecast at every horizon from 1 to 20 stops ahead**, by 0.51
  minutes at 1 stop ahead (0.49 against 1.00, interval +0.47 to +0.56), shrinking to 0.07 at 11 to 20
  (+0.02 to +0.12). At 21 to 30 the difference (+0.10) is not distinguishable from zero (-0.02 to
  +0.21). It loses in every category at 1 to 3 stops ahead; it comes within 0.1 minutes only for
  regional trains and S-Bahn from 11 stops on and for hsr at 4 to 10 (6.19 against 6.16). The feed is also closer within 2 minutes everywhere and within
  5 minutes up to 5 stops ahead; B1 is closer within 5 minutes from 6 stops on (93.2 against 93.1,
  92.9 against 91.8, 92.8 against 92.3 %).
- **B1 beats B0 on live data, but by less than in the backtest**: 0.03 to 0.11 minutes at 2 to 20
  stops (intervals below zero), not at 1 stop (-0.01, interval through zero) and borderline at 21 to
  30, against 0.13 to 0.32 on piebro.
- **The p80 holds well enough to say 8 in 10 on the card, not to quote a calibration.** In whole
  minutes, the unit the card shows, 80.7 to 86.9 % of finals are at or under it (backtest 78.1 to
  92.9 %), so the bound is right to a little wide from 4 stops on; in seconds it is 76.0 to 83.8 %.
  hsr and ld sit at about 85 to 90 % on 121 and 46 trips; night trains (3 trips) say nothing. The concern
  that piebro's planned-time fill flatters the cover holds up to 5 stops ahead
  (live 81.7 against 92.9 % at one stop, 84.5 against 87.7 % at 4 to 5), is even at 6 to 10 (85.2
  both) and reverses from 11 stops on (86.9 and 86.1 against 82.8 and 78.1 %).

### Rerun with the card rule (measured)

The same 39 instants, finals and table, with the driver writing B1 from the forecaster run on the
detail without the feed's predictions ahead and the card from the forecaster as served. B1's values
equal the first run's (MAE B1 identical to three decimals in every bin), and the pairs are the same
(343,332 scored, 313,863 common). The card anchors on the feed for 99.89 to 99.97 % of the pairs it
answers; on the common pairs its expected delay is the feed's at every horizon (MAE difference card
minus feed 0.000 in every bin).

| stops ahead | pairs | MAE card | MAE feed | MAE B1 | card minus B1, 95 % | card bound cover | B1 p80 cover | bound minus expected |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 39,435 | 0.49 | 0.49 | 1.00 | -0.51 (-0.56 to -0.47) | 88.6 | 81.7 | 0.53 |
| 2 | 35,340 | 0.85 | 0.85 | 1.26 | -0.41 (-0.46 to -0.37) | 86.3 | 84.2 | 1.10 |
| 3 | 31,501 | 1.08 | 1.08 | 1.40 | -0.32 (-0.36 to -0.29) | 81.8 | 80.7 | 1.03 |
| 4 to 5 | 52,105 | 1.33 | 1.33 | 1.58 | -0.25 (-0.28 to -0.22) | 83.8 | 84.5 | 1.74 |
| 6 to 10 | 83,406 | 1.62 | 1.62 | 1.79 | -0.17 (-0.21 to -0.13) | 82.1 | 85.2 | 2.13 |
| 11 to 20 | 60,270 | 1.82 | 1.82 | 1.89 | -0.07 (-0.12 to -0.02) | 82.0 | 86.9 | 2.50 |
| 21 to 30 | 11,806 | 1.83 | 1.83 | 1.93 | -0.10 (-0.21 to +0.02) | 81.7 | 86.1 | 2.25 |

Two intervals of this table (4 to 5 and 6 to 10 stops) were printed rounded twice until 2026-11-12,
as -0.29 and -0.14; the check's JSON gives -0.2845 and -0.1349, which round to -0.28 and -0.13.

On every pair the card answers (feed or not, 39,460 at 1 stop to 11,810 at 21 to 30) the MAE is
0.49, 0.85, 1.08, 1.33, 1.62, 1.83 and 1.83 and the bound covers 88.5, 86.3, 81.8, 83.8, 82.1, 82.0
and 81.7 %. The stops without a feed prediction are 4 to 79 pairs per bin, too few to judge (MAE 1.1
to 6.5, cover 59 to 85 %). By minutes ahead the bound covers 86.3 % (0 to 15), 83.3 (16 to 30),
81.2 (31 to 60), 80.1 (61 to 120) and 82.6 % (over 120). In seconds (the final in seconds, the card
in whole minutes as shown) it covers 74.0 to 81.9 %; against the other source's finals 82.1 to
89.0 %, with the card's MAE equal to the feed's there too.

### How the card uses this (D-065)

- Where the feed has a prediction for the stop (99.9 % of pairs here), the forecast
  block should not offer B1's expected delay as the forecast, because at every horizon the feed's
  own predicted delay, which the stop list already shows, is as close or closer. Keep the block as
  a range from history anchored on the feed: expected = the feed's predicted delay in whole minutes,
  8 in 10 under = that plus B1's spread (p80 minus median). Measured here, that bound covers 88.6 %
  at 1 stop ahead, 86.3 % at 2 and 81.7 to 83.8 % from 3 to 30 (80.5 to 88.1 % in seconds, 82.1 to
  89.0 % against the other source's finals). It is as tight as B1's own bound (the same spread),
  wider than needed at 1 and 2 stops (88.6 and 86.3 against 81.7 and 84.2 %) and closer to 80 %
  than B1's own bound from 4 stops on. Where the feed has no prediction for a stop, keep B1 as it is. Copy and
  method note would change from current delay plus history to the feed's forecast plus history.
- Repeat the check on weekdays and a full day once the recorder has them in a replay
  database, and on the FV trains, which are few here (121 hsr and 46 ld trips); count the run
  minimum per weekday type before deciding whether weekend trains should get a train level.

### Not verified

- One Saturday morning (04:00 to 13:30 local) of one replay; late-day and weekday patterns, works
  and disruption days are not in it.
- The live final is frozen when the predicted time passes, so the truth is the feed's own
  last prediction for that stop: at one stop ahead the feed is in part scored against itself. The
  check against the other source's final reduces this but does not remove it, as both feeds carry
  DB's prognosis. Against piebro's finals of 2026-10-27 live finals read 15 to 49 seconds earlier.
- Progress offline comes from predicted times, not the engine's tick; the live card's last passed
  stop can differ by one stop around departures.

## Scorer (WP-16.1)

One scorer that every later forecast passes before a number reaches a user ([forecasting.md](forecasting.md)
sections 2, 3, 5, 7 and 10). Code: `pipelines/predict/src/gerlines_predict/scorer/`; commands in the
[package README](../pipelines/predict/README.md). It scores what the serving code answered, against references, with
proper scores, slices, intervals from whole service days and a manifest.

**Input.** Examples: one row per question asked at one as-of instant, under a binding column contract
(`scorer/examples.py`): service day, trip, stop, category, `as_of`, planned arrival, the feed's forecast delay with
the time it was known, the final delay and actual arrival, cancellation and the time it was known; optionally EVA
number, train number, stops
ahead, the current delay with its known time, source and Land, whether the feed already showed the stop cancelled,
when the final became known, the feed or plan value with its flag, whether `as_of` falls in a gap of the crawl and the
Berlin service date. A stop the feed shows cancelled is a certain yes for the feed's chance of 6 and 16
minutes under the default rule. Every report also slices by whether the final was already known at `as_of`, alone
and by minutes ahead: where it was, the feed's value in force is the final itself and the feed is scored against
itself (a quarter of the rows at 5 minutes ahead in the archive sample, 4 % at 180). The forecast-history sample
(WP-16.2) writes this form; the shadow driver's output (`score-shadow`) and the converted piebro days
(`score-piebro`) are adapted to it.

**Questions as code** (`scorer/questions.py`). A question is asked only while open: the stop's final arrival is after
`as_of`, and a cancellation was not yet known (`cancelled_known_at` after `as_of` or unknown; a cancellation known
earlier resolves the example before the forecast). The rule is DB's own: late by 6 minutes means a final delay of 360
seconds or more, late by 16 minutes 960 seconds or more. The late rules are decided on the seconds and do not depend
on how minutes are rounded. Whole minutes are the seconds truncated toward zero, (D-092: -30 s is 0, -90 s is -1, 359 s is 5, 360 s is 6); until then the scorer rounded down, which
gave -1 for -30 s and moved the point errors of early stops. The consequence for every display: a card that shows
minutes must round the same way, or a stop at 330 to 359 seconds reads "+6" while it is not late by 6 minutes. The
table `pipelines/predict/tests/fixtures/minute-rule.json` (seconds, the minute shown, the two late answers, negative
values and the boundaries 359, 360, 959 and 960) is the parity fixture: `wholeDelayMinutes` in `@gerlines/schema/minutes`
is the one function every delay in whole minutes goes through (the card, the boards, the map, the assistant and the
API's forecast), and tests in the schema, the API and the web read the fixture. The API's forecast sends truncated
minutes, adds the change to the truncated start (D-145) and picks the table's band with the current delay rounded
down (`trainedDelayMinutes`), the minute the table was trained on. The scorer's `card` reference reproduces what is
served (truncated start and feed, change on the truncated start); its `b1` stays the method as trained, on the start
rounded down, so the two differ by a minute for an early start that is not a whole number of minutes.

**Changed 2026-12-11 (D-092, D-145), for readers of the API and the assistant.** `TrainForecast.fromDelayMinutes`,
the feed-anchored `expectedDelayMinutes` and the B1 values of the change variant used to round the seconds down, so a
start at -30 s was -1 and the stops ahead were a minute lower; they are now truncated toward zero (-30 s is 0) with
the change added to that start. The assistant's `delayMinutes` used to round half away from zero (90 s was 2,
330 s was 6) and now truncates too (90 s is 1, 330 s is 5). Late trains read the same as before except where the
assistant rounded up; early trains read a minute closer to on time. Recorded answers and scores from before this
date used the old rules. The shadow profile keeps the
rounding down of the frozen check it reproduces. How late (Q1m) resolves to the final arrival delay and is void for a
cancelled or unobserved stop. Late by 6 or 16 minutes (Q1) resolves to yes at 360 or 960 seconds; a cancelled stop
counts by the switch `--cancelled`: `late` (default, the traveller's view) or `void` (DB's punctuality rule). Voids are counted by reason in the manifest, never scored. Delays are
scored in whole minutes truncated toward zero (default; the truth, the feed, feed or plan, B0 and the climatology) or
in seconds.

**Known time** (`scorer/knowntime.py`). Every value must carry a known time at or before `as_of`. A climatology is
known at the latest final arrival in the data it was fitted on; the B1 table, whose file does not record that time,
at the end of the day after its last day, Europe/Berlin (a service day's arrivals ran until 12:55 UTC the next day in
the converted months, so 04:00 the next day was too early, corrected 2026-11-12). A value known later, or a value
without a known time, stops the run with the offending rows; there is no skipping. Times are compared in
milliseconds, the stored precision: a timestamp without a time zone, or one with a part below the millisecond, is
refused. The check only sees the times producers write. A file whose feed values all carry `as_of` as their known
time is refused (the contract asks for the time the value was observed), and every manifest says per column whether
the check proved anything: it proves nothing for the shadow profile (the driver writes the instant as the known time
of every value) and for the current delay of piebro windows (the adapter derives `as_of` from it). As a check on the
values themselves, every report carries a leak alarm: per minutes-ahead bucket, among open questions whose final is
6 minutes or more late and that hold a feed value, the share where the feed equals the final to the second, flagged
from 100 rows above a threshold per bucket. Near the stop a high share is expected, far ahead
it is not, so one threshold of 60 % for every bucket let a partial copy through. The thresholds are twice the share in
the 38 scored days of the WP-16.2 window plus 2 points, rounded up to a whole percent: 21, 10, 6, 3 and 3 % for 0 to
15, 16 to 30, 31 to 60, 61 to 120 and over 120 minutes (the window's shares 9.19, 3.55, 1.53, 0.49 and 0.13 %, no
single day above 10.2, 4.2, 2.0, 0.8 and 0.4 %). A copy of 30 % of the finals 180 minutes ahead is flagged (tested); a
copied final gives nearly 100 %.

**The feed bracket**. The feed is scored against IRIS's last word, so no single figure is its error. Over
all pairs, a stop whose final was received by `as_of` counts the feed's own last value as a hit (error 0 by
construction); over the pairs whose final came later, the pairs are selected on a later change. Every report that
scores the feed therefore prints both ends, per minutes-ahead bucket and overall, with their pair counts and the
pairs whose final time is missing (`feed_bracket` in report.json, which adds the Brier score of 6 minutes). On the
33 days of the first WP-16.2 sample (minutes rounded down): MAE 2.57 (2.44 to 2.70) on all
96,350,349 pairs and 3.10 (2.98 to 3.22) on the 79,999,676 whose final came later; the other 16,350,673 score 0.00.

**References** (`scorer/references.py`). B0 (the current delay in whole minutes truncated toward zero; as a chance, the hard event that it is
already at the threshold), the feed (its value, and its hard event), B1 from the served table with the API's lookup,
the card rule D-065, the feed plus B1's spread, and a climatology by category and local hour of the planned arrival
(lower empirical quantiles 0.1, 0.5, 0.8, 0.9 and the shares at 6 and 16 minutes, from days before the window, the
category's all-hours cell below 200 arrivals). Feed or plan is the feed's value where it has one, else 0,
the plan (`feed_or_plan_delay_s` and `feed_from_plan` when the examples carry them, else derived from `feed_delay_s`;
the scorer refuses values that disagree with the feed). It answers every open question, so a model can be compared
with it on all examples, not only on the stops the feed already shows. On the 33 days of the WP-16.2 sample the feed
has a value for 97.6 % of the open questions 0 to 15 minutes ahead, 57.1 % at 61 to 120 and 41.7 % beyond 120, and
the stops it covers are the later ones: beyond 120 minutes feed or plan scores MAE 3.52 on all stops and the feed 4.44
on its own, two figures on different examples, not a comparison. Every report that
scores the feed therefore also scores every open question in two blocks, `feed_coverage` and
`feed_coverage_chances` (feed or plan on all of them, with the count of those where the feed has a value; the point
block also scores the feed on those; neither block has medians or trip counts), counts the examples where the plan
stands in, and prints the feed's coverage, the share of the cell's open questions where the feed has a
value, beside every feed score. Each block states its example set in report.json and in the report's first section:
the differences of a block are paired on its rows, and a block holds only rows every one of its models answers. The Python lookup equals the API's own B1 value, 80th percentile,
level, card value, card bound and basis on all 439,369 stops of the shadow replay (feature parity, measured); the
check found one difference in the first build, now fixed and tested.

**Scores** (`scorer/scores.py`). Point: mean absolute error, mean and median error, median absolute error, shares
within 2 and 5 minutes (reported, never decisive). Range: pinball loss per quantile, the share at or under it, its
width from the point, central interval cover and the weighted interval score. Chances: Brier score with reliability,
resolution and uncertainty over ten fixed bins (and the within-bin rest, so the terms add up), log loss (lower is
better) with forecasts clipped to a floor of 0.5 % and to 99.5 %, and a calibration table with counts, intervals
and a verdict. B0 and the feed give chances of exactly 0 or 1, so their log loss is set by the floor (a wrong
answer costs 5.3 at a floor of 0.5 %, 6.9 at 0.1 %, 3.9 at 2 %): no log-loss difference or skill is computed or
gated against them, only Brier. Every score
is a function of integer sums per slice cell and service day, so days add up and reruns give the same bits.

**Slices and minimum samples.** Stops ahead, minutes ahead, current delay band, the feed's delay band, category and
category group (long-distance, regional, S-Bahn), source, local hour, weekday and Land (other dimensions for the
shadow profile). Also the age of the feed's value at `as_of` (`as_of` minus `feed_known_at`: 0 to 1,
1 to 5, 5 to 15, 15 to 30, 30 to 60 and over 60 minutes, each bin up to but not including its upper bound; the
archive stores a row only on a change, so this is the time since the value last changed, not since the last poll)
and whether `as_of` falls in a gap of the crawl (`crawl_gap`, written by the producer). `score --exclude-crawl-gaps`
leaves the examples in a gap out; the manifest counts those in a gap, those not marked and those left out, and the
first lines of every report say how many. The scorer trusts this per-row flag, not the producer's list of gaps in its
manifest: the flag is inside the hashed example files and decided once, by the producer's own rule, at the
example's `as_of`; a second membership test on time ranges could disagree at a boundary. Degraded days remain the
producer's decision, applied by the files it lists to score, and the scorer's manifest lists the days it scored. A row
without a label (no Land, no feed value) is counted in an `unknown` cell of that slice, and a
slice without rows is printed as missing. A cell shows scores only from 400 pairs with an outcome (30 in
the shadow profile, which reproduces the check's printed cells), intervals only from 5 clusters, a calibration bin
only from 100 pairs; below that the cell keeps its counts and says below minimum.

**Intervals.** Service days are not independent: the daily late share has a lag-1 autocorrelation of 0.40 inside a
30-day window and 0.78 from June to October. The interval that decides is therefore a Newey-West
interval across days: each day's delete-one-day pseudo-value of the score, their long-run variance with Bartlett
weights 1 - j/4 up to lag 3 (each autocovariance over C, no small-sample factor), and since 2026-11-13 fixed-b critical
values at b = 4/C for C days (Kiefer and Vogelsang), which also give the p-values; the t quantile on C - 1
degrees of freedom used before covered only 89.8 % with 20 independent days. The second view, printed beside it, is
a bootstrap of circular 7-day blocks (2,000 draws, seed 20261108). Intervals need 20 days. Both cover less than 95 %
when days are correlated, and the reader must know it: on 2,000 simulated 30-day windows the Newey-West interval
covers 95.2 % with independent days, 90.7 % at a lag-1 autocorrelation of 0.4 and 70.3 % at 0.8 (the block bootstrap
86.5, 82.4 and 64.3 %; figures for 20 and 60 days, the critical values and their check against the published table
in [forecasting.md](forecasting.md) section 10). Scores, paired differences and skill of a cell share the same days, so
the comparison is paired. The one-morning shadow replay resamples trip instances instead, as the shadow check did,
and its intervals say nothing about days. The calibration verdict tests each shown bin's gap (observed minus mean
forecast) with the same day-clustered interval at a 5 % family level split over the bins; it is reported and never
gated on, as it raises more false alarms when days are correlated (13 % of calibrated forecasts at lag-1 0.4, 34 % at
0.8, simulated). The gates of forecasting.md section 10 decide instead.

**Many comparisons** (`scorer/multiplicity.py`). A 30-day run holds about a hundred cells and thousands of paired
differences, so some intervals exclude zero by chance. The primary cells are those of the slices with hard gates in
[forecasting.md](forecasting.md) section 10.7 (category group, minutes ahead, the feed's delay band, source); per
comparison their p-values carry Holm's correction, every other difference a Benjamini-Hochberg flag at 5 %, and the
first line of every report says how many comparisons it holds.

**Named days** (`scorer/calendar.py`). Excluded by default and listed with their reasons in every manifest: the
timetable change week (the Saturday before to the Saturday after the change, 2026-12-13), the Christmas and New Year
weeks (24 December to 6 January) and the nationwide public holidays. Holidays of single Länder and school holidays are
not listed yet.

**The service day**. The WP-16.2 sample writes `service_date` as the UTC date of the trip's first
departure, while the operating day, the timetable, the named-day calendar, piebro and the rollups use the Berlin date;
the UTC date moves trips that leave between midnight and 01:00 Berlin time (02:00 in summer) to the previous day.
Where the examples carry `service_date_berlin`, it is the scorer's service day: the cluster of the intervals, the day
of the named-day exclusions and of the weekday slice. Files are still read by the date they were written with, and a
Berlin day spread over two files is summed across them. A Berlin day is scored only when the examples hold its own
date; rows of another Berlin day (the morning sliver of a day whose own file is left out, or a named day) are left
out and counted, and a scored day whose previous file is missing, the first of the window for one, lacks its first
hour and is listed in the manifest. The duplicate key keeps `service_date` as written.

**Manifest.** Each run writes `manifest.json` (package version, git commit, whether the package's files differ from
it, Python, Polars and numpy versions, every input file with bytes and sha256, artefacts with their known time, the
window with its named and excluded days, question rules, minimum samples, bootstrap seed, draws and cluster, row
counts and voids), `report.json` and a markdown summary, without clock time. A rerun of the same manifest writes the
same bytes (measured on the shadow profile and a piebro window, and tested). A value a cell cannot compute is written
as null with its reason, never as an infinite number: a skill against a reference that scores 0 in the cell (the feed
on the stops whose final it already showed) is null, its reason is in `skill_missing` and the report lists
it under "Values not computed"; the writer stops, naming the cell and field, if a number that is not finite ever
reaches it. The sums of a run are written to `<out>/sums` before any table is rendered, so a failure in rendering is
rerun with `--from-sums <out>/sums` in seconds instead of from the examples (the same command and files only; the
manifest says which code made the sums). The sums are checked before they are read: every file's sha256
and a digest of each of its columns are written into the folder's fingerprint, every count column must be a 64-bit
integer without nulls, and a changed, missing, extra or non-integer file stops the run naming the file and column.

### Reproduction of the shadow check (measured)

The driver output of the shadow check was regenerated from a development database (read only): the same sha256 and the
same 519,980 finals.
`gerlines-predict score-shadow` then compared every score field of the existing check's JSON on the same inputs:
2,084 of 2,095 fields are equal, 150 fields of rows under 30 pairs are withheld by the minimum, and 11 differ, all in
the seconds sensitivity for the feed. There the existing check compares `final / 60` with `feed / 60 + spread` in
floating point, so a final equal to the feed's forecast (common one stop ahead, where the live final is frozen at the
feed's last prediction) fails, for example `-0.6 <= -0.6000000000000001`; the scorer compares whole seconds. The
feed-anchored bound in seconds therefore covers 88.1, 85.9, 81.3, 83.4, 81.7, 81.5 and 80.5 % from 1 to 30 stops
ahead; the sensitivity paragraph above printed 86.4 to 78.7 % until 2026-11-12 and now gives these figures, and the
shares within 2 minutes move in the fifth decimal. Of the 37 table rows the scorer renders in the layout of this
page, 35 appeared verbatim. The two others were rows 4 to 5 and 6 to 10 of the card table, whose intervals
of card minus B1 the check's own JSON gives as -0.2845 to -0.2202 and -0.2125 to -0.1349: they round to -0.28 and
-0.13, while the table printed -0.29 and -0.14 (rounded twice); the table is corrected. The run takes 20 to 27 s at 1.24 to 1.43 GB peak RSS with the climatology and the parity check.

The scorer's Brier decomposition was also checked against an earlier analysis (30 days of long-distance
trains): on the same 63,994 test pairs it gives that analysis's Brier score, reliability, resolution and
uncertainty for the category rate, the hierarchical base rate, persistence and the band frequency to four decimals.

### A four-week window (measured)

`gerlines-predict score-piebro` over the service days 2026-09-02 to 2026-09-29 (four whole weeks, no named day), with
B1 from a table in the served format trained on 2026-06 to 2026-08 (known at the end of 2026-09-01), a climatology of
2026-08 fitted with DB's rule, as these examples hold no cancelled stop (known at its latest final arrival,
2026-09-01 12:55 UTC), and 2026-05 declared as the month untouched by any choice. A window that starts on 2026-09-01
fails the known-time check, as trains of that service day leave before the table's data are complete. The adapter
builds the backtest's pairs (3,926,610 on 2026-09-02, the backtest's count): 109,286,573 examples, 109,140,653 open
questions (145,920 resolved before their forecast in piebro's data), every cell above the minimum, the Land slice
one unknown cell (piebro has no Land). Intervals are Newey-West t across the 28 days; the 7-day block bootstrap gives
-0.250 to -0.220 for the first row's difference:

| stops ahead | pairs | MAE B0 | MAE B1 | B1 minus B0, 95 % | B1 p80 cover | climatology p80 cover |
| --- | --- | --- | --- | --- | --- | --- |
| all | 109,140,653 | 1.89 | 1.65 | -0.236 (-0.256 to -0.215) | 86.5 | 77.6 |
| 1 | 11,811,358 | 0.61 | 0.47 | -0.141 (-0.147 to -0.135) | 92.9 | 81.1 |
| 6 to 10 | 29,559,632 | 2.17 | 1.92 | -0.254 (-0.280 to -0.228) | 85.4 | 77.0 |
| 21 to 30 | 5,249,294 | 3.14 | 2.86 | -0.274 (-0.301 to -0.248) | 78.9 | 73.4 |

They agree with the backtest's September (MAE 1.900 and 1.665 over 2026-09-01 to 09-30). B1 passes the gate
"beats the reference" against B0 on MAE in "all" and in all 10 primary cells (skill 12.5 %, 11.8 to 13.2 %); so does
B0 against the climatology, while the climatology and B0 fail against B1. For the chance of 6 minutes or more,
persistence as a hard event has the lower Brier score (0.098 against the climatology's 0.145; the difference
climatology minus B0 is 0.047, 0.042 to 0.051) and the higher log loss (0.524 against 0.462, floor 0.5 %): a wrong yes
or no costs the floor's log, which is why log loss is never compared with a hard event. Both fail the calibration
gate: B0 by construction (of the stops whose train is already 6 or more minutes late, 81 % arrive that late, and 8 %
of the others do), the climatology of August read in September in most of its bins, 2 to 10 points too low (September
was later than August) and 24 points in a bin of 812 pairs. The run took 522 s at 1.86 GB peak RSS (four shards a day,
`POLARS_MAX_THREADS=3`, under `nice` while a replay ran); an earlier 30-day run of the same window
plus 2026-09-30 and 10-01 took 403 to 417 s at 1.63 to 1.73 GB. A 3-day window run twice wrote identical bytes, and
the same command for 2026-09-01 stopped with the known-time error. Since 2026-11-13 the intervals use
fixed-b critical values and whole minutes are truncated toward zero; this window was not rerun, so its intervals
above are about 15 % too narrow by today's rule (multiplier 2.36 instead of 2.05 at 28 days), and the gate results
above predate the rule that a failing gate shows no cell.

### The feed against persistence on 38 days (measured; not a gate result)

`gerlines-predict score --models feed,b0 --exclude-crawl-gaps` on the 38 scored days of the rebuilt WP-16.2 window
(2025-10-27 to 12-07 without the degraded days 11-02, 11-09, 11-12 and 11-30;
499 s, 1.22 GB peak RSS). The comparison does **not** pass the beats gate, for three separate reasons: 38 days are not
whole weeks (Sunday appears 3 times, the other days 5 or 6) and no untouched month is declared; the primary cell where
the feed shows the train on time fails, as there the feed is the farther of the two (difference +0.025 minutes, 0.011
to 0.039); and 12.6 million of the pairs score the feed against its own last word. The wording
that may be used, with the figures of this run:

"Over 38 service days from 27 October to 7 December 2025, on 65.8 million stop forecasts where both answered (48 % of
open questions with a final; the feed answers 81 %), DB's IRIS arrival forecast, as crawled by Bahn-Vorhersage, was on
average 2.34 minutes (95 % interval across days 2.21 to 2.46) from IRIS's own last reported arrival, and the current
delay carried forward was 2.55 minutes (2.42 to 2.68) from it. Where the final came after the forecast time, the
figures are 2.89 and 3.03 minutes. Where the feed showed the train on time, it was the farther of the two. These are
distances to IRIS's own last word, not errors against independently observed arrivals and not the error of the
GerLines card. The comparison has not passed the forecast gate."

On the 53.1 million pairs whose final came after the forecast time the difference is -0.137 minutes (-0.151 to
-0.123), skill 4.5 % (4.1 to 4.9 %); an earlier run, before the current delay counted a stop as passed only
once its reported minute had ended and with minutes rounded down, gave 2.89 against 3.02 minutes and 4.4 %. Intervals
are Newey-West with fixed-b critical values across the 38 Berlin service days.

## Limits

- **No comparison with DB's own forecast in the backtest.** piebro keeps final values only (no
  forecast history), so B0 there is persistence, not the prognosis the feed sends. The live shadow
  check above makes that comparison on one recorded morning: the feed's forecast is closer than B1
  at every horizon from 1 to 20 stops ahead. The card keeps showing the feed's predicted times; the
  forecast block is an additional, historical view.
- **An unchanged stop looks on time** in piebro (a missing change time is filled with the planned
  time), which pulls targets and current delays towards 0 for stops without realtime.
- **Whole minutes.** IRIS minutes; the live feed gives seconds, truncated toward zero.
- **DB stations only.** Stops abroad have no EVA row and no forecast.
- **Timetable changes.** A train number that changed at the timetable change (2025-12-14) or later
  falls back to the stop and category levels until the table is rebuilt.
- **Seasonality.** Tables come from three months; a month with construction works the window did not
  see is forecast from the old pattern.

# Forecasting

The forecast programme: which questions GerLines answers with a probability or a range, how each is resolved from our
own data, which models answer it, and how they are calibrated, scored and served. It extends
[predictions.md](predictions.md) (B0, B1, the live shadow check, the card rule D-065), reads the conditions of
[signals.md](signals.md) and is milestone M16 of [PLAN.md](PLAN.md); it has no decision record of its own yet.
 Code: `pipelines/predict` (Python: data, fitting, scoring), `apps/api/src/predictions` (TypeScript: serving).

**Status: a design, built in part.** Built today: B0, B1, the served B1 table, the card anchored on the feed, one shadow morning;
the scorer; E1 versions 1 and 2, fitted and backtested on samples of the archive and shown nowhere (section 4); the
model registry, the weather-delay route and the track record route, which says collecting (section 11); five
outlook producers from history with their routes, three of which may be shown (section 15).
Measured numbers are from predictions.md or from research on 2026-11-12; assumed ones are to be measured.

**Build stages and corrections of 2026-11-12.** This document describes the destination. It is
built in stages ([PLAN.md](PLAN.md), M16):

- **First stage (evidence):** the scorer on the serving code; a first feed-error table E1 at category level fitted
  on a 30 to 60 day sample of the forecast archive; base rates; weather against delay from a year of final delays and
  the hourly weather history, built from files; the track record page, which says collecting until a shadow has
  passed. E1 is refitted on our own forecast history after four weeks of live data: the archive holds forecasts of one
  source at DB stations, the card shows others, so the archive is the bootstrap and not the foundation.
- **Later, behind E1's shadow on an always-on machine:** the statistical engine beyond base rates, outlooks, the
  transfer chance, boosted models, condition adjustments, the tree evaluator in TypeScript.

Rules added then:

1. **Feature parity.** Any model whose features are built in two places passes one example through both builders
   with equal results; equality of the evaluators alone is not enough.
2. **Calendar.** Days around a timetable change (the next is 2026-12-13) and public holidays are flagged in every
   training, baseline and shadow window.
3. **Restricted sources.** A reason shown beside a forecast follows the display class of its source
   ([signals.md](signals.md)): a source that may feed models only is never named or paraphrased in a reason.
4. **What the assistant may do.** It evaluates a fitted table or model for a train, a line or a station on request
   and reads published results. It never starts a fit.

## 1. What stays and what changes

| Topic | predictions.md today | From M16 |
| --- | --- | --- |
| B0, B1, the B1 table, its backtest, licence lines | as written | unchanged; B1 stays the answer where the feed predicts nothing |
| Expected delay on the card | the feed's where it predicts, B1 elsewhere (D-065) | unchanged: we add no point value of our own |
| The 8 in 10 bound | the feed's delay plus B1's spread | the same until E1 passes its gate, then the feed's delay plus E1's error quantile, calibrated to cover 80 % |
| Probabilities | none | the chance of 6 or more and of 16 or more minutes late per stop ahead, later 60 |
| Target of the next model | the arrival delay at a later stop | the error of the feed's forecast: its range and the chance of crossing a threshold |
| What a model must beat | B0 at every horizon | B0 at every horizon **and** the current card basis on proper scores, in a time split and a live shadow |
| Data for B2 | eight weeks of our own forecast history first | the Bahn-Vorhersage archive now; our own recordings for the shadow and for recalibration |
| Evaluation | one backtest, one shadow morning | a nightly scorer and a stored track record |

Reason for the changes: on our recorded morning the feed's forecast beat B1 at every horizon to 20 stops (0.49 against
1.00 minutes one stop ahead, measured), and Bahn-Vorhersage reports the same from years of data. The feed is our
market price: we do not out-guess its centre, we add what it lacks.

## 2. Rules

1. **Around the feed.** Where the feed predicts, our output is a range and probabilities around its value.
2. **No question without a resolution rule.** Each question is a template in code with a rule over our own tables, a
   rule version and void reasons. Code resolves it; a void is counted and shown, never scored.
3. **Known time.** A forecast as of `t` uses only rows known by `t` (`observed_at`, `fetched_at`, `known_at`). The data
   layer takes `t` on every read and a test fails on any later input.
4. **Proper scores against references**, with intervals from whole service days.
5. **Arithmetic is code.** No language model produces, adjusts or phrases a number; the assistant quotes tool results.
6. **Shadow before show, counts before claims.** Nothing reaches a card or a page before its shadow run and its
   minimum sample.

```mermaid
flowchart LR
  BV[Bahn-Vorhersage archive, streamed] --> EX[as-of examples]
  OWN[stop_event_forecast, stat_stop, rollups] --> EX
  PB[converted piebro months] --> SER[daily series, base rates]
  CON[conditions as of t, weather, calendar] --> FIT
  EX --> FIT[pipelines/predict: fit, calibrate]
  SER --> FIT
  FIT --> ART[versioned artefacts, model_version]
  ART --> TS[TypeScript evaluation: train detail, journeys]
  ART --> BAT[Python batch: outlook, section and clearing questions]
  TS --> CARD[card, planner, assistant tools]
  BAT --> SNAP[forecast_snapshot] --> CARD
  TS -. the same code over history .-> SCO[nightly scorer]
  SNAP --> SCO
  OWN --> SCO --> FS[forecast_score, forecast_audit] --> PAGE[track record page, gates, kill switch]
```

## 3. Question catalogue

Outcomes come from the level-1 rollup `stat_stop` (one row per run and stop, the source chosen as for statistics,
D-041), from the day rollups and from `segment_anomaly`. Delays are seconds; the thresholds 6, 16 and 60 minutes are
360, 960 and 3,600 s. A service day resolves at 04:00 Europe/Berlin the next day. A rule never reads the signal that
moved the forecast: a section question resolves from train data, never from the notice that announced the trouble.
The families A, B and C of the last column are defined in section 4.

| Id | Question | Outcome, exactly | Void | Asked | Family |
| --- | --- | --- | --- | --- | --- |
| Q1 | Train T arrives at stop S at least 6 (16, 60) minutes late | the `stat_stop` row of (day, trip instance, stop index): yes when `cancelled` or `arr_delay_s >= 360` (960, 3600). A second outcome follows DB's rule and voids a cancelled stop | `source_id` null (no observation); no scheduled arrival | every stop ahead of a running train, when its detail is built | A |
| Q1m | How late: quantiles 0.1, 0.5, 0.8, 0.9 of the arrival delay | `arr_delay_s` of the same row | as Q1, and a cancelled stop | as Q1 | A |
| Q1d | Q1 before the train has a live delay | as Q1 | as Q1 | 18:00 the day before; planner requests | B |
| Q2 | The transfer from train A to train B at station X holds | yes when neither stop is cancelled and `scheduled_arrival(A) + arr_delay_s(A) + min_transfer_s <= scheduled_departure(B) + dep_delay_s(B)`; `min_transfer_s` from `transfer_rule`, 180 s without a rule | either stop unobserved | inside journey results | C |
| Q3 | Outlook: the punctuality of a line, a Land or Germany tomorrow, as a share and as the chance of a day worse than usual | share = `n_lt_6min_arr / n_observed_arr` of `line_day` or `land_category_day`; worse than usual = the share is under the entity's median of the 8 previous days of the same weekday type minus 5 points, a threshold fixed at publication | `n_observed_arr` under 30, or under half the planned arrivals | 18:00 and 06:00; on a new condition on the entity | B |
| Q4 | Section S runs slow or is blocked within 3 hours | a `segment_anomaly` row of the pair or its reverse whose window starts inside the 3 hours | under 2 planned passages an hour | on a condition touching S; every 15 min for the 200 busiest | B |
| Q5 | An abnormal section is normal again within 60 minutes | no anomaly row in two consecutive windows that start within 60 minutes; the duration is scored too | S stops being evaluable | every 10 min while the state lasts | B |
| Q6 | Train T does not serve stop S | `stat_stop.cancelled` | no row | with Q1d; on conditions | B |

Limits of the outcomes, stated wherever they are shown: a live final is frozen when its predicted time passes
(predictions.md), so at one stop ahead the feed is partly scored against itself; the scorer also reports the score
against the other source's final. Statistics by condition (at this hour, at this temperature) are not questions: they
are a reference class sliced, shown with counts and intervals.

## 4. Model families and stages

**A, around the feed** (dense, millions of resolved labels a day): a predictive distribution of the feed's error.
**B, base rates with adjustments** (sparse or without a live delay): an outside view from history, shifted by
conditions in log-odds. **C, composition:** a question computed from two distributions of A or B.

| Stage | Producer | Answers | Built from | Shows when |
| --- | --- | --- | --- | --- |
| exists | B0, B1, card basis `feed_plus_spread` | Q1m as today | piebro months | shipped |
| **E1** | Table of the feed's error (`final` minus the feed's forecast at the as-of moment, whole minutes) per category, minutes ahead (0 to 15, 16 to 30, 31 to 60, 61 to 120, over 120), feed delay band (B1's four) and stop, falling back to the category; a key answers from 20 runs. Stored per key as a survival function on whole minutes from minus 15 to plus 60. Built first at category level (category group, bucket and band, falling back to group and bucket, then to the bucket; below) | Q1, Q1m: the bound and the chances of 6 and 16 | Bahn-Vorhersage 2025, recalibrated on our recordings | gate in section 10 |
| **B2a** | Gradient-boosted quantiles (0.1, 0.5, 0.8, 0.9) of the same error and classifiers for 6, 16, 60, conformalised per horizon | Q1, Q1m where it beats E1 | the same examples with the features of section 5 | gate; bins it does not win stay on E1 |
| **S** | Base rates as a Beta hierarchy (category, then operator or line, then train number, then train at stop), shrunk to the parent; hazards for section states | Q1d, Q4, Q6, the prior of Q3 | converted piebro months, live rollups, `segment_anomaly` | Q1d and Q3 first; Q4, Q6 after 8 weeks of conditions |
| **O** | Outlook: the base rate of the entity's weekday type, shifted by yesterday's value and by conditions known for tomorrow (works, warnings valid then, holidays); reference seasonal naive | Q3 | daily series per line, Land and category | gate |
| **T** | Transfer: the chance that A's arrival plus the minimum time is before B's departure, from the two predictive distributions, then a Platt map fitted on historical transfers (the two delays are correlated, and a timed transfer may wait) | Q2 | `stat_stop` pairs at one station, `transfer_rule` | gate |
| **D** | Clearing: Kaplan-Meier curves of abnormal state durations by cause class, read given the time already elapsed | Q5 | `segment_anomaly` linked to incidents | 200 resolved states |

**E1 as built (WP-16.3a, 2026-11-13; not shown anywhere).** Code `pipelines/predict/src/gerlines_predict/e1/`,
commands in the [package README](../pipelines/predict/README.md), the artefact format in section 11.

- **Keys.** Category group (long-distance, regional, S-Bahn), minutes-ahead bucket and the feed's delay band (B1's
  four), falling back to category group and bucket, then to the bucket; a key answers from 20 runs (distinct trips per
  service day). No stop level yet. Per key the table counts the observed errors at or above each whole minute from -15
  to +60 (whole minutes truncated toward zero, `final` minus the feed), the stops cancelled after the as-of moment and
  the runs.
- **Rows.** The scorer's question rules: open at `as_of`, the feed has a delay value (a stop the feed already shows
  cancelled gets no E1 answer), observed or cancelled later, not in a crawl gap, on the sample's model days (D-093).
  A cancelled stop counts as late in the chances (the scorer's default); DB's rule reads the same table
  without them. The bound uses observed stops only, as Q1m voids a cancelled one. The only features are the category,
  the planned arrival minus `as_of` and the feed's last value received by `as_of`; the current delay is not used.
- **Known time.** A table is built when its last day resolves (04:00 Europe/Berlin the next day) and uses only
  outcomes received by then; that is its known time, which the scorer checks per row. The first full run was stopped
  by that check because one final of 2025-11-29 arrived on 2025-12-02; the build time is the fix.
- **Monotone.** Inside a band the chances and the bound rise with the feed's delay by construction. Across a band
  edge the table itself falls: in the fold-3 table (fitted on 2025-10-27 to 11-29) at 15 to 16 minutes for the chance
  of 6 in every group and bucket (S-Bahn over 120 minutes ahead from 92.9 to 39.5 %), at 5 to 6 minutes for S-Bahn 61
  to 120 and over 120 minutes ahead, and for the bound of S-Bahn there (26 to 22, 10 to 8 minutes); 22 falls in that
  table, 22 in the fold-1 table, 23 in the fold-2 table and 24 in the table of the 40 model days (`fit.json` of each).
  The reader then holds the lower band's value at its edge (a running maximum), so a chance or bound never falls when
  the feed's delay rises (tested on seeded tables at every 30 seconds from -80 to +90 minutes, and measured on the
  table of the 40 model days at every 15 seconds from -120 to +180 minutes: 67,256 queries under both cancelled-stop
  rules). The maximum is biased upward where it acts (section 11: 1.76 % of the test pairs, plus 3.2 points).
- **Keys that answer from their own rows.** All 60 group, bucket and band keys in every fold and in the table of the
  40 model days (the thinnest: S-Bahn, over 120 minutes, over 15 minutes, 23 runs in the first fold); no fallback was
  used. Examples per group (40 model days): long-distance 2.66 %, regional 50.28 %, S-Bahn 47.05 % of 117.9 million
  questions.

**Walk-forward backtest (measured 2026-11-13).** The sample's whole weeks with model days
before them are the test weeks: 10 to 16 November (table fitted on 13 days from 27 October), 17 to 23 November (19
days) and 1 to 7 December (33 days); each table is fitted on every model day up to the Saturday before its week. The
tables were fitted twice with byte for byte the same bodies; the figures by the feed's delay come from
`gerlines-predict e1 diagnose` on the same tables. The scorer scored each week with E1 as an external producer. **The reference
that matters is E1's own simplest version** (D-096): the same tables answered by their bucket rows only, the feed plus
one error table per minutes-ahead bucket (`e1_bucket`). The feed (as a value and as a hard event), feed or plan,
persistence of the current delay and the feed read as a bound are context: a point forecast used as a bound covers
about half the arrivals by construction, and a yes or no of 0 or 1 is the weakest chance there is. The card basis (the
feed plus B1's spread) cannot be applied: the served B1 table is fitted on 2026-08 to 10, a year after the sample, so
the known-time rule refuses it, and the converted piebro months begin 2025-11, so no B1 table can be fitted before the
window. Pooled over the 21 test days, with the scorer's Newey-West intervals across days (see the limits below):

| question | pairs | E1 | bucket-only table | E1 minus bucket-only | context |
| --- | --- | --- | --- | --- | --- |
| bound covers the final | 60,721,545 | 84.4 % (82.8 to 86.0) | 83.4 % (81.9 to 84.9) | +1.0 points (0.7 to 1.3) | feed as bound 43.4 % |
| pinball loss at 0.8, minutes | 60,721,545 | 1.259 (1.171 to 1.346) | 1.316 (1.219 to 1.413) | -0.057 (-0.067 to -0.047) | feed as bound 1.923 |
| bound covers, final after `as_of` | 50,403,460 | 81.2 % (79.7 to 82.8) | 80.0 % (78.5 to 81.5) | +1.2 points (0.9 to 1.6) | feed as bound 31.8 % |
| pinball, final after `as_of` | 50,403,460 | 1.400 (1.309 to 1.491) | 1.465 (1.366 to 1.565) | -0.066 (-0.075 to -0.056) | feed as bound 2.316 |
| Brier, late by 6 | 61,360,851 | 0.1034 (0.0947 to 0.1121) | 0.1048 (0.0963 to 0.1133) | -0.0014 (-0.0016 to -0.0011) | feed's yes or no 0.1312 |
| Brier, late by 16 | 61,360,851 | 0.0356 (0.0314 to 0.0397) | 0.0371 (0.0326 to 0.0415) | -0.0015 (-0.0018 to -0.0012) | feed's yes or no 0.0424 |
| Brier 6, final after `as_of` | 51,042,766 | 0.1208 (0.1124 to 0.1292) | 0.1218 (0.1136 to 0.1300) | -0.0010 (-0.0013 to -0.0008) | feed's yes or no 0.1577 |
| Brier 16, final after `as_of` | 51,042,766 | 0.0425 (0.0382 to 0.0467) | 0.0443 (0.0397 to 0.0489) | -0.0018 (-0.0021 to -0.0015) | feed's yes or no 0.0509 |

So the group and delay-band keys add 0.057 minutes of pinball loss (skill 4.3 %) and 0.0014 of Brier for 6 minutes
(skill 1.3 %) over the bucket-only table; nearly all of E1's lead over the feed's yes or no (0.0277 for 6 minutes)
comes from turning the feed into a chance at all. Where persistence of the current delay answers (36,267,192 pairs),
E1's Brier for 6 minutes is 0.0902 against 0.1284 for persistence's yes or no, also context. E1 answers only where the
feed has a value (81.2 % of the open questions with a final); feed or plan scores as the feed there. Per test week
(7 days, below the 20 days an interval needs for a decision, so their intervals are wide): E1 minus the bucket-only
table is -0.061, -0.067 and -0.044 minutes of pinball and -0.0014, -0.0012 and -0.0015 of Brier for 6 minutes; E1's
bound covers 83.9, 83.8 and 85.6 %. On the pairs whose final was already received at `as_of`, the feed's own value is
the final and E1's chances are worse than the feed's yes or no (Brier 0.0174 against 0).

**The bound and the chances by the feed's delay** (`e1 diagnose`, all 21 test days; coverage on observed stops, gaps
are the observed share minus the mean chance, in points):

| feed delay, whole minutes | pairs | bound covers | covers, final after `as_of` | gap, chance of 6 | gap, chance of 16 |
| --- | --- | --- | --- | --- | --- |
| 6 or more early | 18,147 | 49.8 % | 45.2 % | +6.4 | +2.0 |
| 1 to 5 early | 1,972,885 | 82.5 % | 80.4 % | +0.3 | +0.1 |
| 0 | 38,553,808 | 85.1 % | 81.5 % | -1.0 | -0.1 |
| 1 to 3 | 13,440,257 | 85.1 % | 82.0 % | -2.3 | -0.5 |
| 4 to 5 | 2,682,344 | 77.2 % | 75.4 % | +4.4 | +1.8 |
| 6 to 10 | 2,694,536 | 83.8 % | 83.1 % | -1.3 | -2.2 |
| 11 to 15 | 932,031 | 74.3 % | 73.6 % | -1.7 | +6.7 |
| 16 to 20 | 436,100 | 85.4 % | 85.1 % | -2.1 | +0.3 |
| 21 to 30 | 371,795 | 80.7 % | 80.4 % | -1.8 | +0.4 |
| over 30 | 258,948 | 71.6 % | 70.8 % | -2.6 | -1.8 |

**Why the chances fail calibration.** The error depends on the feed's delay inside every
band, at both ends, not only above 15 minutes: at 0 to 15 minutes ahead the chance of 6 is 1.5 points too high for a
feed delay of 1 to 3 minutes and 5.2 points too low for 4 to 5, the chance of 16 is 7.7 points too low for 11 to 15,
and for trains shown 6 or more minutes early the chance of 6 is 5.2 to 8.9 points too low in every bucket. The bound
covers from 45 % (trains shown 6 or more minutes early, final after `as_of`) to 85 % by the feed's delay, and from
75.6 % (regional, over 120 minutes ahead, 6 to 15 minutes, 7,171 pairs) to 90.2 % (S-Bahn, over 120, over 15, 173
pairs) across the 60 keys, 11 of them under 80 %. One cause explains the calibration failure, the falls across band
edges and the uneven coverage: the bands are too coarse. It is not drift (every fold table
is from the same autumn), not the minute rule and not the band-edge rule. The bound's 84.4 % is itself a miss: the error is a whole minute with
much mass at 0, so a lower 0.8 quantile covers more than 8 in 10.

**The gates as the scorer printed them.** Beats the reference, E1 against the bucket-only table for 6 minutes: **fail**
(21 scored days, not 28 with each weekday equally often; no untouched month; skill 1.3 %, under the 2 % minimum; the
primary cell of a feed delay of 1 to 5 minutes fails, difference -0.0002, -0.0006 to +0.0003); for 16 minutes:
**fail** for the window alone, all 14 primary cells pass with Holm's correction. Against the feed, feed or plan and
persistence, for 6 and 16 minutes: **fail** for the window alone, all 14 primary cells pass. Calibration of E1's
chances of 6 and of 16 minutes: **fail** (in all the chance of 16 is 6.3 points too low in the bin 0.4 to 0.5, 4.6 to
8.0). No range gate is printed: it needs the weighted interval score on both sides. Nothing of E1 may be shown.

**What the intervals mean.** The pooled interval is the scorer's own day-correlated interval, for the walk-forward
procedure over these 21 days, not for any one table, and likely too narrow: the daily coverage has a lag-1
autocorrelation of 0.36 (0.42 with another estimator) and the series jumps a week between 23
November and 1 December; with the three test weeks as clusters (week coverages 83.9, 83.8 and 85.6 %, a t quantile on
two degrees of freedom) the interval is 81.9 to 86.9 %, plus or minus 2.5 points against the 1.6 printed. Weekdays
cover 83.1 % (days 81.7 to 85.1 %), weekends 88.5 % (86.9 to 90.6 %); where the final came after `as_of`, 79.9 and
85.6 %. The first hour of each test Monday is missing (the test weeks were read from their own files only): by a separate
count 104,155 bound pairs (0.17 %), covered 89.5 %, which would move the coverage by +0.009 points and the
Brier score by -0.00005; not rerun.

**What the sample cannot show.** The archive is 2025 and holds one source (IRIS, as crawled by Bahn-Vorhersage) at DB
stations, so the table says nothing yet about DELFI or gtfs.de forecasts of 2026 (section 6). The finals are IRIS's own
last word (D-088). Drift from the first whole week (27 October) to the last (1 December): the largest gap between the
two weeks' error survival functions is 2.4 to 6.5 points per group and bucket, the 0.8 offset fell by 0 to 3 minutes,
and the first week's bound covered 83.1 to 87.5 % of the last week's errors: the error shrank over the five weeks.
Three folds of one week are not the 26 folds of section 10. DB's rule for cancelled stops was not scored.

**The one sentence that may be said about E1 today** (D-096, each figure confirmed against the reports above; the Brier scores are on the same forecasts plus
the stops cancelled after the forecast time): "On 21 service days in three whole weeks of November and December 2025, each
forecast came from a table fitted only on earlier days of Bahn-Vorhersage's archive and on outcomes received before
that week began. On the 50.4 million stop forecasts whose final came after the forecast time, E1's 8 in 10 bound was
at or above IRIS's own last reported arrival 81.2 % of the time (95 % interval across days 79.7 to 82.8). How often it
holds depends on the feed's delay: from 45 % for trains shown 6 or more minutes early to 85 %. On weekends it is wider
than needed. On the same forecasts, with the stops cancelled after the forecast time counted as late (51.0 million in
all), its chance of 6 or more minutes late had a Brier score of 0.121, against 0.158 for the feed read as a certain
yes or no (difference -0.037, -0.043 to -0.031). A single error table per minutes-ahead bucket scores 0.122, so nearly
all of the gain comes from turning the feed into a chance at all. These are distances to IRIS's own last word at DB
stations in 2025, not errors against independently observed arrivals and not the error of the GerLines card. E1 has
not passed the forecast gate (21 days instead of 28, no untouched month), its chances failed the calibration gate, and
nothing of E1 is shown."

**Before the next fit** (D-096; built in E1 version 2, below):

1. **Feed-delay keys fine enough that the error no longer depends on the delay inside a key.** Today the error depends
   on the feed's delay inside every band, at both ends (the table by the feed's delay above): at least separate keys
   for trains shown 6 or more minutes early, for 1 to 3 and 4 to 5 minutes, for 11 to 15, 16 to 30 and over 30, or a
   model of the error against the delay. The test is that the coverage and the calibration gap by feed-delay range
   above become flat.
2. **A weighted isotonic fit across neighbouring keys in place of the running maximum**, per group and bucket along the
   feed's delay, weighted by each key's questions, so the chances and the bound are monotone without the maximum's
   upward bias (section 11).
3. **The fair reference.** Every result of E1 is quoted against the bucket-only table (the feed plus one error table
   per minutes-ahead bucket, E1's own simplest version, D-096); the feed's yes or no, feed or plan, persistence and the
   feed read as a bound stay as context.
4. **DB's rule scored beside the contract's.** The chances are scored with cancelled stops counted late (the
   contract's default) and with them void (`--cancelled void`), since whether a cancelled train counts as late is still open; cancellations are
   8.8 % of the pairs in the band over 15 minutes, so the rule matters most there.
5. **A window that can pass.** At least four whole test weeks after enough fit weeks, each weekday equally often, and
   a month declared untouched before any score is read (section 10, the beats gate); the fits and the test weeks pass
   the previous day's file so the first hour of each Monday is not missing.

**E1 version 2 (2026-11-14; not shown anywhere).** Items 1 to 5 above, built: code
`pipelines/predict/src/gerlines_predict/e1/` (`protocol`, `pava`, `curves`, `curve_reader`, `walkforward`,
`bydelay`), commands in the [package README](../pipelines/predict/README.md), the artefact in section 11 (format
version 2).

- **Keys and fit.** Per category group and minutes-ahead bucket (and per bucket for every category), one key per whole
  minute of the feed's delay from -15 to +60; a delay outside them enters the end key, its final delay shifted by the
  same amount for the bound (the error is kept). Keys with fewer than 20 runs are joined to their thinner neighbour,
  then each output is made non-decreasing in the feed's delay by weighted isotonic regression (pool adjacent
  violators): the chances of 6 and 16 minutes on the Brier loss, under the contract's rule (a cancelled stop counts as
  late) and separately under DB's rule (cancelled stops left out); the bound on the pinball loss at 0.8 (a pooled
  block's value is its lower 0.8 quantile of the final delay). A group cell with fewer than 20 runs answers from its
  bucket cell. Same rows, features and known-time rule as version 1; no running maximum.
- **The protocol** (`e1/protocol.py`, committed before any score was read): a new sample, 2025-04-19
  to 2025-08-31 (`data/forecast-sample/2025-04-19_2025-08-31/`, 479 million examples, the longest stretch of 2025
  with no archive gap, clock change or timetable change, none of it looked at before); each test week fitted on the
  eight weeks up to the Saturday before it (section 10 item 2), named days out of the fits; a week counts only when
  none of its days is left out by D-093 or named; gate window the test weeks from 2025-06-16 to 07-27; the untouched
  month 2025-08, declared to the scorer and scored once at the end; every fit and every scored week reads the file of
  the day before its first day, so a Monday keeps its first hours (two in summer time); that file is read even when
  D-093 left its own day out, since only the next day's first hours are kept (here 38,073, 38,473 and 74,814 rows from
  the files of 04-27, 05-04 and 06-14 enter three fits, under 0.1 % of each, the same rows for both tables, none a
  scored week). The reference is the
  bucket-only table of D-096, version 1's table fitted on the same days and files. Decision scores: Brier for the
  chances, pinball loss at 0.8 for the bound (E1 serves no median or central interval, so the weighted interval score
  of the range rule cannot be computed and the bound is judged on pinball loss alone). E1 beats the reference on a
  question only if its beats gate passes on the gate window and, by the same criteria, on the untouched month.
- **What the sample allowed.** D-093 leaves out 21 of the 135 days (coverage holes, most of them one night hour), so
  four of the six planned test weeks count (Mondays 2025-06-16, 06-23, 06-30, 07-14: 28 days, the minimum of the
  beats gate) and two of the four weeks of August (08-04 and 08-11: 14 days, under the 28 days the gate asks for).
  The rule was not changed to win days back.

**Walk-forward results, gate window (measured 2026-11-15).** 28 Berlin days, no Monday missing its first hours, every
window condition of the beats gate met; the scorer's Newey-West intervals across days (fixed-b); stops cancelled after
the forecast time count as late unless marked DB's rule:

| question | pairs | E1 version 2 | bucket-only table | E1 minus bucket-only | skill |
| --- | --- | --- | --- | --- | --- |
| Brier, late by 6 | 77,442,989 | 0.0997 (0.0874 to 0.1119) | 0.1009 (0.0890 to 0.1129) | -0.00125 (-0.00154 to -0.00097) | 1.2 % |
| Brier, late by 16 | 77,442,989 | 0.0383 (0.0299 to 0.0468) | 0.0404 (0.0313 to 0.0494) | -0.00203 (-0.00259 to -0.00148) | 5.0 % |
| Brier 6, final after `as_of` | 63,538,801 | 0.1189 | 0.1203 | -0.00135 (-0.00167 to -0.00104) | 1.1 % |
| Brier 16, final after `as_of` | 63,538,801 | 0.0464 | 0.0490 | -0.00260 (-0.00327 to -0.00194) | 5.3 % |
| Brier 6, DB's rule | 76,406,861 | 0.0935 | 0.0949 | -0.00142 (-0.00161 to -0.00122) | 1.5 % |
| Brier 16, DB's rule | 76,406,861 | 0.0286 | 0.0304 | -0.00180 (-0.00230 to -0.00129) | 5.9 % |
| pinball loss at 0.8, minutes | 76,406,861 | 1.319 (1.119 to 1.520) | 1.386 (1.171 to 1.601) | -0.0666 (-0.0813 to -0.0519) | 4.8 % |
| bound covers the final | 76,406,861 | 81.7 % (79.5 to 83.8) | 82.2 % (80.0 to 84.5) | | |
| bound covers, final after `as_of` | 62,502,673 | 77.6 % (75.2 to 79.9) | 78.3 % (75.8 to 80.8) | | |

With the four test weeks as clusters (the exact t quantile on 3 degrees of freedom) the differences are -0.00126 (-0.00169 to
-0.00083), -0.00202 (-0.00292 to -0.00113) and -0.0665 (-0.0932 to -0.0398) minutes for Brier 6, Brier 16 and pinball
loss. Context: the feed's yes or no scores 0.1242 and 0.0451; where persistence answers (45,897,023 pairs) E1 scores
0.0879 and 0.0325 against 0.1261 and 0.0443.

**Where the gain comes from.** For trains the feed shows on time the two are different forecasts that scored alike on
the window. At a feed delay of 0 and 0 to 15 minutes ahead the bucket-only table gives a chance of 6.2 to 7.0 % of 6
or more minutes late in the four test weeks, E1 3.5 to 3.8 % for S-Bahn, 5.2 to 5.8 % for regional and 5.9 to 6.4 %
for long-distance trains; over the primary cell of trains shown on time (52,315,722 pairs, 68 %) the bucket-only
table's mean chance is 1.7 to 2.1 points above E1's in every week. On the window that cell scored even (Brier 6
difference -0.00012, -0.00080 to +0.00057; Brier 16 +0.00001, -0.00012 to +0.00013): in two of the weeks (06-23 and
06-30) 10.4 and 12.9 % of these stops ended 6 or more minutes late or cancelled, against 9.3 and 8.7 % in the other
two, and there the higher chance of the bucket-only table scored better (week by week -0.00035, +0.00005, +0.00069 and
-0.00088). On the untouched month E1 is better in that cell on every day (below). Where the feed shows a delay E1 is
far better, most of all for 16 minutes at a feed delay of 6 to 15 minutes (skill 18.0 %) and in the bound. By the
feed's delay (`e1 bydelay` on the same pairs, computed on 2026-11-15 after the untouched month was scored: a
description, it decides no gate; coverage on observed stops, gaps are the observed share minus the mean chance, in
points):

| feed delay, whole minutes | pairs | bound covers, E1 / bucket-only | gap of the chance of 6, E1 / bucket-only | gap of the chance of 16, E1 / bucket-only |
| --- | --- | --- | --- | --- |
| 6 or more early | 16,535 | 73.5 / 43.9 % | +2.5 / +8.3 | +2.4 / +4.0 |
| 1 to 5 early | 2,106,217 | 83.4 / 82.6 % | +1.0 / +0.3 | +0.6 / +0.2 |
| 0 | 50,192,970 | 81.9 / 84.9 % | +1.3 / -0.6 | +0.7 / -0.0 |
| 1 to 3 | 16,753,756 | 81.5 / 83.1 % | +1.7 / +1.4 | +0.5 / +0.1 |
| 4 to 5 | 2,956,453 | 80.9 / 74.0 % | +2.3 / +9.7 | +0.9 / +3.0 |
| 6 to 10 | 2,931,363 | 80.3 / 65.6 % | +1.1 / -9.0 | +1.3 / +10.6 |
| 11 to 15 | 1,086,115 | 80.1 / 54.5 % | +0.8 / -3.7 | +1.7 / +27.6 |
| 16 to 20 | 534,311 | 79.2 / 47.9 % | +1.0 / -3.3 | +0.9 / -9.0 |
| 21 to 30 | 484,409 | 78.9 / 43.8 % | +0.7 / -3.2 | +1.4 / -5.9 |
| over 30 | 380,860 | 77.8 / 39.3 % | -1.1 / -3.9 | -0.3 / -5.4 |

So the test of item 1 holds, as a description computed after the month was scored: by the feed's delay E1's coverage
stays between 74 and 83 % and its calibration gaps within 2.5 points, where the single table ranges from 39 to 85 %
and from -9.0 to +27.6 points. The weighted
isotonic fit leaves no running maximum to bias the values.

**The gates as printed** (E1 against the bucket-only table; the bound by the scorer's beats rule on pinball loss
alone). Late by 6: **fail** (skill 1.2 %, under 2 %; the cell on time fails). Late by 16: **fail** (the cell on time
fails; every other primary cell passes after Holm's correction). The bound: **fail** (the cell on time, difference
-0.0068, -0.0180 to +0.0044). Under DB's rule, late by 6: fail (skill 1.5 %, the cell on time); **late by 16:
pass**, every primary cell after Holm's correction. Calibration of E1's chances: fail for 6 minutes under both rules
and for 16 under DB's rule, not enough data for 16 under the default rule. Against the feed's yes or no, feed or plan
and persistence every beats gate passes; these are context (D-096), and the chances fail calibration, so section 10's
rule for showing them is not met either.

**The untouched month, scored once (2026-11-15).** Mondays 2025-08-04 and 08-11, 14 Berlin days, tables fitted on the
eight weeks before each; the scorer's pooled report prints no interval under 20 days, so the intervals here are the
same Newey-West intervals over the 14 days from `e1 bydelay` (its figures equal the scorer's), below the 20 days a
decision needs. Late by 6: 0.0892 (0.0818 to 0.0966) against 0.0909 (0.0836 to 0.0982), difference -0.00167 (-0.00177
to -0.00157), skill 1.8 %, on 36,739,318 pairs; late by 16: 0.0304 against 0.0319, -0.00141 (-0.00160 to -0.00123),
skill 4.4 %; DB's rule, late by 16: 0.0231 against 0.0244, -0.00130 (-0.00148 to -0.00112), skill 5.3 %; pinball loss
1.169 against 1.224 minutes, -0.0551 (-0.0607 to -0.0496), skill 4.5 %; the bound covers 83.8 % (82.4 to 85.1) against
84.7 %, 79.9 % against 81.1 % where the final came after `as_of`. E1 is better on each of the 14 days for Brier 6,
Brier 16 and pinball loss; with the two weeks as clusters (the exact t quantile on 1 degree of freedom, 12.71)
the differences are -0.00167 (-0.00222 to -0.00111), -0.00141 (-0.00204 to -0.00079) and -0.0551 (-0.0612 to
-0.0490). In the cell of trains the feed shows on time (25,560,892 pairs, 70 %; 8.4 and 9.3 % of
them late by 6 or cancelled in the two weeks) it is better on every day too: Brier 6 difference -0.00095 (-0.00131 to
-0.00060), 40 % of the month's gain for 6 minutes, Brier 16 -0.00016 (-0.00021 to -0.00012). By the feed's delay E1's
coverage stays between 74 and 84 % and its gaps within 2.6 points. Every beats gate fails on the month for its 14
days (and, for 6 minutes, skill under 2 %), so by the protocol E1 version 2 does not beat the bucket-only table on
any question, the chance of 16 under DB's rule included.

**A reading of the failure, in three parts.** The chance of 6 fails the 2 % skill rule for the model itself
(skill 1.2 % on the window, 1.8 % on the month). The chance of 16 and the bound fail on the window
only in the cell of trains shown on time, which scored even there and favours E1 on every August day: inference, a
table fitted on May and June met two weeks of late June with more delay among trains shown on time, where the higher
chance of the bucket-only table happened to fit. The month could not pass with 14 days, which was known before any
score was read.

**What this cannot show.** Summer 2025 and one source (IRIS, as crawled by Bahn-Vorhersage, at DB stations); nothing
about DELFI or gtfs.de forecasts of 2026 or about the season E1 would serve in. The finals are IRIS's own last word
(D-088). Four test weeks are not the 26 folds of section 10, and the intervals are likely too narrow when days are
correlated (section 10). A fit day that follows a day left out lacks its first hours (only the first fit day reads
the file before it). The range rule's weighted interval score was not computed.

**The one sentence that may be said about E1 version 2:** "On 28 service days in four whole weeks of June and July
2025, each forecast came from a table fitted only on the eight weeks of Bahn-Vorhersage's archive before that week and
on outcomes received before the week began. On 77.4 million stop forecasts, with the stops cancelled after the
forecast time counted as late, E1 version 2, which turns the feed's delay into a chance and a bound minute by minute
with curves that never fall, had a Brier score of 0.0997 for 6 or more minutes late (95 % interval across days 0.0874
to 0.1119) against 0.1009 for a single error table per minutes-ahead bucket (difference -0.0013, -0.0015 to -0.0010),
and 0.0383 against 0.0404 for 16 minutes (-0.0020, -0.0026 to -0.0015). Its 8 in 10 bound was at or above IRIS's own
last reported arrival 81.7 % of the time (79.5 to 83.8), 77.6 % where the final came after the forecast time. Most of
the gain comes from trains the feed shows late. For trains it shows on time, 68 % of the forecasts, E1's chance of 6
minutes is about 2 points lower than the single table's, and the two scored the same on these four weeks. On two
further weeks of August 2025, kept out of every choice, E1 was better on every day, by 0.0017 for 6 minutes and
0.0014 for 16, trains shown on time included. These are distances to IRIS's own last word at DB stations in summer
2025, not errors against independently observed arrivals and not the error of the GerLines card. E1 version 2 has not
passed the forecast gate: its gain for 6 minutes is under the 2 % required in both periods, for 16 minutes and for the
bound the cell of trains shown on time did not pass on the four weeks, and the two untouched weeks hold 14 days, not
the 28 the gate needs. Its chances failed the calibration gate, and nothing of E1 is shown."

**The adjustment layer** is one model for every family: `logit p = w0 · logit p_producer + Σ w_c · ln LR_c + b`.
`LR_c` is the likelihood ratio of condition class `c`, estimated inside strata of the producer's output so that it
does not count what the train's own delay already says (a network-wide late share had a naive ratio of 1.98 and 1.15
to 1.30 inside delay bands, measured). Weights are fitted walk-forward and shrunk to zero with few cases. A class is
off until its gate holds.

**Where a condition enters** depends on where history exists:

| Input | History | Enters as |
| --- | --- | --- |
| cause codes on this train and on trains ahead on the same stations | two years in the archive, with crawl times | features of B2a from the start |
| observed weather regimes (gusts of 20 m/s or more, snow, heat of 30 °C or more, heavy rain) | DWD hourly files since 2025-05 | features of B2a, judged on the weather slices |
| warnings, located incidents, works (`condition`) | from the day we record | the adjustment layer; a feature only after 12 weeks and 200 resolved forecasts with the class active |
| unconfirmed text reports | never | nothing ([signals.md](signals.md) rule 1) |

## 5. Features and the known-time rule

| Group | Features | Known time | Used by |
| --- | --- | --- | --- |
| Feed state | predicted delay at the target stop, explicit or propagated, its age, number and size of changes so far | `stop_event_forecast.observed_at`; the archive's update time | E1 keys (delay band), B2a |
| Train state | delay at the last passed stop, gain on the last leg, minutes and stops ahead, share of the route done | the actual time of the passed stop | E1 (minutes ahead), B2a |
| History | B1 keys as encodings (median, p80, late share, runs), leg gain quantiles | tables built from days that end before the example's day | B2a, S |
| Identity and calendar | category, operator, line, vehicle series; hour, weekday type, public and school holidays per Land, days since the timetable change | static | B2a, S, O |
| Train notices | primary cause codes on this train and on trains at the next stations | `train_notice.observed_at` | B2a |
| Weather | observed regimes along the remaining route; for day-ahead questions the forecast as issued, never the observation | observation time plus publication delay; issue time | B2a, O |
| Conditions | highest warning level, confirmed incident class, works on the remaining route or the entity | `condition.known_at` | adjustment layer |

History encodings come from a window that ends before the example's day; folds split whole days in time order; no
random row split; resampling groups by trip instance and by service day.

## 6. Training data inside the storage limit

| Data | Holds | Where | Use | Licence |
| --- | --- | --- | --- | --- |
| Bahn-Vorhersage parsed delays 2024 and 2025 | the feed's forecast at every update with its time, finals, cancellations, platforms, message codes; about 6.55 M rows a day (measured on one day) | two tar files on disk, 40.5 GB, never unpacked | E1 and B2a: examples streamed one day at a time | ODbL, credit on the card and the track record page |
| converted piebro months 2025-11 to 2026-10 | finals at DB stations with line names | 3.2 GB of Parquet on disk | B1 (exists), base rates, daily series per line and Land for the outlook, transfer labels | CC BY 4.0 |
| our recordings | forecasts and finals of DELFI, gtfs.de and IRIS, train notices, conditions | the database, short-lived rows | the shadow, recalibration, everything about conditions | as the sources |
| DWD hourly observations | weather since 2025-05 | `weather_obs_hour` | weather regimes | CC BY 4.0 |

- **Examples are the long-lived form.** One example is a trip, a target stop and a horizon bucket, with the forecast
  in force at the bucket's midpoint. A nightly job writes the day's examples from our own tables to Parquet (10 to
  15 MB a day, assumed), kept 8 weeks on the laptop and a year on the server. `stop_event_forecast` itself can then be
  dropped after the 8 days playback needs (ADR-0014).
- **Stream, never load.** Each job reads one day at a time under the 2 GB memory rule (the first B2 measurement
  peaked at 2.39 GB because it built 33 M pairs at once, reported). The daily series for the outlook are computed
  offline from the converted piebro files, because backfilled days carry no line or operator in the rollups.
- **Bias to check.** The archive holds IRIS forecasts at DB stations; our live sources are DELFI, gtfs.de and IRIS. A
  table fitted on the archive is recalibrated and gated per source on our recordings before it shows.

## 7. Calibration and rails

- **Probabilities:** a binned isotonic map per threshold, horizon bucket and category group (long-distance, regional,
  S-Bahn), fitted on the newest 28 days of our own resolved forecasts once a cell has 2,000 pairs, before that on
  held-out archive weeks; refitted weekly; a versioned artefact. Sparse questions: a Platt map after 200 resolved
  forecasts, identity before.
- **The bound:** a split-conformal shift per horizon bucket so that the 8 in 10 bound covers 80 % on the calibration
  window; in whole minutes the target band is 77 to 83 %.
- **Rails:** probabilities clamped to 0.5 to 99.5 % until resolved; the chance of 16 never above the chance of 6, of
  60 never above 16; quantiles non-decreasing; an input known after the as-of instant is an error, not a skipped row.

## 8. Tables

None of these tables is built. (H) marks a hypertable.

| Table | Key | Important columns |
| --- | --- | --- |
| `model_version` | `model_id` | kind (`e1`, `b2a`, `adjust`, `calibration`, `base_rate`, `duration`), target, artefact path and sha256, training window, datasets with licences, code sha, config hash, metrics, status (`shadow`, `live`, `off`, `retired`) |
| `forecast_snapshot` (H, 7 days) | `snapshot_id` | template and version, subject (kind and ids), target time, `as_of`, probability, quantiles, the threshold fixed at publication, producer, adjustment and calibration ids, code sha, baseline value, contributions, published. Sparse questions only |
| `forecast_input` | (snapshot_id, kind, ref_id) | the input's `known_at`: a condition, a rollup day, an artefact |
| `forecast_outcome` | (template, version, subject key, target time) | outcome, value, the DB-rule outcome, void reason, resolved at, rule version |
| `forecast_audit` (H, 7 days) | (as_of, trip_instance_id, stop_index) | minutes ahead, the feed's delay, expected, bound, the chances of 6, 16 and 60, basis, model ids, hash of the inputs, the outcome once resolved. One trip instance in a hundred, chosen by its id |
| `forecast_score`, `forecast_score_run` | (run_id, day, model_id, template, slice); `run_id` | count, voids, sums of Brier and log loss, reliability bins (count, sum of forecasts, sum of outcomes), pinball sums, coverage counts, the same sums for each reference on the same pairs; git sha, window, artefact hashes, seeds |
| `transfer_rule` | (from stop, to stop) | minimum transfer seconds, timed flag, from DELFI `transfers.txt` |

Dense forecasts are not stored: they are a pure function of rows we keep and of versioned artefacts, the scorer
recomputes them, and the audit sample proves the recomputation equals what was served. That replaces 2 to 4 million
snapshot rows a day (reported estimate) by about 3 MB (assumed).

## 9. Attribution

- **Producer.** A forecast names its inputs as facts, as today: the feed's forecast, the level that answered (this
  train, trains of this kind here, trains of this kind) and its runs. A table has no additive parts, so none are shown.
- **Adjustments.** Each term `w_c · ln LR_c` is exact and order-free in log-odds. For display the terms are turned into
  points of probability by Shapley values over at most six groups, against the producer's value as the baseline.
- **Stored at compute time**, by the code that computed the value: `contributions` and `forecast_input` for sparse
  questions, the API answer and the audit sample for dense ones. Why a forecast changed is the difference of two
  snapshots' terms.
- **Shown:** at most three reasons on a card, each with its source. They explain the model, not the world.

## 10. Evaluation protocol and gates

Built in the scorer (`pipelines/predict/src/gerlines_predict/scorer/`, method in [predictions.md](predictions.md),
section Scorer).

1. A shipping rule per model is written before the run, and one month is held out from every choice.
2. Every fitted parameter (tables, base rates, ratios, weights, calibration maps) is fitted walk-forward; the fit,
   calibration and test windows are disjoint and in time order. Archive folds: train on 8 weeks, test the next week,
   at least 26 folds.
3. Scores: Brier score with its decomposition into reliability, resolution and uncertainty; log loss with forecasts
   clipped to 0.5 and 99.5 %, reported and never compared with a forecast of exactly 0 or 1 (B0 and the feed as hard
   events), whose log loss the floor decides; pinball loss, the weighted interval score and coverage for quantiles.
   Accuracy and mean error are reported, never decisive.
4. References on the same pairs: the usual rate of the key, persistence (B0), the feed (as a value, and as the hard
   event that its delay is at or over the threshold), the current card basis, the previous version. For E1 and every
   later model around the feed, the reference that decides the beats gate is the feed plus one error table per
   minutes-ahead bucket fitted on the same window (D-096); the others are reported beside it as context.
5. Differences are paired on the same examples. Service days are not independent (the daily late share has a lag-1
   autocorrelation of 0.40 inside a 30-day window and 0.78 from June to October 2026), so the interval that decides is
   a Newey-West interval across days from delete-one-day pseudo-values, with Bartlett weights 1 - j/4 up to lag 3
   (bandwidth M = 4) and fixed-b critical values (Kiefer and Vogelsang 2005) at b = M/C for C days; p-values come from
   the same distribution (since 2026-11-13; until then a t quantile on C - 1 degrees of freedom, which
   covered 89.8 % at 20 independent days). A bootstrap of 7-day blocks is printed beside it as the second view;
   intervals need 20 days. The smallest detectable effect of a planned window comes from an earlier window's day
   variance and goes into the manifest before the run.
6. What is scored is what is served: after anchoring, adjustment, calibration and rails, produced by the serving code.
7. Primary cells, with hard gates: category group, horizon bucket (minutes ahead), feed delay band, source. Per
   comparison their p-values carry Holm's correction; every other difference in a report carries a
   Benjamini-Hochberg flag at 5 %, and the report's first line says how many comparisons it holds. Reported only:
   Land, weather regime, disrupted days (top tenth of the network's late share), the timetable-change week.
8. Tests in CI: thresholds and quantiles monotone; a chance never falls when the current delay rises; a duplicated
   condition or a second copy of a report changes nothing; contributions sum to the total; outputs inside the clamp.
9. A shadow of at least 14 days with 10 weekdays and one disrupted day before anything shows.
10. Every result carries a run manifest; deterministic parts reproduce bit for bit.
11. Kill switch: when the 7-day coverage of a bin leaves 75 to 85 %, or its skill against the card basis stays under
    zero for 7 days, the bin falls back to the previous basis and the track record page says so.

**The variance estimator and its critical values.** The standard error is the root of the Bartlett long-run variance
of the C pseudo-values over C, each autocovariance divided by C and no small-sample factor such as C/(C - 1). The
fixed-b critical values are derived for exactly this estimator (it is the one of Kiefer and Vogelsang's theory), and
they carry the small-sample correction the factor would only approximate: with b = M/C they grow as the window
shrinks (1.96 at large C; 2.54 at 20 days, 2.33 at 30, 2.14 at 60, for a two-sided 95 % interval). The quantiles
were simulated, not copied (`pipelines/predict/scripts/fixed_b_table.py`: the t statistic of a mean of 1,000
Gaussian deviates with the scorer's own estimator at bandwidth b x 1,000, 1,000,000 paths, seed 20261113; quartics
in b per level in `scorer/intervals.py`). Against the source, Table I of Kiefer and Vogelsang's working paper
(Cornell CAE 05-08, January 2005, 50,000 replications): the simulated 97.5 % points differ by at most 0.017 for b up to
0.2 (mean -0.006) and by -0.007 at b = 1, where the published value is analytical; for b between 0.4 and 0.9 they lie
0.03 to 0.05 below the published simulation. Their cubic critical value function (1.9600 + 2.9694 b + 0.4160 b^2 -
0.5324 b^3 for the 97.5 % point, as quoted in later papers) lies up to 0.027 above their own Table I for b up to 0.2
and up to 0.031 above the scorer's table: a smoothing of the table, slightly conservative where the scorer works. The
scorer uses its own table.

**How wide the intervals really are.** Coverage of a nominal 95 % interval of a score over C days, 2,000 simulated
windows each (daily score sd 0.06, 100,000 pairs a day, AR(1) day effects; `pipelines/predict/scripts/sim_coverage.py`,
the scorer's own functions, 2026-11-13):

| days | lag-1 autocorrelation | Newey-West, fixed-b (decides) | 7-day blocks (second view) | Newey-West, t on C - 1 (earlier rule) | days resampled as independent (first rule) |
| --- | --- | --- | --- | --- | --- |
| 20 | 0 | 94.9 % | 81.6 % | 89.8 % | 93.2 % |
| 20 | 0.4 | 90.0 % | 75.0 % | 82.9 % | 76.8 % |
| 20 | 0.8 | 70.5 % | 58.1 % | 62.5 % | 43.8 % |
| 30 | 0 | 95.2 % | 86.5 % | 91.6 % | 93.7 % |
| 30 | 0.4 | 90.7 % | 82.4 % | 87.0 % | 77.2 % |
| 30 | 0.8 | 70.3 % | 64.3 % | 64.8 % | 43.5 % |
| 60 | 0 | 94.8 % | 91.1 % | 93.5 % | 94.8 % |
| 60 | 0.4 | 90.5 % | 87.8 % | 89.0 % | 79.7 % |
| 60 | 0.8 | 74.0 % | 75.8 % | 71.2 % | 47.5 % |

With independent days the deciding interval now holds its level; with correlated days it is still too narrow: about
90 % at a lag-1 autocorrelation of 0.4 and only 70 to 74 % at 0.8, because lag 3 cannot capture correlation that
persists for weeks. Longer windows help slowly; the gates below therefore add a minimum skill and Holm's correction
instead of trusting a single interval.

**Gate: calibration** (each chance, the cell "all" and each primary cell). Every bin with at least 1,000 pairs over at
least 20 days is judged, and the judged bins must hold at least 90 % of the cell's pairs. A judged bin has three
outcomes: it passes when its gap (observed minus mean forecast) is at most 3 points and its 95 %
interval clustered by day (Newey-West, fixed-b) lies inside plus or minus 5 points; it fails only when that whole
interval lies outside plus or minus 3 points; anything else is not enough data, not a pass. Until then a gap over 3
points failed on its own, which failed calibrated forecasts by chance. The calibration verdict of the report (a test
per bin at a Bonferroni level) is reported and never gated on: it flags any real gap at large samples and raises false
alarms when days are correlated. Simulated through the scorer (`scripts/sim_gates.py`, chances uniform on 5 to 85 %,
30 days, day effects of sd 3 points, 2026-11-13, with the fixed-b intervals):

| case | 20,000 pairs, 200 runs: pass / fail / not enough | 1 million pairs, 40 runs: pass / fail / not enough |
| --- | --- | --- |
| calibrated, no day effect | 96 / 0 / 4 % | 100 / 0 / 0 % |
| calibrated, independent day effects | 80 / 0 / 20 % | 100 / 0 / 0 % |
| calibrated, AR(1) 0.4 | 60 / 0 / 40 % | 100 / 0 / 0 % |
| calibrated, AR(1) 0.8 | 40 / 1 / 60 % | 88 / 0 / 12 % |
| 2 points off, AR(1) 0.4 | 14 / 2 / 83 % | 78 / 2 / 20 % |
| 5 points off, AR(1) 0.4 | 0 / 89 / 11 % | 0 / 92 / 8 % |

A forecast 5 points off never passes and fails in about nine windows in ten; one 2 points off is inside the tolerance
and may pass. A calibrated forecast now fails in at most 1 % of windows (before: 2, 3, 10 and 30 % at 20,000 pairs);
with correlated days and few pairs it is more often undecided, because the window's own realised calibration drifts
and its interval is wide; a longer window or more pairs is the remedy, at 1 million pairs a calibrated forecast passes
in 88 to 100 % of windows. (An earlier form of this gate read the Bonferroni-widened interval of the verdict and
passed 20 to 31 % of calibrated forecasts at 20,000 pairs; the rule reads the 95 % interval.)

**Gate: beats the reference.** The window starts at least 2 days after the last day of every fitted artefact, and one
declared month stays untouched by any choice (outside every fit and the window). At least 28 scored days in whole
weeks: each weekday appears equally often among the scored days, not only a count that is a multiple of 7. Each judged cell has at least 400 pairs over at least 20 days, else not enough data. The difference is paired
on the same examples, and for the decision score (weighted interval score and pinball loss at 0.8 for ranges, Brier
for chances, MAE for points) the upper end of its 95 % interval is below zero: in "all" on its own interval, in every
primary cell after Holm's correction across the primary cells. The skill against the reference is at least 2 % in
"all". **What may be shown:** nothing, unless the gate passes as a whole. When it passes, the
model is shown only in the display's own cells, category group by minutes-ahead bucket, and only in those whose
decision scores each pass on their own at a one-sided 2.5 % after Holm's correction across the display cells with
enough data (400 pairs over 20 days); for the calibration gate, only in the display cells that pass. A primary cell
that passes inside a failing gate is a diagnosis, not a licence to show. Simulated for the cell "all" (daily paired MAE differences of sd
0.03 minutes, reference MAE 1.9, 2,000 runs, `scripts/sim_gates.py beats`): a model no better than its reference
passed in 0.0 to 0.9 % of windows (0.9 % at 28 days and a lag-1 autocorrelation of 0.8), one exactly 2 % better in
about half, one 5 % better in all, at 28 and 56 days and lag-1 autocorrelations of 0, 0.4 and 0.8; the minimum skill
is what keeps the null from passing when the interval is too narrow (rerun 2026-11-13 with the fixed-b intervals: no
better 0.0 to 0.9 %, 2 % better 49 to 51 %, 5 % better 100 %). What may be shown, simulated
(`scripts/sim_gates.py display`: 28 days of 12,000 pairs, lag-1 0.4 on the day effects, long-distance, regional and
S-Bahn trains, 1 to 150 minutes ahead, 100 runs each): a model equal to its reference fails every run and shows
nothing; one 8 % better only on long-distance trains fails 99 runs and shows no cell in any of them, and in the one run
where it passed it showed the 5 long-distance cells only; one 4 % better everywhere passes every run and shows 15 of
the 15 display cells in 59 runs and at least 7 in all.

Both gates answer pass, fail or not enough data per cell (`scorer/gates.py`), and every `score` and `score-piebro`
report lists them with the display cells that may be shown (none when the gate fails).

| To show | It must hold |
| --- | --- |
| E1's bound in place of B1's spread | archive folds: the beats gate on pinball loss at 0.8 and weighted interval score against the category-level table in every test month; shadow: the beats gate against the current card basis per horizon bucket and per source; coverage 77 to 83 % |
| The chances of 6 and 16 | the beats gate on Brier against persistence and against the feed's hard event (log loss reported, never compared with them); the calibration gate |
| B2a in a bin | the beats gate against E1 on weighted interval score, pinball loss and Brier in every test month and in the shadow; B0 beaten at every horizon; TypeScript equal to Python on 10,000 golden vectors |
| A condition class in the adjustment layer | 12 weeks and 200 resolved forecasts with the class active; the beats gate on Brier against the unadjusted producer on those |
| The outlook | skill against the seasonal naive forecast above zero over 30 day clusters, Newey-West interval excluding zero |
| The transfer chance | reliability within 5 points per slack band with 400 transfers; Brier score under the base rate of the slack band |
| Clearing times | 200 resolved states on 30 days; the chance of within 60 minutes calibrated within 10 points |

## 11. Serving

| What | Computed | Cadence | Cost | Stored a day on the laptop |
| --- | --- | --- | --- | --- |
| card range and chances (E1, later B2a) | in TypeScript from artefact files read into typed arrays at start, when a train's detail is built or served | every detail change | under 1 ms a train for E1, under 5 ms for B2a (assumed, part of the gate) | nothing; the audit sample up to 2 MB |
| transfer chance | in the API, per transfer of a journey | on request | under 1 ms | nothing |
| outlook, day-ahead, section and clearing questions | Python batch into `forecast_snapshot` | 18:00, 06:00, on conditions at most every 15 min | a table read | under 1 MB |
| scores | the nightly scorer: the API's own forecast code run over history as of fixed instants (the shadow check's driver), scored in Python | 04:30 | minutes | about 0.1 MB |
| artefacts | built on the development machine or by a timer | E1, B2a and calibration weekly; base rates nightly | 15 to 20 min for B2a (estimated from measured fit times) | about 50 MB a version, four kept |

No Python process sits in a request path. E1 uses the binary column format predictions.md proposes for B1, so the API
loads it without a parse peak. B2a ships as a tree dump evaluated in TypeScript; if a feature cannot be computed
there, the fallback is a Python batch that writes its outputs to Valkey, recorded as a change of this design. Planned
new fields on `GET /api/v1/trains/{id}` (`p6`, `p16`, `basis`, reasons per stop), `transferChance` in journeys,
and the routes that exist, `GET /api/v1/forecasts/outlook` and
`GET /api/v1/forecasts/track-record`. The assistant's forecast tools read these
routes and never create a question.

**Built (WP-16.8a, the first stage of WP-16.8).** The model registry `packages/schema/src/model-registry.json` (schema
and helpers `model-registry.ts`, loaded by the API through `model-registry-file.ts`) holds one entry per producer and
version: id, kind, window, inputs with licence and the attribution line [data-sources.md](data-sources.md) gives for
that use (null where it gives none), each gate as the scorer's `passed`, `failed` or `not_enough_data`, or `not_run`,
the state (`may_be_shown`, `collecting`, `not_shown`), the statements that may be shown, the one sentence that may be
said, and the served file with its own sha256. A route learns a state from the registry only; an entry may be shown
only when every gate passed, and the reader refuses anything else. Today it holds the weather statements versions 1
and 2 (both may be shown; version 2 pools two years and serves the six statements of
[weather-delay.md](weather-delay.md), version 1 the earlier five) and E1 versions 1 and 2, both collecting,
each with its gates as section 4 prints them and its sentence from section 4 word for word (version 2 has no table for
serving, only walk-forward folds), and the five outlook producers of section 15. `GET /api/v1/forecasts/track-record` answers collecting, each producer as its id,
version, state, gates, sentence and sources and nothing else of it, newest version first, and no score; should the
registry ever let a producer be shown before the score table of section 12 exists, the route answers 503 rather than
show it. `GET /api/v1/weather-delay` serves the weather statements (in [weather-delay.md](weather-delay.md), Files and
rerun). No route reads an E1 table yet, and the card is unchanged.

**The E1 artefact, format version 1 (WP-16.3a, 2026-11-13).** Written by `gerlines-predict e1 fit` to a folder
`data/predict/e1/<first day>_<last day>/` with two files the API reads and a report it does not:

1. `e1.json`, the header: `format` is `gerlines-e1`, `format_version` 1, `byte_order` little; `body` names `e1.bin`
   with its bytes and sha256 (a reader refuses a body whose sha256 differs); `rows` 80; `groups` (`long_distance`,
   `regional`, `sbahn`) and `categories` (each GerLines category code to its group); `buckets` (`0_15`, `16_30`,
   `31_60`, `61_120`, `over_120` with upper edges 15, 30, 60, 120 and none) and `bands` (`on_time`, `1_5`, `6_15`,
   `over_15` with upper edges 0, 5, 15 and none); `grid` from -15 to +60 minutes (76 values); `min_runs` 20;
   `columns`, each with `name`, `dtype`, `offset`, `length`, `shape` and the typed array to map it to; `fit` (window,
   days, the time the table was known, counts, every input file with its sha256, the sample's manifest sha256 and the
   source with its licence), `rules`, `code` and `model_version`.
2. `e1.bin`, the body: the columns one after another, each starting at a multiple of 8 bytes. `level`, `group`,
   `bucket`, `band` (`Uint8Array`, 255 where a level has no group or band), `answer` (`Uint16Array`), `runs`,
   `observed`, `cancelled` (`Uint32Array`) and `ge` (`Uint32Array` of 80 times 76, row-major: `ge[r * 76 + k + 15]`
   is the number of observed errors of row `r` at or above `k` whole minutes).
3. Rows: 5 bucket rows (index `m`), 15 group and bucket rows (`5 + g * 5 + m`), 60 group, bucket and band rows
   (`20 + (g * 5 + m) * 4 + b`). `answer[r]` is the row that answers for `r`: itself from 20 runs, else its parent's
   answer; a bucket row answers itself.

A query is a category (a code or a group name), the minutes ahead (planned arrival minus the as-of moment, may be
fractional or negative) and the feed's delay in seconds. The reader (`gerlines_predict.e1.reader`, rules 1 to 6 in
its docstring) computes, with every division a single IEEE division of two integers so that both languages give the
same double:

- `f` = the delay in whole minutes truncated toward zero; bucket `m` (minutes ahead at most 15, 30, 60, 120, else 4;
  negative is 0); band `b` (`f` at most 0, 5, 15, else 3); the row `r(b)` is `answer[20 + (g * 5 + m) * 4 + b]` for a
  known group, else `answer[m]`.
- raw chance of `T` (6 and 16) at row `r` and minute `x`: with `k` = `T - x` clamped to -15 and +60,
  `(cancelled[r] + ge[r][k]) / (observed[r] + cancelled[r])` under the default rule (a cancelled stop counts as late),
  `ge[r][k] / observed[r]` under DB's rule; missing when the denominator is 0.
- raw offset at row `r`: the smallest `q` from -16 to +59 with `5 * (observed[r] - ge[r][q + 1]) >= 4 * observed[r]`,
  else +60; missing when `observed[r]` is 0.
- the chance is the largest of the raw chance at `r(b)` and `f`, and of every lower band `b' < b` at `r(b')` and that
  band's upper edge (0, 5, 15); then clamped to 0.005 and 0.995. The bound is the largest of `f` plus the offset of
  `r(b)` and of each lower band's edge plus the offset of `r(b')`. The answer also names the level of `r(b)` and its
  runs.
- missing values: when the raw value at the query's own band `r(b)` is missing (no observed error for the bound, no
  question at all for a chance), that whole answer is missing, whatever the lower bands hold; a lower band whose raw
  value is missing is skipped in the maximum. The header's `notes.missing` says the same. All counts are below 2^32,
  but `5 * observed` is not: compute in 64-bit integers or doubles, never in 32-bit ones (`notes.integers`).
- the bias of the maximum (`notes.monotone_bias`): where the table falls across a band edge the maximum holds the lower
  band's value, which is upward-biased. Measured on the three fold tables of the walk-forward backtest (section 4,
  `gerlines-predict e1 diagnose`, the same integer counts from a second implementation): it changed the chance of 6 minutes on 1,079,590 of 61,360,851
  test pairs (1.76 %) and raised it by 3.2 points on average; on those pairs the held chance was 98.7 %, the observed
  share 96.6 % and the raw table 95.6 % (Brier 0.0307 held against 0.0297 raw; 0.10342 against 0.10340 over all
  pairs). The worst cells are S-Bahn 61 to 120 minutes ahead with a feed delay of 16 to 20 minutes (held 94.3 %,
  observed 73.8 %, raw 61.6 %, 3,367 pairs) and over 30 minutes (held 94.3 %, observed 61.9 %, raw 70.1 %, 1,363
  pairs). The rule stays for format version 1; the next fit replaces it (section 4, Before the next fit).

Parity fixture: `pipelines/predict/tests/fixtures/e1/` holds a synthetic table in this format (seeded counts that
reach every branch: fallbacks to both parents, a key whose questions were all cancelled, offsets at both ends, falls
across band edges, and a key of 1,999,999,500 observed errors, regional 31 to 60 minutes 1 to 5,
so `5 * observed` exceeds 32 bits) and
`vectors.json.gz`, 10,000 seeded queries with the Python reader's answers under both rules as columns; a TypeScript
reader must give the same bound, level and runs and the same chances to the bit, and should compare the body by its
sha256 and the header by content (the repository's formatter lays the committed header out its own way). A
second reader written from this section and the header alone matched all 10,000 vectors (in Python, whose integers do
not overflow). The
synthetic table is 25,760 bytes; a fitted table has the same size whatever its window.

**The E1 artefact, format version 2 (2026-11-14).** Written by `gerlines-predict e1 fit-v2` and by each week of
`e1 walkforward` (section 4, E1 version 2) to a folder with the same two file names; `format` is `gerlines-e1`,
`format_version` 2. A reader of version 1 refuses it and the other way round. The curves are fitted when the table is
built, so a reader looks values up and does no arithmetic beyond two clamps and one integer addition.

1. `e1.json`, the header: `byte_order` little; `body` names `e1.bin` with its bytes and sha256 (a reader refuses a
   body whose sha256 differs); `rows` 20; `groups`, `categories` and `buckets` as in version 1; `keys` from -15 to +60
   whole minutes of the feed's delay (`size` 76); `min_runs` 20; `rails` (0.005 and 0.995); `columns`, each with
   `name`, `dtype`, `offset`, `length`, `shape` and the typed array to map it to; `notes`; `fit`, `rules`, `code`,
   `model_version` and `source` as in version 1.
2. `e1.bin`, the body, each column starting at a multiple of 8 bytes. Per row (20 values): `level` (`Uint8Array`, 0
   bucket, 1 group and bucket), `group` (`Uint8Array`, 255 for a bucket row), `bucket` (`Uint8Array`), `answer`
   (`Uint16Array`), `runs`, `observed`, `cancelled` (`Uint32Array`). Per row and key (20 times 76, row-major,
   `value[r * 76 + k + 15]`): `p6_late`, `p16_late`, `p6_void`, `p16_void` (`Float64Array`; NaN is missing), `bound`
   (`Int16Array`, whole minutes; -32768 is missing), `questions` and `key_runs` (`Uint32Array`, what each key was
   fitted on; a reader does not need them).
3. Rows: 5 bucket rows (index `m`, every category), then 15 group and bucket rows (`5 + g * 5 + m`). `answer[r]` is
   `r` itself, except a group and bucket row with fewer than 20 runs, which answers from its bucket row `m`.

A query is a category (a code or a group name), the minutes ahead and the feed's delay in seconds
(`gerlines_predict.e1.curve_reader`, rules 1 to 5 in its docstring):

- `f` = the delay in whole minutes truncated toward zero; bucket `m` as in version 1; the row is `answer` of the
  query's group and bucket row, or of bucket row `m` for a category outside the three groups.
- key `k` = `f` clamped to -15 and +60.
- the chance of 6 (16) is `p6_late[r][k]` (`p16_late`) under the default rule, a cancelled stop counting as late, and
  `p6_void` (`p16_void`) under DB's rule; NaN gives no answer; otherwise clamped to 0.005 and 0.995.
- the bound is `bound[r][k] + f - k`: inside the keys the stored value, outside them the end key's value moved by the
  distance from the end key (the error at the end key is kept); -32768 gives no answer.
- the answer names the level and runs of row `r`.

Every stored curve is non-decreasing along the keys (the package's reader refuses a table where one falls), so no
running maximum is applied and the upward bias measured for version 1 does not arise. Each stored chance is the IEEE
double of one division of two integer sums, written by Python; a TypeScript reader reads the same bits from the
`Float64Array` and must not recompute them.

Parity fixture: `pipelines/predict/tests/fixtures/e1-v2/` holds a synthetic table of format version 2, built from
seeded counts through the real fit (`gerlines_predict.e1.curve_vectors.synthetic`: joining thin keys, pool adjacent
violators, filling) and `vectors.json.gz`, 10,000 seeded queries with the Python reader's answers under both rules. The
queries reach a group cell that answers from its bucket cell, a cell whose questions were all cancelled (no bound, no
chance under DB's rule), keys without a question, and feed delays beyond both ends of the keys
(`curve_vectors.reach`, tested). A TypeScript reader must give the same bound, key, level and runs and the same
chances to the bit; compare the body by its sha256 and the header by content (the formatter lays the committed header
out its own way). The body is 64,192 bytes whatever the window.

## 12. The public track record

Read from `forecast_score` only, each number with its window, its count and the reference beside it.

| Panel | Shows | Minimum, else collecting n of N |
| --- | --- | --- |
| Headline | when we said about 30 %, it happened in 31 % of cases | 1,000 resolved forecasts over 14 service days |
| Reliability diagram | forecast against observed per bin, with counts and intervals | 100 per bin, 5 bins |
| Skill | against the usual rate, against the delay staying as it is, and for arrivals against the operator's own live forecast, including where that forecast is better | 30 service days and an interval that excludes zero, else no clear difference |
| Range check | share of arrivals under the 8 in 10 bound by horizon | 400 per cell |
| Over time | weekly scores with model changes marked | 8 weeks |
| Sparse questions | resolved count, score against the base rate, recent examples of what we said and what happened | 200 resolved on 30 days, before that counts and examples only |
| Method | definitions, references, void rules, sources and licences, the last scoring run | always |

No ranking of operators by forecast skill: it measures predictability, not quality.

## 13. Left out on purpose

A point forecast of our own in place of the feed's. Graph neural networks, transformers and simulators (no GPU, and
on a comparable benchmark the learners were close). A language model as a forecaster. A network-wide state feature
(0.00005 Brier in the measurement). Pooling and extremising of several producers. A Python serving process and a
stored stream of dense snapshots. A waterfall of contributions per tree-model forecast. Online conformal adaptation
(weekly refits and the kill switch come first). Reconciliation of the outlook across levels. Platform change
probabilities (a base rate in the station view). An experiment tracker: run folders and `model_version` are enough.

## 14. Not verified

- E1 against the feed: run on three weeks of the archive sample as evidence (section 4, E1 as built), not on 26
  folds, not on our recordings and not as a shadow; B2a: not run.
- E1 version 2: four test weeks and two untouched weeks of summer 2025 (section 4, E1 version 2), not 26 folds, not
  the autumn season, not our recordings; no TypeScript reader of format version 2 exists yet, so parity rests on the
  Python reader and the committed vectors.
- The cost of evaluating trees in TypeScript, the size of the E1 artefact and every storage figure marked assumed.
- Whether a table fitted on IRIS forecasts of 2025 transfers to DELFI and gtfs.de forecasts of 2026.
- Whether DELFI minimum transfer times match practice at large stations and whether timed transfers wait.
- Every threshold of the section and clearing questions, shared with [signals.md](signals.md) section 9.
- The outlooks of section 15: the routes in a running server and on a deploy layout (tested through the app with the
  committed files only); the served punctuality files (written once as a format preview and parsed by the contracts,
  never served); day-ahead forecasts for the recorded days, which need the series to reach them; whether transfer
  pairs resemble transfers people make; the durations against any source but IRIS messages.
- Whether a model derived from an ODbL database is a produced work; attribution is kept either way.

## 15. Outlooks from history

Built 2026-12-03 from files alone: five producers that answer from history where no feed forecast exists, each under
a protocol fixed before its test window was read (`pipelines/predict/src/gerlines_predict/outlook/protocol.py`,
committed first, before any scoring; of the two constants chosen on a design window the pseudo-counts
were committed before the punctuality test was run, the station size cuts were fixed in the file before a pair was
counted but committed together with the scoring code, after the transfer test had been read; the
scoring code of the network, transfer and duration producers was itself first committed there, after their first
test reports had been read). Code
`gerlines_predict/outlook/`, commands in the [package README](../pipelines/predict/README.md), routes in section
15.7. After the second protocol (15.8) three may be shown and two failed a gate and are not shown.
The one sentence that may be said about each producer is its entry's `sentence` in the model registry, which
`outlook registry` writes from the figures of the final report.

| Producer | Question | State | What decided |
| --- | --- | --- | --- |
| `network-outlook` | Q3, the share of rail arrivals under 6 minutes late tomorrow, with a fan | may be shown: one day ahead for Germany and each kind of train, two days ahead for long-distance trains only | every gate; further ahead the fan's coverage or the untouched weeks failed |
| `disruption-duration` | how long completed runs of trains reporting one cause lasted at a station | may be shown as a description: 22 of 40 classes; its chance of ending within 60 minutes and its delay decay were withdrawn | lengths stable between the years within 10 points, a weak check (15.2) |
| `transfer-success` | Q2 as a table | may be shown: 200 of 252 cells | section 10's row passed on the piebro window, where one of ten calibration bins was undecided; the frozen second protocol (15.8) judged the recipe on the archive's 2025, where every bin passed |
| `punctuality-outlook` | the chance of an arrival under 6 minutes late per station or line, weekday, hour and kind | not shown | the day range covers too much, and the grid per kind of train is miscalibrated |
| `line-outlook` | a line's share on time tomorrow | not shown, versions 1 and 2 | the fan covers 72 % (version 1) and 70 % (version 2, pooled errors, on the archive's 2025), not 80 %: one line-day in ten is entirely on time, which a logit range never reaches |

**Rules common to the five.** Splits in time order and in whole weeks: a design window for choices, a test window
scored once the protocol was committed, an untouched window read once at the end. Intervals that decide are the
scorer's Newey-West intervals across days with fixed-b critical values (lag 3; for a forecast h days ahead lag
max(3, h + 2)), on at least 30 days. A gate answers passed, failed or not enough data; a producer whose family gate
does not pass shows nothing, and inside a passing one only the display cells that pass are listed in the model
registry's `shows`. On time means an observed arrival delay under 360 s; a cancelled stop is not an observed
arrival. A nationwide public holiday is a Sunday. The day and the hour are those of the planned arrival in
Europe/Berlin. Named days stay in the scored windows.

**Sources.** The converted piebro months 2025-11-03 to 2026-10-31 (CC BY 4.0; finals at DB stations as IRIS last
reported them, whole minutes), and the Bahn-Vorhersage archive of 2024 and 2025 (ODbL; its arrivals at the 616 plan
stations of [weather-delay.md](weather-delay.md), the 40 busiest stations of each Land, and the delay cause codes of
its final rows there). Finals are
IRIS's own last word (D-088): none of the figures below is a distance to independently observed arrivals.

**Persons rule.** The neutral IRIS codes (2, 3, 5, 6, 7, 8, 13, 19, 23, 67) are dropped while an archive row is
decoded, before anything is grouped or written: no intermediate file, report or served file of this package holds
them, with or without a place or a time, and the class has no duration. A test holds the package's cause map equal
to `services/ingest/src/signals/causes.ts` without its neutral and quality codes.

### 15.1 The network's day ahead (`network-outlook`)

- **Series.** Per day and entity (Germany, long-distance, regional, S-Bahn) the share of observed rail arrivals
  under 6 minutes late.
- **Method O.** On the logit scale: the usual value is the median of the 8 previous known days of the target's
  weekday type (workday, Saturday, Sunday or holiday); the forecast is the usual value plus a slope times how far
  the last observed day lay from its own usual value, the slope fitted by least squares through the origin on every
  earlier forecast whose target has passed (from 60 pairs); the fan is the forecast plus the empirical quantiles
  (5, 10, 25, 50, 75, 90, 95 %) of the earlier errors of the same horizon (from 60). Nothing after the origin day is
  read: a test changes every later day and compares the forecasts.
- **Reference.** Seasonal naive: the same weekday one or two weeks earlier, with a fan from its own earlier errors.
- **Windows.** Design: the archive's arrivals of 2024. Test A: the same recipe on the archive's 2025 (thin members
  left out). Test B, which decides: the piebro series, targets to 2026-09-27 (185 days one day ahead after the
  warm-up). Untouched: 2026-09-28 to 2026-10-25.
- **Gates per entity and horizon.** Mean absolute error of the median under the naive forecast's, paired by day,
  interval below zero; the weighted interval score of the fan under the naive fan's; the 80 % interval covers 75 to
  85 % with its interval inside 70 to 90 % and the 50 % interval 42 to 58 %; the same sign on test A; on the
  untouched weeks both differences keep their sign.

Measured (points of share; test B unless said):

| entity | days ahead | days | error, model | error, naive | difference (95 %) | 80 % range covers | archive 2025, model and naive (days) | untouched weeks, model and naive | shown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Germany | 1 | 185 | 1.27 | 2.21 | -0.94 (-1.26 to -0.62) | 81.6 % (75.6 to 87.6) | 1.57 and 2.38 (320) | 1.43 and 1.65; its 80 % range covered 64.3 % (18 of 28 days) | yes |
| Germany | 2 | 181 | 1.60 | 2.25 | -0.65 (-0.98 to -0.32) | 78.5 % (71.2 to 85.7) | 1.71 and 2.38 (319) | 1.98 and 1.66 | no: the untouched weeks |
| long-distance | 1 | 185 | 3.93 | 6.68 | -2.75 (-3.78 to -1.72) | 84.3 % (78.8 to 89.8) | 4.00 and 5.68 (320) | 4.33 and 5.70 | yes |
| long-distance | 2 | 181 | 4.97 | 6.76 | -1.79 (-2.74 to -0.85) | 81.8 % (75.1 to 88.4) | 4.44 and 5.65 (319) | 5.38 and 5.73 | yes |
| regional | 1 | 185 | 1.47 | 2.29 | -0.82 (-1.18 to -0.46) | 80.5 % (73.5 to 87.6) | 1.85 and 2.63 (320) | 1.65 and 2.01 | yes |
| regional | 2 | 181 | 1.84 | 2.34 | -0.50 (-0.86 to -0.14) | 74.6 % (66.5 to 82.7) | 2.09 and 2.63 (319) | 2.28 and 2.02 | no: coverage, the untouched weeks |
| S-Bahn | 1 | 185 | 1.38 | 2.36 | -0.98 (-1.29 to -0.68) | 80.5 % (75.1 to 86.0) | 1.74 and 2.57 (320) | 1.41 and 1.86 | yes |
| S-Bahn | 2 | 181 | 1.66 | 2.39 | -0.73 (-1.03 to -0.43) | 79.0 % (72.2 to 85.8) | 1.86 and 2.56 (319) | 1.87 and 1.86 | no: the untouched weeks |

From three days ahead no cell passed: the fan's coverage falls to 73 to 77 % and from five days the fan no longer
beats the naive fan. The forecast adds to the usual value only one day ahead (error 1.27 against 1.63 for the usual
value alone); beyond that it is the usual value. The chance of a day worse than usual (the share under the usual
value minus 5 points) passed its own gate only for long-distance trains one day ahead and is served only there.
The untouched weeks hold 28 days: their figures are signs, not intervals. On them the 80 % range of Germany's
day-ahead forecast held 18 of 28 outcomes, 64.3 %, well under its 81.6 % on the test window (long-distance 79 %,
regional 71 %, S-Bahn 79 %): the protocol asked only for the sign of both differences there, so the cell is shown,
and the registry's sentence says the 64.3 %.

**What the route serves, and from when.** The served file holds, for every observed day from 2026-03-26 on, the
forecasts made from that day for the horizons that may be shown, and every observed day of the series with the
forecast made the day before it where one exists (none before 2026-03-27: the recipe needs earlier pairs and
errors first). For the instant a screen shows the route takes as origin the newest observed day that was complete
before that instant, serves the fan made from it and cuts the history there, so nothing known only afterwards
leaves (the first build answered every instant from the last day of the series, a look-ahead on the replay
clock, since corrected). One day ahead of a fresh origin is the day of the instant itself; **a tomorrow asked today
lies two days ahead**, where only long-distance trains passed. The series ends on 2026-10-31: for an instant of
2026-11-05 the origin is that day and the day after the instant lies six days ahead, where nothing passed, so the
route says so (`tomorrow.reason` `not_shown`) and serves the newest forecast with its own dates. A forecast for the
day the screen shows needs the series to reach the day before it: one more piebro month (not published on
2026-12-03), or daily shares from our own rollups once a comparison of the two sources exists.

### 15.2 Disruption durations (`disruption-duration`): a description of completed runs

**Withdrawn on 2026-12-03.** The first build served, per class, the chance that a run
is over within 60 more minutes after 0, 30, 60 and 120 minutes, and a delay decay curve. Both are withdrawn:

- **The chance was conditioned on the future.** A run counts only once it has three trains, so a run "at its
  start" is already known to go on to a third train. For a signal failure the served chance at the start was 37 %;
  it is about 88 % over every first affected train and about 65 % read at the third train.
  The check that passed
  compared one year's completed runs with another's, which a selected sample passes as easily as a fair one. No
  chance is served until it is anchored at a moment a person can stand in (the third train's passage) and judged on
  data that were not used to judge the first one (section 15.8).
- **The decay curve came from a biased sample**: the first 150 runs per class and month in the order of the EVA
  number (27 of 607 stations for signal failures), and its start bin held the trains that
  define the run.

What stays is a description, worded as one:

- **Affected passage.** A final row of a train at one of the plan stations of [weather-delay.md](weather-delay.md)
  (616 stations, the 40 busiest of each Land, 647 EVA numbers; not "the 616 busiest") whose message codes hold a
  non-neutral delay cause, at its final time; one per train, station and cause.
- **Run.** Per station and cause, a chain of affected passages of different trains at most 60 minutes apart, with
  at least 3 trains; its length is last minus first passage. A run that touches a day whose archive member is
  missing or thin is dropped. Families (infrastructure, weather, external, operational) are built the same way from
  the union of their causes.
- **Served.** Per class the completed runs counted, the quantiles of their length and the share longer than each
  minute of a grid. Fit 2024, test January to August 2025, a third window October to December 2025; September 2025
  (thin members) is in none; the served figures pool the three.
- **Checks, of the description only.** 200 runs on 30 days in the later windows; the share of at most 60 minutes
  (and, of the runs longer than 30 and than 60 minutes, the share over within 60 more) in 2024 within 10 points of
  the later window's, its interval across days inside plus or minus 15; the classes together describe later runs
  better than one share for every cause (Brier 0.2089 against 0.2142 on 590,510 runs, interval below zero).
  **This tolerance is weak**: the gain over one share for every cause is 2.5 %. Put one pooled share in place of
  a class's own (pooled: the 2024 completed runs of every cause class, families left out; 30.9 % of them lasted at
  most 60 minutes) and judge the 22 classes shown on both later windows: 15 pass when only the reading at the start
  is judged (the share of at most 60 minutes), and 11 pass when the readings
  after 30 and 60 minutes are judged too, as the check itself does (11 as well on the 2025 months alone). The check
  says the lengths are stable from year to year, not that a class is told apart sharply.

Completed runs of three or more trains (all three windows pooled; minutes):

| class | runs | 25 % | median | 75 % | 90 % |
| --- | --- | --- | --- | --- | --- |
| construction | 110,890 | 56 | 90 | 154 | 270 |
| infrastructure.signal | 73,586 | 47 | 79 | 134 | 227 |
| infrastructure.switch | 34,327 | 52 | 88 | 154 | 272 |
| infrastructure.track | 49,443 | 57 | 94 | 170 | 343 |
| infrastructure.interlocking | 21,149 | 55 | 95 | 179 | 359 |
| infrastructure.level_crossing | 18,887 | 57 | 90 | 147 | 250 |
| infrastructure.catenary | 12,075 | 58 | 101 | 189 | 338 |
| infrastructure.capacity | 14,212 | 50 | 77 | 127 | 212 |
| infrastructure.speed_restriction | 13,869 | 61 | 102 | 167 | 334 |
| operational.preceding_train | 545,350 | 61 | 117 | 257 | 587 |
| operational.previous_trip | 305,006 | 56 | 94 | 174 | 322 |
| operational.rolling_stock | 155,563 | 41 | 67 | 110 | 175 |
| operational.overtaking | 144,853 | 60 | 99 | 178 | 335 |
| operational.dwell | 52,120 | 46 | 72 | 115 | 186 |
| operational.crossing | 43,785 | 56 | 83 | 123 | 200 |
| operational.connection | 36,778 | 43 | 63 | 104 | 144 |
| operational.general | 32,134 | 40 | 66 | 108 | 166 |
| operational.crew | 29,391 | 43 | 68 | 107 | 177 |
| operational.diversion | 3,003 | 43 | 66 | 106 | 162 |
| family infrastructure | 238,814 | 57 | 99 | 183 | 361 |
| family external | 11,937 | 46 | 77 | 133 | 253 |
| family operational | 726,253 | 64 | 126 | 322 | 873 |

Not shown: animals, objects, ordnance, vandalism, bridges, closures, trains from abroad and the weather family
(under 200 runs or a miss in the third window), trees and other weather (undecided), storm, station facilities
(11 to 16 points apart between the years), strike, flood, landslide, snow and ice (too few runs in a window). The
neutral class: by rule.

**The recorded week** (2026-11-08 to 11-14, the non-neutral delay causes of our own IRIS recording, by planned
time; reported, no gate): signal failure 250 runs with a median of 71 minutes against the archive's 77, building
works 375 runs with 84 against 87 minutes; the operational family differs (median 315 against 126 minutes).

**What these figures are not.** Not a chance for a fault that has just begun: a run needs three trains to count, so
faults that touched one or two trains are missing and every figure is conditioned on the run having gone on. Not
the life of the fault and not its length elsewhere: only how long trains at one station kept reporting a cause, as
DB's message named it.

### 15.3 Transfer success (`transfer-success`)

- **Pairs.** At one station: an arrival of one run and a departure of another with a different line name, both
  rail, 1 to 30 planned minutes between them, both in the same converted day file (pairs across the end of a
  service day are missing). 357 million pairs in the fit window.
- **Outcome.** Question Q2's rule with 180 s: holds when neither stop is cancelled and the final departure is at
  least 3 minutes after the final arrival; void when a final is missing without a cancellation.
- **Keys.** Planned minute, the kinds of the two trains (9 pairs), station size by observed rail arrivals a day in
  the fit window: small under 200, medium to 449, large to 799, hub from 800 (22 hubs, 83 large, 247 medium, 5,030
  small; the cuts are the quartiles of the squared arrivals, fixed before a pair was counted).
- **Method T0.** The share that held per key, shrunk with 200 pseudo-pairs to the kinds' share of that minute and
  that to the minute's share, then made non-decreasing in the planned minutes by weighted isotonic regression.
- **Windows.** Fit to 2026-05-30, test 2026-06-01 to 08-30, untouched 2026-09-28 to 10-25 with a table refitted to
  09-26. The served table is refitted to 2026-10-31.

| planned minutes | test pairs | observed | table | gap, points (95 %) | untouched: observed | gap |
| --- | --- | --- | --- | --- | --- | --- |
| 1 to 2 | 7,497,228 | 28.9 % | 29.2 % | -0.3 (-0.8 to +0.3) | 29.1 % | -0.1 |
| 3 to 4 | 9,983,970 | 65.4 % | 66.2 % | -0.9 (-3.1 to +1.4) | 67.9 % | +1.7 |
| 5 to 6 | 11,072,440 | 76.2 % | 78.2 % | -2.0 (-4.6 to +0.7) | 78.9 % | +1.1 |
| 7 to 9 | 15,135,212 | 81.2 % | 83.1 % | -1.8 (-4.2 to +0.5) | 83.8 % | +1.2 |
| 10 to 14 | 24,922,376 | 84.2 % | 86.5 % | -2.3 (-4.7 to +0.1) | 87.1 % | +1.1 |
| 15 to 19 | 25,118,954 | 86.6 % | 88.5 % | -1.9 (-4.2 to +0.4) | 89.2 % | +1.2 |
| 20 to 30 | 52,878,642 | 87.7 % | 89.9 % | -2.3 (-4.6 to +0.1) | 90.3 % | +1.0 |

Brier 0.1341 against 0.1373 for one rate per band (skill 2.3 %, interval below zero) on 146.6 million test pairs,
0.1165 against 0.1192 on the untouched weeks. Both criteria of section 10's transfer row hold on both windows. The
protocol added section 10's ten-bin calibration gate: eight bins passed and one (chances of 70 to 80 %, 13.7 million
pairs) had a gap of -2.7 points with an interval reaching -5.3, which the rule reads as not enough data; on the
untouched weeks every bin passed. By the first protocol the table was therefore collecting; the second protocol
(15.8) then judged the same recipe on the archive's 2025, where every bin passed, and the table is shown in the 200
cells that pass on both tests.
Of the 252 cells (kinds, size, band) 201 had their own gap within 5 points; the largest misses are transfers from
long-distance trains (the table 5 to 8 points too high in that summer). `--waive calibration` on the command
writes the table as if that gate were left out, naming the waiver in its report: a change of a gate rule, which needs a decision
line first and was not taken here. With 2 minutes needed 46 % of the pairs of 1 to 2 planned minutes held, with 5 minutes 14 %.

**What a pair is not.** Not a transfer a person made: nothing is known about platforms, walking or whether a train
waited, pairs count once each so large stations weigh most, and times are whole minutes of IRIS's last word.

**Where it is shown.** The journey planner asks the route per change with the stop id of the station (`stop`, which
the API turns into the EVA number; an unknown stop gets no answer, never the small class) and says the chance in the
words of the outcome above, only where the cell may be shown.

### 15.4 The punctuality grid (`punctuality-outlook`, not shown)

For a station (by EVA) or a line, a weekday, an hour and a kind of train: the chance that an observed arrival is
under 6 minutes late, from the 26 weeks before the forecast week, the cell's count shrunk with one pseudo-count
(stations 100, lines 200, chosen on the design window) to the entity's hour of the weekday type, that to the
entity's rate, that to the network's rate of the hour; and the range of the day's share as the order statistics of
the cell's daily shares (the `floor(0.1 (n + 1))`-th and `ceil(0.9 (n + 1))`-th of `n` days, from 12 days of
which at least half have 8 arrivals). A cell under 20 arrivals on 8 days is missing.

Test, 13 weeks from 2026-06-29, one fit per week (stations, 36.5 million arrivals): Brier 0.1201 against 0.1300
for the usual rate of the hour (skill 7.7 %) and 0.1233 for one rate per station (2.6 %), both intervals below
zero, and calibrated over all trains in every bin. It failed: the day range covered 92.1 % of 998,783 cell-days
(the band is 75 to 90 %); per kind of train the chances for long-distance trains were 5 to 7 points too high (their
punctuality fell that summer against the 26 weeks before), and S-Bahn cells with a chance under 60 % were 7 to 25
points too low (a bad hour of the last half year is often a works period that has ended). Lines: the same picture,
and their calibration failed in the low bins. The untouched weeks were not scored by this producer (the format
preview of its files pooled their counts into a fit, never into a score), so a second version (a shorter or
weighted window for the level, the range from pooled residuals) can still be judged on them and on the next month.

### 15.5 A line's day ahead (`line-outlook`, not shown)

Method O on each line's own daily share, on days with 30 or more observed arrivals (792 lines; a line is the runs of
one name that share a station, since the source carries no operator). One day ahead, regional lines: error 7.57
points against 9.97 for the naive forecast (skill 24 %), S-Bahn 5.53 against 7.52, both gates on the median and on
the fan's score passed. It failed on coverage: the 80 % range held 72.4 and 73.3 % of the outcomes. Only one and
two to three days ahead were run. The untouched weeks were not scored by this producer.

### 15.6 Files and rerun

Intermediate files under `data/predict/outlook/` (0.4 GB), served files under `data/predict/outlook/served/`
(the folder `FORECAST_ARTEFACTS_DIR` points at, beside `weather-delay/`), commands in the package README. Each
report and served file is written without clock time, so a rerun on the same inputs gives the same bytes; the
registry pins each served file by its sha256 and its report by the report's.

### 15.7 Routes

All under the rules of section 11: the registry alone decides the state, a file gives numbers only under its pin,
and a number leaves only for a display cell the registry lists. An answer that may not be shown holds the entry
with its gates and its sentence and no number (`available` false, `reason` `not_shown`).

| Route | Answers |
| --- | --- |
| `GET /api/v1/forecasts/outlook?at=` | as it stood for the instant `at` (else now): the fan per entity from the last day complete before it, the horizons shown and not shown, the forecast for the day after `at` where one may be shown, and the history up to that last complete day, each day with the forecast made the day before where one exists |
| `GET /api/v1/forecasts/disruption-durations?third_train=other_stations` or `?station=<eva>` | per shown class the quantiles and the survival curve of completed runs; the classes not shown with their gates. The reading at the third train (`afterThirdTrain`) does not carry over to the 40 busiest stations of each Land, so the route leaves it out unless the request asks for the group of 573 other stations or names one of them, and `thirdTrain.applies` says which |
| `GET /api/v1/forecasts/transfer` | the table with the realised gap's distribution per band; with `planned`, `from`, `to` and `size` or `station` one chance; `table.tests` holds how the cells did on both tests (200 of 252 shown, mean gap 1.84 points on the archive's 2025 and 2.30 in the summer of 2026, 48 of the 248 cells that passed on the archive failed that summer, 5.2 % of the archive's pairs without a size class left out) |
| `GET /api/v1/forecasts/punctuality?station=` or `?line=` | the grid of one station or line from its shard |
| `GET /api/v1/forecasts/punctuality/lines` | the lines that have a grid |

### 15.8 The second protocol (frozen 2026-12-03, before the pass it judges)

Three things are judged again, on data the first protocol never read: every station
of the Bahn-Vorhersage archive, fit on 2024 and test on 2025 (members marked thin or missing left out, 1 January
2024 has no member). The constants are in `outlook/protocol.py` under "The second protocol"; this text and they were
committed before the archive pass was written or run. Nothing of the archive beyond the arrivals and the cause codes
at the plan stations had been read before.

- **Transfers.** Method T0 exactly as in 15.3 (keys, pseudo-count 200, isotonic fit, a reference rate per band of
  planned minutes, 3 minutes needed), the pairs formed the same way from the archive's final arrival and departure
  rows; a station's size class is its piebro class, and a station without one is left out and counted. Gates on the
  archive test: reliability per band within 5 points with its interval inside 7.5; Brier under the band rate's with
  the interval below zero; and **every judged bin of the ten-bin calibration gate passes** (an undecided bin is not
  a pass). Only then is the table shown, and a display cell only when it has 400 pairs on 20 days and a gap within 5
  points on the archive test and on the piebro test window both. The table served stays the piebro fit. If a gate
  does not pass, T0 stays collecting and a recency-weighted version needs its own protocol; none is tried on this
  test.
- **Durations, read at the third train.** The run of 15.2. The reading is taken at the moment the third train of a
  run passes, which is when a run exists for anybody watching: the chance that its last train passes within 60
  more minutes, and the median, 75 % and 90 % of the minutes that remained. Fitted and judged only at stations
  outside the plan stations whose observed rail arrivals in the archive's 2024 are at least 100 a day, so no run
  that the first protocol read is in it. Gates per class: 200 test runs on 30 days; the 2024 chance within 5 points
  of the 2025 share, its interval across days inside plus or minus 10 (half the first protocol's tolerance, which
  was weak); and over the cause classes the Brier score of the class chances under that of one
  pooled chance, interval below zero. A class is served with this reading only when its gates pass, and the reading
  says which stations it is from. The decay stays withdrawn: it is not rebuilt in this protocol.
- **A line's day ahead, version 2.** The median as in 15.5. The fan no longer comes from the line's own few errors:
  it is the forecast plus the quantiles of the errors, on the logit scale, of every line of the same kind and the
  same horizon whose target day lies in the 56 days up to the origin (at least 200 errors). A line is the runs of
  one name that share a station, built from the archive's own station lists. Design and warm-up on 2024; gates of
  15.1 (error and interval score under the seasonal naive forecast's, the 80 % range covering 75 to 85 % with its
  interval inside 70 to 90 %, the 50 % range 42 to 58 %) on the archive's 2025 per kind and horizon band (1, and 2
  to 3). If they pass, the same recipe on the piebro series is confirmed on its weeks from 2026-09-28 to 10-25,
  which this producer has not scored: both differences keep their sign and the coverage is printed. The piebro
  test window was seen with version 1 and decides nothing.
- **Not attempted in this protocol:** a second version of the punctuality grid.

**Results of the second protocol (2026-12-03; `second/report.json`, a rerun gives the same bytes).** The pass read
728 archive members, every station. The judges peak at 1.4 GB.

*Transfers: passed, the table is shown.* T0 fitted on 614 million pairs of 2024 and judged on 583 million pairs of
334 days of 2025:

| planned minutes | test pairs | observed | table | gap, points (95 %) |
| --- | --- | --- | --- | --- |
| 1 to 2 | 31,001,134 | 28.6 % | 27.4 % | +1.2 (+1.0 to +1.4) |
| 3 to 4 | 38,632,962 | 65.0 % | 64.5 % | +0.5 (-0.1 to +1.1) |
| 5 to 6 | 43,510,617 | 78.1 % | 77.2 % | +0.9 (+0.2 to +1.6) |
| 7 to 9 | 58,466,322 | 83.4 % | 82.0 % | +1.4 (+0.8 to +2.1) |
| 10 to 14 | 100,878,541 | 86.8 % | 85.4 % | +1.5 (+0.9 to +2.0) |
| 15 to 19 | 98,200,694 | 88.6 % | 86.8 % | +1.7 (+1.2 to +2.3) |
| 20 to 30 | 212,057,104 | 89.8 % | 88.0 % | +1.9 (+1.4 to +2.4) |

Brier 0.1205 against 0.1229 for one rate per band (2.0 % better, interval below zero); all ten calibration bins
were judged and all ten passed (gaps +0.4 to +2.4 points, every interval inside plus or minus 5). So the gate that
was undecided on the piebro window is decided here, and the table may be shown: 200 of the 252 cells, those with
400 pairs on 20 days and a gap within 5 points on the archive test (248 cells) and on the piebro test window (201
cells) both. The served table is the piebro fit of 15.3; the registry lists the piebro gates that passed and the
three archive gates, and its sentence names the undecided piebro bin. The table ran 1 to 2 points low on the
archive's 2025 and about 2 points high on piebro's summer of 2026: a chance from it is good to a few points, not to
one.

*Durations at the third train: passed for 15 classes.* 573 stations outside the plan stations with 100 or more
observed arrivals a day in 2024; 487,194 test runs over the cause classes. The chances per class beat one pooled
chance (60.1 %): Brier 0.2334 against 0.2408, interval below zero. Per class, the 2024 chance against the 2025
share of runs over within 60 more minutes:

| class | runs 2024 | runs 2025 | 2024 | 2025 | gap, points (95 %) | verdict | half were over within |
| --- | --- | --- | --- | --- | --- | --- | --- |
| infrastructure.signal | 16,450 | 20,430 | 58.2 % | 58.9 % | +0.7 (-2.0 to +3.3) | passed | 44 min |
| infrastructure.track | 10,410 | 11,043 | 51.0 % | 54.1 % | +3.1 (+0.3 to +5.9) | passed | 58 min |
| infrastructure.interlocking | 5,320 | 4,955 | 53.1 % | 53.9 % | +0.8 (-3.4 to +5.1) | passed | 56 min |
| infrastructure.capacity | 4,477 | 4,216 | 74.0 % | 74.1 % | +0.1 (-1.9 to +2.2) | passed | 15 min |
| infrastructure.closure | 1,345 | 1,876 | 64.0 % | 60.9 % | -3.1 (-9.7 to +3.5) | passed | 35 min |
| operational.preceding_train | 234,794 | 229,056 | 53.3 % | 52.5 % | -0.8 (-1.7 to +0.1) | passed | 57 min |
| operational.previous_trip | 86,654 | 87,373 | 66.2 % | 64.6 % | -1.7 (-2.8 to -0.6) | passed | 31 min |
| operational.rolling_stock | 25,081 | 21,586 | 76.8 % | 80.6 % | +3.8 (+2.3 to +5.3) | passed | 3 min |
| operational.overtaking | 24,622 | 25,101 | 69.4 % | 68.4 % | -1.0 (-1.9 to -0.0) | passed | 24 min |
| operational.crossing | 16,155 | 17,469 | 75.2 % | 73.2 % | -2.0 (-3.1 to -0.9) | passed | 16 min |
| operational.connection | 5,715 | 4,664 | 86.5 % | 87.3 % | +0.8 (-0.2 to +1.8) | passed | at once |
| operational.general | 2,849 | 2,890 | 84.1 % | 84.0 % | -0.1 (-2.0 to +1.9) | passed | at once |
| operational.crew | 2,745 | 1,818 | 68.6 % | 68.1 % | -0.5 (-8.3 to +7.3) | passed | 12 min |
| family infrastructure | 62,648 | 68,312 | 54.5 % | 56.3 % | +1.8 (+0.7 to +2.9) | passed | 52 min |
| family external | 2,416 | 2,661 | 61.9 % | 59.7 % | -2.2 (-8.2 to +3.8) | passed | 43 min |
| family operational | 297,255 | 279,845 | 44.3 % | 43.4 % | -0.8 (-1.8 to +0.1) | passed | 84 min |
| construction | 16,692 | 24,965 | 66.1 % | 60.3 % | -5.8 (-7.7 to -4.0) | failed | |
| infrastructure.switch | 8,096 | 8,503 | 50.8 % | 56.7 % | +5.8 (+2.6 to +9.1) | failed | |
| infrastructure.level_crossing | 4,625 | 4,849 | 52.2 % | 62.8 % | +10.6 (+7.2 to +13.9) | failed | |
| infrastructure.speed_restriction | 4,413 | 3,214 | 59.8 % | 68.3 % | +8.4 (+3.6 to +13.3) | failed | |
| operational.dwell | 8,019 | 4,994 | 76.2 % | 81.7 % | +5.5 (+1.9 to +9.1) | failed | |
| infrastructure.catenary | 3,201 | 3,081 | 45.0 % | 49.8 % | +4.8 (-0.7 to +10.2) | undecided | |

Trains from abroad passed too (96.6 and 95.0 %), and closures as the table shows, but neither class is among the
22 shown by 15.2, so they carry nothing; weather, trees, vandalism and station facilities failed, the rest had too few runs or were undecided. A
class of 15.2 now carries `afterThirdTrain` (runs, the chance, and the median, 75 % and 90 % of the minutes that
remained) only if it passed here: 15 of the 22. For a signal failure the chance is 58.6 % over 36,880 runs of both
years, not the 37 % of the withdrawn reading and not the 65 % found at the plan stations: these are
other, smaller stations, and the file names them (`thirdTrain`: 573 EVA numbers, 100 arrivals a day). "Over" means
no further train with that cause passed within the chain; it is known for certain only an hour after the last one.

*A line's day ahead, version 2: failed, not shown.* 1,250 regional and 373 S-Bahn lines of the archive; the 29
long-distance lines had too few days with 30 arrivals. One day ahead the median beats the seasonal naive forecast
(regional 6.75 against 8.89 points on 320 days, S-Bahn 5.09 against 6.84; two to three days 7.06 against 8.86 and
5.31 against 6.81; every interval below zero) and the pooled fan beats the naive fan, but the 80 % range held
70.3 and 70.4 % of regional outcomes and 68.5 and 68.8 % of S-Bahn outcomes, under the 75 % asked, and the 50 %
range 41 to 43 %. Pooling the errors did not help, and the reason is now measured: 9.4 % of the line-days with 30
or more arrivals are entirely on time (242,321 line-days of the piebro year), and a range drawn on the logit scale
ends below 100 %, so it misses every one of them. A third version needs a range from counts (the number on time
out of the day's arrivals), judged on data it has not seen: the archive's 2025 is now spent for lines, the piebro
weeks from 2026-09-28 are still unscored by any line producer. Version 2 was not run on piebro at all, since no
cell passed on the archive.

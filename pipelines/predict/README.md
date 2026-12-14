# gerlines-predict

Delay predictions, the forecast scorer, the feed's error table E1 and the outlooks from history. First part, B0 and B1 for the
train card (WP-7.5): the B1 quantile builder, its backtest
against B0 and a zero baseline on the converted piebro months (docs/history.md), and the table the
API serves. Definitions, the backtest table and the shipping decision: [docs/predictions.md](../../docs/predictions.md).

## Commands

```sh
uv run gerlines-predict backtest --converted data/backfill/piebro --first 2025-11 --last 2026-10 \
  --window 3 --variants change --shards 3 --test 2026-02 2026-03 2026-04 2026-05 2026-06 2026-07 \
  2026-08 2026-09 2026-10 --out <folder>
uv run gerlines-predict table --converted data/backfill/piebro --first 2026-08 --last 2026-10 \
  --report <folder>/backtest.json --shards 3 --out data/predictions/b1-2026-08-2026-10.json.gz
```

`backtest` writes `metrics.parquet` (sums per test day, stops ahead, minutes bin and band),
`backtest.json` and `backtest.md` to the folder and prints the tables. Nothing intermediate is
written: each fold reads its training months again, day by day. `table` builds the variant the
report chose, keeps the stops-ahead values that shipped and writes gzipped JSON.

### Live shadow check

```sh
node pipelines/predict/scripts/shadow_details.ts --table <b1 table> --out <details.jsonl.gz> \
  --at 2026-11-07T08:00:00Z --at ...
uv run gerlines-predict shadow --details <details.jsonl.gz> --finals <finals.csv.gz> \
  --table <b1 table> --converted data/backfill/piebro --months 2026-08 2026-09 2026-10 \
  --out <shadow.json>
```

`shadow_details.ts` reads `DATABASE_URL` (a replay database, read only), builds each running
train's detail as of every instant in history mode with `services/live` and runs the API's
`forecastOf` on it; it writes the train's state and, per served stop ahead, the feed's predicted
arrival delay, the B1 values (the forecaster on the detail without the feed's predictions ahead)
and the card's values with their basis (the forecaster as served, D-065). The finals file is a CSV export of `stop_event` (columns
`trip_instance_id, stop_index, source_id, scheduled_arrival, final_arrival, final_quality,
cancelled`). `shadow` writes the diagnostics of the B1 table on live trains (answer shares, the
train-number mapping, levels, missing reasons); its score tables are retired and come from
`score-shadow`, which compares with their frozen reference (`--legacy`). Method: docs/predictions.md.

### Scorer (WP-16.1)

```sh
uv run gerlines-predict score --examples <day>.parquet ... --out <folder> \
  [--table <b1 table>] [--converted data/backfill/piebro --climatology 2026-08-01 2026-08-31] \
  [--models feed,feed_or_plan,b0,b1,card,feed_spread,clim] [--cancelled late|void] \
  [--unit minutes|seconds] [--held-out-month YYYY-MM] [--prior-report <earlier report.json>] \
  [--shards 8] [--exclude-crawl-gaps] [--from-sums <earlier out>/sums]
uv run gerlines-predict score-piebro --converted data/backfill/piebro --first 2026-09-02 \
  --last 2026-10-01 --table <b1 table> --climatology 2026-08-01 2026-08-31 --out <folder>
uv run gerlines-predict score-shadow --details <details.jsonl.gz> --finals <finals.csv.gz> \
  --table <b1 table> --legacy --document docs/predictions.md --min-pairs 30 \
  --min-clusters 30 --out <folder>
```

`score` reads examples, one row per question at one as-of instant, under the column contract in
`gerlines_predict/scorer/examples.py` (the interface the forecast-history sample writes);
`score-piebro` builds the backtest's pairs from converted days; `score-shadow` turns the shadow
driver's output into examples and reproduces the shadow check's tables. Every run checks the
known-time rule (a value or artefact known after its forecast stops the run), drops the named
days of `scorer/calendar.py` unless `--keep-named-days` (on `service_date_berlin` where the examples
carry it), and writes `manifest.json`,
`report.json` and a markdown summary without clock time, so a rerun gives the same bytes. Method
and the reproduced tables: [docs/predictions.md](../../docs/predictions.md), section Scorer.

A run may score producers from outside the scorer
(`run.Setup.producers`, `scorer.cli.score_command(args, producers)`): their columns are computed
from the outcome-free frame, each per-row known time they write is checked against `as_of` like
the feed's, their artefact files are inputs of the run (manifest and sums fingerprint), and one may
be a reference of its blocks. For their artefacts the beats gate counts its 2-day distance from the
first day each artefact serves (`gates.Window.artefact_first_served`), not from the window's first
day, so a walk-forward run with one table per test week is judged table by table; the B1 table and
the climatology are counted from the window's first day as before. Without producers nothing
changes.

### E1, the table of the feed's error (WP-16.3a)

```sh
uv run gerlines-predict e1 fit --sample data/forecast-sample/2025-10-27_2025-12-07 \
  --first 2025-10-27 --last 2025-12-07 [--out data/predict/e1/<first>_<last>] [--shards 4]
uv run gerlines-predict e1 backtest --sample data/forecast-sample/2025-10-27_2025-12-07 \
  --out <folder> [--sets feed,b0] [--shards 8] [--drift] [--from-sums <earlier folder>]
uv run gerlines-predict e1 diagnose --sample data/forecast-sample/2025-10-27_2025-12-07 \
  --backtest <backtest folder> --out <folder>
uv run gerlines-predict e1 vectors --table <table folder> --out <vectors.json.gz> \
  [--count 10000] [--seed 20261113]
uv run gerlines-predict e1 vectors --synthetic pipelines/predict/tests/fixtures/e1 \
  --out pipelines/predict/tests/fixtures/e1/vectors.json.gz
uv run gerlines-predict e1 answer --table <table folder> --category reg --minutes-ahead 25 \
  --feed-delay-s 240 [--cancelled late|void]
```

`fit` reads the sample's model days (D-093: rows in a crawl gap left out, the days its manifest
leaves out skipped) between two Berlin service days and writes a table folder: `e1.json` (the
header), `e1.bin` (the columns) and `fit.json` (shares per category group, which level answers
each key, where the raw table falls across a band edge). Two fits of the same window with the same
code write the same bytes. `backtest` fits one table per fold (each whole test week of the sample,
fitted on every model day up to the Saturday before it), scores each week with the scorer, E1 as
an external producer, once per reference set (`feed`: the bucket-only table `e1_bucket`, the
reference that matters (D-096), and for context the feed as a value and as a hard event, feed or
plan and the feed read as its own bound; `b0`: persistence of the current delay), renders the
pooled reports from the folds' sums and writes `backtest.md` and `backtest.json`; `--from-sums`
renders every report again from an earlier folder's sums, and the report files come out byte for
byte the same. `diagnose` sums the same scored pairs by the feed's delay inside the bands, per
key and per day (fixed point, so a rerun writes the same bytes): coverage and calibration gaps, the
running maximum's bias, weekday and weekend coverage. `vectors` answers seeded queries with the
Python reader, the parity check for a TypeScript reader; the committed fixture is a synthetic table
(`--synthetic`). Definitions, the artefact format and the results:
[docs/forecasting.md](../../docs/forecasting.md), E1.

The one sentence about E1 that may be used today (D-096, each figure confirmed
against the backtest in docs/forecasting.md section 4):

> On 21 service days in three whole weeks of November and December 2025, each forecast came from a
> table fitted only on earlier days of Bahn-Vorhersage's archive and on outcomes received before
> that week began. On the 50.4 million stop forecasts whose final came after the forecast time,
> E1's 8 in 10 bound was at or above IRIS's own last reported arrival 81.2 % of the time (95 %
> interval across days 79.7 to 82.8). How often it holds depends on the feed's delay: from 45 % for
> trains shown 6 or more minutes early to 85 %. On weekends it is wider than needed. On the same
> forecasts, with the stops cancelled after the forecast time counted as late (51.0 million in
> all), its chance of 6 or more minutes late had a Brier score of 0.121, against 0.158 for the feed
> read as a certain yes or no (difference -0.037, -0.043 to -0.031). A single error table per
> minutes-ahead bucket scores 0.122, so nearly all of the gain comes from turning the feed into a
> chance at all. These are distances to IRIS's own last word at DB stations in 2025, not errors
> against independently observed arrivals and not the error of the GerLines card. E1 has not passed
> the forecast gate (21 days instead of 28, no untouched month), its chances failed the calibration
> gate, and nothing of E1 is shown.

### E1 version 2

```sh
uv run gerlines-predict e1 walkforward --sample data/forecast-sample/2025-04-19_2025-08-31 \
  --part window --out data/predict/e1/v2-2025-04-19_2025-08-31 \
  [--prior-report <an earlier pooled report.json>] [--shards 8] [--runs feed-late,feed-void,b0-late] \
  [--from-sums <earlier folder>]
uv run gerlines-predict e1 walkforward --sample <same> --part month --out <a folder of its own>
uv run gerlines-predict e1 bydelay --sample <same> --part window --tables <walkforward folder> --out <folder>
uv run gerlines-predict e1 fit-v2 --sample <sample> --first YYYY-MM-DD --last YYYY-MM-DD --out <table folder>
uv run gerlines-predict e1 vectors-v2 --synthetic pipelines/predict/tests/fixtures/e1-v2 \
  --out pipelines/predict/tests/fixtures/e1-v2/vectors.json.gz
uv run gerlines-predict e1 answer-v2 --table <table folder> --category reg --minutes-ahead 25 \
  --feed-delay-s 240 [--cancelled late|void]
```

`walkforward` runs one part of the protocol in `gerlines_predict/e1/protocol.py` (fixed before any score was read):
`window`, the test weeks the gates are judged on, with the untouched month declared to the scorer, or `month`, the
untouched month's weeks, run once at the end, into a folder of its own (a folder that holds one part refuses the other). Per test week it fits E1 version 2 (format version 2) and version 1's
table, whose bucket rows are the reference `e1_bucket` (D-096), on the same fit days and files (eight weeks up to the
Saturday before the week, named days out, the file of the day before the first day in), scores the week once per run
(`feed-late`, `feed-void`, `b0-late`: the reference set and the cancelled-stop rule) from the week's files and the
file before it, with the scored days restricted to the week, and renders the pooled reports from the weeks' sums.
Each pooled folder also holds `decisive.json`: E1 against the bucket-only table on Brier 6 and 16 and the calibration
of E1's chances as the scorer prints them, and the bound judged by the scorer's beats rule on pinball loss alone (E1
has no WIS); on the month each beats gate is also read with the reason about a declared month set aside. A pooled
manifest carries the code of the weeks' sums, so a rebuild with `--from-sums` writes the same bytes; the code that
rendered it, with a digest of the scorer's and E1's source files, goes to `rendered_by.json` beside it, outside the
hashed files (the same holds for `e1 backtest`). `bydelay` sums the
same pairs by feed-delay range, group and bucket for E1 and the reference under both rules: calibration gaps, the
bound's coverage, Brier and pinball differences, with the scorer's Newey-West interval across days and an interval
across the test weeks. `fit-v2` fits one table; `vectors-v2` writes the parity vectors of format version 2 (the
committed fixture is synthetic, built through the fit).

## Memory

Run with `POLARS_MAX_THREADS=3`. Keys and values share one 64-bit cell, so a three-month window
fits; `--shards 3` builds the train level in three passes over the days (train numbers by residue)
and keeps a backtest fold of one variant under 2 GB RSS on the converted months of 2025-11 to
2026-10.

### Outlooks from history (WP-16.8, section 15 of docs/forecasting.md)

Run from the repository root, one step at a time (each stays under 2 GB; `POLARS_MAX_THREADS=3` on a shared
machine). Inputs: `data/backfill/piebro` (converted months), `data/inputs/bahn-vorhersage/2026-10-29` (the yearly
tars, read in place), `data/weather/bahn-vorhersage-arrivals` and `data/weather/plan/stations.csv` (written by
`gerlines-weather`). Everything is written under `--out` (default `data/predict/outlook`).

```sh
uv run gerlines-predict outlook cells        # station_hour, line_hour, line_station per month (2 min)
uv run gerlines-predict outlook sizes        # station_size.parquet from the transfer fit window
uv run gerlines-predict outlook transfers    # transfer_day per month: pairs by slack and realised gap (10 min)
uv run gerlines-predict outlook passages     # passages/<day>.parquet from the archive, neutral codes dropped (5 min)
uv run gerlines-predict outlook network --design       # the 2024 design window only
uv run gerlines-predict outlook punctuality --design   # the pseudo-counts, design window only
uv run gerlines-predict outlook network                # test windows: report-test.json
uv run gerlines-predict outlook lines
uv run gerlines-predict outlook punctuality
uv run gerlines-predict outlook transfer
uv run gerlines-predict outlook duration
uv run gerlines-predict outlook network  --untouched --target data/predict/outlook/served
uv run gerlines-predict outlook transfer --untouched --target data/predict/outlook/served
uv run gerlines-predict outlook duration --untouched --notices <notices.csv> --target data/predict/outlook/served
uv run gerlines-predict outlook registry --target data/predict/outlook/served   # rewrites the five registry entries
pnpm exec biome format --write packages/schema/src/model-registry.json
```

The second protocol (section 15.8 of docs/forecasting.md), in this order, after the steps above:

```sh
uv run gerlines-predict outlook archive      # every station of the archive, 2024 and 2025: counts, pairs, passages
                                             # under <out>/archive (about 50 min at three threads, under 2 GB)
uv run gerlines-predict outlook second       # transfers, the reading at the third train, line version 2:
                                             # <out>/second/report.json
uv run gerlines-predict outlook transfer --untouched --target data/predict/outlook/served   # reads second/report.json
uv run gerlines-predict outlook duration --untouched --notices <notices.csv> --target data/predict/outlook/served
uv run gerlines-predict outlook registry --target data/predict/outlook/served
```

`transfer` and `duration` read `<out>/second/report.json` when it exists: the transfer table is then shown only
if the archive test passed, in the cells that pass on both tests, and a duration class carries `afterThirdTrain`
only if that reading passed for it.

- The protocol is `outlook/protocol.py`: windows, keys, minimum samples and gate thresholds. A step without
  `--untouched` never reads the untouched window; `--untouched` is run once, after every choice, and only then is a
  served file written. `punctuality` and `lines` failed a gate on their test window and were not run with
  `--untouched`, so those weeks are still unread for a second version.
- `--notices` is a CSV of recorded delay-cause notices (`station_eva, trip, cause_code, scheduled_at`), exported
  with the neutral class left out by the query; it feeds a reported check only.
- `transfer --waive calibration` writes the table as if that gate were left out and names the waiver in the report;
  it needs a decision line first (docs/forecasting.md section 15.3).
- `punctuality --preview --target <scratch>` writes the served files with every group, to check the format only;
  never point it at the served folder.
- Reports (`<producer>/report.json`) and served files carry no clock time: a rerun on the same inputs gives the same
  bytes, and `outlook registry` reads every figure of a sentence from the report.
- A served file and its registry pin change together: write a new file to a staging folder (`--target
  data/predict/outlook/served-next`), run `outlook registry --target` on that folder, commit the registry and the
  fixtures, and only then copy the staging folder over the served one. A served folder ahead of the registry makes
  the routes answer `registry_mismatch`.
- The served folder is what `FORECAST_ARTEFACTS_DIR` points at; `apps/api/test/fixtures/outlooks/` holds the two
  files that may be shown byte for byte, which the route tests serve under the registry's pin.

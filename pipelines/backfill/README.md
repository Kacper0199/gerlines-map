# gerlines-backfill

History before the project's recorder started, from the monthly processed Parquet files of
[piebro/deutsche-bahn-data](https://huggingface.co/datasets/piebro/deutsche-bahn-data) (DB Timetables
IRIS, all DB stations from 2025-11, CC BY 4.0), converted to our stop events, runs and legs
(architecture section 10, ADR-0009). The model, the checks and the comparison with DB's monthly
punctuality are in [docs/history.md](../../docs/history.md).

## Commands

Run from the repository root. `--data` defaults to `<repository>/data`. `load` needs `DATABASE_URL` and
has no default.

| Command | What it does |
| --- | --- |
| `uv run gerlines-backfill download --last 2026-10 [--first 2025-11] [--revision <sha>]` | fetches `monthly_processed_data/data-YYYY-MM.parquet` at one dataset revision to `data/inputs/piebro/<fetch date>/`, checks each file against the sha256 of its LFS object on the Hub and writes `SOURCE.md` (URL, revision, licence, attribution, sha256 per file). Needs `APP_NAME` and `APP_CONTACT` for the User-Agent |
| `uv run gerlines-backfill convert --inputs <folder> --last 2026-10` | one service day at a time (under 2 GB RSS): `data/backfill/piebro/<month>/stops/`, `trips/`, `segments/` with one Parquet file per day, and `summary.json` (row counts, categories, punctuality by the rollups' rule, station names) |
| `DATABASE_URL=… uv run gerlines-backfill load --inputs <folder> --revision <sha> --last 2026-10 [--stations <bahn-vorhersage stations.parquet>] [--until <day>] [--compress]` | replaces each converted day in `trip_instance`, `stop_event` and `segment_obs` in its own transaction; days from `--until` on are removed and skipped (the first service day of the live recording); without `--until`, or with a later one, it refuses to load days on or after the first service day another source has stop events for; runs are updated in place and only runs that left a day are deleted; every station matched by coordinates or meta EVA, and every close place not taken, is listed in `<month>/place-review.csv`; `--compress` compresses each day's chunks once it is loaded, which keeps the uncompressed peak at about one day (about 245 MB); reviewed decisions in `place-overrides.csv` (or `--overrides <file>`) are applied before any matching (docs/history.md) |
| `DATABASE_URL=… uv run gerlines-backfill places --last 2026-10 [--first 2025-11] [--stations <stations.parquet>] [--review <folder>]` | dry run of the station matching in a read-only transaction: prints the count per step for each converted month and writes `<month>-place-review.csv` to `--review`; nothing is written to the database |
| `DATABASE_URL=… uv run gerlines-backfill archive --first 2025-11 --last 2025-11 [--report <file>]` | for each loaded service day of the months: refreshes the rollups over the day, checks that level 1 holds as many stops and legs as the raw rows, compresses the rollup chunks that hold the day and decompresses the day's `stop_event` and `segment_obs` chunks; then, in one transaction under the day's advisory lock (which `load` takes for each day too), recounts the raw rows, requires no change pending over the day in any rollup, detaches and drops the chunks and records the day in `history_archive_day`. Refuses a day with rows of another source, a raw chunk wider than the day, or rows that changed since the count; a refusal prints the days already archived. Decompressing writes about one uncompressed day per table (about 250 MB of heap and WAL for a backfilled weekday) before the drop. The converted folder stays the reload source; `load` of an archived day restores its raw rows and clears the mark |
| `uv run gerlines-backfill forecast-sample --inputs data/inputs/bahn-vorhersage/2026-10-29 --first 2025-10-27 --last 2025-12-07 [--out <folder>] [--horizons 5,10,15,25,45,90,180] [--shards 16]` | the feed's arrival forecasts as they stood at fixed minutes before each stop, as as-of examples for `gerlines-predict score` (WP-16.1 contract): reads each day's member of the Bahn-Vorhersage yearly tar (ODbL) by its byte range, hashed and never unpacked, from the day before the window to the day after it (those two for the crawl clock only), builds each day in trip ranges (the bytes do not depend on how many), flags examples whose `as_of` lies in a crawl gap once the next member is read, and writes `examples/<day>.parquet` and `manifest.json` (window, horizons, code version, each member's bytes and sha256, each file's bytes, sha256 and rows, the day's counts, the crawl-gap rule with the gaps, holes, degraded days and scored days) to `data/forecast-sample/<first>_<last>/`; refuses a window that touches the timetable change week or holds an autumn clock change night. A rerun writes the same bytes |

After a load: `gerlines-rollups lands` (stop places created for unknown EVA numbers need a Land),
then `gerlines-rollups refresh --from <first> --to <last>` and `gerlines-rollups check`.

## Archived months

A detached chunk logs no invalidation, unlike `drop_chunks`, so the rollups keep an archived day under
their policies as they are, and a refresh that is not forced leaves it alone. Two things would recompute it from
the missing raw rows and empty it: a forced level-1 refresh and the check, so `gerlines-rollups refresh --force`
and `gerlines-rollups check` refuse a range with an archived day (exit 2). Sizes and the reasoning:
[docs/history.md](../../docs/history.md), Storage.

## Forecast-history sample

The archive keeps one row per stop event and received update, with the crawl time
`update_timestamp`; stations are polled about every 2 minutes and a row is stored when the stop's
record changed. For each rail arrival seen in realtime and each horizon, the example holds the
feed's last row known by `as_of` (planned arrival minus the horizon) with its update time, the
last stop the train had passed as the feed knew it, and the outcome from the `is_final` row only
(`cancelled_known_at`: the start of the final run of cancelled rows, `final_known_at`: when the
final row was received). `feed_or_plan_delay_s` is the feed's value where it has a row by `as_of`
and 0, the plan, where it has none (`feed_from_plan`). `service_date` is the archive's file date,
the UTC date of the trip's first departure; `service_date_berlin` is the Berlin date of that
departure, as piebro, the rollups and the named-day calendar use, and is what the scorer clusters
its day intervals, named-day exclusions and weekday slice on. Buses and stops never seen in
realtime are left out and counted.

`arrival_only_cancelled` marks a stop whose arrival is cancelled while its departure runs: the run
was cut back and starts there (883 of 896 archive-only cancellations on 2025-11-04). The archive
counts the arrival as cancelled; piebro and our rollups count such a stop as served, because
`convert.py` marks a stop cancelled only when neither arrival nor departure is served and the
level-1 rollup takes that flag. The report shows these stops under both outcomes: counted late (the
scorer's default) and void (DB's rule).

Crawl gaps (`gerlines_backfill.crawl_gaps`): the network clock keeps, per UTC minute of the members
read, the newest update received; an instant whose newest earlier update is more than 6 minutes
old lies in a gap, and an example whose `as_of` does is flagged `crawl_gap`. Each day is flagged
with the clock of the member before it, its own and the one after it. A day is degraded with 1 % of
its examples in gaps or a coverage hole (an hour of rows received or stops planned under half its
window median, for that hour and day type). The scored days are the whole weeks without a degraded
day when they number at least 20, else every day that is not degraded, reported pooled and
weekday-balanced. These thresholds were fixed after the first window had shown its two bad days;
the manifest stores them with the gaps, holes, degraded days and scored days.

Rule for any model scored on this sample (fixed on 2026-11-13 before any model was scored; the threshold
was chosen after the gaps had been seen): examples flagged `crawl_gap` are left out, and a whole day is
left out only when more than 5 % of its rows are flagged or it has a coverage hole. The decision names
the 5 % share and expects 2025-11-30 to go; with the share alone that day (2.0 % flagged) would stay, so
the hole condition is kept. In the window 2025-10-27 to 2025-12-07 this leaves out 2025-11-09 and
2025-11-30, keeps 2025-11-02 (1.6 %) and 2025-11-12 (2.1 %) without their flagged rows, and leaves four
whole weeks (beginning 10-27, 11-10, 11-17 and 12-01, 28 days) for any gate that asks for whole weeks.
The manifest stores each day's share of flagged rows (`crawl_gap_share`), the rule
(`crawl_gaps.model_rule`), the days it leaves out and the whole weeks, so code can apply it. The quoted
sentence below stays on the 38 days as measured and is not rescored under this rule.

`scripts/forecast_sample_report.py <sample> [data/backfill/piebro]` prints rows per day against
piebro's converted days, the gaps and the scored days, and over the scored days, pooled by the
Berlin service day as the scorer does (rows in gaps left out): the feed's mean absolute difference
from IRIS's own final on all pairs and on pairs whose final came after `as_of`, with coverage and
feed-or-plan; the feed against persistence of the current delay and against persistence or plan
(`current_or_plan_delay_s`: 0 before the train's first stop), paired on the rows where both answer,
over all pairs and over pairs whose final came after `as_of`, only the second marked as quotable;
what the feed's yes or no for 6 minutes does, also with arrival-only cancellations counted late and
void; pooled against weekday-balanced figures; the age of the feed value; and cancellations against
piebro. Intervals are the scorer's Newey-West intervals across days (Bartlett lag 3, fixed-b
critical values).
`scripts/cut_forecast_fixture.py` cut the test fixture (eight real trips of 2025-11-04, each picked
by a rule).

The one sentence about the feed's accuracy that may be used today (figures of `gerlines-predict score --models feed
--exclude-crawl-gaps` on the 38 scored days of the window 2025-10-27 to 2025-12-07):

> On 38 of the 42 days from 27 October to 7 December 2025 (four with crawler outages left out),
> DB's IRIS arrival forecasts, as crawled by Bahn-Vorhersage, differed from IRIS's own last
> reported arrival by 1.9 minutes on average (95 % interval across days 1.8 to 2.0) 5 to 15
> minutes ahead, and by 4.5 minutes (4.3 to 4.7) 180 minutes ahead. This covers only stops the feed
> already showed (98 % and 43 % of stops). About a fifth of the near pairs count as exact because
> IRIS changed nothing afterwards; without them the figures are 2.4 and 4.9 minutes. These are not
> errors against independently observed arrivals, and not the error of the GerLines card.

The comparison of the feed with persistence (figures of `gerlines-predict score --models feed,b0
--exclude-crawl-gaps` on the same 38 days; of its figures, those where the final came after the forecast
time are the ones that may be quoted alone):

> Over 38 service days from 27 October to 7 December 2025, on 65.8 million stop forecasts where both
> answered (48 % of open questions with a final; the feed answers 81 %), DB's IRIS arrival forecast,
> as crawled by Bahn-Vorhersage, was on average 2.34 minutes (95 % interval across days 2.21 to 2.46)
> from IRIS's own last reported arrival, and the current delay carried forward was 2.55 minutes (2.42
> to 2.68) from it. Where the final came after the forecast time, the figures are 2.89 and 3.03
> minutes. Where the feed showed the train on time, it was the farther of the two. These are
> distances to IRIS's own last word, not errors against independently observed arrivals and not the
> error of the GerLines card. The comparison has not passed the forecast gate.

The archive's times are UTC as stored (the repeated hour of an autumn clock change is resolved to the
later offset there, so `forecast-sample` refuses a window that holds that night).

## Comparison with DB's figures

`scripts/comparable.py` (WP-7.1 scopes), `scripts/g7_variants.py` (every counting variant of the G7 validation and the
DB method of `gerlines_backfill.comparison`, per month) and `scripts/final_vs_live.py` (piebro's finals against
recorded live finals, by the raw snapshot behind each value) read the converted months and print JSON; their
inputs and results are in [docs/history.md](../../docs/history.md).

## Tests

`uv run pytest pipelines/backfill`; with a database `GERLINES_DB_TESTS=required uv run pytest
pipelines/backfill`. Two tests read full members of the Bahn-Vorhersage archive (one sample day and the
known crawl gaps of November 2025, ten members in all) and run only on request: `GERLINES_ARCHIVE_TESTS=1
uv run pytest pipelines/backfill` from the repository root (the archive is found under `data/`); the
default run reads fixtures only. The fixtures in `tests/fixtures/` are every row of eleven runs cut from
the real files by `scripts/cut_fixtures.py` (a run that crosses from November into December,
cancellations, an additional stop, a replacement train and bus, an operator brand as train type, a run
without train type, both clock changes).

## Places made by an earlier load

A load resolves each EVA number again, so a place it made earlier moves to a static place found
later (`id_map` follows). Once every month that used the old place is reloaded, remove the places no
row points to:

```sql
DELETE FROM stop_place p
 WHERE p.name_source_id = 'piebro-deutsche-bahn-data'
   AND NOT EXISTS (SELECT 1 FROM id_map m WHERE m.canonical_id = p.stop_place_id)
   AND NOT EXISTS (SELECT 1 FROM trip_instance t WHERE t.origin_stop_place_id = p.stop_place_id)
   AND NOT EXISTS (SELECT 1 FROM stop_event e WHERE e.stop_place_id = p.stop_place_id);
```

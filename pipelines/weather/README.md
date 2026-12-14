# gerlines-weather

Weather against delay from files (WP-16.13): how much more often arrivals were 6 or more minutes late in an hour
with a given air temperature, rain or snow depth at the nearest DWD station than in reference hours at the same time
of day, weekday type and half month, per category group, with Newey-West intervals across days, a 7-day block
bootstrap and a paired placebo. An association measured in past data, not a forecast and not a cause. Method,
results and the statements allowed on screen: [docs/weather-delay.md](../../docs/weather-delay.md).

## Inputs

| Input | Where | Licence |
| --- | --- | --- |
| Final delays and cancellations, 2025-11 to 2026-10 | converted piebro months `data/backfill/piebro/<month>/{stops,trips}/` (`gerlines-backfill convert`) | CC BY 4.0, Deutsche Bahn train data, collected and processed by piebro, data from Deutsche Bahn |
| Station position and Land | DB StaDa full list `data/inputs/stada/<date>/stada/all/*.json` | CC BY 4.0, Deutsche Bahn AG |
| Hourly temperature, gusts, precipitation; daily snow depth | DWD CDC `recent` station files, only the sites nearest to the chosen stations, fetched by `fetch` | CC BY 4.0, Source: Deutscher Wetterdienst |
| Public and school holidays by Land | OpenHolidays API, two requests; the table stays in the git-ignored `downloads/holidays/` and is never published outside the ODbL | ODbL. Contains information from OpenHolidays API, available under the ODbL |

## Commands

Run from the repository root; `--out` is the git-ignored folder for downloads and results (`data/weather`).
Requests send `User-Agent: <APP_NAME>/0.1.0 (+<APP_CONTACT>)`; `--env-file` reads only those two keys. Run the long
steps with `nice`.

| Command | What it does |
| --- | --- |
| `uv run gerlines-weather sites --converted data/backfill/piebro --stada <StaDa json> --out data/weather --per-land 40 --env-file .env` | counts planned rail arrivals per EVA number over the window, sums them per StaDa station (IRIS numbers some S-Bahn platforms apart) and keeps every EVA number of the 40 busiest stations per Land, fetches the four DWD site lists and folder listings, and maps each station to the nearest site with a file and data over the window, within 25 km (temperature), 40 km (gusts), 15 km (precipitation) and 20 km (snow); writes `plan/stations.csv` and `plan/plan.json` |
| `uv run gerlines-weather fetch --out data/weather --env-file .env [--max-mb 300]` | downloads the station zips of the planned sites and the holidays, 0.3 s apart, each pinned in `downloads/MANIFEST.jsonl` (URL, time, bytes, sha256, licence); a pinned file is never fetched again and must match its digest. Each station then moves to the nearest site within 20 km that reports snow depth on at least 90 % of the December to February days, and `plan/stations.csv` is rewritten |
| `uv run gerlines-weather cells --converted data/backfill/piebro --out data/weather [--period half-month]` | one service day at a time: arrivals joined to the weather of their DWD hour, summed to cells by service day, calendar stratum, Land, group, variable and bin, for the observed weather and the weather 28 days earlier (`cells/shift0`, `cells/shift28`, with `funnel.csv`). Variables: temperature, gust, precipitation, snow, the highest gust of the previous 24 hours, and snow with the next morning's reading from noon. `--period month` writes `cells-month/` |
| `uv run gerlines-weather curves --out data/weather [--period half-month] [--replicates 400] [--seed 20261112] [--block-days 7] [--without-timetable-change]` | scans one group and variable at a time: differences to the reference bin with Newey-West intervals (lag 3) and 7-day block intervals, the placebo and the paired difference, counts, effective days, spells and effective episodes, the minimum sample rule, Holm over the 33 primary bins, `gates_failed` and `allowed`: `curves/curves.csv`, `curves/days.csv` (shares per service day, harsh weather, the timetable change window), `curves/run.json`. `--period month` writes `curves-month/`, `--without-timetable-change` leaves out 2025-12-11 to 17 and writes `curves-without-timetable-change/` |
| `uv run gerlines-weather statements --out data/weather --curves curves-second-year --target <folder>` | the served artefact `<folder>/weather-delay.json` (format `gerlines-weather-delay`, format version 1, model version 2, checked against `weather_delay.schema.json` before it is written) from `<curves>/curves.csv`, `<curves>/run.json` and `plan/plan.json` only: each row the table marks `allowed` in its fixed sentence, with the Newey-West and 7-day block intervals, the paired difference to the placebo, the Holm p-value, the counts of the bin and of its reference bin, its window and its mark, at the precision of the method note (more late arrivals per 100, one decimal); the other primary bins with the gates each fails and no number; the exploratory classes; the window, the row counts and the sha256 of each file read. No time stamp, so a rerun on the same files writes the same bytes. An allowed row without a fixed wording, or outside the primary set, stops the command. The API serves it from `FORECAST_ARTEFACTS_DIR` at `weather-delay/v2/` |
| `uv run gerlines-weather figures --out data/weather` | PNG figures under `figures/`; matplotlib is the optional extra `figures`, installed by the root dev group |
| `uv run gerlines-weather history-cost --out data/weather --env-file .env` | reads the four DWD `historical` folder listings (pinned) and sums the files the plan's sites would need for 2024-01-01 to 2025-05-10 |

### Second year

The delays of 2024-01-02 to 2025-10-31 come from the Bahn-Vorhersage yearly tars (ODbL), the weather from the DWD
`historical` files of the same sites; method and results in [docs/weather-delay.md](../../docs/weather-delay.md),
section "Second year".

| Command | What it does |
| --- | --- |
| `uv run gerlines-weather archive-arrivals --out data/weather --archives data/inputs/bahn-vorhersage/<date> --target data/weather/bahn-vorhersage-arrivals --first 2024-01-02 --last 2025-11-02` | reads each daily member of `<year>.tar` by its byte range (never unpacked; sha256 of each in `manifest-<first>_<last>.json`), keeps the rows at the plan's EVA numbers and writes Berlin service days in the converted layout `cells` reads (`<month>/stops/<day>.parquet`, `<month>/trips/<day>.parquet`). piebro's definitions: an arrival is cancelled when its final row is cancelled and the departure at that stop does not run (an arrival-only cancellation is neither cancelled nor observed), observed when it has a realtime final row, its delay as the archive gives it; buses are left out; the service day is the Berlin date of the trip's first planned departure |
| `uv run gerlines-weather archive-compare --out data/weather --converted data/backfill/piebro --target data/weather/bahn-vorhersage-arrivals --first 2025-11-03 --last 2025-12-31 [--coverage-first <day> --coverage-last <day>] [--report <json>]` | both sources at the plan's EVA numbers on the days both cover: planned, cancelled and late-6 shares per group, and on the arrivals in both (EVA number, scheduled arrival, train number) how often the late-6 flag, the cancelled flag and the delay agree; with `--coverage-first` the archive's planned arrivals per month and group |
| `uv run gerlines-weather fetch-historical --out data/weather --first 2024-01-02 --last 2025-10-31 --variables snow temperature --env-file .env [--max-mb 300] [--pause 1.0]` | the DWD `historical` station files of the plan's sites over the weather window, from the pinned folder listings; sums the bytes still to fetch first and fetches nothing above `--max-mb`; one request a second, each file pinned in `downloads/MANIFEST.jsonl` |
| `uv run gerlines-weather cells --converted data/weather/bahn-vorhersage-arrivals --out data/weather --first 2024-01-02 --last 2025-10-31 --historical temperature snow --holidays rules --target cells-second-year` | the cells of the archive days: temperature and snow from the `historical` files (gusts and rain stay empty: no file was fetched), public holidays from the statutory rules (`rule_holidays`, the same 205 land-days as OpenHolidays over 2025-10-02 to 2026-11-01; no school holidays) |
| `uv run gerlines-weather curves --out data/weather --cells cells cells-second-year --target curves-second-year --variables temperature snow snow_next --holm-from data/weather/curves/curves.csv --calendar-years --germany-only` | pools the cell folders; `--calendar-years` puts the year into the strata, so each half month of each year is its own stratum as within one year; the primary rows of the variables not run (gusts, rain) enter the Holm family with their stored p-values, so the family stays the 33 primary bins |

Peak memory and run time are in `curves/run.json`.

## Weather history per station (WP-12.6a)

The history commands need `DATABASE_URL` naming the target database (no default) and read only pinned files.

| Command | What it does |
| --- | --- |
| `uv run gerlines-weather pin-obs --out data/weather --feed-version <id> --env-file .env [--max-mb 150]` | pins the station files of the sites that serve stop places and have none yet, in this order: temperature, precipitation, gusts, then snow depth of the precipitation sites; serving sites before nearest-only sites; one request a second; each file with URL, time, bytes and sha256 in `downloads/MANIFEST.jsonl`; stops at the byte budget and at once on any HTTP error but 404 (a 429 or 503 above all), and exits 2 then |
| `uv run gerlines-weather load-obs --out data/weather --feed-version <id> [--report <json>]` | reads the sites `stop_place_weather_site` names for the feed version (temperature and gusts: band site and nearest within the limit; precipitation: nearest; snow depth: the precipitation site), checks each pinned zip against `downloads/MANIFEST.jsonl` (bytes, sha256), and writes `weather_obs_file`, `weather_obs_hour` and `weather_obs_day` in batches of 50 sites, each one transaction, under a session advisory lock. Only new or changed values are written: a new value moves its product's time, a new quality level alone does not. A value outside the table's range checks is stored as null and listed (`values_refused`: file, site, stamp, value); the batch goes on. The report lists per product the sites without a pinned file (they stay empty) and the files refused, and the command exits 1 when any file was refused |
| `uv run gerlines-weather check-obs --out data/weather [--report <json>]` | gaps per site and product over the window most files share (sites above 2 % listed with the reason the file gives: DWD's missing stretches, a late first value), value ranges with the values outside plausible bounds, repeated stamps, the newest value per site, and our missing hours against DWD's own lists in each zip |
| `uv run gerlines-weather read-obs --out data/weather --feed-version <id> --stop-place <uuid> (--hour <UTC stamp> or --local <YYYY-MM-DDTHH>) [--as-of <instant>]` | the read of `weather_at_stop_place` for one DWD hour or one local hour (none, one or two stamps across the clock changes), each value with its site, role, distance, height difference, file, the raw file line and the source line |
| `uv run gerlines-weather compare-obs --out data/weather --feed-version <id> --answers <folder> --env-file .env [--stations 300]` | six days of November 2025 at the busiest stations against Bright Sky (one request per station, same DWD data: checks parsing and site choice) and Open-Meteo's archive (about 100 locations per request, a reanalysis: checks plausibility), answers pinned with URL, time and sha256 |

Times: `MESS_DATUM` of the hourly files is the end of the hour in UTC: the temperature is the instant at the stamp,
precipitation and gusts cover the hour ending at the stamp. `SH_TAG` is read at the 06 UTC term of its date, and the
read returns the latest reading at or before the hour with its reading time. A local hour is the hour that starts at
that wall-clock time in Europe/Berlin; its stamp is the end of that hour in UTC (`dwd_hour_stamps(day, hour)` in SQL,
`local_hour_stamps` in Python: none on 2026-03-29 02, two on 2025-10-26 02).

Statuses of the read: `value`; `suspect`; `missing` (DWD's -999, or a value the loader refused as out of range);
`not_measured` (outside every period in which DWD's `Metadaten_Parameter` lists the parameter for the site, for
example snow depth at Darmstadt after 2019-02-01); `no_hour`; `no_file`; `no_site` (with the nearest site, its
distance and height difference, role `beyond_limit`); `no_reference` (no `stop_place_weather_site` row for the stop
place in that feed version); `produced_later`. Roles: `band`, `nearest`, `nearest_out_of_band` (more than 300 m higher
or lower), `beyond_limit`.

**Suspect values, this project's own rule (not DWD's):** a temperature or gust that differs from both neighbouring
hours of the same site in the same direction by more than 8 K or 30 m/s is returned with status `suspect` and must not
be shown as a measurement; the table keeps DWD's value and quality level. Precipitation and snow depth have no such
rule (a heavy shower between two dry hours is real). The thresholds were chosen for this project so that the one
known error in the pinned files (Greifswald 2026-07-10 11 UTC, 84.0 m/s between 7.1 and 5.8, quality level 3) is
caught.

**DWD's own gap counts:** `Metadaten_Fehldaten` gives a total per parameter and `Metadaten_Fehlwerte` the stretches.
For stretches of absent rows DWD counts one value fewer than the hours missing (Hannover gusts 2026-10-08 07:00 to
08:00 counts 1 though both stamps are absent), so totals rarely equal ours for gusts and precipitation; `check-obs`
compares by stretch, both ends included: a value we hold inside a listed stretch would be a parsing error.

## Statements allowed on screen

Six, from the pooled run of 2026-11-18 (model version 2): 30 °C and above against 10 to 15 °C for long-distance 10.4
(7.7 to 13.0), regional 6.4 (4.8 to 8.1) and S-Bahn 5.5 (3.4 to 7.7), three summers; 5 to 14 cm of snow against none
for S-Bahn 2.9 (1.7 to 4.2), three winters, most of it January to February 2026; 5 to 14.9 mm of rain against a dry
hour for long-distance 5.5 (2.9 to 8.1) and regional 5.4 (3.6 to 7.1), one year. Each in the fixed sentence of the
method note, which holds the gates, the robustness rule and the other numbers; everything else in the tables is
exploratory, regional 15 to 29 cm of snow among it.

## Tests

`uv run pytest pipelines/weather`. The root dev group installs the package with its `figures` extra, so the figure
test runs locally and in CI; without matplotlib it is skipped, except when `CI` is set, where it fails. Fixtures in
`tests/fixtures/` are short real cuts: a DWD site list, a folder listing, DWD product files (Bad Dürkheim and Weinbiet
around both clock changes, with Weinbiet's missing value lists), the OpenHolidays answers, two StaDa stations and two
hours of Bright Sky and Open-Meteo answers, and `weather-delay/` (47 rows of the pooled curve table of 2026-11-18 in
`curves-second-year/`: the 33 primary bins of Germany, their reference bins and two rows outside the primary set, with
the run report and the station counts of the plan), from which the tests build the artefact and compare it with the API's fixture
`apps/api/test/fixtures/weather-delay.json`, the artefact of the full table byte for byte, whose sha256 the model
registry pins (the formatter leaves that file alone; licences in `REUSE.toml`). After a new curve run, write the
artefact again, copy it over that fixture unchanged and put its sha256 and its inputs' into the registry entry in the
same commit. The history tests need a database server:
`GERLINES_DB_TESTS=required uv run pytest pipelines/weather` makes each test a throwaway database with every
migration; without a server they are skipped unless that variable or `CI` is set.

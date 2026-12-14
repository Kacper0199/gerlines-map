# Architecture

How the product works. The phase plan is in [PLAN.md](PLAN.md), decisions with their reasons in [adr/](adr/),
sources and licences in [data-sources.md](data-sources.md), design in [../DESIGN.md](../DESIGN.md). Facts here
come from research on 2026-10-23 and from the code since; versions are pinned in the lock files.

## 1. The core idea

No open source publishes measured GPS positions for German trains (all feeds tested carry TripUpdates only).
Every serious live map (geOps, Transitous, Mini Tokyo 3D) computes positions from the timetable plus realtime
delays along track geometry. GerLines does the same, in three steps:

1. Every trip pattern gets a **shape matched to OSM rail**, with cumulative distance and baked elevation.
2. The server turns timetable plus realtime predictions into a **motion plan** per running trip: stop positions
   along the shape and predicted times.
3. The client evaluates each plan in **1D arc length** along the shape, so a train can never leave the track,
   and blends new data in by changing speed, never by jumping or reversing.

```mermaid
flowchart LR
  subgraph Sources
    DELFI[DELFI GTFS weekly]; DRT[DELFI GTFS-RT]; GDE[gtfs.de pair, fallback]; IRIS[DB Timetables IRIS]
    NB[Neighbour feeds NL CZ PL BE FR CH]; OSM[OSM Germany + borders]; VS[bahn.de vehicle-sequence]
  end
  subgraph Pipelines[pipelines, Python uv]
    SI[static_import: validate, enrich categories, ids]; RG[rail_graph: OSM rail, shapes, QA, z bake]
    RU[rollups: refresh, check]; BF[backfill: piebro]; PR[predict: B1 table]; AR[archive: Parquet, planned]
  end
  subgraph Services[services, TypeScript Node 24]
    ING[ingest: scheduler, recorder, adapters, matcher]; LIVE[live: motion plans, frames]
  end
  DB[(Postgres 18 + TimescaleDB + PostGIS)]; VK[(Valkey)]; MOTIS[router: MOTIS 2]; CF[Centrifugo push]
  API[apps/api: Hono, OpenAPI]; WEB[apps/web: Vite React, MapLibre + deck.gl, worker]; CDN{{CDN in production}}
  DELFI --> SI --> DB
  SI --> MOTIS
  OSM --> RG --> DB
  DRT & GDE & IRIS & NB --> ING --> DB
  DRT --> MOTIS
  ING -- outbox --> LIVE <--> VK
  LIVE -- keyframes and deltas --> CDN --> WEB
  LIVE -- frame notice --> CF --> WEB
  VS -. on demand, cached .-> API
  DB --> API --> WEB
  MOTIS --> API
  RU --> DB
  DB --> AR
  BF --> DB
  BF --> PR -- B1 table --> API
```

## 2. Components

Phase 2 adds the signal parsers (`services/ingest/src/signals`, reference data in `pipelines/signals`), the weather
pipeline (`pipelines/weather`), the forecast scorer and E1 (`pipelines/predict`), and the assistant's packages and
MCP server (`packages/assistant-tools`, `assistant-evals`, `assistant-grounding`, `services/assistant-mcp`), the assistant
service (`services/assistant`) with the contract of its chat panel (`packages/assistant-contract`), the recorder sources
for works on the track (`services/ingest/src/works`, off by default) and the local world (`scripts/world`). Their
designs: [signals.md](signals.md), [weather-delay.md](weather-delay.md), [forecasting.md](forecasting.md) and
[assistant.md](assistant.md); what of them is built: [PLAN.md](PLAN.md).

| Component | Path | Language | Job |
| --- | --- | --- | --- |
| Web client | `apps/web` | TS, React 19, Vite | map with switchable layers, train card, station panel with boards and hall display, lines explorer and line view, statistics, outlook and track record, journey planner, assistant panel, legal and credits pages, worker that evaluates motion plans and places the 3D cars, nine interface languages |
| API | `apps/api` | TS, Hono | REST with OpenAPI 3.1 from zod for every route: journeys, journey punctuality, router health, search, stations, boards, lines, running trains, map layers, signals and weather, forecasts, statistics (segment profile included), train detail with vehicle identity, photo and forecast, live keys, vehicle photos, data status (`apps/api/README.md`) |
| Ingest | `services/ingest` | TS | poll sources, record raw payloads, parse with pure adapters, match to trip instances, idempotent upserts, outbox events |
| Live | `services/live` | TS | build motion plans, publish binary keyframes and deltas, notify clients |
| Router | `services/router` (SP-1, WP-2.5) | MOTIS 2 binary + config | journey planning, boards, trip geometry for cross-checks |
| Static import | `pipelines/static_import` | Python | DELFI download, gtfs-validator, category and operator enrichment, EVA ids, load timetable, export enriched GTFS for MOTIS |
| Rail graph | `pipelines/rail_graph` (SP-3, WP-2.2) | Python | OSM rail extract, graph, shape matching (pfaedle or MOTIS route_shapes, decided by spike SP-3), QA gate, elevation bake, binary shape packs |
| Geo base | `pipelines/geo_base` | Python | Germany mask, Länder polygons and focus masks (BKG VG250), neighbours, label points, border crossing hints; PMTiles builds later |
| Rollups | `pipelines/rollups` (WP-2.7) | Python | Land areas, refresh and policy control, the recomputation check of the continuous aggregates |
| Backfill | `pipelines/backfill` (WP-7.1) | Python | piebro months converted to stop events, runs and legs, loaded per service day ([history.md](history.md)) |
| Predictions | `pipelines/predict` (WP-7.5) | Python | B1 quantile table the API serves, its backtest against B0, the live shadow check ([predictions.md](predictions.md)) |
| Catalogue | `pipelines/catalog` (WP-6.1) | Python | loads `catalog/` (operators, series, liveries, fleet rules, photos), generates the fleet rules of a timetable year, coverage reports |
| Archive, ML | (M10, M11) | Python | Parquet archive and the B2 delay model, planned |
| Pipeline helpers | `pipelines/common` | Python | project paths, outbound User-Agent shared with the TS side |
| Vehicle forge | `tools/trainforge` (WP-5.1) | TS | parametric glTF generator for train series from `catalog/vehicles.yaml`; the web app serves its output at `/trains/` (section 8.4) |
| Photo review | `tools/photo-review` (WP-6.3) | Python | local page to approve or reject Commons photo candidates into `catalog/photos.yaml` |
| Shared | `packages/{schema,live-frame,geo,db,i18n,ui,config}` | TS | contracts, frame codec, linear referencing, migrations and types, messages, design system, tooling config and secret rule tests |
| Spikes | `spikes/*` | TS | time-boxed measurements (SP-4 render performance), linted and tested in CI, not product code |
| Infra | `infra/` (WP-1.2, production WP-10.1) | Compose, Caddy, Grafana | the local stack; the production overlay `compose.production.yaml` with `production/`, prepared and not deployed |
| Scripts | `scripts/` | Bash, Node | key checks (`check-keys.sh`), staged secret scan, gitleaks rule fixtures |

## 3. Data sources (summary)

Full list, licences and attribution texts: [data-sources.md](data-sources.md).

| Need | Primary | Fallback |
| --- | --- | --- |
| Timetable with train numbers and route types | DELFI national GTFS (weekly, CC BY 4.0, keyless) | gtfs.de static (no shapes, no train numbers) |
| Realtime delays, cancellations, platforms | DELFI GTFS-RT from its official delivery on Mobilithek, else the community mirror | gtfs.de RT (needs gtfs.de static ids) |
| Regional supplements | VBB GTFS-RT, VBN GTFS-RT | DELFI covers both regions |
| DB station detail and long-distance validation | DB Timetables (IRIS), 60 calls per minute | piebro dataset |
| Station master data, lifts | DB StaDa, FaSta | DELFI stops |
| Vehicle formation (DB long distance) | bahn.de vehicle-sequence, unofficial, on demand, cached | fleet rules table |
| Foreign trains near borders | NL (OVapi), CZ (CZPTT), PL, BE (SNCB), FR (SNCF), CH (key) | timetable-only positions |
| Track geometry | OSM Germany (Geofabrik), rail ways only | MOTIS segment polylines |
| History bootstrap | piebro/deutsche-bahn-data (CC BY 4.0) | Bahn-Vorhersage dataset (ODbL, Mobilithek login) |

## 4. Canonical data model

Postgres 18 + TimescaleDB 2.31 + PostGIS 3.6, migrations as plain SQL in `packages/db`. Hypertables marked (H).

The Phase 2 tables built so far come with the migrations from 0098 on (station tiers, in the table below, then reference
areas, notices and lift states, warnings, the alias table, the hourly weather history and two rules on stored rows)
and are described where they are used: the warn cells and weather sites per station in [data-sources.md](data-sources.md), the parsers in section 5,
the alias table with search in section 9, the weather history and the routes in section 10. The whole signal model,
built and staged, is [signals.md](signals.md) section 5.

| Table | Key | Content |
| --- | --- | --- |
| `source`, `ingest_run`, `raw_object` | id | provenance: every observation points to the raw payload it came from |
| `operator`, `verbund`, `category` | code | catalog joins; `category` holds our canonical codes (section 9) |
| `stop_place`, `stop_point`, `id_map` | DHID, EVA, IFOPT, UIC | stations and platforms, all source ids mapped to one canonical id; a station keeps its stop place across weekly feed versions (`pipelines/static_import/README.md`, One stop place per station across versions) |
| `stop_place_display_name`, `stop_place_search_name` | stop place | the name shown, naming its town, and the other names search finds a place by (migrations 0055 and 0092) |
| `station_tier` | (feed version, station) | the served stop places of a timetable version clustered into stations (same EVA number, or near with agreeing names), each with the zoom tier its marker shows from (1 national to 4 close: the DB price class from StaDa `priceCategory`, joined by EVA number and then by IFOPT, long-distance and train counts of a reference day, and a grid guarantee that leaves no region without a tier 1; the price class and the older StaDa `category` are both stored), the input that decided it and its source (WP-13.1, migration 0098, `pipelines/static_import/README.md`, Station tiers) |
| `feed_version`, `route`, `trip_pattern`, `trip_pattern_stop`, `trip`, `stop_time`, `service_calendar`, `service_calendar_date` | (feed version, GTFS key) | timetable structure per weekly feed version (WP-2.1, trains only so far); times as seconds from noon minus 12 h of the service day, so a trip can run past 24 h and "trips on day D" read service days D and D−1 (needs a test on a DST day such as 2026-10-25); `trip_pattern` keeps the DELFI shape key and later links to `shape_pattern` |
| `trip_instance` | UUIDv5(service_date, operator, train number, origin, scheduled origin departure) | one real run; unmatched source records go to `match_backlog`, never dropped; a backfilled run has `backfill` set and no timetable link (migration 0087) |
| `stop_event` (H) | (trip_instance, seq) | scheduled, predicted and final arrival and departure, platform scheduled and actual, cancelled, additional, quality (`live`, `carried`, or `final_only` for the backfill), last update |
| `stop_event_forecast` (H) | (trip_instance, seq, observed_at) | every change of prediction; required for ML from day one |
| `segment_obs` (H) | (service_date, trip_instance, seq) | written when the train reaches the next stop: delays, delay gain, run times, dwell, distance, implied speed |
| `shape_pattern`, `trip_pattern_shape`, `shape_stub`, `shape_registry` | hash, shape number | LineStringZM (M = metres, Z = metres above sea), stop arc positions, QA status, the shape of each pattern, track beyond the shape ends, shape number epochs |
| `vehicle_series`, `livery`, `fleet_rule`, `formation_observation`, `vehicle_photo` | series, rule, (source, day, train number), photo | the catalogue's series and liveries, fleet rules for layers L2 to L4 (0086), coach sequence results for L0 and L1 (0085, day index 0091), approved Commons photos with their credit (0089) |
| `alert_message`, `alert_scope` | (source, key, content hash) | each version of a service alert and the trips and stop places it names (migration 0041) |
| `event` (H) | id | append-only outbox: TripDelayChanged, TripCancelled, PlatformChanged, FeedStale, IngestRunCompleted |
| rollups | continuous aggregates | level 1 `stat_stop`, `stat_segment` (one source per stop); level 2 `station_day`, `station_hour`, `train_day`, `line_day`, `segment_day`; level 3 `land_category_day`, `land_category_hour` per Land and category (0066); views `land_day`, `land_hour` over `station_day` and `stop_place_land` (BKG VG250), kept for the recomputation check; fixed-bin histograms (WP-2.7, `pipelines/rollups/README.md`) |

Segment metrics (segment = consecutive served stops i to i+1 of one trip instance): `dep_delay_from`,
`arr_delay_to`, `delay_gain = arr_delay_to − dep_delay_from`, `run_sched`, `run_act`, `dwell_delay`,
`speed_sched`, `speed_impl` (distance along our shape over run time; an average, not a top speed). Histogram
bins (table `stat_bin`): delay −30 to −5 min, −5 to 0, one-minute bins to 16, 16–20, five-minute bins to 60,
60–90, 90–120, over 120; gain and speed have their own bins. One-minute bins run to 16 minutes so DB's 5:59 and
15:59 rules fall on bin edges; any period merges exactly and percentiles need no raw scan.

Rollups take each stop from one source (a live final before a carried one, then the source rank of D-041), so two
feeds never double count. The stop delay is the arrival delay where a scheduled arrival exists, else the departure
delay. Punctuality follows DB's definition: a stop is punctual when the train exceeds its scheduled arrival by less
than 6 minutes (less than 16 for the second figure), counted at arrival stops without the origin, cancelled stops
excluded ([DB Pünktlichkeitswerte](https://www.deutschebahn.com/de/konzern/konzernprofil/zahlen_fakten/puenktlichkeitswerte-6878476));
figures for Germany leave out stops abroad (`land_code = 'foreign'`). These are the `_arr` counts of the level-2
rollups, so our numbers can be validated against DB's monthly figures. Statistics are as fresh as the refresh
policy schedule (level 1 every 30 minutes, level 2 five to nine minutes later, so up to about 40 minutes
behind); reads see materialised rows only. Level 2 refreshes a week ahead so every level-1 write is
logged for it whatever order the jobs run in, while level 2 has run within the last five days (migration 0064);
policies paused for longer are resumed with `gerlines-rollups resume`, which moves the level-2 threshold first. The rollups are rebuildable from the source
tables, so backups cover the source tables and not continuous WAL of rollup rewrites.

## 5. Ingest

- One adapter per source, a pure function `(payload, fetchedAt, staticContext) → canonical events`. No clock
  reads inside adapters; a `Clock` is injected.
- Scheduler per source: UTC slots with jitter, conditional GET, exponential backoff, `Retry-After`, a token bucket
  matching the provider limit, redirects checked against a per-source allowlist; one recorder process per data folder
  holds a heartbeat lock file.
- Recorder (`services/ingest`, WP-1.3, decision D-027) stores every payload byte for byte: per source and UTC hour one
  segment `data/recordings/<source>/<UTC date>/<HH>.seg.zst` of zstd frames, each payload a patch against the previous
  one (keyframe after a restart), with a sidecar line per fetch (URL without secrets, status, headers subset, sha256,
  bytes, timing, GTFS-RT header summary) as the commit point; static files are stored whole. The files are the source
  of truth; `raw_object`, `raw_object_segment` and `recording_gap` index them and `reindex` rebuilds them. Gaps are
  recorded per source; `backfill-recent` fills DELFI minutes from the traines mirror's day folders, older days are
  streamed from the `tar.br` day archives by `backfill-archive`, which also writes a sha256 manifest. Retention keeps
  3 days plus golden days and deletes only files whose every payload is in a public archive or in `rt_payload`;
  `retention.jsonl` explains every deletion. A mode file switches the running recorder between full, travel and
  paused. About 4 to 5 GB per weekday for the realtime feeds. R2 in production.
- Upserts converge under duplicates and reordering (`ON CONFLICT … WHERE excluded.observed_at > t.observed_at`).
  Forecast rows are written only when a value changes.
- Realtime processor (`services/ingest/src/realtime`, WP-2.3 and WP-2.3b, migrations 0030 and 0041) folds recorded
  payloads into `trip_instance`, `stop_event`, `stop_event_forecast` and `segment_obs`, either as a replay or live on
  the recordings' tail (one writer, checkpoints for restart, heap 1.5 GB and container 2.5 GB in the Compose
  `realtime` profile). DELFI comes from Mobilithek with the traines mirror as fallback, gtfs.de as a second source.
  A late payload (a backfill or a delayed fallback) rebuilds its days in 5 s slices beside the tail: rows from the
  first changed payload on are staged in the unlogged `rt_rebuild_*` tables, and only the rows that differ are swapped
  in one transaction (about 18 s for two DELFI days); readers following `rt_payload` by `processed_at` see the late
  payloads at the swap. `check` reports data invariants (must be 0) and quality counts, among them feeds rejected
  because the source sent them broken.
- DB Timetables (IRIS) as the realtime source `db-iris` (`services/ingest/src/realtime/iris.ts`): the plan and
  change answers of the long-distance station cover fold under one logical source, matched by train number and planned
  time or by planned stops, for `hsr`, `ld` and `night` runs only (others are out of scope as
  `iris_not_long_distance`), ranked by the D-041 source priority for `hsr` and `ld`. An answer waits 30 s on the
  processing clock before it folds (`IRIS_HOLD_MS`), the plan and change books are part of the checkpoint, and a positive
  delay at the first stop an answer names is carried back, as propagated, to the unreported stops before it. The recorder polls
  IRIS only with `RECORDER_DB_APIS=1` (`services/ingest/README.md`).
- Notices and lift states (WP-12.4, `services/ingest/src/signals`, migration 0100, [signals.md](signals.md) sections
  4 and 5): `signals parse --from DAY [--to DAY]` reads the recorded IRIS `fchg` and `plan` answers and the FaSta
  states of whole UTC days, in observation order, into `train_notice` (hypertable by service day: one row per
  distinct message at a stop, with kind, code, HIM category, priority, validity, the train's category, number and
  line and its planned time from the plan answers, and one row per changed platform, changed path or cancelled
  arrival or departure that differs from the plan; first and last sighting, deletion by the source, withdrawal when a
  later answer for the stop no longer holds it) and `facility_state` (hypertable: one row per change of a lift's or
  escalator's state, explanation or planned return). `signal_payload` records each payload read, so work is derived
  from state rather than a job table. Codes and HIM categories map through `cause_map` to `cause_code`; every cause
  that involves a person at the track or train, a person's medical emergency, or an operation of police, fire
  brigade or rescue services is the one neutral code `external.emergency`; so is every HIM category and every delay
  or quality code the map does not hold (deny by default: `MEDIZINISCHER_NOTFALL` reached the notices of
  2026-11-12 as a plain category before it was mapped, migration 0105, which also leaves every unmapped cause out of
  `train_notice_statistic`; days parsed before it are parsed again). IRIS 13 (passport and customs check) and 67
  (official measure) are police operations and neutral from map version 2 (D-103, migration 0106). A changed mapping
  is a new version of `cause_map`, never an edited row, and every reader takes the highest version of a value
  (`cause_map_current`); both views judge each stored row by that current map, so a row stored under an older map is
  left out of the statistic and shown on the board as the neutral class until its day is parsed again. The statistic
  judges the message: it also leaves out every row under a keyed hash and every version of a message that another
  version at the same stop puts in the neutral class. Parsing a day again drops, at each stop where the parse sees a
  message neutral, every stored version the current map sends to the neutral class, under the plain id or under the
  keyed hash, and stores the neutral version from the answers; the parser refuses to write notices when its cause map
  differs from the database's. Rolling 0106 back reopens what was not parsed again (13 and 67 as version 1's harmless
  causes); rows parsed again stay neutral. A check constraint keeps the source
  code out of neutral rows; it does not and cannot stop a query from counting them per place. Every reader other
  than the parser uses one of two views. `train_notice_statistic`, for statistics and any grouped read, has no
  neutral rows, so nothing counted over it can count them. `train_notice_board`, for boards and cards, reduces a
  neutral row to station, train, planned time and sighting times (no stop key, no code); it can still be misused
  by a query that groups it, so it is protected by a lint over our SQL (any aggregate, grouping, DISTINCT, window or
  set operation over `train_notice` or `train_notice_board` needs a reviewed reason) and by the rule that its first
  consumer serves one station or one trip over a bounded window, with its own test (rules 1 and 2). Rows merge by commutative rules (earliest first sighting, latest
  last sighting), so a second run leaves every row as it was. The answers carry no message text. A day of 55 stations
  (2026-11-11: 24,975 answers, 60,879 notices, 1,055 lift change rows) parses in about 7 minutes at a peak of 0.7 GB
  resident under a 1 GB heap (`--max-old-space-size=1024`). Free messages without a cause are one count row per stop;
  a message whose code, category or validity changes is a new version; an equipment absent for an hour gets a
  `missing` row. Notices are linked to trip instances by `signals link --from DAY [--to DAY]`
  ([ADR-0015](adr/0015-notice-links-to-trains.md), migration 0107): for each IRIS start date it loads the timetable
  versions published by that day (a day none covers is left as it is), folds the recorded change and plan answers
  around the day, matches every IRIS trip once with the realtime matcher's IRIS rules for every category
  (`Matcher.matchIrisEveryCategory`; stop events keep the long-distance rule of D-041), places every stop on the run,
  and writes one `notice_link` row per IRIS stop with the method (`train_number` or `stops_and_times`), how the run was
  chosen, the competing trains it weighed and the first answer after which the match, read as the answers fetched by
  then said, no longer changed. A stop is not linked when the run was chosen only by the kind IRIS names or the matcher
  found two trains it cannot tell apart (`contested`), or when the run does not call at the stop's station
  (`unplaced`). The notices of the day take the link of their stop key, and `notice_link_reach` counts the notices of
  each day the pass has read by IRIS class and outcome over `train_notice_statistic`; the notice parse applies stored
  links to what it writes. A parse and a pass of one day take the same advisory lock and the cause map's share lock. A
  second pass over the same answers changes no row. Joined to a notice view, `notice_link` gives a neutral row's stop
  key back, so only the pass, the parser and the API's notice reads read it, and no view or function does. On the
  recorded full weekdays 2026-11-09, 11 and 13 (55, 55 and 100 stations, against the DELFI version of 2026-11-02) it
  linked 93.7, 93.2 and 92.1 % of the notices of `train_notice_statistic` by train number and 0.4, 0.1 and 0.6 % by
  stops and times; 0.03 to 0.10 % were contested, 1.0 to 1.7 % unplaced; the seven days took 61 minutes at 1.16 GB
  resident. The realtime processor does not write links while it runs yet. gtfs.de service alerts carry the same causes as texts (D-086, `signals/alert-causes.ts`): each of the 79
  cause texts of the recordings of 2026-10-25 to 2026-11-14 is read through the IRIS code it stands for, so it takes
  the class of the IRIS notices ("Behördliche Maßnahme" and "Pass- und Zollkontrolle", police operations, are
  neutral in both, D-103); the GTFS-RT cause beside it does not tell persons apart ("Unbefugte Personen auf der
  Strecke" arrives as OTHER_CAUSE, "Personen im Gleis" as UNKNOWN_CAUSE), but when it is POLICE_ACTIVITY,
  MEDICAL_EMERGENCY or ACCIDENT it wins over any text. Deny by default, for every shape of alert: `classifyAlert`
  keeps an alert, as the code of a known cause and never its text, only when it carries a text and every text it
  carries (header and description, in every language, folded: NFKC, case, spaces, ä ö ü ß as ae oe ue ss, a final
  full stop) is one of the 70 harmless cause texts of the map, those texts give one cause, and the cause value is in
  the enum and involves no persons. Every other alert keeps only the neutral class: a person event in a text or a
  link, a persons cause, an unknown cause text, an out-of-enum cause, two texts that give two causes, and every line
  notice, attribute, credit or description-only text that is not a known cause text (on the recordings 43,903 of
  47,303 alerts; a word list on the folded text only names the rule in counts). `alert_message`, written by the
  realtime processor, still holds every text: a reader that shows alert texts goes through `classifyAlert`.
- Official warnings (WP-12.3, `services/ingest/src/signals/warnings`, migration 0101, [signals.md](signals.md)
  sections 3 to 5): `signals warnings --from DAY|INSTANT [--to DAY|INSTANT]` reads the recorded DWD CAP snapshots
  (German and English zips), NINA MoWaS and police map data and LHP alert collections into `warning_version` (one row
  per version: a CAP message, its German and English message being one version; a NINA item; an LHP alert area with
  its geometry), `warning_text` (each language's text exactly as issued) and `warning_area` (the DWD warn cells with
  the CAP altitude and ceiling). The line that must stand beside a text is stored once per source as the version's
  attribution: for DWD "Quelle: Deutscher Wetterdienst" beside the German and the English text alike, as DWD's
  wording asks. Every payload is a full snapshot of
  its feed, so state comes from the payloads alone: a version is known from the first payload that carried it, an
  update or cancel closes what it references at the instant it became known, another variant of a message closes
  the earlier one, and a version that has left every source that carried it (both language feeds for DWD) is closed
  at the payload where the last one dropped it (expired after its expiry, else vanished). A snapshot that drops more
  than half of at least five messages its source carried, without update, cancel or expiry, is refused: it is a
  payload error, closes nothing and is counted in the run's summary, until the next fetch of the same source (a
  stored payload, or a not-modified answer that saw the same content) confirms it; then its `signal_payload` row is
  rewritten as read with the confirming instant in `counts.confirmedAt` (also by a later run), and the command fails
  only for refusals still unconfirmed at the end of its window. In the first window no snapshot
  dropped more than one message that way, while an empty or cut archive drops all of them. A version carried again
  after it had left is reopened: its closing becomes a row of `warning_gap` and the version stays one row. A
  language feed stops holding a message open for the other when the other has gone on storing payloads for an hour
  after its own last one (judged on the other's payload before the present one, so a recorder gap in which neither
  was stored never counts; over 578 payloads of 2026-11-12 to 14 the two feeds followed each other within 872 s; the
  payload counts it as `staleReleased`). The German message decides a DWD version's fields; when the English message of the same identifier differs,
  the difference is counted in the run's summary (`languageMismatches`) and its text joins the German version.
  The two language feeds are fetched apart (the English one lagged 27 to 33 s and once led by 269 s), so for up to a
  few minutes a version has one language: `warning_text_shown` returns the texts that exist, each with its
  `language` and `known_at`, and a reader shows the language that exists, marked as that language, never a text it
  translated itself under the source line. A run first reads the last three snapshots each source stored before its window, however old,
  without writing them, so a message that left a slow feed between two runs (NINA can go hours or weeks without a
  change) is closed by the second run at the payload that no longer carries it. Reads go through
  `warning_versions_in_force(at, as_of)` (observed by `as_of`, default `at`; not closed by the earlier of the two
  instants; begun and not expired at `at`; so "in force at an instant as known later" returns versions observed after
  the instant, and an update can stand beside the version it replaced for the minutes between its onset and its
  observation; a gap is judged at the earlier instant too, so history as known later keeps it, pinned by a test, and
  the routes pass `as_of = at`) and `stop_place_warnings(feed_version, at, as_of)`. A read that scores a served forecast (rule 5)
  also takes the time a row was produced, `signal_payload.processed_at` of the row's `first_raw_object_id`, and uses
  the later of it and `known_at`. `stop_place_warnings` joins DWD cells to stop places through
  `area_place` with the relation (own cell inside or nearest, near cell within 250 m, LHP area) and a height rule from
  `stop_place_height` (no limit, inside, outside, height missing; the CAP limits in feet are converted to metres and
  rounded to the centimetre, and both ends count as inside, so a station at exactly 800 m is under a warning for 800 m
  and above; the station heights are sampled from the Mapterhorn z12 extract and can be metres off, so a station
  within a few metres of a limit is classified by its stored height only); coast and lake cells have no stop places. Display
  reads texts only through `warning_text_shown`, which leaves NINA titles out until their sender is recorded (the
  NINA terms ask for the sender beside the text and the map data does not hold it) and gives each LHP text the
  feed's own `updated` time of its last sighting (`source_updated_at`, the "Stand" its terms ask for). NINA police versions are display class facts and link, are never
  joined to places (a trigger refuses their cells) and their texts are deleted when the warning closes or expires,
  at most 30 days after they were seen. NINA map data carries no area and no sender: those stay missing until the
  detail documents are recorded. The flood reader was written from the alert example of the LHP API description and
  has not seen a real alert (every recorded collection was empty); a feature without a headline is counted in the
  run's summary and gets no text ([README](../services/ingest/src/signals/warnings/README.md)). A second run over
  the same window leaves every row as it was, and consecutive windows parsed in order, however far apart their
  payloads lie, end with the rows of one run over all of them. The command refuses a window when the payload log
  already holds payloads of its sources observed after the window's end; `--allow-earlier-window` parses it
  anyway, and then a warning can stay open or closed wrongly until the later windows are parsed again in order.
- Station boards (WP-13.3a, `services/ingest/src/signals/board`, contract `Board` in `packages/schema/src/board.ts`):
  `signals board --eva EVA --at INSTANT [--from INSTANT] [--window MINUTES]` assembles the arrivals and departures
  of a recorded station as known at an instant from the recordings folder, read only and without a database: for
  the station and its recorded platform areas (meta EVAs), the IRIS plan answers of the window's hours and of the
  two hours before it (and, when the change answer names a stop in the window that none of them holds, every hour
  back to that trip's start, at most 24 hours before the window), and the newest change answer at most two hours old, all fetched at or before the instant (an
  unchanged fetch counts as a fetch of the stored answer). Planned fields take the newest value any answer names,
  the changes' repeats included; the changed side comes from the newest change answer alone, which holds every
  current change of the station, so a change taken back disappears. A row is one IRIS stop on one side: a through
  train is in both lists, a stop an answer holds twice is one row, a call the feed hides is counted and not listed,
  and a whole-run cancellation of a train that runs under another IRIS trip at the same planned time is counted
  (`replacedCalls`) and not listed. The row says what the feed said: a predicted time only from a changed time and
  never on a cancelled call, a delay only beside a scheduled time, a platform change only when the track differs
  (`sameTrack`: another sector is none), calls flagged added or cancelled from the planned and current paths, the
  cancelled scope `run` only when no current path keeps a station, reasons as cause codes with the neutral class
  applied and each message within its validity, `planMissing` when no plan answer held the stop. The contract
  follows the train card's conventions (UTC instants with `Z`, `scheduled` and `predicted`, the shared source and
  attribution types); windows are real minutes, plan hours step through UTC hours (the skipped spring hour is never
  asked, the repeated autumn hour once), and a scheduled time in the repeated hour takes the instant nearer to its
  changed time (`repeatedHour` on the row). The realtime block says how old the change answer is (current up to
  ten minutes, stale after, not applied after two hours); every plan hour and change answer says whether it was not
  recorded, recorded empty or recorded with how many stops, and `coverage` (complete, partial, none, with reasons per
  EVA) keeps an empty source (`source_empty`, Emmerich and Berlin Hbf's 8011160 today) or an instant before the first
  recording (`before_recording`) from reading as a quiet station. A call IRIS moves between two numbers of the station
  (a cancelled stop and an added stop of one trip and scheduled time) is one changed row (`movedCalls`). The assembly
  reads payloads, not the notice tables. Over 2,820 boards of the 94 recorded stations (2026-11-09 to 13, 120-minute
  windows) a board took 12 ms at the median, 62 ms at p95 and 234 ms at most in process, nearly all of it decoding
  and parsing the newest change answer (Köln Hbf: about 60 ms reading, 3 ms assembling); where boards are served from
  is [ADR-0016](adr/0016-where-boards-are-served-from.md); the move from Timetables to OpenBoards is planned
  in [ADR-0017](adr/0017-from-timetables-to-openboards.md).
- A second board source, DB OpenBoards (`signals board --source openboards --eva EVA [--from INSTANT] [--window
  MINUTES] [--save-dir DIR]`, `services/ingest/src/db-apis/openboards` and `signals/board/openboards.ts`), builds the
  same `Board` from one live answer per list. No licence is published; the product page refers to the terms of DB's
  web station board, which name only viewing and checking. The board of this command therefore names SPDX `NONE` and
  `private: true`; the board route uses the source only with `BOARDS_OPENBOARDS=1`, off by default, and names DB
  InfraGO AG. The source widens a station to its transfer area
  (`sourceAnswers[].consideredStopPlaces`). Counted per answer and not listed: entries at stop places without a
  seven-digit EVA, entries of vehicles that are not trains (a rail replacement bus included) at stop places other
  than the station's own numbers (the requested EVA and the platform areas IRIS folds into it; there they are listed,
  as IRIS lists replacement buses), and entries whose row would break the contract. The rules are the IRIS board's: the same window and order,
  a predicted time only from the answer's forecast or real time (`timeType` PREVIEW or REAL) and never on a cancelled
  call, `cancelledScope` `run` when the journey is cancelled, a call without passenger change counted and not listed,
  a cancelled run with a running twin counted, a call moved between two stop places of the station (cancelled at one
  and added at the other under one journey and scheduled time) one row (`movedCalls`). RIS cause codes and quality
  deviations go through the IRIS code map. A disruption's text is read in memory and dropped, so no text survives:
  a named cause that is not neutral is kept unless the text matches the persons word list, which then makes
  it neutral; unknown, other and missing causes go through the gtfs.de classifier (D-101), which gives a cause only for
  a known harmless text and the neutral code otherwise. Persons causes give the neutral code alone, and a neutral
  message wins over any other under its id. Texts of notes and of disruptions with a known cause are counted
  (`withheldTexts`) except on a row with the neutral reason, a folded moved call included; service
  attributes are left out. What only OpenBoards says is in fields an IRIS board leaves out (time source, journey type,
  related trains, replacement vehicle, disruption effect and priority); what only IRIS says is `null`, empty or zero
  (trip filter, cancellation time, plan slots). Its calls are the via stops whose running position the answer shows
  (`callsComplete` false), and a list cut at the entry limit per transport type makes the coverage `partial` with
  `list_truncated`. The client keeps to 5 requests a second (half the Free plan) with a timeout, three attempts on
  429, 5xx and network errors, a byte cap and a call budget per command. `signals board-compare` builds both boards of
  a station for the same instant and window, matching rows by category, number and scheduled time at the same stop
  place first, and counts what agrees; `--replay` rebuilds a run from the answers it saved.
- Statistics and models need weeks of recorded stop events and forecast snapshots, so the recorder does not depend on
  any later stage: it runs without the timetable, the processor and the live engine.
- Replayer: streams a recorded day through the same code with a virtual clock at N times real time into a
  throwaway database. Used for tests, demos and debugging.

## 6. Static pipelines

1. **Timetable import** (weekly, Monday; `pipelines/static_import`): download DELFI GTFS (about 515 MB), validate
   with MobilityData gtfs-validator (the full feed needs more than a 9 GiB JVM heap for `stop_times.txt`, so the
   train subset is validated routinely), map route types and line names to canonical categories (section 9), attach operators,
   join EVA numbers (community-enriched copy or StaDa), load into Postgres, write an enriched GTFS for MOTIS. After
   each load, `display-names` gives every stop place a display name that names its town (normalised DELFI name, else
   DB StaDa, else the EVA copy, else the BKG VG250 municipality put first; read by search, the train detail, the
   station card and the journey answers; the other names go to `stop_place_search_name` for search) and `products` the product (ICE, IC, RE) of the trains whose product is known.
   A station keeps one stop place across weekly versions: a place DELFI renumbered or gave a new id gets the stored
   identity of the same station (district twin, shared EVA number within 1 km, same name within 100 m), reviewed
   decisions come from `place-identity-overrides.csv`, and every reuse and fold is listed in `place-identity.csv`
   (`pipelines/static_import/README.md`, One stop place per station across versions).
2. **Rail graph and shapes** (weekly or on timetable change): Geofabrik `germany-latest.osm.pbf` (and DACH or
   neighbour extracts for cross-border lines) filtered to `railway=rail|light_rail|subway|tram|narrow_gauge` plus
   stations; graph with usage, service, maxspeed, electrified, bridge, tunnel, layer. Shapes per trip pattern from
   pfaedle (`-m rail`) or MOTIS `route_shapes`; MOTIS is the primary method and pfaedle the
   fallback per pattern (D-028, D-037). QA gate: reject a
   shape whose stop projection is over 80 m away or whose detour ratio is implausible; rejected patterns fall back
   to the second method, then to straight stop-to-stop lines flagged `low_quality`.
3. **Elevation bake**: Z per vertex from the Mapterhorn DEM at z12, linear interpolation across bridges, tunnel
   flags kept (trains in tunnels render as dimmed ghosts).
4. **Shape packs** for the client: per shape, delta-encoded Int32 Web Mercator centimetres, Float32 z, the arc
   length M per vertex (flat WGS84 geodesic metres as the bake stores them, so the client never measures 3D length
   against stop arcs), stop arc positions and tunnel spans (`packages/live-frame` FORMAT.md §5). Built by
   `live packs build` per timetable version and named by shape number within a shape epoch: the highest epoch in
   `shape_registry`, which is append only (migration 0057), so the packs of an epoch never change. A new set of shapes
   is a new epoch with its own packs; a build that passes the geometry gate ends with `s/<epoch>/complete.json`
   (section 7; steps in [development.md](development.md), Shape epochs and packs).
5. **Geo base**: Germany mask (world minus Germany), 16 Länder polygons and one world-minus-Land mask per Land for
   focus mode, neighbour labels and first border crossing hints, from BKG VG250 (DL-DE BY 2.0) and Natural Earth
   (public domain); two levels (national about 300 m, focus about 100 m) simplified with shared borders kept, and
   German islands such as Helgoland kept at every level.

## 7. Live engine and transport

- `live` keeps the set of running and soon-starting trip instances. For each it holds a motion plan: shape hash,
  stop arc positions, predicted departure and arrival per stop, category, flags (realtime or timetable only,
  cancelled, tunnel spans), current delay.
- Realtime input: at start `live` reads a snapshot of `stop_event_forecast` (the newest row per stop and source for
  yesterday, today and tomorrow), then follows `rt_payload` by
  `processed_at` (monotone, since the processor is the only writer and stamps late payloads with their swap) and reads
  each payload's rows under its `fold_source_id`. A source counts as reporting a train while
  `trip_instance_source.last_observed_at` moves, even when its predictions do not change. On a `realtime_rebuild`
  notice it reloads the rebuilt days' rows of the trains it holds; after a lost listener connection, all of them. A
  reload runs off the tick (one at a time) and its batches apply on later ticks, with the rows followed meanwhile on
  top, so a reload through compressed chunks never holds a frame.
- Rows of another timetable version (a source folds on the version its payload names, the engine may still run the
  previous one): every source's rows go onto the engine's run by one monotone alignment over station agreement and
  scheduled-time distance (`services/live/src/plan/place-rows.ts`); a renamed station counts only within 150 m;
  a row that fits no stop is dropped and only that stop loses its realtime. The train detail places rows with the same
  function, so map and card agree ([runbooks/delfi-rollover.md](runbooks/delfi-rollover.md), Realtime while the
  engine stays on O).
- Plan times a train can keep (D-119, `services/live/src/plan/trip-plan.ts`, `repairTimes`): each leg gets at least the
  time the client draws it in (`shortestLeg` of `plan/hold.ts`: the category's highest speed, accelerations up to
  1.0 m/s²). An arrival moved for that is marked `retimed` on the plan stop and counted in `PlanStats.retimed`; the mark
  is in the engine's plan and the render report, not in the frame. The delay shown stays the reported one. Server and
  client therefore have the same departures, and a stop leaves the plan only behind the train the client draws. A hold
  point ahead keeps its place when the next arrival moves by a little; only its departure moves. Rendered again, the hour
  14:00Z to 15:00Z of 2026-11-13 went from 96 corrections over 3 km to 26, and the checker counts 0 jumps, 0 stalls, 0
  backward steps and 0 frames off the track. Open: a train reported far ahead now runs there at line speed and lags the
  report for a while (not measured), and the count of retimed stops counts plan rebuilds, not legs.
- A train under way is not put back and not taken off the map between stops (D-119, `buildPlan`): the plan built
  from the report is compared with the published one at the tick, as the client builds both. When its target lies more
  than 1 m behind, or the report leaves no plan mid-leg, the plan is built again with the leg under the train as
  published (`publishedLeg`, counted in `PlanStats.legsKept`): hold points and the station the leg ends at keep place
  and time, a later arrival becomes a longer stand there, and the report takes effect from that station on. On that
  leg a station the report serves again is still passed (`keptPastServed`) and a station it cancels stays the end of
  the leg without dwell (`keptCancelledEnds`); a cancelled stop that can be passed without putting the train back is
  passed as reported. Where stop arcs fall, the stop that set the arc of the departed one stays in the plan
  (`reachHolder`), since the client raises a stop's arc to the one before it, and explicit arcs in a frame are written
  where the client draws them, so they never fall (`frameArcs`). Should the kept leg lie behind too, the published plan
  stays whole (`plansKept`) for at most 60 s, which the engine tracks per train and wakes for; then the report is taken
  (`keepsGivenUp`). Both stayed at 0 in 1.1 million random plans of this harness, 3.8 million of the one before it,
  and in the replayed hour. The property test `services/live/src/plan/never-back.test.ts` runs 400 random trips with a
  fixed seed and 400 with a seed of the day (named in a failure, `GERLINES_FUZZ_SEED` runs it again): two sources that
  switch and fall silent, restarts through a frame, every plan drawn from its frame on a winding shape under the
  continuity meter. Rendered again, the hour 15:00Z to 16:00Z of 2026-11-13 went from 445 plan changes that put a train
  under way back by more than 1 m (113 over 1 km, 283.7 km in sum) to 14, all under 2.5 m and all plans that slow down
  from the tick on, read one to two seconds later at the head's time; 702 legs were kept, 8 of them to a stop the
  report cancelled, and one station served again was passed. The time drawn trains stood waiting for their target went
  from 2,515 s to 1 s, and the checker counts 0 jumps, 0 stalls, 0 backward steps and 0 frames off the track. Open: a
  train held ahead of a delay that is reported late, and forward corrections over 3 km, which still crossfade.
- Frames: a little-endian struct-of-arrays binary format (`packages/live-frame`) with magic, version, sequence,
  timetable version. Keyframe every 30 s, delta every 2 to 5 s with changed plans only. A full keyframe for about
  3,000 trips is roughly 40 to 60 KB compressed. Since format 1.3 each trip also carries its vehicle series,
  operator and units (about 3 KB more per keyframe of 2,769 trips, brotli 11).
- Frames chain without gaps: every sequence has a delta whose base is the sequence before, keyframe k equals the
  state after delta k, and a client drops frames of another timetable version (FORMAT.md §3, §4). Shapes are named by a
  stable number in a registry epoch carried in the frame header, or by a content hash prefix.
- Transport: frames are immutable objects (`/live/v1/k/<seq>.bin`, `/live/v1/d/<seq>.bin`, shape packs at
  `/live/v1/s/<epoch>/<number>.bin`), published pre-compressed (brotli 11 with a gzip copy), plus a tiny
  `/live/v1/head`. Locally `live` serves them directly; in production they sit behind the Cloudflare CDN. `live run`
  starts ticking only once the packs of the current epoch are marked complete in its directory
  (`s/<epoch>/complete.json`, written last by a full `packs build` that passed its gate; until then it answers 503 and
  logs; build steps in `infra/README.md`), and a restored chain of another epoch starts a new chain. `live run`
  answers HTTP on a worker thread of its own and the head from memory: the engine posts each head's bytes to it after
  writing the head file and before the notice, so no request waits for a tick or for a file read behind the
  compression of frames. Per-train channels carry detail updates for the open train card.
- Pack sets (FORMAT.md 4.2): two minutes before each 10 minute window `live run` bundles every shape the frames
  will name until the window ends into a base set (parts of about 150,000 vertices of nearby shapes, 5
  nationally) and the shapes new since the previous window into an increment, each a compact pack (M coded as the
  residual against the ground distance predicted from x and y, FORMAT.md 5.4) re-encoded from the gated single packs,
  and names them in the head. A joining client reads the base parts one after the other instead of about 2,000
  single packs, a running one one increment per window; single packs stay for what a set lacks, for older clients
  and for playback. Sets are built on a worker thread of their own and staged before they move into place;
  `LIVE_PACK_SETS` set to 0, false, off or no turns them off. A replay builds them only with `--pack-sets`
  (`server/replay-sets.ts`), from the shapes of the keyframe at the replay's time; a replay that loops starts them again.
- Simplified shapes in sets (FORMAT.md 5.6, format 1.5, `shapes/simplify.ts`): a set holds each shape with about a
  third of its vertices, every kept vertex with the x, y, z and M of the single pack, always the first, the last and
  the two around every stop. Since the kernel places a point by the share of M between two vertices, every arc length
  keeps its value: a motion plan gives the same position along the track to the bit, a train at a stop is drawn
  between the same two vertices (the same point up to the rounding of one interpolation), and at any other arc length the drawn point lies within 5 m on the ground and 2 m in height of the full
  shape's (`LIVE_PACK_SET_TOLERANCE_M` sets another ground limit between 0.5 and 50 m, or 0 for full shapes as before).
  Measured on the base set of the Friday peak of 2026-11-13 (1,991 shapes): 693,924 of 2,104,889 vertices, 5 parts
  instead of 14, 3.05 MB brotli instead of 8.03 MB, built in 7.6 s instead of 23.2 s; against the single packs the
  largest distance over 4.9 million probes is 4.9999 m and all 29,965 stops came out at identical coordinates. The
  client reads the full shape, the single pack, where the tolerance would show (section 8.1).
- Outages (`live-runtime.ts`, `shape-store.ts`, `api-fetch.ts`, `use-auto-retry.ts`, `base-map-watch.ts`): a failing service is
  asked ever more rarely and the page recovers by itself; trains keep moving by their last plan meanwhile, and the count
  names the time it is from. Deadlines and waits are in [development.md](development.md), Deadlines and back-off.
- The line view on the relief (`lines/map/line-relief.ts`): track and sections are cut into steps (every 4 px of the zoom stage, at
  least 25 m, at most 2,048 a line) and lifted to the height MapLibre draws. Between samples the wall is straight, so on a
  long line zoomed in it can cut a narrow hill; in tunnels and on bridges it stands on the surface, not at the rail.
- The line view writes the names of its stops itself, so while a line is shown the base map leaves out its own names
  of those places: `placeNamesOf` (`lines/map/line-scene.ts`) gives the beginnings of the names (Magdeburg of
  Magdeburg Hbf, Bad Hersfeld whole), the controller hands them to `TrainMap.quietPlaces`, and the style filters
  every place layer by them (`LookState.quietPlaces`, `placeLayers`). Closing the line gives the names back.
- Push notices: after each head that names a new sequence, keyframe or timetable version the engine publishes
  `{seq, keyframe, oldest, tv}` to `live:frames` on Centrifugo. The web worker subscribes over
  `/connection/websocket` (`apps/web/src/live/push-channel.ts`) and reads `head` when a notice names one it does not
  hold, at once after (re)subscribing, and after 10 s without a notice. It polls `head` every second, as before,
  while the channel is down or up but silent (a 10 s read found frames no notice announced) until the next notice.
  A head older than its notice (an edge that still caches the last one) is read again after 250 ms, up to four times.
  The socket reconnects after 1 s doubling to 60 s with jitter, and closes while the page is hidden or a playback
  runs. Production and `?probe` pages use our own `/connection/websocket`; a development page needs `?push=<url>`
  (the dev server has no push route); a replay has none. The production Centrifugo admits anonymous connections and
  anonymous subscriptions to the `live` namespace only; nobody publishes, and presence and history are off
  ([deploy runbook](runbooks/deploy.md)). A tab shown again connects at once but keeps its grown reconnect wait for a
  minute. `live run`'s `/healthz` fails after 30 s without an engine tick.
- Train detail (D-038): the tick hands changed and removed trains to its detail port without waiting; a background
  dispatcher merges updates while one publishes and sends an empty update after 10 s without one, so the
  confirmation time moves on a quiet night. `TrainDetailPublisher` rebuilds each changed train from the database
  (`stop_event` on the system clock, `stop_event_forecast` as of the instant on a replay clock), writes it to Valkey
  (`live:train:<id>`, until 15 min after the run ends), confirms the tick and pushes the detail to `train:<id>` within
  a 2 s budget. The API serves `GET /api/v1/trains/{id}` from Valkey and answers 503 when the confirmation is older
  than 30 s. A failed write keeps its trains for the next update and rejects, so the dispatcher backs off; a train
  that left more than 15 min after its run's end gets no detail; a written progress never falls behind what the
  previous detail could have served (process memory only, so a restart may step a card back once). The engine's own
  progress never goes back either (a reached stop stays reached, except one the source then cancels), also
  in process memory: `render --detail-check --restart-at` counts the steps a restart causes. `live run`
  publishes details whenever it has Valkey, on a Valkey connection and a 2-connection database pool of their own;
  `LIVE_DETAIL=0` switches them off. The head delay (`delaySeconds`) agrees with the stop rows: it is the
  chosen source's prediction at the stop the train leaves or reaches next (`delayBasis: "stop"`), and the tick's own
  delay only when that stop has no prediction (`delayBasis: "current"`, which the card writes as Now +1 min). The
  tick's delay is the one its motion plan drew with, so it can lag a newer prediction by minutes.
- Past train detail: `GET /api/v1/trains/{id}?at=<instant>` rebuilds the detail from the database as the history knew it
  then (`history` reads of `stop_event_forecast`, the code of the live detail, `@gerlines/live/detail-history`), with
  `provenance.recorded: true` and `frameKey: null`, cached 60 s, at most four at once (then 503 busy). The trip is
  found among realtime's instances of that service day or the day before, else among the timetable runs of those days.
  Measured on the local world: p50 24 to 30 ms, p95 85 ms, the first timetable read of a day 1.4 s. In a playback the
  card reads it at the playback's instant, again every 10 s of playback and at most every 2 s.
- Platforms: ingest stores every platform as the source gave it (`stop_point.platform_code`, `stop_event`
  platform columns, the `PlatformChanged` payload), which keeps the provenance. One pure function,
  `normalizePlatform` in `@gerlines/schema/platform`, reads them as on the station sign wherever they are shown: the
  live detail builder, the API's served detail (also details an older writer stored) and MOTIS journey tracks. It
  drops the word for platform or track in German and the neighbours' languages ("Gl. 1",
  "Bstg. 2", "Pos. 3", "Voie 4", "tor 5"), line marks and the platform height suffix, writes a pair of neighbouring
  tracks with a hyphen ("9-10"), turns the measured stop codes into null and keeps any other value as given. Given the
  stop's DHID (the live detail passes the stop place's, the journeys the MOTIS stop id), it also turns into null the
  stop numbers two regions publish as platforms: the VRS districts (Köln Hbf 83 to 91, Bonn Hbf 78 to 82)
  from 70 up, the OWL districts (Bielefeld Hbf 91 for track 1) from 90 up. DB IRIS station plans for the same trains
  agreed with none of them (Köln Hbf 0 of 39, Köln Messe/Deutz 0 of 275, Bielefeld Hbf 0 of 98), so these stops show
  no track rather than a code; the realtime feeds name the same stop points and so the same numbers. A change
  keeps both values, compared after normalising, so a different spelling of the same track is no change.
- Playback (WP-7.6, [ADR-0014](adr/0014-playback-windows-from-history.md)): past UTC hours, up to 7 days
  back and 30 min after their end, are rendered once by `live playback render` (a separate process) with the
  engine on a virtual clock over history as of each tick, at a delta every 10 s and a keyframe every 300 s, and
  kept on disk under a byte budget as brotli and gzip copies. `/playback/v1/*` serves the window list, an index with
  the first head of each state, the head of any instant and the keyframes and deltas under a revision hash, in the
  live format for the same client decoder; `live run` mounts these routes read only when `LIVE_PLAYBACK_DIR` is set.
  Each revision has its own directory and the window's index is replaced by a rename, so a revision's bytes never
  change; each timetable version plays from its load time. One niced job per cache holds a lock. No public request
  starts a render. Speed, pause and seek stay in the client. A render keeps its frame keys beside the revision
  (`keys.json`, part of the revision hash): `/playback/v1/w/<start>/<revision>/keys/<key>` names the trip of a key and
  `.../trips/<id>` the key of a trip in that hour (404 `NO_KEYS` for a revision rendered before keys were kept). Keys of
  neighbouring hours overlap, so a playback key is only named with its hour, never by the live key route; a train
  selected into the next hour moves to that hour's key of the same trip. Each window also carries the tracks of its hour as one
  pack set (`playback/window-sets.ts`): every shape its keyframes and deltas name, simplified like a live set
  (FORMAT.md 4.2, 5.6), in parts under the revision (`/playback/v1/w/<start>/<revision>/s/<part>.bin`) and named in
  the index (`shapeSet`). `playback render` builds it for the windows it renders or finds without one, and
  `playback sets` for a cache rendered before, without a database. The client hands a window to its shape store
  each time a window is opened, before its first frame (the parts are immutable, so a second read comes from the
  browser's cache and brings back what the store dropped since), and the next hour when it prepares it, so the single
  packs its trains ask for wait behind a few parts; a window without a set, or a part that does not come, falls back
  to one pack per shape, and a set the index names but the server lacks does not stand for the hour's shape epoch.
  `playback serve --render-on-miss` builds the set on a worker thread after it has answered.
  Measured 2026-12-07 on the hour 23:00Z of 2026-11-12 (962 trains, 1,093 shapes in the hour) after a live first
  load, Fast 4G (9 Mbit/s, 165 ms): 625 single packs and 5.81 MB until every train was drawn after 20.3 s, against
  2 parts and 1.48 MB after 2.3 s. The sets of the 25 hours of that day are 0.4 to 4.0 MB brotli each, 72 MB in
  all (155 MB on disk with the gzip copies), built in 107 s.
- Data status (WP-9.7a): `GET /api/v1/status` tells a viewer how fresh each source of the map is. The API reads the
  rows the recorder writes (newest `raw_object` per recorder source, a running `record` run in `ingest_run`) and the
  live engine's Valkey keys (the confirmed tick, the newest payload per source it folded), one answer per 30 s for
  all clients, and judges each source by the recorder's staleness threshold: ok, stale, down (an hour without new
  data, or not fetched), not recorded. It is an API route and not a head field: every client reads the head
  often from the CDN, and the live engine does not know the recorder's fetches. The time dock's status
  dot opens a popover with the live map's frame age and the sources by kind; it loads, and starts reading, on the
  first press ([apps/api README](../apps/api/README.md), Data status).
- Rail only needs no viewport tiling. If urban transit is added (tens of thousands of vehicles), frames split by
  Land or z6 tile.

## 8. Client motion and rendering

### 8.1 Motion (worker)

Everything runs in arc length `s` along the trip's own shape, so `position = shape(s)` is always on the track. The
kernel is `packages/geo` (spike SP-6, decisions D-017); this is its contract.

```
plan:      stops with s (clamped to [0, shape length], counted), predicted arrival and departure, a stable shape id;
           arrivals earlier than the train can make (speed limit, accelerations raised to at most 1.0 m/s²) move
           later and are counted in adjustments; a speed limit that is not finite and above 0 counts as missing
per leg k: trapezoid speed profile fitted to L = s1 − s0 and T = tArr − tDep, triangle when the leg is short,
           vmax = min(category max, speed limit), the limit yields only when the timetable's average speed needs it
target(t): dwell at s_k until the departure, the profile inside a leg, s_end after the last stop

every frame, in substeps of at most 0.05 s:
  e      = target(t) − disp.s                                both at the same instant
  ff     = (target(t + h) − target(t)) / h                   mean target speed over the step
  catch  = min(|e| / 4 s, sqrt(2 · 0.96 m/s² · |e|))         linear below about 31 m, never overshoots
  vCmd   = clamp(ff + sign(e) · catch, 0, k · vTop)          never negative, so never backwards; vTop in m/s is
                                                             the top speed of the leg the display is in (the
                                                             category's, or the leg's speed limit), k = 1.1, and
                                                             1.25 while e > 1 km
  vCmd   = min(vCmd, sqrt(2 · 1.0 m/s² · (cap − disp.s)))    brakes into the next stop, cap = that stop's s
  disp.v += clamp(vCmd − disp.v, −1.2 · h, +1.2 · h)         visual acceleration limit
  disp.s  = min(disp.s + disp.v · h, cap)
  position, yaw, pitch from the shape at disp.s; each car placed by its two bogie points (Jacobs bogies shared)
crossfade (0.25 s out in wall-clock time, swap while invisible, 0.25 s in): a moved first stop of a train resting
  there before its departure, more than 25 m away (reason start, whatever the distance), |e| > 3 km, e > 1 km for 60 s on the
  plan clock (the fade-out ends at the 60 s), a new shape, the display already more than 25 m past the stop the
  target heads to, a frame gap over 5 s, or a non-finite state; a fade-out that ends inside a frame ends that frame
  at opacity 0
a train resting on a resting target is skipped until its next departure
on a measured fix (foreign feeds with positions, not built yet): project onto the shape within ±2 km of the
  estimate, alpha-beta filter, store the correction as extra delay
```

- A delay that arrives after the departure never moves the target back (section 7, D-119): the engine holds the train
  at the approach or keeps the leg and lets it stand longer at the next stop, so a display no longer waits ahead of its
  target (up to 580 s in the ICE 379 replay of the kernel alone). Every plan stop is a full stop, so stops the train
  passes through stay out of the plan.
- The speed bound is 1.1 times the top speed of the leg the display is in (`topSpeedFactor`, `Leg.topSpeed`: the
  category's top speed or the leg's speed limit), whatever the target's speed: a display behind a target that waits at
  a stop runs there at line speed. More than 1 km behind (`chaseDistance`) the bound is 1.25 times (`chaseSpeedFactor`),
  so no train is drawn above 375 km/h (ICE), 250 km/h (IC), 200 km/h (regional) or 175 km/h (S-Bahn), and a display
  that has been more than 1 km behind for 60 s (`lagTimeout`) is crossfaded to its target. Until D-119 the bound was
  1.5 times the target's speed plus 8 m/s. On the replayed hour of 2026-11-13 from 15:00Z, against that old rule: the
  sum of the display's lag behind its target fell by 21 %, the time a target stood at a stop before its display arrived
  by half, the longest time a train was drawn more than 1 km behind from 164 s to 60 s, the 99th percentile of the time
  to close a lag of 100 m or more from 180 s to 139 s, the highest drawn speed from 119.5 to 104.2 m/s and the time
  above 1.25 times top speed from 2,573 s to 0; the hour has 15 crossfades for lag beside its 25 for distance.
- Frame continuity is judged by `ContinuityMeter`: jumps (displacement ratio above 2), stalls (below 0.5),
  backward steps, swaps drawn above opacity 0, steps faster than 150 m/s and positions off the shape, at 60 fps, at a
  variable frame rate and at 10x replay (fades take a `timeScale`).
- One worker owns shapes (40-byte vertex records, `s` starting at 0) and plan state in `MotionFleet` (typed columns,
  slots ordered by shape), writes Float32 positions, angles and colours for visible trips plus a 20 % margin
  (`writeHeadSlots`), and transfers them each frame. No SharedArrayBuffer (COOP and COEP would break third-party
  tiles). Positions are Web Mercator offsets from an origin near the camera; for deck.gl metre offsets multiply by
  cos(latitude of the origin) and move the origin with the camera (the error grows with the square of the distance).
- Every frame is made for the instant it is shown at (`apps/web/src/motion/frame-schedule.ts`). The page does not ask
  for "the trains now" and draw the answer when it comes: the worker needs a few milliseconds and its answer arrives
  at any moment, so every train would stand a varying few milliseconds off, a third of a metre at 300 km/h, and seem
  to speed up and brake from frame to frame. In each animation frame the page asks for the instant of a frame 45 ms
  ahead rounded up to whole frames (`LEAD_MS`: three frames at 60 Hz, six at 120 Hz), as a Unix time read off
  `performance.timeOrigin` plus the frame's time stamp; the lead in frames changes only when the pace has left it by a
  fifth of a frame, since a pace read from time stamps wavers by a thousandth and a lead on a whole number of frames
  would flip and leave an instant unasked. `FrameClock` keeps the display's beat, so stamps rounded to a millisecond
  still give evenly spaced instants. The worker evaluates the plan clock (or a playback's clock) at that instant
  instead of its own clock, when it lies at most 100 ms before it and at most the longest lead plus 1 s after it
  (`instantOf` in `live/live-runtime.ts`; `ticksOffClock` counts the rest, which take its own clock), never earlier
  than the instant of the frame before, and returns the instant with the frame. The page shows, in the animation frame of an instant, the latest
  frame made for it or an earlier one, at most one a frame (what only a passed-over frame carried is kept: ids, route,
  stops, deck). After frames the display skipped it asks for the instants in between too (at most three), so one or
  two skipped frames leave every picture on time; at most ten frames wait for an answer (`MAX_IN_FLIGHT`). The map's
  loop registers its next animation frame before anything else, so it runs before MapLibre's render and the frame it
  hands over is drawn in that same animation frame; Follow steps its camera by the time between two pictures. No
  position is interpolated or extrapolated on the page: each is the kernel's evaluation at one instant (ADR-0001).
  Measured following the fastest ICE of the replay (81 to 83 m/s) at zoom 18.2 and pitch 60 for 60 s: the camera
  centre's step off speed times frame interval fell from 1.19 to 5.88 px at the 95th percentile to 0.07 to 0.20 px,
  with no backward step.
- Height on the relief (`packages/geo/src/height.ts`; `TRACK_HEIGHT_WINDOW_M` = 200 in `map/terrain/elevation.ts`): the bake reads the terrain model
  at every vertex, so the baked height is a straight line between two vertices whose grade changes at once (2.8 % at
  the 95th percentile of 260,420 vertices of the replayed evening, 623 % at most) and steps where the model does. A
  train, every bogie of its cars, the selected route and the line under the trains stand at `meanHeight`: the mean of
  the baked height over 200 m of track centred on the place (shortened towards an end of the shape, so both ends keep
  their baked height). It has no kink, a step of any height becomes a ramp over the window, one grade keeps its
  heights; it lies 0.5 m from the baked height at the 95th percentile and 1.1 m at the 99th. It is a function of the
  place, so nothing lags and everything drawn from it agrees. `MotionFleet.heightWindow` is 0 (the baked height) unless
  the caller sets it; the live worker sets it.
- Simplified and full shapes (`live/shape-store.ts`, `live/shape-detail.ts`, `MotionFleet.refine`): the shapes of
  a pack set are simplified within 5 m (section 7), which is under a pixel and a half up to zoom 13.85 at 51 degrees
  north. From that zoom the worker looks twice a second: the single packs of the trains in the view are asked for at
  once (urgent, ahead of loading sets, none left out), those of the trains within half a view around it (at least
  1,600 m of the map plane) after them, nearest first, 48 a look, and what an earlier look asked for and no train
  needs any more leaves the queue; the selected train's pack is always urgent. On the relief the look starts at zoom
  12 and also takes the tracks through that box, because the line under the trains follows the shape's own vertices.
  The full shape replaces the simplified one under the running train with the arc length, speed and plan unchanged.
  Where that moves the drawn point by two pixels of the view or less (6.7 m at zoom 13.85, 0.5 m at 17.6, 0.09 m at
  20), the offset only shrinks, along its own direction: in height and heading along a smoothstep sized for 12 m/s²,
  in the plane along the same smoothstep but by at most a third of every metre the train runs. So the drawn point
  always advances along its track (by two thirds of the train's own step or more on a straight segment) and a train
  that stands is drawn where it stood until it runs on. Where the full shape would move the
  point further, the train fades out, takes the shape while hidden and fades in, as for any change of shape; a glide
  the view overtakes by zooming in ends the same way. So a train is never drawn sliding more than two pixels, and at
  close zoom it is off its rail only for the one urgent read of its pack: the wider box makes trains that enter a
  view arrive on their full shape. A train gets its 3D cars only on its full shape and once it rests on it, and a
  selected train's route is sent again under another leg key. A simplified shape whose pack does not come stays in
  use and is asked for again after a minute. A shape read in full stays full for the session (three times the
  vertices, until the store drops it unused); it is not swapped back when the view moves out.
- Stationary trains take their heading from the track tangent, never from noise.
- Each card shows provenance: live prediction, estimated between reports, or timetable only, with data age.
- The speed on the card (SC-4) is computed in the client, never sent by the server: `MotionFleet.planSpeed`
  gives the speed along the shape of the selected train's motion plan at the display clock (the profile speed inside a
  leg, zero before the first departure and in a dwell, none from the last arrival on), and the worker adds it to the
  selection update it already sends once a second (`speedMps` in `LiveSelectionInfo`). It is the speed of the plan the
  marker follows, so no distance over time, no heading and no guess is involved; the display's own speed differs from
  it only while it catches up with a new plan. A playback evaluates the plan at its virtual clock in plan seconds, so
  10x plays the same number as 1x, and a paused playback keeps the value of the paused instant. The card rounds to
  5 km/h, labels it an estimate and names its basis (timetable and the latest realtime report, or timetable only).

### 8.2 Levels of detail

| Zoom | Shows | deck.gl layer |
| --- | --- | --- |
| under 9 | dot in category colour, selected train with a halo | ScatterplotLayer, binary attributes |
| 9 to 12.5 | oriented icon, label on hover and selection | IconLayer (mask icons) + TextLayer |
| 12.5 to 14.5 | track slice: the shape from s − train length to s, true length, follows curves | PathLayer, width in metres with a pixel minimum |
| a car at least 3.5 px wide (about 16 and closer) | 3D cars, one instance per car placed by bogies, LOD0 at 17, LOD1 from 15.5, one level coarser beyond the view's half diagonal | SimpleMeshLayer per mesh and LOD |

Built on `main`: dots, chevrons (crossfading from zoom 9.5 to 10.5) and the 3D cars (section 8.4); the track slice
tier is planned (WP-3.4), so trains stay chevrons until the cars take over. The car tier was planned from zoom 14.5,
where a car is about 1.4 px wide; it now starts by the on-screen width of a car
([ADR-0013](adr/0013-3d-car-hand-over-by-screen-width.md)).

Crossfade over half a zoom level between tiers. The selected train always gets the highest tier it can and the
reserved selection colour; its route ahead draws itself; other trains dim. Camera follow is an explicit action.

Follow (`apps/web/src/map/chase-rig.ts`, `follow-controller.ts`,
`follow-framing.ts`, `follow-around.ts`, `follow-gestures.ts`): while it is on, one rig is the only writer of the
camera. It keeps the camera as an offset from the train that springs to nothing (critically damped, stepped exactly
for any frame time), so a settled camera has no lag at any speed and engaging from anywhere is one continuous move;
zoom, pitch, bearing and each padding follow their targets on springs of their own with speed limits. A train that
jumps (over 30 m and four times its pace, up to 600 m, in a frame on time) or turns round at a terminus, and a new
point to centre, go into that offset, so the camera glides there (rate 1.8); a late frame or a longer jump is a cut.

- Three views, one radio group in the card (`FollowViewRow.tsx`), the choice stored as `gerlines-follow-view`. Behind
  looks along the track from 15 degrees off straight behind the train at zoom 18.2 and pitch 60 and stands back by up
  to 0.6 zoom levels for a train longer than 200 m. Around (`AroundCircle`) turns the bearing round the compass
  whatever the track does, at `3 * (1 + 0.5 cos(phi))` degrees a second with `phi` the angle of the camera from
  straight behind the train: 4.5 behind, 1.5 in front, a turn in about 139 s, two thirds of it in the front half. It
  breathes (pitch 56 plus or minus 4 over 53 s, zoom plus or minus 0.12 over 37 s), stands at the zoom that fits the
  first 60 to 80 m of the train (18.4 to 19.6), holds the tilt whatever the tilt switch says and is not offered under
  reduced motion. North up keeps the map north up.
- Framing (`follow-framing.ts`): the camera centres a point on the track behind the head. `projectGround` is MapLibre's
  projection of the tilted flat map (checked against `map.project` to 0.1 px); `safeRadiusM` is the largest ground
  circle around the centre that projects inside the free map area less a margin of 48 px (at most a fifth of a side).
  Behind and North up centre `anchorBackM` behind the head: half the train, at most 90 m, at most that radius. Around
  turns about `pivotBackM`: a quarter of the train, at most 25 m, at most that radius, taken at the closest and at the
  flattest and steepest its breath comes to. The chord to the head is at most the arc, so the head stays in the frame
  on any curve and at any bearing; zooming in slides the centre towards the nose.
- Zoom: the map's limit of 17 is lifted to 20 while Follow is on, and the controller clamps its zoom target to
  `followCeiling`: 20 on Light and Dark, 19 on Satellite, 18.5 on Terrain 3D or for a train not drawn as cars, so a
  style switch eases out instead of snapping. A drag ends Follow and keeps the zoom: the map only turns north and the
  limit stays lifted while the train stays selected. Switching Follow off also stands back to 17 (600 to 1,200 ms by
  the distance), and only then the limit drops.
- By hand: the wheel, a pinch, double click, the zoom buttons and plus and minus change the rig's distance instead of
  zooming around the pointer. A drag with Command or Ctrl or with the right button turns (0.5 degrees a pixel) and
  tilts (0.3 degrees a pixel, pitch 30 to 60), Shift and the wheel turn, the left and right arrows turn by 15 degrees,
  Shift with up or down tilts by 5. `train-map.ts` takes those presses in the capture phase on the map container, so
  MapLibre never sees them: no pan, no `dragstart`. With a selected train on screen and Follow off such a press
  only waits (`OrbitDrag.arm`) and starts Follow once it has travelled 4 px, where the camera stands and without a
  dive; let go where it was it changes nothing, and neither press picks or deselects anything. Our own listener
  keeps the browser menu away while such a press is down and for 500 ms after (Windows opens it on release); over
  its canvas MapLibre prevents that menu at all times. A wheel that reports lines or pages (Firefox) is turned into
  pixels first. What a hand adds to bearing and pitch rides on
  springs of its own in the rig (rate 12, at most 240 degrees a second), added to the view's own slow ones, so no rate
  switches in mid flight; a turn let go in motion glides on for 0.3 s of its speed, at most 45 degrees. C resets the
  view, O circles, N and the compass switch to north up, F starts and ends Follow. F, O, C and N also work with the
  focus anywhere on the page outside a field or a popup (`follow-keys.ts`, off with the shortcuts switch); the arrows
  stay with the map. A view picked by name or by O is kept for the next Follow, north up by N or the compass and the
  way back by C are not. While Follow is on, a click on the train or on the empty map changes nothing: Close, F, the
  button and a plain drag end it. On a touch screen two fingers that both went down on the map
  steer (`follow-touch.ts`, taken from the second `touchstart` on in the capture phase): a pinch changes the distance
  around the train, a twist turns the scene after 6 degrees, both fingers 8 px up or down tilt it; MapLibre's pan and
  pinch handlers are reset so they forget the first finger, and a finger left down afterwards does not pan.
- Auto follow (`map/auto-follow.ts`): a selected train that is zoomed in on starts Follow by itself in North up,
  seeded from the pose: zoom, pitch and north stay, and the centre closes on the train at rate 1.5. Two ways lead
  there. The wheel (the capture `wheel` listener, before MapLibre): `WheelAim` adds up what the map will make of a run
  of wheel events, since the map eases behind them, and once that aim reaches 15.5 Follow starts at once and takes the
  aim as its zoom, if the run began within 96 px of the train and the train is still on the free map, or else if the
  train will still be on the free map at the aim with the zoom centred on the pointer. A train at 60 m/s leaves the
  screen while the map eases in, so waiting for the map to rest loses it; a wheel that zooms in on another place leaves
  the map alone. The map at rest (once per frame in `TrainMap.receiveFrame`, the checks that need no measuring first,
  the viewport size cached until a resize): zoom 15.5 and closer, the train in the middle 90 % of the free map, the map
  at rest for 120 ms, no pointer down, the owner `selection`. A drag, a pan key or switching Follow off suppresses both
  until the selection changes; zooming out ends it once the view rests below 14. The switch Stay with the selected
  train (`gerlines-auto-follow`, on by default) turns it off, and so does reduced motion. On the phone a Follow that
  started by itself leaves the sheet where it is; the Follow button and F lower it to its peek.
- Kept in frame (`keepShift` and `keepPan` in `map/auto-follow.ts`, once per frame after the auto follow check): from
  zoom 13 a selected train that runs out of the middle 80 % of the free map is brought back by a pan of the map alone,
  no zoom and no turn, at three times the gap a second and at most 300 px a second, so the train rests a few pixels
  outside that middle. It only holds a train that is leaving (up to 40 px past the free map), or one the reader has
  just zoomed in on with the wheel or two fingers (up to a screen away, since the map cannot pan under its own zoom).
  The same gate as auto follow applies, the map has to be at rest, and a drag or an arrow key hands the map to the
  reader until the selection changes. Between zoom 13 and 15.5 this is what keeps a selected train on screen.
- A Follow the reader started and the map ended because the train was no longer drawn (a seek to an hour without it)
  is taken up again in the same view when the train is drawn again (`followResume` in the store), unless the reader
  moved the map meanwhile; without it auto follow took the train up in North up.
- Route (`fitRoute`): the margin around the fitted route is the whole one (56 px above, 104 below, 32 at the sides)
  where the free map has room and at most a third of the free height or width otherwise (`routeMargin`), and the fit
  is tried without a margin when the map still says it cannot: above a phone sheet at its half the free map is about
  130 px high, less than the whole margin.
- A train the map does not draw (no key in the frames, or a key the frames no longer hold) frames nothing: the
  camera's owner stays free and the overview is kept as for no selection (`nobodyFramed`). On the phone its card is a
  whole-country panel (`useCountryRoom`), so the quick entries and the time dock step aside. Every fit of the country
  goes through `countryPadding`: where the shell leaves less than 200 px of height (a card at its half on a short
  phone), the room is taken from under the sheet, because a fit into less lands on the map's smallest zoom far south
  of the country.
- A pointer that is down on the map (a plain drag, a pinch) makes the rig stand aside, and it takes the camera up from
  where the gesture left it; a plain drag ends Follow. Under reduced motion the map stays north up and the camera is
  put on the train.
- On the relief Follow holds the height its camera looks at (`apps/web/src/map/look-height.ts`). MapLibre keeps a
  map's centre on the terrain under it, read anew in every render (`centerClampedToGround`), so a camera that runs
  along a track rose and fell with every step of the elevation model (13 m in one frame on the Cologne to Frankfurt
  line). While Follow runs the clamp is off and each `jumpTo` carries an `elevation`: the train's own drawn height,
  followed on a critically damped spring (2.5 1/s), so the train keeps its place on the screen on a bridge and in a
  cutting. Where the relief stands more than 55 % of the camera's height above the train (`COVER_SHARE`; a ridge over
  a tunnel) the camera looks at the relief less that share, and never deeper under it than 70 % (`FLOOR_SHARE`). When Follow ends at rest the
  centre moves onto the relief with the camera where it is (`regrounded`) before the clamp comes back; under a hand or
  a flight MapLibre does that itself at the end of the movement.

While Follow is on, the followed train's roof band is a plain roof grey instead of the selection colour, and nothing
in the selection colour lies on, under or behind the train. A selected train always carries its mark
(`selectedMark` in `map/train-layers.ts`), whether or not the route of its leg is known: on the train while it is
drawn as its chevron, and once its cars are drawn, smaller (26 px) on the track ahead, half its own length and 8 m
clear of the nose (`pointAhead` walks the route ahead), where the route ahead begins. Two earlier marks are gone: a
filled band under the train read as a platform, and two thin lines along its sides read as leftovers on the track.
Under the train its own track is drawn from its matched
shape for 1,200 m behind the tail and ahead of the nose (`ownTrackLayers`: a bed of 2.4 m and two rails 1.435 m
apart, in metres on the ground, in the base map's rail colours; not on Satellite and not in Terrain 3D), because the
base map's rails come from another survey and lie beside the shape in places. In the style (`railwayLayers`) a track
seen close is two rails a gauge apart on a bed as wide as its sleepers: the dashes of the map sign fade out between
zoom 16 and 17, where `railway_rails` (a line with `line-gap-width`) has taken over from the one line. The two
rails are drawn in `railClose`: the rail colour, on Dark moved 55 % towards the label colour, since lines of one
pixel need more contrast than the one of three. On the phone a Follow that starts lowers the sheet to its
peek (`useFollowStart`), which while following also shows the row of views.

The signature moment (WP-5.4, `apps/web/src/signature`): a selection, from the map, the list, the search or a deep link,
flies the camera to the train and tilts it. `planSelection` gives the move from the distance in screens at the closer
zoom: within 1.2 screens `easeTo`, beyond it `flyTo` on an arc (curve 1.3, never zooming out past 4); 0.7 to 1.4 s with
the design curve `cubic-bezier(.2,.7,.2,1)`; zoom at least 11.5 and pitch 55 (60 is the limit; constants in
`map/camera-constants.ts`); the bearing stays 0 and the keyboard cannot rotate. Dark, Light and Satellite have a pitch
limit of 0, which the keeper of the limits below lifts to 60 while a selection holds the tilt; Terrain 3D tilts back to the
relief's own pitch. The map stays north up (the soft bounds assume it; the train marks do not, see below); a tilted north- or southbound train sits off the middle of the free area (`chasePadding`) so the route ahead keeps
room. Train marks face the screen at every bearing and tilt (`map/mark-shape.ts`, a deck.gl layer extension on the dot and
chevron layers). A chevron's vertex shader projects a step of 16 px along the track from the train's place and turns
the mark to where that step lands on screen, so Follow Behind, Around, the line view and any tilt keep every arrow on
its track without work on the page; a chevron turned by the track's compass bearing in screen space is only right
on a flat map with north up. The size of a mark follows the perspective between 0.8 and 1.25 of its own, so a dot far
up a tilted map never falls under a pixel, and dots neither read nor write depth. From zoom 10.5 every labelled train
carries a badge (`map/label-layer.ts` `TrainBadges`, one deck.gl text layer with its background): a plate in the light
map's tone of the train's colour class (`map/badge-look.ts`), its line in white or near black by contrast, a dark rim
and a light keyline drawn in the plate's fragment shader (`map/badge-shape.ts`), over the mark, and over the middle of
the roof as the train turns into its cars (`trainTops` in `cars/car-layers.ts`, blended by the car share). Badges are
never thinned: the same extension writes each badge's depth from its row on screen, just in front of everything else,
so where badges overlap the lowest one hides the plate and letters of the others in one pass and passing trains keep
both. The selected train's badge draws last with an amber keyline. The text grows with the zoom in one line, so it
never steps, and the colour and lift attributes are uploaded only when a value changed. The cursor is the map's to give:
deck writes the cursor of `getCursor` in every frame, so `HoverCursor` (`map/hover-cursor.ts`) keeps the hand for
150 ms after the last pick that met a train or station and picks again under a resting pointer after the map drew,
at most every 100 ms. `SelectionMoment` orders one selection: it flies when the first frame of the selected train (its id, not a frame
of the train before) arrives, and arms the draw once the route of that frame's leg is known. The route ahead draws
along the shape in arc length: `RouteReveal` measures the XYZ path of the route ahead in metres once per path and
returns the prefix up to the drawn length with the end point interpolated on the segment; `RouteDraw` runs 600 ms
linear from 45 % into the flight, over the distance the screen shows at the end of the flight (1.5 screen diagonals),
and the part beyond that joins when the draw ends. Route, a cut and the end of the selection leave the route whole.
Reduced motion cuts the camera (`jumpTo`, 180 ms opacity fade in unless the camera is already there), shows the route
whole and tilts back by a cut. When the selection ends, `SelectionCamera.release` returns an untouched map to the view
it had before the first selection (centre, zoom, padding, flat, north up) in one move of 900 ms; a map the reader moved
by hand meanwhile (a drag, a pan key, a zoom outside Follow) stays where it is, flat, and no closer than zoom 15 or the
zoom it had before. Steering inside Follow does not count as moving the map.

One owner of the camera (`apps/web/src/map/camera-owner.ts`, `guest-camera.ts`). The camera rests in the view of
nobody, the selected train, Follow, a line or a journey; a drag does not change the owner. Four rules hold it together:

1. `CameraOwnership` stores the owner. `take(owner)` takes the camera and `leave(...owners)` says true only when the camera
   is now nobody's; only then does the leaver move it back to rest.
2. A line or a journey that a selected train took the camera from is remembered and gets it back when the selection ends,
   so nothing flattens or turns the map in between.
3. `CameraLimit` is the one keeper of the pitch limit and the one of the zoom limit. The limit is the largest of the map's own
   and what the owners hold (`hold`, `drop`): 60 for the selection and Follow, 68 for a line, zoom 20 for Follow (held
   in the selection's name: it stays after a drag ended Follow, at the ceiling of the base map, until the selection ends). It
   rises at once and falls only when the camera stands inside the lower one. Nothing else calls `setMaxPitch` or `setMaxZoom`.
4. A flight states its whole pose, padding included: a line flight sets zero padding, a fit uses `absolutePadding`. Open:
   `restoreCamera` of the assistant and the `view` target of the search do not state one yet.

`gerlinesLive.cameraOwner()` names the owner in development and probe runs.

Spike SP-4 (D-018) kept these thresholds and adds count caps after culling: dots and icons 15,000 trains, track slices
1,500, cars 300 trains (about 3,000 instances) with a hard cap of 600. The first limit to break is the worker's update
rate, not the frame rate: on a 4x slower CPU the update rate fell below 60 per second from about 25,000 advanced trains.
So the worker advances trains in view plus a margin every frame and the rest at a low rate, keeps frames asked for
ahead in flight (8.1), and the HUD reports map draws per second, not only frame times. No GPU motion path for v1.

### 8.3 Map

- MapLibre GL JS 6.x (ESM only, WebGL2) with deck.gl 9.4 through `@deck.gl/maplibre` in interleaved mode, train
  layers placed below labels with `beforeId`. WebGPU is not production-ready in either library; revisit in 2027.
- Without a GPU (software GL): every deck.gl draw in interleaved mode repaints the whole MapLibre style, and
  SwiftShader pays for each of its triangles. Three rules keep that cheap without changing a pixel anyone can tell (at
  most 0.016 % of pixels differ on the screens, against the WP-9.3 limit of 0.4 %).
  - `RepaintGate` lets `receiveFrame` push a frame into the layers only when a train is 0.5 screen pixels from where it
    was last drawn (distance in Mercator pixels, height counted as the pixels it spans, scaled by the finer scale of the
    nearest row of a pitched view), a chevron tip has moved 0.5 px (turns count only while chevrons are drawn), colours,
    sizes, ids or groups changed, the view, canvas size or padding changed, a pass over the bridges finished with other
    stretches, a train is selected, cars are drawn, or 2 s have passed. The worker keeps evaluating every frame, and the
    comparison is against the last frame drawn, so slow movement adds up until it shows. `?probe=1&repaint=always`
    turns the gate off, for the fps probes.
  - Frame pacing (`map/frame-pacer.ts`): an idle map does no work per frame. After 8 frames in a row that the gate
    refused (`SLOW_AFTER_REFUSED`), the map asks the worker for a frame every 125 ms (`SLOW_FRAME_MS`, about 8 a
    second) instead of on every animation frame. Two drawn frames in a row bring back every frame, and so does a busy
    map (`mapBusy`): a selected or followed train, cars, a moving camera, `repaint=always`, or a view that may not
    pace (`mayPace`: only a flat view below zoom 10, where a train at 300 km/h moves under 1.7 px a second, so a
    paced step stays under a pixel). Any instruction that changes what the worker draws (all but ticks and questions,
    `wakingWorker`), and a pointer, wheel or key on the map, keep every frame for 1 s (`AWAKE_MS`). The view is read
    from the camera only after `move` or `resize`. Measured 2026-12-07 on a production build over the local world,
    national view, three 10 s windows: worker ticks 60 to 7 to 11 a second; main thread busy on a phone profile (CPU
    4x) 17 to 27 % before, 6 to 10 % after, on the desktop 4.0 to 4.9 % before, 2.5 to 3.4 % after. The continuity
    meter on every train over 60 s: 0 jumps, stalls, backward steps and off-track points at the national view and at
    Frankfurt zoom 11.
  - Start order: the live worker starts with the shell (`live/early-start.ts`) and its shape packs start when
    `TrainMap` is built, not at the map's `load`; the next pack set part downloads while the current one is read, one
    ahead and only after the current one was found. The faint hillshade of the flat styles waits until at most 2 % of
    the trains wait for a track (`tracksReady`), until the live data has failed for 5 s (`ERROR_SETTLES_MS`), or 15 s
    after the first idle base map (`RELIEF_FALLBACK_MS`), so the elevation tiles do not share the link with the packs;
    the Terrain style keeps its hillshade at `load`. An emitted script (`vite/map-preload-plugin.ts`, CSP
    `script-src 'self'`) adds low priority module preloads of the map stack on every page but `/sources`,
    `/privacy`, `/impressum` and `/credits`. A GeoJSON source whose address and options did not change keeps the data
    the map holds when the style is applied again (`keepLoadedSources`), so `rail-network.geojson` is read once.
    Measured 2026-12-07, three cold runs each, medians, first trains drawn: desktop 995 to 556 ms, phone profile
    1,704 to 955 ms, phone profile on Fast 4G 5,955 to 4,186 ms (95 % of the trains 18,795 to 14,153 ms); the last
    base map tile starts at the same time as before.
  - Thin tile lines (state and country borders, coast, national outline, paths, motorways, minor roads, rails) join
    mitred below zoom 10 (`THIN_LINE_JOIN`) because the tiles carry several vertices per pixel there and every round
    join adds triangles.
  - The national mask reads at the default tolerance of 0.375 px (Land masks stay exact) and skips the fill outline pass
    below zoom 11 on the flat styles; the national outline and the multisampled canvas cover its edge there, while
    beyond zoom 11 and on the relief (render-to-texture targets are not multisampled) the pass stays.
- deck.gl layers are not draped on MapLibre terrain: train z comes from the shape's height smoothed along the track
  (`meanHeight`, 8.1) times the terrain exaggeration (1.5, `TERRAIN_EXAGGERATION`). The worker writes it into the
  frame (`POSITION_STRIDE` 3 numbers per
  train, the selected train's height, the route heights, every car pivot), zero on a flat map, and the page tells it
  the factor (`elevation` message, owned by `ReliefControl`). deck.gl 9.4's MapLibre overlay follows the terrain's
  centre elevation, so picking works on the relief. Markers rise above the surface by `markerLiftM`: 3 screen pixels,
  stretched by 1/cos(pitch) and never under 30 m below zoom 13 (fading to 0 at 15), because the terrain mesh follows
  the DEM (zoom 12) coarsely; cars rise 0.5 m. The selected marker and the route ignore the depth test and do not write
  depth on terrain. Where something stands in front of a chevron (a ridge, a tunnel mountain, an extruded station hall)
  a second, faint chevron layer (`GHOST_OPACITY` 0.4, `depthCompare: greater`) keeps the train visible, so a train is
  never lost and a click on it is a click on what is drawn. Style rail lines are draped by MapLibre while a train on a
  bridge follows the straight line between two shape vertices, so the worker sends the vertices of every shape that runs through the view and half a screen beyond it, with or
  without a train on it (`deckWindows`, from zoom 12, scanned again when the view nears the edge of the scanned box
  and sent only when the result differs, at most 150,000 vertices, nearest shapes to the view centre first, each message with fresh buffers because the worker
  transfers them). The page (`BridgeDeck`) measures each segment once against the DEM of the tile drawn at its place
  (only segments inside `map.getBounds()`, at most 4,000 terrain lookups a frame so a new deck is spread over several frames; `getDrawnElevationForLngLat(.., true)`; a parent tile's DEM can be hundreds of metres off, so nothing is measured
  or remembered before the tile's own loads), keeps results in two generations under numeric keys, tries unmeasured
  segments again after a terrain tile loaded or the view moved (at most once a second) and draws the stretches where
  the line runs more than 12 m above the rendered terrain as a deck line (rail colour with a casing) under the
  markers, each stretch brought down to the terrain by one more vertex at both ends. The layers get the same data
  array until the stretches or the lift (to half a metre) change. The lift of a stretch grows from its joint with the rail by one metre per 20 m of track (`LIFT_RAMP_M_PER_M`), so the line leaves the rail on a 5 % grade and no step shows at an abutment. The packs carry tunnel spans only, no bridge spans,
  so the terrain is the judge. In Terrain 3D the style rail is darker (`map-label`) and wider from zoom 11, a rail
  with `brunnel=bridge` is drawn at 50 % under the deck line from zoom 12 (below it the bridge keeps full strength, as no deck line exists there; at 30 % the rail of a short overpass, which has no deck line, read as a break) and a rail with `brunnel=tunnel` at 40 % and dashed, so
  no second track runs into a gorge and no track climbs a ridge. Chevrons do not write depth, so a ghost is judged
  against the relief and the buildings only.
- 3D buildings: one `fill-extrusion` layer (`building_3d`, above the roads, below the mask) from zoom 14.5, height and
  opacity ramp in over one zoom level, only in Terrain 3D and without the
  outlines marked `hide_3d`; the style light intensity is 0.22 so shaded walls stay above #B0ADA6. Device tiers
  (`apps/web/src/map/terrain`): the tier comes from the plain WebGL renderer string, else the unmasked renderer,
  device memory and cores (no network); low starts with relief and buildings off, mid with relief on, high with both on,
  and the user's switches (stored in `localStorage`) win; the buildings switch shows only while the relief is on. 3D
  terrain is the Terrain style's switch; 2D hillshade is always on in that style. Every style change is a MapLibre style
  diff (`MapLook`, `setStyle` with `diff: true`), and MapLibre applies no zoom bound the diff leaves undefined and
  keeps the light when a style has none, so `buildStyle` gives every layer both bounds (0 and 24 where it names none),
  the faint relief of Light and Dark is its own layer (`hillshade-faint`, Terrain's is `hillshade`), and every style
  names the same light; `style-switch.test.ts` replays every pair of looks as MapLibre 6.16 applies them (with
  `keepLoadedSources`) and compares with a fresh load, and `e2e/tests/style-switch.spec.ts` checks the switches into
  and out of Terrain in the browser (all 20 pairs with `E2E_STYLE_PAIRS=1`).
- Switchable layers (`apps/web/src/layers`, `map/stations`, `map/signals`; contracts in `packages/schema/src/map-data.ts`,
  routes in `apps/api/src/map-data`): rail lines, stations, warnings, weather, works. The rail lines are one committed
  file, `apps/web/public/rail/rail-network.geojson` (our matched shapes of the trains planned on one day, 921 KB, ODbL),
  rebuilt with `apps/api/src/map-data/rail-network-build.ts`. The others are reads that take `at`, the instant the map
  shows: `GET /api/v1/map/stations/{1..4}` by tier, `/map/warnings`, `/map/weather` and `/map/works`, from
  `SIGNALS_DATABASE_URL`. The layers are composed into the style (`composeOverlay`, `TrainMap.setOverlay`) only after
  the map has loaded, so they never hold the trains back; `layers=` in the address and `localStorage` keep the choice.
  Only DWD warnings are drawn. A warned cell whose own outline may not be drawn is drawn as its county when the whole
  county is warned, else counted in `cellsNotDrawn`.
- Line view (`apps/web/src/lines`): the map turns and tilts to the side of a line and draws one wall per section on the
  measured track (`setGuestLayers`, `flyGuestCamera` of `map/train-map.ts`); runs under way are placed in arc length along
  that track from the times of `/api/v1/lines/{id}/trips`. A line without a measured track is not drawn; its stops are
  framed flat and north up.
- Replay clocks. Every read that depends on now takes `at`, and the web passes the instant the map shows (D-116). The lines
  views run on one clock between two frames (`lines/clock.ts`): in a playback it takes the playback's pace and stands still
  while paused; live and in a replay it takes the pace from the last two data times. In the local world the API process reads the
  replay's time once at its start as its own now (`scripts/world/clock-preload.mjs`), and rate limits, caches and backoffs use
  a monotonic clock (`apps/api/src/monotonic.ts`), so a clock that jumps back locks nobody out.
- Day ribbon (`apps/web/src/playback/ribbon`, `apps/api/src/ribbon`, `GET /api/v1/stats/day-ribbon?date=&at=`): per quarter hour
  of a Berlin day the trains under way, those with recorded times and those 6 or more minutes late, with the marks of the day
  (DWD warnings, rises of the late share of 3 points or more over an hour). Under way means between first departure and last
  arrival, so the map counts more: it draws a train from 10 minutes before departure. A quarter hour without a nationwide
  feed in `rt_payload` has no figures; days loaded from archives have no `rt_payload` and read as not recorded. The figures
  use the final times, not those known at the instant. A first read of a day took about 9 s on a loaded laptop, then it is
  held in memory.
- Reach (`apps/web/src/reach`, `apps/api/src/reach`, `GET /api/v1/reach?from=&at=&maxMinutes=`): every station a traveller
  reaches by the timetable within up to 360 minutes, from MOTIS's one-to-all. The search leaves at the next quarter hour; one
  answer covers all hours and is kept 30 minutes. MOTIS allows 90 minutes by default, and the answer says how far it looks
  ([runbooks/world.md](runbooks/world.md), Router). The minutes hold the change time at the destination: 2 or 5 minutes more than
  the earliest arrival at all 92 stations compared. Stations only, never an area, and abroad only those in DELFI.
- Styles: dark and light (the system's scheme decides the first one), satellite, terrain. All on the OpenMapTiles schema, generated by a style builder
  from DESIGN.md tokens. Development uses OpenFreeMap tiles, VersaTiles satellite and Mapterhorn terrain, all
  keyless; production is planned to serve our own Planetiler PMTiles from R2 (Germany plus neighbours, about 5.5 GB
  to z14, WP-10.1).
- Outside Germany: a world-minus-Germany mask above landuse, roads and buildings but below rail lines, borders and
  labels, so neighbours and cross-border lines stay readable. Soft bounds: a hard `maxBounds` at Germany plus
  about 400 km, an elastic rubber band past Germany plus 60 km through `transformCameraUpdate`, and an ease back
  on release (instant under reduced motion).
- Land focus: swap the mask to world minus the chosen Land, dim the other Länder, `fitBounds` with padding for the
  panel or bottom sheet.
- Labels: per-language `text-field` coalesce (`name:<lang>`, then `name:latin`, then `name`), so a place without a
  translation shows its local name and never a German exonym abroad; switched on locale change with
  `setLayoutProperty` on the name layers (our own style tags them in `metadata`), without reloading the style (spike
  SP-5: about 46 percent of places in the OpenFreeMap tiles have no `name:pl`). The Noto Sans glyph PBFs come from
  OpenFreeMap (`GLYPHS_URL` in `apps/web/src/map/style/build-style.ts`); self-hosting them with the tiles is planned
  for production (WP-10.1).

### 8.4 3D cars (built, WP-5.2)

- Models: `tools/trainforge` writes `dist/` (git-ignored): `manifest.json` (consist with bogie offsets per model),
  `palette.png` (one row per livery) and one meshopt-compressed glTF per car type, bogie and level of detail. The web
  dev and preview servers serve that folder at `/trains/`, and `vite build` copies it into the build output
  (`apps/web/vite/train-models-plugin.ts`); turbo builds the forge before the web app. No model file is in git.
- Loading: from zoom 15.3 the page fetches the manifest, the palette and the meshopt decoder, and each mesh at the
  level of detail a train needs. A failed request is retried after 1 s, doubling up to 1 min (`loadWithRetry`,
  `retryDelayMs`), and reported through `warnCars`, the web app's only console sink. A train keeps its chevron until
  every mesh it needs is loaded.
- Placement, in the worker (`apps/web/src/cars/car-instances.ts`): up to 300 trains nearest the view centre; a train
  is placed only when its whole consist lies on its shape ([ADR-0012](adr/0012-3d-cars-at-shape-ends.md)); each
  bogie pivot is the shape point at its arc length behind the front, each car body sits on the chord between its two
  pivots with that chord's heading and grade (section 8.1). The worker transfers one instance buffer per attribute for
  the whole fleet, each mesh and level of detail in its own range: positions in Float64, deck.gl's 12-float model
  matrices, colour and opacity, livery row, lamp states, selection flag and train key.
- Drawing, on the page (`apps/web/src/cars/car-layers.ts`, `fleet.ts`, `fleet-layer.ts`, `car-paint.ts`): one deck.gl
  layer, `CarFleetLayer` (a `SimpleMeshLayer`), for all cars of a frame (a second one under it for the satellite
  casing). The worker merges the per-mesh instances into one set of arrays (`FleetMerger`, `fleet.ts`; a frame carries
  `fleet`, not `meshes`) with a range per mesh and level of detail; the layer keeps one luma.gl model per mesh whose
  vertex attributes start at its range, so deck.gl updates and draws one layer and uploads one buffer per attribute
  instead of 19 layers. Three things keep the per-frame cost of those models low. The models share one set of
  shader inputs and one uniform store (`shared-uniforms.ts`): the layer sets deck's module props once and writes the
  changed uniform blocks once per frame, where each of the 19 models packed and uploaded the same projection, picking
  and layer values itself. Each mesh keeps its slot in the arrays (`slot-layout.ts`, room of half the count and at least 4,
  doubling when a mesh outgrows its room, packed again only when the arrays hold twice the packed size of the frame
  plus 128), because luma hashes a model's buffer layout
  into its render pipeline cache key: a slot that moved was a new pipeline, and a new pipeline introspects the program,
  which made the longest frames (108 moves in 28 s at the 300 trains stress, 8 with stable slots). And the worker
  counts a statics version (`staticsVersion`: the colour, livery, lamp and selection columns equal the last frame's),
  so the page neither concatenates arrays nor compares those columns (with an epoch, so two workers' versions never
  meet). The layer overrides `_setModelAttributes`, `setShaderModuleProps`, `setTexture`, `finalizeState` and `draw`, and
  reads `state.models`; it also relies on these members, which are not public API of deck.gl 9.4.1 and luma.gl 9.4.2
  (each is pinned by a source check in `fleet-internals.test.ts`): luma `Model._uniformStore`, `Model.bindings` with
  its `<module>Uniforms` keys, the Model constructor keeping a given `shaderInputs` as the same object and not
  adding plugin modules to it, `setShaderInputs` building the store, `predraw` calling `updateShaderInputs` as the only
  uniform write of a draw, `destroy` destroying the store, `UniformStore` with public fields (the silent view is
  `Object.create(store)`), deck `Layer.setShaderModuleProps` looping over `getModels()`, and WebGL
  `writeBufferViaCommandEncoder` writing at once; deck turns float64 attributes into two float32 on the CPU over their
  whole length, so room between slots costs per frame. The catalog pins both versions exactly and `fleet-internals.test.ts` fails on any other version or a renamed member. A version
  bump therefore needs the frame probe re-run with a running replay clock (cars per frame against trains in view, a
  phone profile with CPU throttled 4x) and a look at picking and the casing. A shader extension picks the livery row from the shared palette, paints the roof band in the colour of
  the current colour mode, lights the lamps by direction (white at the leading end, red at the trailing end) and
  applies the train's crossfade; the selected train's band is drawn after lighting in its exact amber. On the
  satellite style a dark casing is drawn under the cars. Picking a car selects its train.
- Model choice: frames of format 1.3 carry each trip's series, operator and units (FORMAT.md 3.1.1). The car
  layer draws the forge model of that series (the first model the manifest lists for it, coupled front to back by
  its units, at most four: `modelForTrain` in `apps/web/src/cars/catalog.ts`), and the generic model of the category
  (`GENERIC_MODEL_OF`) when the frame names no series (layer L4) or the forge has no model of it. Measured on a
  timetable-only hour (2026-10-20 14:00Z, 4,960 trips) with the IC, RE and RB line rules: trips drawn with a
  series model hsr 97.0 %, ld 62.7 %, sbahn 46.9 %, reg 42.7 %, rfast 39.2 %, all 46.0 %; trips with a resolved series
  74.6 %. The forge models added since and the aliases of identical bodies draw 1,263 of the 1,423
  trips of that hour whose series had no model; the new share is not measured with a render yet.
- Livery choice: the palette holds one row per livery and the manifest key `liveries` lists, per livery that
  names an operator and a series (its `series_ids` and the series of the models that use it), which trains it is for:
  the operator, optionally the lines (`lines`) and the days (`valid_from`, `valid_to`), and for the livery of a company
  with companies under it a group. The DB group belongs only to the liveries of DB Regio AG and DB Fernverkehr AG (a
  company directly under Deutsche Bahn with companies of its own); any other operator with Wikidata children opens a
  group of those children. A livery of a regional subsidiary (bwegt, the VRR designs) has no group and matches its own
  operator only, so a db-463 of DB Regio Nordost is not painted in the Baden-Wuerttemberg design. A livery that lists
  `also_operator_ids` is worn by those operators too (the SNCF Carmillon TGV Euroduplex on the DB Fernverkehr lines 82, 83
  and 84, whose trips carry `db-fernverkehr-ag`): it gets a group of its own named like the livery. The web picks the row
  per train (`apps/web/src/cars/livery.ts`, `liveryRowOf`) from the frame's operator, series and line and the
  Europe/Berlin day of the plan clock: the operator's own line rule, then its own plain rule, then the plain rule of the
  group it belongs to (a line rule never reaches the companies of a group). An operator without a livery of the series
  gets the neutral row (row 0, drawn without a logo), a series no rule names keeps its model's row, a generic model
  keeps its own. The row is cached on the train entry per trip, catalogue, model and day, so a frame costs one
  comparison per train; the instance attribute `liveryRows` is the same one as before, so instancing, draw calls and LOD
  are unchanged. The DB logo plate paints its letters in the palette column `logo_ink` and its field in `logo`; the rows
  of operators outside the DB group and the neutral row write both cells with alpha 0 and are left out of the manifest's
  `palette.logoRows`. The car shader culls the triangles of the two logo columns in the vertex shader for such a row
  (`LOGO_SHOWN[row]`, a position outside the clip volume), per vertex, so the forge's meshopt reorder does not matter and
  no fragment shader discards (a discard would switch off early depth testing for every car fragment on tile-based
  GPUs). The forge refuses a catalogue where two rules can tie for one operator (`liveryTies`), and the catalogue check
  refuses two liveries of one operator and series that share a line or both name none on the same day. The 48
  VRR-owned 422 run only on S1 and S4 (wikipedia-de-s-bahn-rhein-ruhr), so the VRR row carries those lines and the DB red
  row is the rest.
  A model whose own livery is not a DB operator's ships without logo geometry, so a DB train of that series in a DB
  row shows no logo (missing, not wrong).
- Cars sit on the 3D terrain at the baked shape height times the exaggeration (WP-5.3), pitched by the exaggerated grade.
- Frame budget with 300 trains as cars on a phone (measured 2026-11-08 on the laptop, production build, replay of
  2026-10-25 at 1x, 390x844 at DPR 3, CPU throttled 4x, 20 s of steady panning at 150 px a second, Ruhr at zoom 17
  and pitch 60 with `?carRadiusKm=150&carCull=0`: about 260 trains, 2,900 instances, 19 meshes, most of them off
  screen, so it stresses the layer and buffer pipeline and not the fill rate). Three rounds, main and the new build
  alternating on a machine at load average 10 to 15: main 52.2 to 56.4 frames per second, p95 33.3 ms, 13 to 30 frames
  over 33 ms, up to 2 long tasks of 60 ms; new 59.1 to 59.6 frames per second, p95 16.7 to 16.8 ms, 1 to 3 frames over
  33 ms, no long task. Main thread time per frame at no throttle: 4.4 ms on main, 3.7 ms new (a scene without cars:
  2.4 ms). Desktop 1440x900 at no throttle, same scene: 60 frames per second and p95 16.7 ms on both, main thread
  4.9 to 5.2 ms per frame on main, 4.3 to 4.6 ms new. A real scene (Koeln Hbf, zoom 16.5, pitch 60, 3 to 4 trains, 11 to
  15 meshes, phone profile): main 56.8 and 57.6 frames per second, p95 33.3 and 16.8 ms, up to 3 long tasks of 76 ms;
  new 59.7 and 58.8 frames per second, p95 16.7 and 16.8 ms, at most 1 long task of 52 ms. A real phone GPU is not
  measured.
- Not built yet: ghosts for cars (chevrons hidden by the relief or a building are drawn as ghosts, section 8.3; the
  packs carry tunnel spans, the car layer does not use them yet).

## 9. Categories, journeys, catalog

Canonical categories (stored as codes, shown with localised names):

| Code | Includes | MOTIS class |
| --- | --- | --- |
| `hsr` | ICE, ICE Sprinter, TGV, Eurostar, RJX and other high-speed | HIGHSPEED_RAIL (DELFI files RJX as 102) |
| `ld` | IC, EC, ECE, FLX, RJ, IC buses excluded | LONG_DISTANCE (DELFI files RJ and numeric EC lines as 101, some IC as 106) |
| `night` | NJ, EN, domestic night lines such as 27N | NIGHT_RAIL (DELFI files them as 102; our enriched feed sets 105) |
| `rfast` | IRE, RE, MEX, FEX and other fast regional | REGIONAL_RAIL (MOTIS 2.11 has no fast regional class; RE against RB is a name post-filter in our API) |
| `reg` | RB and other regional | REGIONAL_RAIL |
| `sbahn` | S-Bahn | SUBURBAN (DELFI files some S lines as 106) |
| `urban` | U-Bahn, tram (later layer) | SUBWAY, TRAM |
| `bus` | buses and coaches (later layer) | BUS, COACH |

`foreign` is a separate flag (operator country, or trip outside Germany), not a category. The default colour mode
groups `hsr` and `ld` (one hue family), regional (`rfast`, `reg`), `sbahn`, and foreign; delay and operator are
alternative colour modes (DESIGN.md).

- **Operator groups**: the Operator mode colours a train by the group of the catalogue operator its frame
  carries (frame format 1.3). A group is the first parent organisation `catalog/operators.yaml` lists, as its
  Wikidata item, with company aliases folded together (the DB Regio items into Deutsche Bahn, the Transdev items,
  Transdev Regio Ost and Bayerische Oberlandbahn into Transdev, BeNEX, Regentalbahn and Die Länderbahn into Netinera,
  `apps/web/src/modes/operator-group-rules.ts`); an operator without a parent is its own group, except a feed name
  starting with DB, which is Deutsche Bahn. Deutsche Bahn and five more groups have a colour (Transdev, Netinera,
  KVVH, Hessische Landesbahn, SWEG, `operator-group-list.ts`); every other operator is Other, and a train without an
  operator, or with one the catalogue does not list, is Unknown. The table of all operators is generated from the
  catalogue (`pnpm --filter @gerlines/web operator-groups` writes `operator-groups.generated.ts`, and a test fails
  when it differs from a rebuild), so the browser reads no YAML. The worker looks the group up on each trip update,
  counts the trains per group at the cadence of the category counts and hides a group only while the Operator mode is on; Other
  and Unknown draw at 0.8 times the size, as a second channel beside their colour. The colours encode groups, not
  brands (`operator-colours.ts`).
- **Journeys** (WP-2.5): MOTIS imports the enriched feed (`pipelines/static_import` `enrich`), whose route types
  already equal our categories (1,105 of 1,105 train routes), so no Lua mapping is needed. The API asks MOTIS with
  `joinInterlinedLegs=false`: otherwise a stay-seated run (for example an IC continuing as the 43N night train) comes
  back as one leg with the first trip's route type, and a category filter cannot see inside it. Each leg's category
  comes from its own `routeType` (the `rfast` name rule stays until the enriched feed carries route type 103). UI
  toggles map to `transitModes`; finer filters (FLX against IC, RE against RB, operator) are post-filters in our API
  over a wider result set, and an itinerary with any leg outside the chosen categories is dropped. At most six MOTIS
  calls run at once (503 with `Retry-After` above). Our API ranks: fastest, fewest changes, earliest arrival, latest
  departure, most reliable by recorded punctuality (WP-15.1), and later by transfer success probability (section 10).
  WP-8.1 (`apps/api/src/journeys`, contract `@gerlines/schema/journeys`): operator filters (`operators`,
  `avoidOperators`) are post-filters too, so they only see journeys MOTIS finds optimal for the chosen categories; when
  filters leave fewer journeys than asked for, the API searches the next pages in the search direction (at most three
  MOTIS calls per request, 4 s budget), drops duplicates and tags the best journey per criterion.
  WP-8.2: with `geometry=true` each leg carries its MOTIS route line (encoded polyline); stop names, and a headsign
  read as the display name of the trip's last stop (`tripTo` of the MOTIS leg), as the train card names its destination;
  a headsign that is the name of one of the leg's own stops reads as that stop (section 6). `GET /api/v1/journeys/reliability` answers,
  for up to 30 trains of a results page, the share of arrivals less than 6 minutes late over the last 30 Berlin days from the statistics rollups, with the runs
  and the first recorded day, or why it is missing. The router client talks to MOTIS over `node:http`
  (`apps/api/src/router/http-fetch.ts`, 8 MB answer cap), because Node 24's fetch crashed on MOTIS's
  close-delimited answers with leg lines. Each station of the search carries a `stopId`: the DHID, else the
  newest `stop_place` key of the timetable source in `id_map` (DHID-shaped keys first), which is how the stations
  without a DHID (1,354 of 7,933 served stations in the feed measured, most of them abroad, for example
  `ch:1:sloid:10` for Basel SBB) reach the router; a key that breaks the contract leaves the station without a `stopId`, and the planner greys it out.
  One station can have several stop places (district twins such as Göttingen `de:03152:33817` and `de:03159:33817`,
  or two places with one EVA number and one name within 1 km); a place then takes its sibling's stop id when the
  feed's evidence says the router holds it better (`apps/api/src/search/stop-ids.ts`): served by the newest
  loaded feed version, then seen latest in `id_map`, then not a place the importer synthesised, then a
  `stop_point` key; on a tie each keeps its own id. A synthesised place is one the static importer built from platform
  ids that have no station row in stops.txt (`stops.py` `build_model`); MOTIS holds only stops.txt rows and answers
  404 for it. The tables carry no flag for it, so the search reads it from the position: the importer puts such a
  place at the mean of its platforms (within 0.05 m of the centroid of the stop points the newest load saw: all 820
  of feed 2026-10-19 and 55 of 3,625 parent rows, on a database with two feeds all 735 and 56 of 2,734; a parent row
  taken for such a place can only lose to a sibling that is also a row the router holds). Where a synthesised place has no sibling (654 served stations on
  feed 2026-10-19), the journeys API asks MOTIS again when it answers 404 for the origin or destination, with the
  station's `stop_point` key seen latest and in the most trip patterns (`SearchIndex.routableStopOf`), each side once; MOTIS widens
  a platform to the equivalent stops of its station (Oberbettingen-Hillesheim measured: its platform in one trip
  pattern gives the same journeys as the one in 44). A station the router does not
  hold under any id (its rows dropped by a feed rollover) stays `stop_not_found`. `stop-ids-export.ts` prints the
  stop id the search gives each station for a service day, for the rollover check in
  `docs/runbooks/delfi-rollover.md` section 3. The planner sends `stopId`, and the DHID for an answer from an older API. The planner in `apps/web/src/journeys` draws the chosen journey's legs as
  route lines in category colours and rates a journey by its least punctual train only from 5 recorded runs
  (`apps/web/README.md`, Journey planner). A transit leg carries `run`: MOTIS names a trip
  `<service date>_<first departure>_<tag>_<trip id>` and the DELFI trip id is our trip key, so the search index (which
  keeps each trip key of its day and the evening before) gives the trip instance and the planned first departure and
  last arrival; null for a day the index does not hold, and null when that run does not start at the trip id's first
  departure, does not hold the leg's departure or has another train number, since a trip id of an older feed version
  can name another trip in the newer one the index loaded first. While the train runs (that window plus the leg's arrival
  delay) the leg offers Show the train live, which opens the train card. Ranking by reliability (transfer success) is
  planned (WP-11.1).
  WP-15.1 (journeys v2, R-35): optional `via` (one or two stop ids, the retry with a routable row included, all
  within three router calls) with `viaStay` minutes (0 lets the journey stay in the train; each and in sum at most 720,
  one travel day of the router), passed as MOTIS `via` and `viaMinimumStay`; each journey names where it visits each
  via stop (a change, a walk end, or a stop its train calls at; the first point that keeps the stay), matched by stop
  or parent id and the DHID tree, then by the search index's station (`stationIdOfStop`), and only last by display
  name, which the answer reports (`matchedBy`), else `found: false`. Presets on top of the categories: `regional` without `hsr`, `ld`,
  `night` and MOTIS `COACH`, `fast` preferring journeys with a `hsr` or `ld` train over a 12-itinerary search (rules
  over train categories, not fare rules); `transferBuffer` 0, 5 or 10 minutes as `additionalTransferTime`; `stepFree` (wheelchair walking
  profile) and `bikes` (`requireBikeTransport`) are off unless the server lists them in `JOURNEY_EXPERIMENTAL_OPTIONS`
  and otherwise answer 400 `option_unavailable` with a reason code, since the feed marks no trip step-free and few as
  carrying bicycles; `sort=mostReliable` ranks fully rated journeys first, each by its least punctual train with 5 runs, read
  through the reliability route's cache and budget, and the four tags stay. Legs carry the recorded realtime known at `at`
  (`apps/api/src/journeys/realtime.ts`, the identity and histories of the boards), and `replacementBuses` lets buses in
  place of trains into a search for trains only. A leg is joined to its trip instance by the planned times at both stations within a
  minute and the kind of train; one that does not match keeps the timetable. One rule for a change (`packages/schema/src/connection.ts`:
  planned, holds, short, missed, cancelled) serves the API's tags and the web; the chance from past days stands only where the state is
  planned. Adding the realtime took 88 ms at p95 for a new pair of stations in a quiet run and 740 to 1,220 ms under load. The router
  itself knows no delays, so a late train whose planned departure is before the asked time is never offered. A query without these options answers as
  before (`compat.test.ts`). Details and measurements: `apps/api/README.md`, Journeys v2.
- Our category comes from our own rules over route type, name and operator (`pipelines/static_import`, D-025), never
  from a MOTIS class alone. MOTIS API v6 returns S-Bahn as SUBURBAN (METRO, used by older API versions, is deprecated);
  the MOTIS dataset key is `de-DELFI`, the feed tag the web client reads as domestic (spike SP-1).
- **Vehicle identity** (ADR-0011), resolved per trip as `{series, variant, units, confidence, layer, source}`:

  | Layer | Method | Confidence | Label |
  | --- | --- | --- | --- |
  | L0 | bahn.de vehicle-sequence on click (or ICE and IC prefetch at origin), UIC numbers to series | about 0.97 | Confirmed by coach sequence |
  | L1 | majority of L0 results for the same train number in the last 14 days | 0.6 to 0.95 | Usually runs as |
  | L2 | operator and line rule (Wikipedia line lists, tenders), with validity | 0.3 to 0.9 (0.9 shared over the series a rule allows) | Typical for this line |
  | L3 | operator's dominant series | 0.3 to 0.5 | Typical for this operator |
  | L4 | generic model per category | 0.1 to 0.2 | Generic model |

  L2 to L4 run on the server for every trip; L0 is lazy, cached and rate limited, and every L0 result is stored in
  `formation_observation` so L1 improves over time. The live engine resolves every trip it plans with the same
  resolver (`@gerlines/schema/vehicle-resolver`): it reads `fleet_rule`, `vehicle_series`, the named
  operators, the trip instances whose operator or number differ from their trip and the observations of the 14 days
  before its service days (index `formation_observation_day_idx`, 0091) in the background, again every 10 minutes or
  on a new service day, in one transaction with a 10 s statement timeout. A read that gives no answer within 60 s
  counts as failed. A tick never waits for it, except the first tick of a live run (at most 10 s, so the first
  keyframe carries the series) and every tick of a render (so its output repeats); until the first read applies, a
  restored trip keeps the vehicle it was sent with. A trip is sent again when a new read changes its vehicle. Engine
  and train card build the resolver key with the same `trainKeyOf`: the instance's operator and train number before
  the trip's, no operator when the catalogue has no name for it, numbers of one to six digits. L0 to L3 answers
  become the frame's series, L4 none. Units matter: double traction changes the drawn length.
  Implemented in WP-6.2: rules in `catalog/fleet-rules.yaml` (scope line, operator, category, each with cited
  evidence and the validity of its timetable year), loaded into `fleet_rule` (migration 0086); a line rule may hold
  `train_numbers` (migration 0110) when one line key names several lines of an operator (RE 11 of DB Regio Südost
  runs Magdeburg to Thale and Göttingen to Erfurt): it then answers only those trains, read from the timetable by
  the end stations of each line's route; L0 results in
  `formation_observation` (0085); resolver `apps/api/src/vehicle` (confidences in `LAYER_CONFIDENCE` of
  `@gerlines/schema`). The train detail fills `vehicle` when `VEHICLE_DATABASE_URL` is set; the coach sequence
  runs only with `VEHICLE_SEQUENCE_ENABLED=1`, lazily in the background, for `db-*` operators. A line rule allowing
  several series without the operator's dominant one answers with the first listed series at 0.3 to 0.45, below the
  L2 range above, and is still preferred over L3, whose series that line's source excludes (15 ICE line rules in the
  2026 timetable year). The train detail waits at most 150 ms for the identity and
  answers `vehicle: null` after that.
  The IC, EC, RE and RB line rules (479 rules) are generated from the Länder and IC line
  lists at cited revisions against one DELFI feed by `gerlines-catalog fleet-ic-regional-lines`, each with its match
  share (at least 0.95, listed exceptions); they are valid until 2026-12-12, carry over with a lower confidence after that date (D-141) and are rebuilt for each timetable year
  (`pipelines/catalog/README.md`, Fleet rules for a new timetable year).
- **Photos** (WP-6.3): one or two Wikimedia Commons photos per series, found through Wikidata, approved in
  `catalog/photos.yaml` (a pre-selected pick waits for a maintainer's review and loads only with `--include-pending`), stored
  at 330 and 960 px with their SHA-256 and loaded into `vehicle_photo` with title, author, licence and crop note. The
  API serves the files under `/api/v1/photos/{file}` (immutable names, 300 a minute per client) and the credits under
  `/api/v1/photos`; the train detail waits at most 150 ms for a photo. The card shows rank 1 with its credit, and
  `/credits` lists every photo.
- **Catalogue**: 87 series, 37 liveries and 88 generated models; operators with validity dates and aliases (renames are frequent); Verbund derived from the
  stops' location. Schema and seeds implemented in WP-6.1.
- **Search** (WP-4.7, typo tolerance WP-13.4, `apps/api/src/search`): one in-memory index per Berlin service day and
  timetable version (D-057), loaded from the database (about 1.7 s) and built in slices of 1,000
  records (about 0.25 s). Every name is folded by `foldText` (case, diacritics, ae, oe and ue, Hbf and Hauptbahnhof);
  its words, and its words run together for titles, lines, stations and places, go into MiniSearch's radix tree
  (`term-index.ts`, MIT) with the records that hold them. A query collects its candidates through its rarest word,
  matched exactly, by its start, or within one typo from four letters and two from six (a swap of two letters is one,
  `edits.ts`); numbers and words under four letters stay exact, and a designation such as RE 1 or ICE 800 is looked
  up run together and through its number. Only the candidates are ranked, with the tiers of WP-4.7 (exact name,
  whole words, start, words begun) and the importance bonuses (trains a day, Hauptbahnhof, place rank, running train);
  a name found through typos scores 0.55 times the match its corrected words would make, 8 less per typo (at most 47
  against 75 and up for the whole name, its start and whole words). It is not a separate band: with the importance
  bonuses a busy station found through a typo can pass a quiet station whose typed words only begin its words (60).
  When some answer holds the words as typed, answers two or more typos away are left out (Hamburg Hbf keeps Homburg
  (Saar) Hbf and hides Marburg Hbf).
  A district-free city or a Land almost typed out ranks as if typed in full, so the list stays put while it is typed
  (a village does not jump above a station holding the typed word, Messe); an ICE line is
  found by its bare number with or without the product (ICE 11); a line name shared by several operators (S5 by 14)
  answers each with its operator, and a word of the operator picks one (S5 Hannover); a word under four letters that
  matches nothing (Hfb) is left out but still favours a record one typo from it.
  Aliases (WP-13.5): `place_alias` holds names of towns (by municipality key), Länder and regions: labels in
  English, Polish, German and Wikidata's `mul` (the German label where search holds another name, Weiden in der
  Oberpfalz for VG250's Weiden i.d.OPf.), current and former official names (Karl-Marx-Stadt) and Wikidata's short
  names (P1813), and the "also known as" aliases only of places people look up by many names: towns with a tier 1 or
  tier 2 station (`station_tier`), the Länder and the regions. It is built by `gerlines-catalog place-aliases` from
  pinned Wikidata answers (CC0) by written rules (`place_aliases.py`) that drop title forms (Stadt München, Freie und
  Hansestadt Hamburg) unless they are the town's own German label or official name (Lutherstadt Eisleben), district
  names, dialect forms, nicknames and slogans, a Polish name not written in Polish spelling (Frisian, Danish, Sorbian
  and Czech names filed as Polish) and an English alias with letters outside a to z; a Polish alias or a one-word
  English alias of such a place is kept even when it is no spelling of the German name (Drezdno, Kamienica Saska,
  Ratisbon, Mayence). Of 80 kept rows drawn with seed 13503, 7 are not a name of the place in their language (3 no
  name of it at all: Mukran, Unshausen, Ulm alb-Donau). `place_region` holds the regions whose extent is official
  units we hold (16 on 2026-11-13: 7 government regions of Bayern by the units Wikidata lists, 9 whose name is the name
  of one county warn cell: Bodensee, Eichsfeld, Emsland, Harz, Odenwald, Prignitz, Uckermark, Vogtland, Westerwald,
  each leading to the stations of that one county, so Harz, Odenwald, Westerwald and Eichsfeld give the stations of
  Landkreis Harz, Odenwaldkreis, Westerwaldkreis and Landkreis Eichsfeld only). A region without an official area we
  hold is left out: Allgäu, Altmark, Bergisches Land, Breisgau, Eifel, Erzgebirge, Franken, Hunsrück, Lausitz,
  Lüneburger Heide, Münsterland, Niederlausitz, Oberlausitz, Ostfriesland, Pfalz, Rheingau, Rheinhessen, Rhön,
  Ruhrgebiet, Sauerland, Schwarzwald, Siegerland, Spreewald, Taunus, Vorpommern, Wendland. A region's German name is a
  row of `place_alias` and goes through the same ambiguity rule as every name, so Bodensee, also a town, leads to the
  town only (Lake Constance and Jezioro Bodeńskie still lead to the stations of the Bodenseekreis). With the
  timetable the search loads the kept aliases, and for each station its town by the municipality key of its warn
  cell (`area_place` inside or nearest), the towns of the cells within 250 m (near), the regions holding its cell and
  its tier; a region is no place of its own (the contract's place types stay land and town), its
  names lead to its stations. An alias of a town without a station of the version leads to the place alone
  (Lutherstadt Eisleben), an alias that leads to neither place nor station is left out, a failed read leaves search
  without aliases. Aliases sit in a small radix tree of their own, looked up by every typed word (within typos only
  when nothing matches as typed); an alias counts when it is typed in full, from its start, run together, or with all
  its words, so one word of a longer alias (Pommern in Anklam/Pommern) does not bring up its town. A place found
  through an alias scores 0.7 of its alias match, 700 for an alias typed in full, below a name typed as written (750
  and up) and above every typo match (at most 610 with bonuses); when the alias is typed in full its stations follow
  50 lower by tier, with the main-station bonus (Monachium lists München Hbf first), then the near band, at most 20;
  words typed beside an alias pick among them (Monachium Hbf gives München Hbf). The answer names the alias as stored
  in `foundAs` and the web list shows it. A query that finds nothing is asked again without the title words it starts
  with (Hansestadt Stralsund gives Stralsund), so an answer found as typed never changes. Of the corpus's 9,237 exact
  names none changes its first three answers; the golden set stays 253 of 257, the alias set of 74 (`aliases` in
  `search-golden.json`) gives 73 in the top three. Measured on the laptop (2026-11-13, load average 4.4): p95 1.17 ms
  against 0.98 ms without the aliases, index heap 54.1 MiB on top of 53.3 MiB of records on the national data, 2.8 MiB
  more than without (`src/search/search-bench.ts` with the alias file); while a new day is built beside the old one
  the heap holds both, about 216 MiB live and 233 MiB at most (`test/search-changeover.ts`).

  Towns abroad and station-type words: `apps/api/src/search/foreign-places.json` lists the towns abroad
  with a station in the timetable whose German, English or Polish Wikidata label differs from the name their stations
  begin with (Prag, Prague, Praga for Praha; Wien for nobody, Vienna and Wiedeń; Straßburg; Breslau; Mailand), 67 on
  2026-11-18. It is built by `foreign-places-build.ts` from two pinned Wikidata answers of `foreign-places-fetch.ts`
  (the stations abroad of the corpus by EVA number, P954 or P722, three levels of their area, P131, and the labels of
  those areas; CC0; their sha256 in the file) by written rules: a station's town is the nearest area that is no
  administrative unit by its German or English label (Kanton Zürich, Gemeinde Lund, Stockholms län) and whose label its
  name begins with as whole words; a label is kept without its disambiguation part, not when it names an
  administrative unit and not when it holds the station's own name (Klagenfurt am Wörthersee). With each timetable the
  index links every station abroad (EVA number outside 80, else a DHID outside `de:`, else no town in Germany) whose
  name begins with a town's own name to that town, `abroad:<item>`, a place of no place record that, like a region,
  leads to its stations. A label typed in the language asked in counts as the town's name there, its stations 100
  below a name typed as written (Prague lists Praha hlavni nadrazi at about 900, before the village Wiedenborstel at
  800 for Wiedeń); in another language it counts as an alias, so the Polish Strasburg stays behind the town Strasburg
  (Uckermark) for a German query. A label that folds like the name of a place or station in Germany counts as an
  alias in every language (Karlsbad keeps the town Karlsbad's stations before Karlovy Vary; so do Reichenberg, Rom
  and Strasburg), unless it is typed with its own spelling and no name in Germany is spelled so (Wiedeń leads to Wien
  Hbf, Wieden to the village Wieden and its neighbours). Station-type words are our own table (`station-kinds.ts`): main station
  (Hauptbahnhof, Hbf, Central Station, Main Station, dworzec główny, dworzec centralny), airport (Flughafen, Airport,
  lotnisko, port lotniczy) and any station (Bahnhof, Bf, Station, Railway Station, dworzec, stacja). A query holding
  one is also asked, for stations only, with the words beside it, through aliases and names holding those words whole
  (no typos, so Hamburg Main Station brings no Homburg) and, when those words name a town in full, by its German name
  (Munich Airport finds Flughafen München, which lies in Oberding); kept are the stations whose name marks the kind, in
  German or a language abroad (hlavní nádraží, hl.n., Główny, Centraal, Centrale, Letiště, Aéroport, Luchthaven; HB
  only abroad, as Zürich HB, since Isernhagen HB is a German stop), for a main station all of them when none does. An
  airport word counts wherever it stands, so Köln Gremberghoven K Airport Businesspark counts too, after Flughafen
  Köln/Bonn by its trains. Each record keeps the better of its two scores. A German main-station or airport word is a
  word of the names, so that second ask runs only when the query found nothing as typed (Breslau Hauptbahnhof, whose
  first answer is a typo match). The exonym probe (`exonyms` in `search-golden.json`, 20 queries) gates at 90 %: 19 of
  20 in the top three (12 before), the miss Gryfia, which Wikidata does not hold for Greifswald. A held-out group of
  17 queries of the same kind the change was not built from (`heldOut`) gates at 90 % too: 17 of 17 (16 of 17 before
  the last fixes); three known gaps (`heldOutGaps`: Berlin Airport, Brussels, Bruksela) must stay misses until a change
  makes them hits. Golden set 256 of 260 and alias set 73 of 74 unchanged; of the 9,237 exact names none changes its
  first answer, one its places 2 and 3 (Bad Neuenahr-Ahrweiler Ahrweiler Bahnhof, where the word Bahnhof now also
  brings the Marktbahnhof); of the 8,476 names of rank-0 places none changes its top three in any language; the index
  heap on the corpus grows by 0.2 to 0.3 MiB.

## 10. History, statistics, ML

Forecasts beyond B0 and B1 (the scorer, the feed's error table E1, the track record) are designed in
[forecasting.md](forecasting.md) and weather against delay in [weather-delay.md](weather-delay.md); a model around
the feed is judged against the feed plus one error table per minutes-ahead bucket (D-096), not against B0.

- Statistics read rollups only: today, any period up to 366 days, a train, a line, a station, a Land (point in
  polygon of the stop), WP-7.2 ([statistics.md](statistics.md)). Medians and percentiles come from the fixed delay
  bins read as whole minutes, like `percentile_disc` (WP-7.4a; the earlier interpolating rule sat about half a
  minute high). Statistics are up to about 40 minutes behind the live feed (the rollup refresh schedule); the live
  display has its own path.
- Validation (G7): on DB's own population (DB Fernverkehr and DB Regio trains, partly cancelled runs left
  out, stations in Germany) every backfilled month from 2025-11 to 2026-10 is within 2 points of DB's published
  punctuality. The rollups keep their own rule (every operator, the served stops of a partly cancelled run), so the
  served figures read 2.6 to 4.6 points below DB's; the reasons are in [history.md](history.md).
- Statistics panel (WP-7.3, `apps/web/src/stats`): Germany, a Land, a station, a line or a train over today, 7 or 30
  days, a month or a custom range, with the delay distribution in seven bands, categories, hours and days, a
  table twin for every chart and a provenance line ([statistics.md](statistics.md), Web views).
- R-09 profile: for the clicked train's route, per segment, the distribution of delay gain and speed for this
  train number against all trains on that segment. The API is built (`GET /api/v1/stats/trains/{number}/segments`,
  WP-7.4a, [statistics.md](statistics.md), Segment profile). The card's profile block (WP-7.4b, `apps/web/src/profile`)
  reads that route for the statistics panel's period (Today reads the last 30 days); the map matches its legs to the
  selected route by stop place ids and draws each leg between the route's stop positions, which the worker sends as
  fractional shape vertices with the selection. The colour is relative (this train minus all trains, seven
  whole-minute classes), the curtain in pitched views is absolute (minutes this train loses, 12 px a minute, capped at
  10); a trip with added stops has no stop positions and the card says the profile cannot be placed.
- Backfill (WP-7.1, [history.md](history.md)): piebro monthly Parquet (all DB stations since 2025-11, CC BY 4.0)
  converted per service day to stop events, runs and legs, loaded with a cut-over refusal against the live
  recording, marked `trip_instance.backfill` and `final_quality = final_only` (migration 0087). Rollups in the
  columnstore (0095) and older backfilled months archived, raw rows dropped and every rollup kept (0096,
  `gerlines-backfill archive`): a year of backfill about 17 GB (estimated); our own recordings about 0.45 GB a day after
  compression ([history.md](history.md), Storage).
- Forecasts (WP-7.5, D-065, [predictions.md](predictions.md)): B1 is the current delay plus the median and
  80th percentile of the delay change by train number and stop, then category and stop, then category, by delay band
  and horizon, from at least 20 runs. It beat B0 (persistence) at every horizon from 1 to 30 stops in a 9-month
  backtest on piebro, and the API serves its table (`PREDICTION_TABLE`). On the live replay of 2026-11-07 the feed's
  own predictions came closer than B1, so where the feed predicts a stop the card shows the feed's value with B1's
  spread (p80 minus median) as the 8 in 10 bound (`basis: feed_plus_spread`), and B1 alone only where the feed has
  no prediction (`basis: b1`). B2 gradient boosting per downstream stop comes after at least eight weeks of forecast
  snapshots, evaluated with a strict time split per horizon, and ships only where it beats B0 at every horizon
  (WP-11.1).
- Weather history (WP-12.6a, migration 0103, `pipelines/weather`): `gerlines-weather pin-obs` pins the DWD station
  files of the sites that `stop_place_weather_site` names (one request a second, a byte budget, sha256 in the
  manifest), and `load-obs` reads them, checked by sha256, into `weather_obs_hour` (one row per site and DWD hour stamp
  in UTC, a hypertable in 30-day chunks moved to the columnstore by site after 45 days) and the 06 UTC snow depth into
  `weather_obs_day`. The stamp is the end of the hour: temperature is the instant at the stamp, precipitation and
  gusts cover the hour ending at it. Every value keeps DWD's quality level and the file it came from; -999 stays
  null, a value outside the table's range checks is stored as null and listed in the load report, and DWD's own
  periods of each parameter (`Metadaten_Parameter`) are kept per file. Each product has its own time it became known:
  a new value moves it, a new quality level alone does not, and a second load with the same files changes nothing.
  The value a correction replaces is not kept yet, so a read as of an instant before the correction gets
  `produced_later` for that product rather than the old value (there is no append-only history).
  `weather_at_stop_place(feed_version, stop_place, hour, as_of)` is the only read: the band site first, else the
  nearest within the limit, never a fill from another site; site, role (`band`, `nearest`, `nearest_out_of_band`,
  `beyond_limit`), distance and height difference beside every value; a status per value (`value`, `suspect`,
  `missing`, `not_measured`, `no_hour`, `no_file`, `no_site`, `no_reference`, `produced_later`). `suspect` is this
  project's own rule, not DWD's (migration 0104, WP-12.8a): a temperature more than 8 K above or below, or a stretch
  of one to three gusts more than 30 m/s above, both the median of the three hours on each side and the nearest value
  on each side, read from the values known at `as_of`; a temperature drop in an hour with rain at the same site is
  never suspect. On the loaded year it marks 7 values (6 gusts, among them three in a row at Neuhaus am Rennweg, and
  one temperature); the table keeps DWD's value and level. The newest days after DWD's last period of a parameter
  read as missing while that period ends within 14 days of the file's last stamp. `dwd_hour_stamps(day, hour)` maps a
  Berlin local hour to its stamps (none or two on the clock changes). `check-obs` reports gaps, ranges and our missing
  hours against DWD's own lists. Mean wind is not loaded (no file pinned). On the laptop it keeps the span of the
  train history, 400 days on the server ([signals.md](signals.md) section 13).
- Signal and weather routes (WP-12.8a, `apps/api/src/signals`, `apps/api/src/weather`, contracts in
  `packages/schema/src/signals.ts`): `GET /api/v1/stations/{id}/warnings`, `/api/v1/warnings?land=&bbox=&geometry=`,
  `/api/v1/stations/{id}/notices?minutes=`, `/api/v1/trains/{id}/notices` (the notices of the stops linked to the train,
  each link read per stop of the train and served from the quarter hour after it was known, with its method; a persons
  notice only when the links of its stop are all by train number; the day's linked share by IRIS class, and
  `no_links_yet` while the pass has not read the train's IRIS start date), `/api/v1/stations/{id}/facilities` and
  `/api/v1/stations/{id}/weather?hour=`, each with `at` (default now): nothing known after `at` is served. Warnings
  come through `stop_place_warnings` and `warning_versions_in_force` with the texts of `warning_text_shown`
  unchanged beside their source line; notices through `train_notice_board` only, for the stops planned from an hour
  before `at`, with no aggregate, grouping or window over it (a test reads the package's SQL); lift states as the
  newest change at or before `at` of the station's DB station number (`station_tier.stada_number`); weather through
  `weather_at_stop_place`, where only a plain `value` carries a number. The display class is decided in one place
  (`signals/sources.ts`): a source the table does not name is `model_only`, a row's stored class can only make it
  stricter, `model_only` rows are dropped before any serialiser runs and `facts_link` rows lose their texts. The
  persons rule is decided per message, not per row: a notice is persons when the view says so, its id is a keyed
  hash (the parser hashes the id of every message that was neutral at its stop in any version), its code or HIM
  category is not mapped to a cause that involves no person, or any other version of the message at the stop, at any
  time, is so. The query nulls every field of such a notice but the station, train and planned time, the serialiser
  builds one neutral row per station, train and planned time from that allow-list alone, and a neutral row counts as
  known and as ended only from the next quarter hour. Notices are read as known at the earlier of `at` and now, so
  neither stepping nor a future `at` reveals the minute of a message; no time after `at` is served (a last sighting
  is capped at it, an end is served only at or before it). A check stepped three chains of versions minute by minute
  through both notice routes (an ordinary cause turning into a persons cause, the reverse, and a harmless HIM category
  turning into a medical emergency); that is now an integration test. Every answer
  carries its sources (name, licence, the exact attribution line, link, display class, when the newest row known at
  `at` became known) and a coverage note (replayed or live, the span held, whether the station or train is in reach
  and why not); every answer is checked against its strict contract before it leaves. `SIGNALS_DATABASE_URL`, else
  the statistics or search database, read-only transactions, 5 s statements, four reads at once, 60 requests a
  minute per client, `503 not_configured` without a database. The data status adds `signals`: per signal table the
  time its newest row became known and whether it is filled live, by replays or from files; no processor runs live
  yet, so every table says `replay` or `files`.
- Boards, lines and pickers (WP-13.3, WP-13.6, `apps/api/src/boards`, `apps/api/src/lines`, contracts `station-board`,
  `lines`, `line-runs` and `pickers` of `packages/schema` with recorded examples in `packages/schema/examples`):
  `GET /api/v1/stations/{id}/board`, `/api/v1/lines`, `/api/v1/lines/{id}` with `/profile` and `/trips`,
  `/api/v1/trains/running`, `/api/v1/stations`, and `/api/v1/sections/fastest` (contract `section-speed`: the run time
  between two stops that three recorded runs of the last 28 service days reached, for the train card's speed row),
  each as known at `at` (default now). A board takes the timetable's calls
  at every stop place of the station (`station_tier`, else the EVA number) and reads the whole recorded history of each
  call (`stop_event_forecast`, `stop_event`, platform events) in blocks of one scheduled hour kept in memory; the row is
  then worked out for `at` from one source per train (`chooseSource`, without the stickiness the live engine keeps), so
  a replayed evening never shows what was learned later. The network of a timetable version (stop places, routes, the
  stops of every pattern) and the trips of a service day are read once and kept; lines, station lists and running
  trains are built from them. A line is the routes of one name that share at least half the stops of the smaller one
  (long distance: one number and two common stops), its id `<name>.<operator>` with a stop behind it only where an
  operator runs two lines of one name. `BOARDS_DATABASE_URL`, else the search or statistics database, read-only
  transactions without just-in-time compilation, ten connections, eight answers at once (one build in the background
  among them: the line catalogue of a day, the next minute of running trains), 120 requests a minute per client, of
  which 20 may ask for a service day and 60 for a minute of running trains that is not in memory, `503 not_configured` without a database. DB OpenBoards can answer boards of the present (`BOARDS_OPENBOARDS=1`,
  off by default) of up to 60 minutes from one fixed window per station and minute, at most 120 requests to DB a
  minute, without any cause ([ADR-0016](adr/0016-where-boards-are-served-from.md)).
- Station weather forecast (`apps/api/src/weather`, contract `StationForecast` in
  `packages/schema/src/signals.ts`): `GET /api/v1/stations/{id}/weather/forecast?hours=` (1 to 240, default 48) serves
  DWD's MOSMIX_L forecast at the station's point from the first step at or after now, with no `at` (a forecast is served only as
  known now). The point comes from the committed table `mosmix-points.json` (2,872 MOSMIX points around Germany with a
  single-station file, built from DWD's catalogue and folder listing, both pinned by sha256) by the rule of the
  observation sites: the nearest point within 30 km whose height lies within 300 m of the station's ground height
  (`stop_place_height`, newest feed), else the nearest within 30 km; the station's position is `stop_place.geom`. The
  API fetches the point's `MOSMIX_L_LATEST_<point>.kmz` on request (`MosmixClient`: project User-Agent, 10 s timeout,
  1 MB cap counted while the body streams, no redirects, one request per point in flight, 30 requests a minute, at most 1,000 points held), reads
  the one KML through the zip's central directory (`kmz.ts`) and parses it (`mosmix.ts`: issue time, steps, the
  placemark, ten elements converted only in unit, `-` as null, a file of another shape refused). A run is held until
  the next issue time six hours after it, then asked again at most every 15 minutes with `If-Modified-Since`; a failed request is not repeated for 15
  minutes (5 for a point with no run held). The 30 requests a minute are shared by every client of the process, so one
  client walking through station ids can use them up for a minute (accepted). The
  answer names the point (id, name, role, distance, height difference), the run (issue time, fetch time) and the
  status: `forecast`, `stale` (the held run served though a newer one may exist, or more than 12 hours old), `unavailable`, `no_point`, `no_position`; its
  source `dwd-mosmix-l` carries "Quelle: Deutscher Wetterdienst". The database reads take a slot of the signal gate
  each and none is held while DWD answers. Without `APP_NAME` and `APP_CONTACT` (or without the signals database) the
  route answers `503 not_configured`. Nothing is recorded; the recorder is unchanged.
- Model registry and forecast routes (WP-16.8a, R-31, R-32; `packages/schema/src/model-registry.json` with its reader
  and schema, contracts in `packages/schema/src/forecasts.ts`, routes in `apps/api/src/forecasts`). The registry
  lists every producer of the forecast programme by id and version (the weather statements, E1 and five outlook producers; three of the
  five may be shown) with its window, its inputs with licence and the attribution
  line `docs/data-sources.md` gives for that use, each gate as passed, failed, not enough data or not run, its state
  and the one sentence that may be said; a route learns a state from it only, a new version is one more entry, and
  for one producer the newest version wins. `gerlines-weather statements` writes the served artefact
  `weather-delay.json` from the curve table, the run report and the plan (no time stamp, so a rerun gives the same
  bytes, mode 0644). `GET /api/v1/weather-delay` reads it from `FORECAST_ARTEFACTS_DIR` at the registry's path and
  serves the statements only while the entry may be shown and the file is the one the entry pins: the same sha256 of
  its bytes, format, input file hashes and statement ids. A missing variable answers `503 not_configured`; a missing
  folder or file, an invalid file or one that differs from the entry answers 200 with `available: false` and the
  reason (`artefact_missing`, `artefact_invalid`, `registry_mismatch`), and then no number but the registry's.
  `GET /api/v1/forecasts/track-record` is collecting: each producer as its id, version, state, gates, its one
  sentence and its sources, and no score. Both carry a sources block in the shape of the signal routes (the line may
  be null where the document gives none) and are checked against their contracts; 60 requests a minute per client;
  a file is read through one handle up to 1 MiB plus one byte, again only when it changes on disk, and parsed once
  per sha256.

## 11. Performance budgets

| Metric | Budget |
| --- | --- |
| Initial JS | 450 KB gzip or less, 3D models and charts lazy (measured 2026-11-08: initial scripts 228 kB gzip, entry chunk 80.1 kB; the map stack, the statistics panel, the legal pages, the planner and their messages load lazily; tooltips and popovers load on first use and zod stays out of the entry, so the 12 files of the shell are 173.8 kB gzip of scripts and 11.9 kB of style, 159.5 kB brotli in all, from 237.5 and 11.9 kB gzip, `apps/web/scripts/entry-size.mjs`) |
| LCP | 2.5 s or less on a mid Android over 4G (measured 2026-11-08, production build, empty cache, 412x915 DPR 2.625, CPU 4x: Fast 4G 1.0 to 1.1 s, Slow 4G of the Lighthouse mobile profile 2.95 to 3.2 s; the LCP element is the attribution paragraph of the app shell, equal to the first contentful paint; the first trains are drawn at 3.7 to 4.1 s on Fast 4G and 17.6 to 18.9 s on Slow 4G; headless Chromium on a laptop, not a phone). Rerun on the hermetic WP-9.3 fixture (`apps/web/scripts/lcp-probe.js`, same profiles, three runs each, headless Chromium on an M1 Pro): Slow 4G over HTTP/1.1 with zstd 2.96 to 3.01 s, over HTTP/2 2.86 to 2.91 s, over HTTP/2 with brotli 11 2.65 to 2.75 s; Fast 4G over HTTP/2 with brotli 11 0.86 to 0.91 s; the element is the same paragraph and the first contentful paint the same instant. The first paint waits for the 12 files of the shell (802 kB, 250 kB gzip, 215 kB brotli): one round trip for the page, one for the files, then the transfer at the link speed and about 0.3 s of script at 4x CPU; the map stack is requested only after the entry runs, so it does not compete. First trains drawn on the fixture: 12.3 s on Slow 4G and 2.8 s on Fast 4G). Rerun after that change (same probe and fixture, over HTTP/2 with the build's precompressed brotli, which Caddy serves with `precompressed`): the shell is 12 files of 185.7 kB gzip (159.5 kB brotli) instead of 249.4 kB (214.7 kB), by precompression at brotli 11 (about 0.2 s), tooltips and popovers loaded on first use (a Base UI chunk of 25 kB gzip left the entry) and zod out of the entry (the 27 kB gzip train-detail chunk); Slow 4G 2.27 to 2.32 s (2.86 to 2.87 s over HTTP/2 with zstd 3, the delivery of Caddy's `encode` before), Fast 4G 0.77 s (0.85 to 0.88 s); first trains drawn on the fixture 9.4 to 9.7 s on Slow 4G and 2.4 to 2.5 s on Fast 4G, since the live worker starts when the shell is up and reads the head and the keyframe while the map code downloads (the shape packs wait for the map). Not measured: a real phone, Cloudflare's own compression and HTTP/3, the 2,225 packs of a weekday peak) |
| Initial JS, newest | 253.5 kB gzip of scripts and 18.8 kB of style in 28 files (2026-12-03, `entry-size.mjs`) |
| Frames, newest | 2026-12-03, production build over the local world, about 2,950 to 3,000 trains, `fps-probe-scenes.js`, headless Chromium on an M1 Pro: national view, Köln at zoom 10, Follow and the line view at 1440x900 p95 16.7 to 16.8 ms; phone emulation with CPU 4x national and city 16.7 ms, **Follow 33.4 ms and the line view 16.8 to 33.3 ms with long tasks up to 106 ms**, so both break the long task budget there. Soak of 25 minutes in the national view: main thread heap 26.2 to 26.8 MB, WebGL objects constant. No real phone |
| Frame time p95 | 16.7 ms desktop, 33 ms mid phone, with all trains of a weekday peak (measured 2026-11-08, production build, Friday 2026-11-06 06:30 to 07:30Z replayed from the recordings at 1x through `live run`, national view, about 2,360 trains drawn of about 2,900 running, the rest have no measured shape: desktop 1440x900 three runs 60 fps, p95 16.7 to 16.8 ms, max 16.8 ms, 0 long tasks; phone 390x844 DPR 3 with main thread CPU 4x three runs the same; the worker is not throttled by the CPU setting; no city zoom with 3D cars; headless Chromium on an M1 Pro) |
| Frame cost without a GPU | national view at 1440x900 under SwiftShader (headless Chromium on an M1 Pro, fixture, `map.redraw` plus `readPixels`, minimum of 15, three rounds, 2026-11-09): 134 ms before, 72 ms after (7.5 to 14 frames a second of camera motion); idle redraws 7.0 a second before, 0.5 after, with the 49 trains of the fixture (a weekday peak of about 2,360 trains with crossfades and id changes opens the gate more often and is not measured); Frankfurt at zoom 12 unchanged at 102 ms (the joins are round from zoom 10, the lines there are wider than a pixel). On the M1 GPU (ANGLE Metal) 60 frames a second in both, idle redraws 60 a second before and 0.5 after at the national view with the 49 fixture trains, 5.7 at zoom 12 with 49 trains moving. Not measured: a real machine without a GPU, a phone, CI hardware |
| Long tasks during data updates | none over 50 ms on the main thread |
| JS heap on phones | 300 MB or less |
| Live traffic | 150 KB per minute or less per client (measured 2026-11-08 on the laptop, not on a server, at 1x on a Sunday afternoon with 2,125 trains: 50.9 KB a minute with the head polled every second (WP-9.4), of which 33.9 KB head polls and 17.0 KB deltas; 25.2 KB a minute with the head read on push notices, of which 7.2 KB heads, 16.9 KB deltas and 1.3 KB notices; plus 46.7 KB once on joining; [tools/load](../tools/load/README.md)). In a real browser at 1x on the weekday peak above (10 minutes after the first load, resource timing in the live worker): 32.0 KB a minute for heads and deltas with headers, 1.9 KB a minute on the push socket (16.6 notices), so 33.9 KB without the shape packs; the packs add 127.6 KB a minute with headers (99.8 KB bodies), falling from 186 KB in the first minute to 87 KB in the tenth, so 161 KB a minute averaged over the first ten minutes; the first load takes 11.7 MB of packs (2,225 requests), 1.6 MB of static files and 74 KB of frames |
| Head latency at the origin | no budget yet (measured 2026-11-08 on the laptop, 20 clients while the engine ticks: p95 3.5 ms and at most 29.6 ms with the HTTP routes on their own thread and the head in memory, against p95 123.7 ms and at most 334.6 ms when the tick's thread served them) |
| Push fan-out | no budget yet (measured 2026-11-08 on the laptop, WP-9.4, not on a server: 3,000 Centrifugo clients all connected, connect p95 2 ms, delivery p95 57 ms, no message lost, Centrifugo 148 MiB of its 256 MiB limit) |
| API p95 | no budget yet (measured 2026-11-08 on the laptop, WP-9.4, not on a server, at 240 requests a second: live keys 5.7 ms, data status 2.9 ms; a served train detail and search over a built index not measured, the replay database predates migration 0055) |
| API reads with no visitor | the API keeps the first answers of the live moment read, also when nobody asks (2026-12-07): the running trains of each minute 2 s after it begins (about 0.3 to 0.6 s of the database a minute on the laptop), the network figures, rhythm and stations of Statistics for today up to the live hour every 5 minutes (three reads, 0.2 to 0.9 s each, only when the stats gate has room, a failed read keeps the held answer), and the History ribbon of the 7 days before today, one day at a time in a place of the board gate while no request uses it, again once a read expired (1 h for a settled day, 5 minutes for yesterday until 12 h after its end; 1 to 3 s a day). Measured on the recorded world: Pick a train at the live minute 43 to 120 ms, a new past minute 443 ms median (997 before), since a trip its timetable has arrived is read only when a source keeps it running past its last stop |

## 12. Security and privacy

- Secrets only in `.env` locally and SOPS files in production (planned; the prepared overlay reads an env file outside
  the repository and requires every secret, [deploy runbook](runbooks/deploy.md)); never in code, logs or recordings.
- Recorder sidecars store URLs without secrets. Adapters never log headers.
- No cookies or identifiers; only preferences in local storage (language, theme, colour and label modes, the 3D
  switches; the privacy page lists every key and a test keeps the list equal to the code). Cookie-less analytics
  (Umami) are planned for the launch. Interface fonts, icons, vehicle photos and 3D models self-hosted; the map label glyphs come from
  OpenFreeMap with the base map, as the privacy page says.
- API: read-only public endpoints, input validation with zod, rate limits per client (IPv4 address, IPv6 /64, a full
  table counts newcomers by /48, then by IPv6 /32 or IPv4 /16), concurrency gates on statistics, MOTIS and vehicle identity reads. The
  assistant service is a client class of its own (off unless `API_ASSISTANT_KEY` is set): a request carrying
  that shared key of the server environment as `Authorization: Bearer`, compared by SHA-256 in constant time, is counted
  in one window per route for all the assistant's users (`ASSISTANT_BUDGETS`, overridden by `API_ASSISTANT_LIMITS`;
  at most two router calls at once), apart from every browser; a wrong or unknown key is counted as its address. The
  key never reaches a browser. Train detail, photo and signal routes still count the assistant as one public client; the prepared
  production edge serves the web and the API from one origin and sends no CORS header. `CF-Connecting-IP` names the client only behind a Cloudflare edge hop (`API_CLOUDFLARE_RANGES`), never
  from a trusted proxy alone; dev routes refuse to start in production, and so does an API without `APP_NAME`,
  `APP_CONTACT`, `API_TRUSTED_PROXIES` and `API_CLOUDFLARE_RANGES` or with a range wider than /8 (IPv4) or /16 (IPv6)
  (apps/api README, Clients and limits). The edge in front of it is in the deploy runbook: Cloudflare as the only
  trusted proxy, per-hostname Authenticated Origin Pulls with our own CA, forwarding headers stripped from any other
  peer, one Cloudflare rate limiting rule over the computed routes, and an origin firewall that admits only 443 from
  Cloudflare and SSH from named sources.
- Every outbound request sends a User-Agent with `APP_NAME` and `APP_CONTACT`.

## 13. Extensibility

- Every capability is a typed, read-only operation in the OpenAPI spec with English descriptions and units, so a
  tool layer for AI agents can be generated later without new backend work.
- The append-only `event` table is the integration point for future consumers (alerts, agents, notifications).
- The tool layer over these routes was then written by hand rather than generated, with a read-only MCP server on
  stdio over it ([assistant.md](assistant.md) sections 1.1, 11 and 13).
- Deterministic ids and stable URLs for trains, stations and segments; provenance per value.
- Every route a tool reads names its sources (`@gerlines/schema/sources`): search and the station answer the
  timetable version, display names from another source, the places file's BKG VG250 and Natural Earth names, and
  Wikidata for an alias; every statistic, the segment profile and reliability the sources of the stop rows they count
  (`stat_stop`, `stat_segment`) and the timetable versions of their trips, each with its first and last day; journeys
  the router's dataset over the legs' days, the index's timetable when a name or a run came from it, and the display
  name sources of the stations named from it; the data
  status each feed's licence, of the source whose payload it shows. Wording comes from the `source` table, which
  every loader writes from [data-sources.md](data-sources.md). A statistic's block never holds up or fails its
  figures: it may follow them by 250 ms and take 2 s in all (`STATS_SOURCES_GRACE_MS`, `STATS_SOURCES_DEADLINE_MS`),
  else the answer goes without it and is kept 15 s; the assistant's client class waits the whole 2 s and is refused
  (503) rather than answered without it. The read gate is held for the figure queries only: the wait for the block
  comes after it. Every sources statement goes through one lane, one statement at a time on a connection of its own
  (the statistics pool holds 7: six for the gate, one for the lane), started only while an answer still waits for it
  and cancelled at that answer's deadline by its statement timeout, or, while no other answer waits behind it, up to
  1.5 s later so that what it reads is kept. A scoped read (a station, a train, a line, the legs of a segment
  profile, the trains of a reliability answer in one statement) sums its rows per trip and looks each trip's
  timetable version up by key, and is held per scope and period; the network's and a Land's day rows are read in
  statements of at most two days and held per day. A settled day or period is read again only when the settled
  marker moves (a finished backfill load, or a change to past days pending in or removed from the rollups'
  invalidation logs, each part read on its own), and after a day in any case; one that can still change after a
  minute. While the marker is not known, held entries count as not stale. The statistics role's grants are listed in
  [apps/api/README.md](../apps/api/README.md) and checked at start.

## 14. Deployment stages

Hosts, the prices read on 2026-11-12 and the recommendation: [deployment-options.md](deployment-options.md).

| Stage | Shape |
| --- | --- |
| 0 Local | Docker Compose on a 16 GB laptop: db (Timescale image, port 5433), valkey, centrifugo, router, ingest, live, api; web via Vite dev server |
| 1 One server | the same Compose on one Hetzner server behind Cloudflare (DNS, CDN, R2 for PMTiles, frames, archive, backups), Caddy as reverse proxy; prepared as `infra/compose.production.yaml`, checked by `pnpm deploy:check`, not deployed ([deploy runbook](runbooks/deploy.md)) |
| 2 Split | database on its own server, read replica for statistics, Centrifugo with Valkey broker |
| 3 Scale out | several stateless app nodes, one ingest leader |

Nothing is deployed. The reference size for stage 1 is one dedicated server with 64 GB behind Cloudflare Free.

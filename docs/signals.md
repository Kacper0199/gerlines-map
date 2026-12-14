# Signals

The signal plane collects what explains or predicts how trains run (notices on trains and stations, disruptions and
works, weather and hazards, official incident reports), turns it into located, versioned conditions with lineage,
checks it against measured train data and serves it to the map, the cards, the statistics, the forecasts and the
assistant. It is milestone M12 of [PLAN.md](PLAN.md); the plane has no decision record of its own yet, and
[ADR-0015](adr/0015-notice-links-to-trains.md) (WP-12.4) decides how IRIS notices link to trains. The
forecasts that read it are in [forecasting.md](forecasting.md), the live map and history it stands on in
[architecture.md](architecture.md), sources and licences in [data-sources.md](data-sources.md).

**Status: the first version is built in part; the later stages are not built.** On main: the recorder sources of
WP-12.1 (parts a, c and d), the warning cells and weather sites of WP-12.2, warnings with areas and versions
(`warning_version`, `warning_area`, `warning_text`), IRIS notices with cause codes and their links to trains
(`train_notice`, `notice_link`, `cause_code`, `cause_map`), lift states (`facility_state`), the hourly weather history
(WP-12.6a), the signal routes (WP-12.8a), the map layers and the station and train notes (WP-12.9), and the
strecken.info and VRR sources off by default (WP-12.11). Not built: the coverage note per Land, the retention and
canary fixtures of WP-12.13 (the signal tables already stand in the data status with their freshness), and every later
stage below. Measured numbers in this document come from
recordings and replay databases on 2026-11-12; assumed ones are to be measured by the package that builds the part.
Not covered here: train positions, the statistics rollups, the forecasts themselves and the assistant's chat.

**Build stages and corrections of 2026-11-12.** This document describes the destination. It is
built in stages ([PLAN.md](PLAN.md), M12):

- **First version:** recorder sources, notices on trains and stations (`train_notice`), lift states
  (`facility_state`), warnings with their areas, weather per station, cause codes, the routes and the map layers.
  Structured official information is shown as it is, each item with its source: a warning is already located,
  versioned and valid from and to. One migration per package. No job table: work is derived from state (rows without a
  successor, an attempts and an error column).
- **Later, each behind its trigger:** the segment gazetteer and the InfraGO network, located incidents and conditions
  (sections 4 to 7), the effect check (section 9), sources that need a permission, free text (section 10), source
  scores.

Rules binding from the first version on:

1. **Causes that involve persons** (persons on the track, an emergency doctor at the track and the like) are shown
   only as one neutral class, whatever the source, and are never counted or mapped per place. A statistic of where
   people were harmed is not published.
2. **The display class covers every derived form**, not only the signal routes: a reason shown beside a forecast, a
   lineage answer, a count in statistics, a tool result of the assistant. Each consumer has its own test.
3. **Official warnings are quoted verbatim, or shown as our own summary without the issuer's source line.** A
   translation or a paraphrase is ours and is labelled so.
4. **One retention rule for every copy of a text** that carries personal data: the stored quote and any cached model
   output are deleted with the item.
5. **Time of availability.** A row produced later by a new parser or a rebuilt gazetteer was not available at the time
   its payload was fetched. Reads that score a served forecast use the later of the time known and the time produced,
   a backtest pins the producer versions, and a merge of two incidents appends a closing version.
6. **The effect check of section 9 is not built as written.** Final times in the feeds are often propagated
   predictions (in one replayed night 55 to 62 % of legs showed a gain of exactly zero), so a per-leg excess localises
   the feed's update pattern rather than the cause, and a cluster built from delay causes is confirmed by the delays
   of the same trains. The repaired method measures the change across a scope between explicit values, compares with
   the same hours of earlier weeks or with neighbouring pairs, excludes the trains whose codes opened the incident,
   and is gated by placebo incidents and known public events. Until it passes, the interface says reported by and
   never confirmed by train data.
7. **Reach.** IRIS notices exist at the recorded stations only (100 of about 6,000; about half of all runs call at
   one), and the present matcher links IRIS observations to long-distance runs only for stop events; notices are
   linked for every category by the link pass of ADR-0015. Station scope comes first; the share of notices linked to a
   train is measured per category and stated in the interface.

## 1. Rules

1. **Measured train data is the judge.** A text explains a delay; only stop events and legs confirm it. No text moves
   a forecast or reads as confirmed until structured official data or train data backs it.
2. **Code decides, a model only reads free text.** Codes and structured notices map through tables. A language model
   extracts from free text behind a schema and code checks; it never locates, scores, merges or states a probability.
3. **Every row knows when we learned it.** `known_at` is on every derived row, and every read for a forecast or a
   backtest takes an instant and filters on it.
4. **Duplicates are linked, never deleted.** A copy adds reach, not evidence; evidence counts by origin.
5. **The licence decides what is shown.** Each source has a display class; the API enforces it, not the web app.
6. **Missing is shown as missing.** An unlocated item makes no condition; a Land without sources says so.

## 2. Flow

```mermaid
flowchart LR
  subgraph SRC[Sources]
    S1[IRIS changes, FaSta]; S2[GTFS-RT alerts]; S3[DWD, NINA, LHP, PEGELONLINE]
    S4[strecken.info, EFA notices]; S5[police and DB press feeds]
  end
  REC[recorder: fetch policy, raw segments, raw_object]
  RTP[realtime processor: stop_event, segment_obs, alert_message]
  subgraph SW[signal worker: TypeScript role of services/ingest]
    N[1 normalise, dedup] --> L[2 locate] --> X[3 extract] --> K[4 cluster, roots] --> C[6 condition]
    V[5 effect check] --> C
  end
  XM[extract role: model call, the only one with key and egress]
  PY[pipelines/signals, nightly: gazetteer, baselines, source scores]
  DB[(Postgres: source_item, train_notice, claim, incident, condition, segment_anomaly)]
  SRC --> REC --> N; REC --> RTP --> N; RTP --> V
  X -.free text only.-> XM
  SW <--> DB; PY --> DB
  DB --> API[apps/api: signals, weather, card fields] --> WEB[map layers, cards]
  DB --> FC[forecasts: conditions as of an instant]
  C -- NOTIFY --> LIVE[services/live] --> CF[Centrifugo]
```

## 3. Sources

Display class, stored as `source.display`: **shown** (with the attribution named), **facts and link** (cause class,
place, time, source and link, never the text), **models only** (recorded, used for models and aggregated statistics,
never serialised by the API). **Waiting** is a state: not fetched until a decision, a subscription or a key.

| Class | Source | Carries, and what it is used for | Licence and condition | Display | State |
| --- | --- | --- | --- | --- | --- |
| Train notices | DB Timetables IRIS changes, 100 stations | delay cause codes, quality notes, disruption category with validity, platform and path changes, cancelled events, no text. Use: the cause on a train card, cause clusters, model features | CC BY 4.0, credit Deutsche Bahn; codes shown with our own labels | shown | built: parsed, linked to trains, shown on cards and stations |
| Service alerts | gtfs.de realtime, DELFI alerts, SNCB, PKP Intercity | per-trip causes in DB wording, line notices, works of some Verbünde. Use: causes and notices where they exist | CC BY-SA 4.0 (gtfs.de, DELFI); causes reach 11.5 % of runs in BW, 8.5 % in BY, under 2 % elsewhere (measured, one replay), so never a national figure | shown | stored only while the realtime processor runs |
| Station facilities | DB FaSta, 3,750 lifts and escalators | state, explanation, planned return. Use: the station card | CC BY 4.0 | shown | built: shown in the station panel |
| Weather warnings | DWD CAP warnings per municipality cell (German and English), DWD heat warnings | event, level, onset, expiry, cells, text. Use: map layer, card notes, conditions for forecasts | CC BY 4.0. Unaltered text with Source: Deutscher Wetterdienst next to it; a shortened or translated text drops that line and is marked as ours. DWD keeps about 48 h and no archive | shown | built: parsed, shown on the map and at stations |
| Weather measured | DWD 10-minute observations (temperature, rain, wind, gusts) | values per DWD site. Use: weather now on cards, model features, the check of warnings | CC BY 4.0; shown with the site and its distance | shown | recorded; the station panel and the map show DWD's hourly station files |
| Weather ahead | DWD MOSMIX_L at the point of the station | the next hours. Use: the station panel only | CC BY 4.0, Source: Deutscher Wetterdienst | shown | built: on request with a cache, not recorded |
| Civil and flood | NINA civil and police warnings; LHP flood gauges and alerts; PEGELONLINE | warnings, gauge classes, levels. Use: map layer, conditions | NINA: unaltered with source (§ 5 (2) UrhG); LHP: CC BY 4.0 with link and time, refreshed every 10 min when shown; PEGELONLINE: DL-DE Zero 2.0 | shown | recorded; NINA and LHP warnings are parsed and served per station, the map draws DWD warnings only |
| Infrastructure | strecken.info (DB InfraGO) | disruptions with cause, effect and section; works with windows. Use: the works layer of the map | used with the provider's permission, with the line strecken.info (DB InfraGO): current disruptions at most every 10 minutes, works once a day, with an identifying User-Agent. No open licence, so no bulk download of the project's copy | shown, closed terms only | built, recorder off (`RECORDER_WORKS=0`) |
| Regional notices | VRR EFA Openservice, AddInfo request | notices with validity, lines and stops. Use: rail notices that VRR's own fields call construction work | used with the provider's permission, with the line Verkehrsverbund Rhein-Ruhr (VRR): at most one request a minute. The notice interfaces of other transport associations are not used | shown, closed terms only | built, recorder off (`RECORDER_WORKS=0`) |
| Boards with texts | DB OpenBoards | delay reasons and customer texts for every station. Use: boards, causes with text | free plan. No licence is published; the product page refers to the terms of DB's web station board, which name only viewing and checking. Off by default. The Timetables page announces this product as its replacement | boards only, off by default, with DB named as the source; no text is kept | built: the board command and, with `BOARDS_OPENBOARDS=1`, the board route; not recorded |
| Official press | presseportal police feeds, Berlin and Brandenburg police, DB regional press, BEU | releases about operations on the track. Use: a cause label and a second, independent root, hours after the event | presseportal: editorial use, key by application, the ots mark, link, content hidden after two years and at once on the rightholder's request (the same terms cover automated republishing of its RSS feeds); texts carry criminal-offence data (GDPR Art. 10) | facts and link | not fetched; needs a key |
| Reference | DB InfraGO network, DWD warn cells, BKG VG250, DB StaDa, Wikidata | Ril100 points, line sections, cells, names. Use: the gazetteer | CC BY 4.0; cells © GeoBasis-DE, BKG; CC0 | credits page | warn cells and sites built; the InfraGO network is not |

Not used: broadcaster headline feeds (no archiving allowed), newspapers, news resellers, social media, unsigned app
interfaces of regional planners. Only DWD and the DB-wide sources cover all 16 Länder evenly; every aggregate built
on the others carries its coverage per Land. A source marked not fetched has no reader.

## 4. Contracts

Contracts are zod schemas in `packages/schema/src/signals.ts` (strict objects, as the API's). A schema changes by a new
optional field or a new version, never by a changed meaning. The envelope travels as columns, not as broker messages.

| Envelope field | Column | Meaning |
| --- | --- | --- |
| id | `<name>_id` | UUIDv5 of the natural key, so a repeated write is the same row |
| event time | `published_at`, `valid_from`, `valid_to` | when it happened or applies, as the source states it |
| known time | `first_seen_at` on items, `known_at` elsewhere | `raw_object.fetched_at` of the first payload that carried the input; for an effect result the end of the measured window plus the check delay |
| processing time | `produced_at` | wall clock of the write; differs in a replay and is left out of fingerprints |
| producer | `producer` | stage and version (`extract.table@2`), with model and prompt version for a model call |
| causation | `caused_by` | the row this one was derived from; the chain rebuilds the lineage down to `raw_object` |
| mode | run option `live`, `replay`, `backfill` | not a column: a replay writes its own database; notices and model calls are off outside live (the extraction cache is read) |

| Record | Natural key | Fields that matter |
| --- | --- | --- |
| Source item | source, external id, content hash | kind (`weather_warning`, `civil_warning`, `flood_alert`, `service_alert`, `infra_disruption`, `works`, `press_release`, `investigation`), title, body where it may be stored, structured `fields`, `revision_of`, `dup_of`, published and first seen |
| Train notice | source, the source's stop key, notice key | kind (`delay_cause`, `quality`, `him`, `path_change`, `platform_change`, `cancelled`), code, validity, station, train category and number, the trip instance when linked |
| Claim | item and ordinal, or cluster key, with the extractor version | cause code, modality (`asserted`, `reported`, `forecast`, `planned`, `ended`, `denied`, `speculated`), severity (`info`, `minor`, `major`, `closure`), stated effect, validity with its time basis, scope with locate confidence, root, quote (extracted claims only), extractor (`table`, `rule`, `aggregate`, `llm`), quality |
| Incident | first claim | class, state (`open`, `closed`, `merged`), its claims; roots are the distinct roots of those claims |
| Condition | incident, version | cause code, severity, scope, validity, confirmation (`single_report`, `official`, `independent_roots`, `train_data`), effect (`unknown`, `not_evaluable`, `none`, `minor`, `major`), `known_at`, `supersedes` |

An incident is the entity and caches its newest state. A condition is one version of that state and is never updated:
any change of validity, scope, severity or confirmation appends a row. Forecasts and backtests read conditions only,
as of an instant (then they keep the rows valid inside their horizon):

```sql
SELECT DISTINCT ON (incident_id) * FROM condition WHERE known_at <= $1 ORDER BY incident_id, known_at DESC, version DESC;
```

The cause taxonomy (`cause_code`) is one tree for every source: `construction`; `infrastructure` (signal, switch,
interlocking, catenary, track, bridge, level crossing); `external` (person on track, animal, tree, object, police,
fire, medical, vandalism, ordnance); `weather` (storm, snow and ice, flood, landslide, heat); `operational`
(preceding train, crew, rolling stock, connection: knock-on causes that label a train and never open an incident);
`strike`; `event`; `facility`; `quality`.

## 5. Tables

**Not built:** `rail_segment`, `operating_point`, `rail_line_section`, `area_segment`, `source_item`, `claim`, the scope,
incident and condition tables, `segment_anomaly`, `incident_effect`, `source_score`, `signal_job`, the two model tables,
`weather_now`, `flood_gauge_state` and the new columns of `source`. Sections 2, 6, 7, 8, 9 and 10 describe the design around
them. The built tables are listed with their columns in [packages/db](../packages/db/README.md).

Plain SQL migrations from 0098 in `packages/db`. (H) marks a hypertable with its chunk interval; retention is in
section 13. Reference tables are rebuilt by `pipelines/signals` per timetable version or source release.

| Table | Key | Important columns |
| --- | --- | --- |
| `source` (extended) | `source_id` | new: `class`, `root_id`, `display` (`show`, `facts_link`, `model_only`), `terms_url`, `terms_checked_on` |
| `cause_code`, `cause_map` | code; (source, kind, source value, map version) | family, `is_primary`, label key; the map gives a cause code or `ignore` for IRIS codes, disruption categories, gtfs.de cause texts, CAP event codes, strecken.info causes, notice keywords |
| `rail_segment` | (from_stop_place_id, to_stop_place_id) | LineString cut from the matched shape between the two stops, length, pattern count; 21,556 rows for the rail timetable (measured) |
| `operating_point`, `rail_line_section` | Ril100; (line number, km from) | name, kind, km, point, stop place when a station; km to, geometry, name (DB InfraGO network) |
| `area`, `area_segment`, `area_place` | (kind, id); joins | DWD warn cells with polygon; the segments and stop places inside each, precomputed in PostGIS |
| `place_alias` | (folded alias, target kind, target id) | station group, operating point, municipality, Land or line; source and licence |
| `signal_payload` | `raw_object_id` | source, observed and processed time, counts, error: the proof that a recorded payload was read |
| `source_item` | `item_id` | section 4; `body` null where licence or privacy forbids storing it |
| `train_notice` (H, 1 day) | (source_id, stop_key, notice_key) | `observed_at`, stop place, EVA, train category and number, scheduled time, kind, code, category, priority, validity, `detail`, `trip_instance_id` and `stop_index` copied from the link of its stop key |
| `notice_link` (H, 1 day; migration 0107) | (service_date, source_id, stop_key) | one row per IRIS stop the link pass read (ADR-0015): `outcome` (linked, contested, unplaced, unmatched), trip instance and stop index when linked, `method` (`train_number`, `stops_and_times`), `decided_by` (only candidate, more stops, kind), the competing trains weighed, the reason when not linked, `known_at` (from when the match no longer changed), producer; no notice, cause or text |
| `notice_link_reach` (migration 0107) | (service_date, source_id, train_class) | for each day the link pass has read, the notices by IRIS class and link outcome, for the whole network, counted over `train_notice_statistic` (no neutral row in any count, never per station or stop): of the notices of a class recorded at our stations for trains that started on the day, how many are attached to a timetable train by its number or by stops and times; the others appear only on the station board |
| `facility_state` (H, 7 days) | (equipment_id, observed_at) | station, type, state, explanation, planned return; one row per change |
| `claim` | `claim_id` | section 4 |
| `scope`, `scope_place`, `scope_segment` | `scope_id`, a hash of the members | one row set per distinct scope, shared by every claim and condition version that has it |
| `incident`, `incident_claim` | `incident_id`; (incident, claim) | class, state, `merged_into`, current condition; link reason. View `incident_root` lists the distinct roots |
| `condition` | `condition_id` | section 4; index on (`known_at`), on (`valid_from`, `valid_to`) |
| `segment_anomaly` (H, 7 days) | (from, to, window_start) | legs, abnormal legs, median excess, cancelled share, state (`slow`, `blocked`), method; abnormal windows only |
| `incident_effect` | (incident_id, checked_at) | legs, abnormal share against the baseline share, excess minutes, result, method |
| `source_score` | (source_id, cause family, as_of) | hits, false alarms, Beta parameters |
| `signal_job` | `job_id` | below |
| `llm_call`; `llm_extraction` | call id; (content hash, model, prompt version, schema version) | task, model, tokens, cache reads, cost, outcome, no text; the response, parsed result, validator errors, attempts |
| `weather_site`, `stop_place_weather_site`, `weather_obs_hour` (H, 30 days), `weather_now`, `flood_gauge_state` | site; (stop place, parameter group); (site, hour) | nearest DWD site per parameter with distance and height difference; hourly values; newest values per site and gauge |

```sql
CREATE TABLE signal_job (
  job_id uuid PRIMARY KEY DEFAULT uuidv7(),
  stage text NOT NULL,                      -- locate, extract, cluster, effect, condition
  subject_id uuid NOT NULL,                 -- item, claim or incident
  dedupe_key text NOT NULL UNIQUE,          -- stage, subject and input version: a repeat enqueues nothing
  state text NOT NULL DEFAULT 'pending',    -- pending, running, done, dead
  attempts smallint NOT NULL DEFAULT 0, run_after timestamptz NOT NULL DEFAULT now(), locked_until timestamptz,
  last_error text, created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
CREATE INDEX signal_job_ready_idx ON signal_job (stage, run_after) WHERE state = 'pending';
```

## 6. Stages and the job runner

| # | Stage | Reads | Writes | Trigger | Model |
| --- | --- | --- | --- | --- | --- |
| 1 | normalise and dedup | new `raw_object` rows of signal sources; new `alert_message` versions | `source_item`, `train_notice`, `facility_state`, weather tables, `signal_payload`, jobs | cursor, every 10 s | no |
| 2 | locate | identifiers and place mentions of an item | `scope` | job | no |
| 3 | extract | item; for cause clusters the `train_notice` rows of the last hour | `claim` | job; the cluster aggregate every minute | free text only |
| 4 | cluster | claim | `incident`, `incident_claim` | job | no |
| 5 | effect check | incident scope, `segment_obs`, `stop_event`, `segment_day` | `incident_effect`, `segment_anomaly` | job 15, 30 and 60 min after the later of start and `known_at`, then hourly while open; anomalies every 10 min | no |
| 6 | condition | incident state | `condition`, `NOTIFY signal_changed` | any change of validity, scope, severity, confirmation | no |
| night | scores and reference | all of the above | `source_score`, baselines, gazetteer | timer, Python | no |

- **Runner.** One process, `ingest signals run` (Compose profile `signals`, the image of the recorder, database
  access only), takes jobs with `FOR UPDATE SKIP LOCKED` in the transaction that writes the stage's rows and the next
  stage's jobs. A failed job waits 1, 5, 15 and 60 minutes and is `dead` after the fifth attempt; `signals redrive`
  returns dead jobs after a fix; a `running` job past `locked_until` is taken again. Stage 1 needs no jobs: it
  follows `raw_object` and writes one `signal_payload` row per payload, as the realtime processor does with
  `rt_payload`, so the recorder stays unchanged.
- **Why an own table and TypeScript.** Every online stage has its home in TypeScript (the recorder's reader, the zod
  contracts, the search folding, the shared model package), so one language reads the queue and Python stays a batch
  language that exchanges tables and artefact files. Stages are functions over rows with an injected clock;
  `signals replay` runs them inline over recorded days with a virtual clock into a throwaway database, which a
  library queue polling on the wall clock would not allow. `pgmq` is not in the database image (checked). Volume is
  hundreds of jobs a day.
- **The extract role.** `ingest signals extract`, a second service of the same image, takes only `extract` jobs of
  free-text kinds. It alone holds the model key and a route out, limited to the model endpoint; it has no tools.
- **Train tables.** The worker reads `segment_obs`, `stop_event` and `alert_message` with idempotent windowed queries
  and deterministic keys, never a cursor over `event`, so a late rebuild cannot be missed. Without a running realtime
  processor every stage works except GTFS-RT alerts and stage 5, which answers `not_evaluable`.

## 7. Deduplication and independence

1. **Revision.** The same source and external id with another content hash is a new version (`revision_of`): a CAP
   update or cancel through its references, a strecken.info record under its incident key, an alert under its key.
2. **Exact copy.** The same hash of the normalised text (NFKC, lower case, whitespace collapsed) from another source
   sets `dup_of`. **Near copy**, free text only: 5-word shingles with a Jaccard index of 0.8 or more, compared inside
   the same place block and 12 hours. No locality-sensitive hashing and no embeddings at this volume.
3. **Roots.** `source.root_id` names who observed, not who relayed: `db` (IRIS, DB notices inside gtfs.de and DELFI,
   OpenBoards, strecken.info, DB press), `dwd`, `bbk`, `lhp`, `wsv`, `bpol`, one per Land police, one per Verbund,
   and `train-data` for our own measurement. An extracted claim that cites another body takes that body's root.
4. **Joining an incident.** A claim joins an open incident of the same cause family when their validity overlaps or
   lies within 60 minutes and their scopes share a stop place or a segment (assumed, tuned on a labelled set);
   otherwise it opens one. A warning (modality `forecast`) never merges with a reported event. A wrong merge hides an
   independent witness and a wrong split counts an incident twice, so both rates are measured.
5. **Confirmation** counts distinct roots, never items: `single_report` (one root, text only), `official` (one root
   with structured data or a named authority), `independent_roots` (two or more), `train_data` (an effect measured).
6. **Tests that must hold:** adding an exact copy of any item changes no incident, condition, root count or forecast;
   a replay of the same day in order and shuffled gives equal fingerprints.

## 8. Gazetteer and place matching

Locating is the weakest step, so it is code over reference data, measured on a labelled set, and it may answer nothing.

- **Units.** A stop place; a segment (a directed pair of stop places consecutive in some trip pattern, with the piece
  of our matched shape between them, ADR-0001); an area (a DWD cell, a Land). A station with two stop places (89 EVA
  numbers, measured) is one station group.
- **By identifier.** EVA, DHID and IFOPT through `id_map`; a warn cell through `area_segment` and `area_place`; a
  Ril100 pair with a line number through `operating_point` to the line section, then to the segments within 30 m that
  share at least half their length with it (assumed).
- **By name.** Fold the mention (`foldText`, station words, hyphen spacing), take an exact folded alias, else trigram
  similarity above a threshold tuned on the labelled set, among places of the issuing office's Land. A section between
  two names needs both ends on one trip pattern; a line label resolves through `route.short_name` in that region.
- **No match.** The item keeps a null scope and makes no condition; the unlocated share is a metric. A scope below
  0.8 confidence (assumed) is shown at station level only, never as a section.

## 9. Effect check and confirmation by train data

One definition at the level of a leg serves the effect check, the anomaly layer and the section questions of
[forecasting.md](forecasting.md):

- **Baseline** of a directed pair: the median and the 90th percentile of the delay gain over the previous 28 service
  days, from `segment_day.gain_hist` (one-minute bins). No rollup has an hour of day for legs, so the baseline is over
  all hours; a pair with fewer than 50 legs takes its category's baseline.
- **Abnormal leg:** its gain is at least 180 s above the pair's median and above its 90th percentile (assumed).
- **Section state** (`segment_anomaly`), every 10 minutes over the last 60: `slow` when two abnormal legs of distinct
  trains ran on the pair or its reverse, `blocked` when at least half of two or more planned passages were cancelled.
  A pair with fewer than two passages in the window is not evaluable and no row is written. Thirty-minute windows hold
  three trains on only 8 % of pairs (measured on a Saturday morning), which is why the rule counts legs, not a median.
- **Incident effect** (`incident_effect`): every leg on the incident's scope from its start to 30 minutes after its
  end, pooled. `major` when the abnormal share is at least three times the baseline share with five or more abnormal
  legs or the scope was blocked, `minor` with two, `none` with ten or more legs and neither, else `not_evaluable`
  (assumed). A measured effect sets confirmation `train_data`.
- **Overlap.** An abnormal leg covered by several incidents goes to the one with the smallest scope; equal scopes
  share it. Delay minutes by cause use these shares; knock-on delay on other sections is not attributed.
- **Source scores.** Nightly, per source and cause family, a Beta posterior of hits against false alarms among
  evaluable incidents, with a prior per source class and decay of old evidence. A warning scores as hit or false
  alarm. Scores order evidence and flag a broken source; they are not shown per operator.

## 10. Claim extraction for free text

| Input | Method |
| --- | --- |
| IRIS codes and categories, CAP warnings, NINA, LHP, strecken.info records | tables (`cause_map`), no model |
| gtfs.de and DELFI alert texts | exact cause texts, each read through its IRIS code (79 in the gtfs.de recordings of 2026-10-25 to 2026-11-14, `classifyAlert`, D-086). Deny by default for every shape (rule 1): an alert keeps the code of its cause, never a text, only when every text it carries, folded, is one of the 70 harmless cause texts ("Behördliche Maßnahme" and "Pass- und Zollkontrolle" are neutral, as their IRIS codes 67 and 13 are, D-103), they give one cause and the GTFS-RT cause is in the enum and is not POLICE_ACTIVITY, MEDICAL_EMERGENCY or ACCIDENT; every other alert, line notices, attributes, credits and description-only texts included, keeps only the neutral class (43,903 of 47,303 recorded alerts) |
| Clusters of train notices | aggregate: a primary cause code on two or more trains at one station group inside 60 minutes |
| Police and DB press releases; unclassified alert and notice texts | a small language model with a schema |

The model step, only for the last row: a keyword prefilter in code (it drops about 99 % of Land police items,
reported); redaction of ages, nationalities and titles in code before the call; a lookup in `llm_extraction`; one call
without tools that returns evidence quotes first, then enums (cause, modality, place kind, stated effect, who asserts
it, on what basis), place mentions and local times. No free text field, no person field, no probability.

- **Checks, all code:** schema; every quote and place mention is a substring of the redacted text; times parse and
  order; a privacy scan of every string; markers of injected instructions set `needs_review`; places are linked by
  section 8. At most two repairs with the specific errors, then the item stays as title, source and link. Quality
  (`high`, `medium`, `low`) comes from these checks, never from the model. A daily token budget caps spend (items
  beyond it are kept as links); five failures in a row pause the role for 10 minutes; a refusal is not retried.
- **Privacy and quarantine:** the body of a police release is never stored in `source_item` (hash, URL and quote
  offsets only) and its raw recording lives at most 30 days. The interface shows class, place, time, source and link,
  and incidents with persons only as the neutral class Emergency operation, never counted per place. The text is
  data: the role has no tools and writes enums and grounded quotes, and rule 1 limits what they can change.
- **Cost (reported, token counts assumed):** 0.33 to 0.56 USD per 1,000 items on the small model, half with batch
  processing; 150 to 400 items a day after the prefilter, so 1 to 3 USD a month.
- **Evaluation:** a frozen golden set of 300 items with injection and person-harm cases; gates: grounding 100 %,
  leaked personal data 0, successful injections 0. Replays read `llm_extraction` and call no model.

## 11. What the API and the map show

**Designed, not built** (the last row in part; what is built is the second table):

| Route | Answers |
| --- | --- |
| `GET /api/v1/signals/incidents?bbox&land&station&line&class&at` | incidents as of `at`: cause, severity, validity, scope (places, segment geometry), confirmation, effect, sources with name, licence, attribution, link, publication time and lag, the coverage note |
| `GET /api/v1/signals/incidents/{id}` | the lineage: condition versions, claims, items (title or neutral label, link), roots, effect results |
| `GET /api/v1/signals/anomalies?bbox&at` | sections that run slow or blocked now, from train data alone |
| `GET /api/v1/trains/{id}`, `/stations/{id}` (new fields) | the train's notices with cause labels and the conditions on its remaining route; a station's notices, warnings and facility states |
| `GET /api/v1/weather/…`, `/api/v1/status` (extended) | weather now and ahead per station, warnings per area; freshness per signal source and stage |

**Built (WP-12.8a, first version).** Each route takes `at` (default now) and serves nothing known after it; contracts
in `packages/schema/src/signals.ts`, behaviour in [architecture.md](architecture.md) section 10.

| Route | Answers |
| --- | --- |
| `GET /api/v1/stations/{id}/warnings` | DWD, NINA and LHP warnings in force at the station through its own cell, a cell within 250 m (marked `near`) or an LHP area, with the height rule; event, severity, validity, issuer, every language held unchanged beside its source line; the count of warnings whose height band leaves the station out |
| `GET /api/v1/warnings?land=&bbox=&geometry=` | the cells and LHP areas with warnings in force and the warnings once each; geometry only when asked, only for outlines our copy may draw (D-084), at most 2,000 areas with geometry |
| `GET /api/v1/stations/{id}/notices`, `GET /api/v1/trains/{id}/notices` | IRIS notices of the stops planned from an hour before `at` (station) or linked to the trip instance (train, by the link pass of ADR-0015): kind, cause class, IRIS code and category, platform and route changes, validity and sightings, and the train with the link's method only where a link was known at `at`; a cause involving persons as the neutral class only, on a train only through a link by train number; the train answer adds the day's linked share by IRIS class (`reach`) |
| `GET /api/v1/stations/{id}/facilities` | each lift and escalator of the station's DB station number in its newest state at or before `at`, with explanation, planned return and since when |
| `GET /api/v1/stations/{id}/weather?hour=` | temperature, precipitation, gusts and snow depth of one DWD hour at the band or nearest site, with status, site, role, distance and height difference; only `value` carries a number |
| `GET /api/v1/status` (field `signals`) | per signal table the time its newest row became known and whether it is filled live, by replays or from files |

**Works and disruptions on the track** (migration 0108, `services/ingest/src/works`, `GET /api/v1/map/works?at=`). The
parser keeps closed terms: category, DB's own word where it is on the parser's list, effects, period, line numbers and
section. No free text is stored. A cause pair that is not on the list of those known to involve no person, or a record
any text of which names a person event, is withheld: only a keyed hash of its id stays, without time or place, and it
hides every other version of the message. Such a record is not drawn in a neutral form either, since rule 1 forbids a
place for it. A section is cut from a matched shape of the timetable; without one its two ends are points. A read takes
the newest answer of each source at or before `at` and drops it when it is older than 25 minutes (works: 25 hours), so an
instant nothing was recorded for has no notices and `covered` is false. `signals works --from DAY` fills the tables.
The VRR rail notices carry no cause field, so in the sample of 2026-12-03 none of them was kept.

A release that changes the cause map (as 0106 did for IRIS 13 and 67) is rolled out in this order: every API and every
notice parser of an older build is stopped before the migration runs (an API of an older build on the new schema still
shows the ordinary version of a message whose other version the new map makes neutral, when its day is not parsed
again; a parser of an older build would store causes by its own map); the migration runs; the API and the parser of
the new build start (the new API refuses to read a schema without `cause_map_current`, the new parser a database whose
map differs from its own); then every day held is parsed again before its notices are served. Until a day is parsed
again, both views hide its rows that the new map sends to the neutral class and the statistic their other versions
too, but the board view still shows the ordinary version beside such a row, and only the API of the new build hides
it. Rolling the migration back reopens the rows that were not parsed again; rows parsed again stay neutral. Each day
parsed again is then linked again (`signals link`), which also renews its `notice_link_reach`.

Links of notices to trains (ADR-0015, migration 0107) are rolled out with the API first: on a database, the API of the
build that brings 0107 runs before the first `signals link` (an older API filters links neither by their known time
nor by method, and would put persons notices on trains linked by stops and times). The train route reads a link per
stop of the train and serves it from the quarter hour after it was known; a persons notice stands on a train only when
the links of its stop are all by train number, which avoids claiming a weak link for it and does not hide the stop.
`notice_link` joined to a notice view by trip instance and stop index gives back the stop key the board view hides for
a neutral row: only the link pass, the notice parser and the API's notice reads may read it, none of them serves a stop
key, and no view or function reads it (a schema test holds that; both SQL lints refuse a query that reads the link
table beside the notices and gives a stop key or a whole row of the link out of a SELECT or RETURNING, also without
any count). A count that carries the reviewed comment (the parser's own report for an operator: totals by kind, cause
or day over the whole network, the neutral class among them) names no place, no train and no instant outside its
aggregates, which the lint holds too. The lints read SQL written in `sql` templates; a query built another way, or
two reads joined in code, is not seen by them. The API, the assistant's tools and services, the live service, the web
app and the repository's scripts each hold a test that their sources name neither the alert tables nor, outside the
API's signal reads, the notice tables.

Rule 1 is also held by the database when a row is written (migration 0111). A trigger on `train_notice` refuses a row
outside the neutral kind whose code or HIM category the current cause map sends to the neutral class or does not hold
as a cause that involves no person (`notice_source_persons` judges as the board view does), on INSERT and on an
UPDATE of kind, code or category. A trigger on `cause_map` lets the map only get stricter: no row is updated, deleted
or truncated, a new version is above every stored one, and a value in the persons class stays in it; a value the map
never held can still be added with any cause, which is how a migration grows the list of harmless causes. A trigger on
`cause_code` keeps the neutral cause code itself: its row is never changed or removed. Every guard function names
its tables with their schema and runs with its own search path, temporary objects last, so a session's temporary view
or table cannot stand in for the map; two writers of one map value wait for each other, and a map row is taken at READ
COMMITTED only. The notice writer does not fail a run on a row the guard refuses: it stores the row in the neutral
class under its keyed hash (or leaves it out without one), and a stored version it refuses to move from the plain id to
the keyed hash is dropped, since the run stores the neutral version itself; the run reports the counts, never the row
(`refusedByGuard`). The migration lint refuses any later migration that drops, replaces, disables or bypasses a guard
(`PERSONS_GUARDS` in `scripts/lint-migrations.mjs`). The rollout
order is that of a cause map release: every notice parser of an older build is stopped before 0111 runs, because the
database then refuses what it would store (IRIS 13 and 67 with their code, a category it does not know to be a
persons one); an API of any build keeps reading, since 0111 changes no table, view or column. Rows an older build
stored before 0111 are not touched and stay hidden by the views until their day is parsed again; the link pass and
closing times still update them. Limits: a session in the replica role writes past the trigger on `train_notice`
(TimescaleDB gives a chunk created later the trigger in the default mode, so it cannot be made to fire always; the
triggers on `cause_map` and `cause_code` do fire always), and the owner of the tables can drop any of the triggers
or replace a view. The persons source values themselves (neutral IRIS codes, neutral and harmless HIM
categories) are written once, in `packages/schema/src/signals/persons.ts`: the parser's cause map is built from them
and the API's serialiser judges every row by them a second time.

Not built yet: incidents, anomalies, lineage, the new fields of the train and station answers. The station forecast
(`GET /api/v1/stations/{id}/weather/forecast`, DWD MOSMIX) and the map layers (WP-12.9) are built. Every table is
filled by replays today, and the answers say so (`coverage.filledBy`, `live: false`).

Map layers: warning areas by level, incidents on their segments or stations with a cause glyph and a confirmation
label, slow and blocked sections. Cards: the cause of a delay with who reported it, warnings on the route with the
DWD source line, facility states. Visual design follows DESIGN.md. **Never shown:** rows of a
`model_only` source (not serialised, held by a contract test); the text of a police or press item, or any name, age,
nationality or photo; an altered DWD warning under the DWD source line; a single text report as confirmed; a scope
below the locate threshold as a section; incident counts per Land or operator as a ranking; gtfs.de causes as
national statistics.

## 12. Failures, freshness, metrics

| Failure | Handling |
| --- | --- |
| a fetch fails or a source goes quiet | the recorder's backoff and gap record; the source turns stale in the status route; its open conditions keep their announced end and carry `sourceStale` |
| a payload does not parse | `signal_payload.error`, the payload stays recorded; `signals reparse` after a fix |
| a stage fails on one item | retry with backoff, `dead` with the reason after five attempts; the item stays a link and other items flow |
| the model endpoint is down | the breaker pauses the extract role; structured sources are not affected |
| the realtime processor is off | effect `not_evaluable`, anomalies absent, both said in the status route |

| Freshness objective | Target |
| --- | --- |
| structured item fetched to condition readable | 2 min at p95 |
| train notice fetched to card | 1 min at p95 (the fetch itself is every 3 min) |
| section window end to anomaly row | 15 min |
| free text fetched to claim | 10 min at p95 |
| oldest pending job | under 10 min in 99 % of minute samples; the status turns red at 30 min |
| coverage, by state | every enabled source has a payload read without error within three of its cadences |

Metrics, as SQL views read by `/api/v1/status` and `ingest signals status`: age of the oldest pending job per stage;
items a day and duplicate share per source; share of unlocated claims; share of evaluable incidents with a measured
effect; dead jobs; model cost per successfully extracted item. `signals check` reports invariants that must be 0: a
claim without an item or cluster, a condition without an incident or known before its inputs, an empty located scope.

## 13. Retention under the storage limit

| Data | Laptop | Server |
| --- | --- | --- |
| raw recordings of signal sources (up to about 0.15 GB a day before patch encoding, reported) | 7 days, deleted only when `signal_payload` shows the payload read without error | 30 days |
| `source_item`, `claim`, `incident`, `condition`, scopes (under 2 MB a day, assumed) | no limit | no limit |
| `train_notice` (up to about 100,000 rows a day at 100 stations, assumed) | 90 days, then daily counts per station and cause, with the neutral class left out of every per-station count including the station's total, and kept only as one daily count for the whole network | 400 days |
| `segment_anomaly`, `incident_effect`, `source_score`, `facility_state` | no limit | no limit |
| `weather_obs_hour` (170 to 280 MB a year compressed, reported) | the span of the stored train history | 400 days |
| `signal_job` done rows; `llm_call`; `llm_extraction` | 7 days; 35 days; 90 days | 7 days; 35 days; 400 days |
| police raw text | 30 days at most | 30 days at most |

Train rows follow [history.md](history.md); the signal plane adds under 20 MB of rows a day (assumed, WP-12.13).

## 14. Fitness functions

| Choice | Revisit when |
| --- | --- |
| own job table in Postgres | job pickup above 5 s at p95 on three days, more than 100,000 jobs a day, a second language must consume jobs, or more than five consumers read one stream; then graphile-worker first, a broker after |
| tables and rules before a model | the tables classify under 90 % of alert texts by volume; or the model step costs over 5 USD a month or leaks one personal detail |
| no vector search | multilingual news enters, or over 5 % of method questions fail at the explain and full-text step |
| all-hours baseline | more than a third of unexplained slow sections fall into the two peak hours |
| stop place pairs as segments | under 90 % of official sections map to segments; then line and km become the unit |
| one database | signal reads above 200 ms at p95 or the signal tables above 20 GB |
| SQL views as metrics | a second host, or an alert that must page someone |

## 15. Not verified

Every threshold and storage figure marked assumed; the meaning of IRIS message type `f` and how well a cause code on
a train locates the cause beyond the station; the evaluable share of sections on a weekday (one Saturday morning with
two feeds was measured); the terms of the Berlin and Brandenburg police sites and of DB press; the behaviour of a
model on free text (its price was read from the price page on 2026-11-12).

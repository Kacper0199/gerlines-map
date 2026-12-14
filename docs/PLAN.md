# Plan

What GerLines sets out to be, what stands today and what comes next. How it works is in
[architecture.md](architecture.md); the keys it uses are in [KEYS.md](KEYS.md). Section 6 explains the numbers
(`R-09`, `WP-7.4`) that comments and other documents refer to.

## 1. Goal

A public, non-commercial, open-source website that shows every train in Germany moving on a 3D map, explains each train
in depth, keeps its own history, answers journey questions and publishes statistics. It serves three readers at once: a
visitor understands the map within seconds, a rail expert finds the series, number and formation of a train, and a
traveller finds a connection and its delay.

## 2. Principles

1. **On the track or not at all.** Positions are evaluated along matched shapes in arc length. Nothing moves in a
   straight line between two reports, nothing reverses, nothing teleports.
2. **Record first.** History cannot be recreated later.
3. **Real data only.** No invented numbers, no photos without a licence. Missing data is shown as missing.
4. **Key gating.** Work against a keyed API starts only after its key passes `scripts/check-keys.sh`.
5. **One design source.** Every visual decision comes from [DESIGN.md](../DESIGN.md).
6. **Measured claims.** A part counts as done when its check ran, and what was not checked is said.
7. **Licences respected.** Attribution for every source, share-alike for published derived data, no DB or operator
   branding as the project's identity.

## 3. Milestones and status

State in December 2026. "Built" means that the code is on `main` and runs on recorded data.

| Milestone | Content | State |
| --- | --- | --- |
| M0 Plan and keys | research, design brief, API keys | done |
| M1 Foundations | monorepo, local services, recorder, first trains on a map, spikes | done; the recorder is off today |
| M2 Data core | timetable import, rail graph and shapes, realtime processing, router, geo base, rollups | built |
| M3 Live engine | frame format, live service, browser worker, drawing by zoom, selection | built |
| M4 Product shell | layout, cards, map styles, languages, search, links to a view | built, replaced by M14 |
| M5 3D | train model generator, 3D car layer, terrain and buildings | built; models for 80 of the 87 catalogued series |
| M6 Catalogue | categories, operators, transport associations, series, photos | built; operator logos are missing where no licence allows them |
| M7 History and statistics | backfill, statistics, delay profile per section, forecasts on the card, playback | built; punctuality is within 2 points of DB's monthly figures ([history.md](history.md)) |
| M8 Journeys | journey search with filters and ranking | built, extended by M15 |
| M9 Hardening | performance, accessibility, browser tests, load test, security, legal pages | in part: no real phone, no Safari or Firefox, no screen reader pass; imprint and privacy controller missing |
| M10 Deployment | production stack | replaced by M18 |
| M11 Delay model | boosted trees for delays | replaced by M16 |
| M12 Signals | warnings, weather, delay reasons, lifts, works; later located incidents and their effect | first version built on recorded data; no live process fills it ([signals.md](signals.md)) |
| M13 Stations, boards, lines, search | station marks, boards, lines explorer and line view, search that tolerates typos | built; comparison of the boards below |
| M14 Second shell | side panel, layers card, time dock, phone sheet, icons, logo | built; frame rate on a real phone not measured |
| M15 Journeys, second version | stop on the way, presets, transfer buffer, legs on the map, chance of a change, reach of a station | built; measurements below |
| M16 Forecasts | scorer, outlooks, weather against delay, track record | in part: three outlooks passed their checks and are shown, two failed and are not; the delay forecast for single trains has passed none ([forecasting.md](forecasting.md)) |
| M17 Assistant | tools, service, chat panel, screen actions | built; no access control ([assistant.md](assistant.md)) |
| M18 Platform and delivery | continuous integration, images, server, backups, delivery, monitoring | checks and the production stack are prepared; nothing is deployed ([deployment-options.md](deployment-options.md)) |

Measured on the recorded Friday, 13 November 2026, on 3 December:

- **Boards.** 20 stations in all 16 Länder, three hours, against the recorded answers of DB Timetables
  (`scripts/world/check-boards.mjs`). 2,346 of 2,458 DB rows have a row on the board; the planned time agrees within a
  minute for 2,335 of them, 94.99 % of all rows, just under the goal of 95 %. Where both name a planned platform, it is
  the same in 81.9 %; the goal is 95 %. One evening, DB stations only.
- **Journeys.** 20 queries with a stop on the way and a minimum stay: 101 journeys, all call there and keep the stay. 50
  pairs of cities: 49 answered, one station not found (Metz). Against DB's station plans of 9 November, 48 of 49 pairs stay
  inside the limits, four of them without a call that could be compared (`scripts/world/check-journeys.mjs`, `apps/web/scripts/journey-pairs.mjs`).

## 4. Next

1. An always-on recorder and realtime processor on a small server.
2. A first deployment of the prepared stack, with a restore drill, alerts and a tested rollback.
3. Own basemap tiles, terrain and fonts in place of public tile servers.
4. Imprint, privacy policy and access control for the assistant.
5. Checks on real phones, in Safari and Firefox, and with screen readers.
6. A delay forecast that beats the prediction of the realtime feed itself, shown only after at least 14 days of
   comparison on live data.
7. Signals from a live process, then incidents joined from several sources and checked against train data.
8. The move from DB Timetables to OpenBoards ([ADR-0017](adr/0017-from-timetables-to-openboards.md)).

Later, not planned in detail: buses, trams and U-Bahn at closer zoom levels, full history for foreign trains, light by
time of day, an overlay of railway infrastructure.

## 5. Risks

| Risk | What it would do | Answer |
| --- | --- | --- |
| German open data holds no measured train positions | a train that stands between stations looks wrong | motion plans with dwell detection; the card says where a value comes from |
| The national realtime feed reaches the project through a community mirror | an outage stops the live map | a second feed as fallback and a banner for old data |
| Wrong track in big stations and on four-track lines | trains on the wrong track | a quality gate per shape; a train without a good shape is not drawn |
| Phones are slow with terrain, buildings and thousands of trains | jerky motion | detail by device class; terrain and buildings off on weak devices |
| The vehicle sequence endpoint is not an official API | no exact series for an ICE | a switch, a cache and fleet rules with a stated confidence |
| Public tile services run on donations | no basemap after a launch | own tiles before a launch |
| A statistic of causes could show where people were harmed | harm to the bereaved, imitation | such causes appear only as a neutral class and are never counted per place |
| A source without a stated licence | data that may not be shown | a display class per source, enforced in the API |
| The feed's own forecast leaves little to add | a forecast that only repeats the feed | a forecast that does not win against the feed is not shown |
| Model costs of the assistant on a public site | an emptied budget | access control, caps per user and month, a switch to turn it off |
| One server is one point of failure | downtime and gaps in the recording | backups with a restore drill, alerts |

## 6. Numbers used in the code and the documents

### Requirements

| Id | Requirement |
| --- | --- |
| R-01 | every passenger train in Germany; urban transit is optional |
| R-02, R-03 | English, German and Polish (nine languages today); every screen size, fast |
| R-04 | smooth motion on the track |
| R-05, R-06 | map styles of good quality; trains coloured by category, delay or operator |
| R-07 | the project's own history |
| R-08 | journey search with filters |
| R-09 | delay profile of a train per section |
| R-10, R-11 | as much information per train as the sources give; foreign trains near the border |
| R-12, R-13 | licensed photo, logos and category; accurate 3D models |
| R-14, R-15 | one selection colour; plain interface texts |
| R-16, R-17 | statistics and focus on a Land; a mask and soft bounds around Germany |
| R-18, R-19 | data fit for machine learning; deployable |
| R-22, R-25 | key gating; design chosen from rendered variants |
| R-27, R-28, R-29 | three readers at once; non-commercial and open source; affordable hosting |
| R-30, R-31 | open information around the railway; a signal pipeline with provenance |
| R-32 | forecasts as calibrated chances and ranges |
| R-33 | an assistant that answers from the project's data |
| R-34, R-35, R-36 | marks and boards for every station; journey options; lines explorer and search |
| R-37, R-38 | the second shell; the logo |
| R-39, R-40, R-41 | a hosting comparison; tests and delivery; a small local data budget |

### Work packages

A letter after the number (`WP-12.6a`) names a part of the package. `SP-1` to `SP-6` are the spikes: router, realtime
coverage, shapes, render performance, languages, motion.

| Package | Content |
| --- | --- |
| WP-1.1 to 1.5 | monorepo; local services and first schema; recorder; first trains on a map; design variants |
| WP-2.1 to 2.7 | timetable import; rail graph and shapes; realtime processing; DB interfaces; router; geo base; rollups |
| WP-3.1 to 3.4 | frame format; live service; browser worker and shape packs; drawing by zoom and selection |
| WP-4.1 to 4.7 | design tokens; layout; train and station cards; colour and label modes; map styles and Land focus; languages; search and links |
| WP-5.1 to 5.4 | train model generator; 3D car layer; terrain and buildings; camera flight and Follow |
| WP-6.1 to 6.3 | catalogue; vehicle identification; photos and logos |
| WP-7.1 to 7.6 | backfill; statistics API; statistics views; delay profile per section (a API, b web); forecasts on the card; playback (a server, b web) |
| WP-8.1, 8.2 | journeys API; journey planner |
| WP-9.1 to 9.8 | real phones; accessibility; browser and picture tests; load test; security; legal pages; data status; design review |
| WP-10.1, 11.1 | production stack; boosted delay model |
| WP-12.1 to 12.4 | recorder sources for warnings and water levels; warning cells and weather sites (b railway network sections); warnings; notices, delay causes and lift states |
| WP-12.5 to 12.8 | located incidents; weather per station; effect check against train data; signal and weather routes |
| WP-12.9 to 12.13 | map layers and card notes; model layer; sources that need a permission; free text; retention and freshness |
| WP-13.1 to 13.8 | station tiers; station marks; boards; search; other names of places; lines catalogue; line view; pickers for trains and stations |
| WP-14.0 to 14.10 | design directions; tokens; shell; translucent surfaces; playback bar; delay colours; basemap; icons; logo; reference pictures; design review |
| WP-15.1, 15.2 | journeys route with stop, stay and buffer; planner |
| WP-16.1 to 16.5 | scorer; sample of forecast history; error table of the feed (E1); statistical engine; network outlook |
| WP-16.6 to 16.13 | chance of a change; boosted models; forecast routes; forecast interface; conditions; weekly rebuild (16.12); weather against delay (16.13) |
| WP-17.1 to 17.6 | assistant tools; MCP server; test set; assistant service; chat panel; screen actions |
| WP-17.7 to 17.11 | tools for newer routes; web research; access; evaluation runs; second provider |
| WP-18.0 to 18.6 | live data plane; CI; local checks; budgets in CI; release images; migration safety; nightly runs |
| WP-18.7 to 18.16 | server baseline; retention; backups; delivery; monitoring; edge and identity; optional cloud share; host layout; timers; legal pages |

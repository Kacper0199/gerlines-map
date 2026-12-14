# apps/api

HTTP API of GerLines (Hono on Node 24). Run with `pnpm --filter @gerlines/api dev`; it listens on
`127.0.0.1:${API_PORT:-8787}`.

## Routes

| Route | Purpose |
| --- | --- |
| `GET /api/health` | liveness of the API itself |
| `GET /api/v1/journeys` | journeys between two stops from MOTIS, with category, product and operator filters, ranking and paging (WP-8.1); `geometry=true` adds each leg's route line (WP-8.2); up to two via stops with stays, presets, a transfer buffer, step-free and bicycle switches and `sort=mostReliable` (WP-15.1) |
| `GET /api/v1/journeys/reliability` | punctuality of up to 30 trains (`train=<category>~<number>[~<operator>]`, repeated) over the last 30 Berlin days from the statistics rollups: the share of arrivals less than 6 minutes late with the arrivals, runs and first recorded day, or the reason it is missing; cached 5 minutes; one punctuality lookup per uncached train against the client's 60 a minute (WP-8.2) |
| `GET /api/v1/router/health` | whether MOTIS answers its health endpoint, with the latency; MOTIS is asked at most once per 5 s and every request in that time gets the same answer |
| `GET /api/v1/trains/{id}` | the train detail the live engine keeps in Valkey for a running or recent trip instance (UUID): 404 when unknown, 503 when `VALKEY_URL` is not set or the engine has not confirmed for 30 s; cached 5 s with a strong ETag; 120 a minute per client; `vehicle` and `photo` from the catalogue database within 150 ms each, else null; with `PREDICTION_TABLE` (absolute path to the B1 table of `gerlines-predict table`) and the search index, `forecast` holds the forecast of the stops ahead (the feed's predicted delay with B1's spread where the feed has one, `basis: feed_plus_spread`, else B1, `basis: b1`; D-065), else null ([docs/predictions.md](../../docs/predictions.md), WP-7.5) |
| `GET /api/v1/live/keys/{key}` | the trip instance a live frame key (0 to 4294967295) stands for; cached for an hour; 120 a minute per client |
| `GET /api/v1/search` | stations, trains, lines of today's timetable and places for a typed text (WP-4.7), despite typos, missing umlauts and changed word order (WP-13.4: one typo from four letters, two from six, train numbers exact; ICE lines by their bare number; a shared line name with its operator; [architecture](../../docs/architecture.md) section 9, Search); names of towns, Länder and regions in other languages and spellings find the place and then its stations by tier, with `foundAs` naming the alias as stored, not the text typed (Monachiun gives Monachium) (WP-13.5, `place_alias` from Wikidata, CC0; a region's names lead to its stations, a region is no place of its own; an alias of a town without a station leads to the place alone; a query that finds nothing is asked again without the title words it starts with, Hansestadt Stralsund; the field is additive to v1); each station has a `stopId` for the journeys route: its DHID, else the newest `stop_place` key of the timetable source in `id_map` (DHID-shaped keys first), null when it has none or the key breaks the contract; the index of a new day or timetable version is checked and built in slices of 1,000 records with a turn of the event loop between them (at most about 6 ms a slice and 0.25 s in all on 64,000 records, so other routes keep answering) |
| `GET /api/v1/stations/{id}` | one station of the search index by its stop place id, for a link that names it; 400 `invalid_request` with `issues` for an id that is not a UUID. A station's `lines`, here and in search, are at most 24 chips of the day, of them at most 16 long-distance lines unless the other lines leave places empty, and `linesOmitted` counts the chips (lines) the cap leaves out (additive to v1): a line named with letters and a digit as written (RE1, S 41), a long-distance line DELFI files by number with its trips' product (ICE 41, one chip per product, none without one, none where the train only passes and lets nobody on or off), one chip for a line written with and without a space (IC 56); ordered by category, long distance first, then by name with numbers in numeric order; the sources block names gtfs.de's long-distance timetable where it named a product |
| `GET /api/v1/stats/today`, `/period`, `/trains/{number}`, `/lines/{line}`, `/stations/{id}`, `/lands/{code}` | punctuality, cancellations and delays from the rollups for today, a period of up to 366 days, a train, a line, a station and a Land; 60 a minute per client, 10 for periods over 31 days; [docs/statistics.md](../../docs/statistics.md) (WP-7.2) |
| `GET /api/v1/stats/trains/{number}/segments` | the segment profile of a train number against every train on each segment (R-09, WP-7.4a, [docs/statistics.md](../../docs/statistics.md), Segment profile) |
| `GET /api/v1/stats/rhythm`, `GET /api/v1/stats/stations` | arrivals by hour of each service day for Germany, one Land or one station; the 50 stations with the most stops; both over at most 62 days ([docs/statistics.md](../../docs/statistics.md)) |
| `GET /api/v1/sections/fastest` | the fastest run time between two neighbouring stops that at least three recorded runs reached in the 28 service days up to `at`; null below 20 runs; an observed time, not a speed limit |
| `GET /api/v1/reach` | every station reached by train from one station within `maxMinutes` (15 to 360), by planned times, from MOTIS |
| `GET /api/v1/stations/{id}/warnings`, `GET /api/v1/warnings` | official warnings in force at a station, or by Land or box, as known at `at` ([docs/signals.md](../../docs/signals.md) section 11) |
| `GET /api/v1/stations/{id}/notices`, `GET /api/v1/trains/{id}/notices` | IRIS notices of a station's stops or linked to a train, with the neutral class for causes that involve persons |
| `GET /api/v1/stations/{id}/facilities` | each lift and escalator of a station in its newest state at or before `at` |
| `GET /api/v1/stations/{id}/weather`, `GET /api/v1/stations/{id}/weather/forecast` | one DWD hour measured at the station's site; the DWD MOSMIX_L point forecast, always as of now |
| `GET /api/v1/map/stations/{tier}`, `GET /api/v1/map/warnings`, `GET /api/v1/map/weather`, `GET /api/v1/map/works` | the map layers at an instant: stations of a tier, warning areas, hourly weather at the DWD sites, works and disruptions on the track |
| `GET /api/v1/photos` | every approved vehicle photo with its credit, for the credits page; cached an hour (WP-6.3) |
| `GET /api/v1/photos/{file}` | one stored photo copy by its immutable name (photo id, width class, start of its SHA-256), looked up in the catalogue and never joined into a path; cached a year; 300 a minute per client |
| `GET /api/v1/status` | how fresh each data source of the map is (WP-9.7a): per source its newest recorded payload, the newest payload the live engine folded, the recorder's staleness threshold and a state, and the live engine's frame age (Data status below); one answer per 30 s for all clients; 60 a minute per client |
| `GET /api/v1/weather-delay` | the statements about weather and delay that the method of [docs/weather-delay.md](../../docs/weather-delay.md) allows, from the served artefact under `FORECAST_ARTEFACTS_DIR`, only as far as the model registry's entry allows (WP-16.8a; Forecast artefacts below); 503 `not_configured` without the variable, 200 with `available: false` and a reason when the file is missing, invalid or differs from the registry; cached 5 minutes (30 s while not available); 60 a minute per client |
| `GET /api/v1/forecasts/track-record` | the track record in its present state, collecting: each producer the registry lists as an error table, newest version first, with its state, gates, one sentence and sources, and no score (WP-16.8a) |
| `GET /api/v1/forecasts/models` | the newest version of every forecast producer in the model registry, shown or not: state, gates with results and rules, its one sentence, sources; no score and no artefact, needs no `FORECAST_ARTEFACTS_DIR` |
| `GET /api/v1/stations/{id}/board` | departures or arrivals of a station as known at `at` (default now): timetable rows with the recorded realtime, platform changes, cancellations, added trains, the stops beyond and the end still served, cause classes without texts, each row with its trip instance id; `from` starts the window up to 12 hours before or after `at` with the rows still as known at `at`, `minutes` up to 720, pages by `cursor`; the calls of a station are kept in memory by scheduled hour, so playback and polling read the database only for a new hour; with `BOARDS_OPENBOARDS=1` a board of the present comes from DB OpenBoards, without causes |
| `GET /api/v1/lines`, `/lines/{id}` | the timetable's lines as people know them (RE 1, S 3, ICE 11) with filters, facets and a text search that allows typos, and one line with its directions, stops, distances, simplified track, headway and other runs; routes of one name are one line when they share at least half the stops of the smaller one (long distance: by number) |
| `GET /api/v1/lines/{id}/profile`, `/lines/{id}/trips` | delay change and speed per section between neighbouring stops over up to 31 service days, from 20 observed runs a section (8 for an hour of the day); every trip of the service day with planned times and those known at `at` per stop |
| `GET /api/v1/stats/day-ribbon?date=` | per quarter hour of a Berlin day up to `at`: the trains under way, those with recorded times and those at least 6 minutes late, with the marks of the day (DWD warnings of a kind and level beginning and ending, up to three hours in which the late share rose fastest); null where no nationwide feed was recorded. A day is read once and kept; its database role also needs `rt_payload`, `signal_payload`, `warning_version` and `warning_text_shown` |
| `GET /api/v1/trains/running`, `GET /api/v1/stations` | the trains running at `at` and the stations of the timetable, with filters, facets and pages; an answer for the next minute is prepared while one is served |
| `GET /api/v1/forecasts/outlook` | the network's day ahead ([docs/forecasting.md](../../docs/forecasting.md) section 15.1): per entity (Germany, long-distance, regional, S-Bahn) as it stood for the instant `at` (ISO with an offset, else now): the origin is the newest observed day complete before it, the fan is the one made from that day for the horizons whose gates passed (`today` one day ahead of a fresh origin, `tomorrow` two), the other horizons are listed with their gates, and the history of outcomes ends at the origin, each day with the forecast made the day before where one exists; `tomorrow` says whether the day after the instant has a forecast that may be shown (`beyond_series`, `before_series`, `not_shown`); 400 `invalid_at`; served from the file the registry pins, `available: false` with `not_shown`, `artefact_missing`, `artefact_invalid` or `registry_mismatch` otherwise; 503 `not_configured` without `FORECAST_ARTEFACTS_DIR`; cached 5 minutes (30 s while not available); 60 a minute per client, as every route of this group |
| `GET /api/v1/forecasts/disruption-durations` | how long trains at a station keep reporting a delay cause (section 15.2): per class shown a description of completed runs of three or more trains (the runs counted, the quantiles of their length, the survival curve); `afterThirdTrain` (the chance, read when the third train of a run has passed, that it is over within 60 more minutes, judged at the other stations `thirdTrain` names) for the classes that passed that reading, null for the others; `decay` null, withdrawn; the judged classes not shown with their gates and no number; the neutral class only under `notShownByRule` |
| `GET /api/v1/forecasts/transfer` | transfer success by planned minutes, train kinds and station size (section 15.3): the table, and with `planned`, `from`, `to` and one of `size` or `station` the answer to one question (`outside_slack`, `not_shown`); 400 `invalid_query`; a chance is served in the 200 cells that passed on both tests (section 15.8) |
| `GET /api/v1/forecasts/punctuality`, `GET /api/v1/forecasts/punctuality/lines` | the punctuality grid of one station (`station`, an EVA) or one line (`line`, a key of the lines route) by weekday, hour and kind of train, from its shard under the index's sha256 (section 15.4); 404 `unknown_entity`, 400 `invalid_query`; today `available: false`, `not_shown`: the grid failed its gates |
| `GET /api/v1/openapi.json` | OpenAPI 3.1 of every route in this table, with the answers built from their zod schemas; cached 5 minutes. `src/search/openapi.test.ts` fails when the app registers a route the document lacks, or the document names a route the app does not register |

### Data status

`GET /api/v1/status`, behind the live bar's status dot (`src/status/`, schema `@gerlines/schema/status`).

- **Sources.** One entry per source of the map as a viewer sees it (`src/status/feeds.ts`): the DELFI timetable,
  DELFI realtime (Mobilithek and the traines.eu mirror together), gtfs.de realtime, DB IRIS (every
  `db-iris-fchg-*` station source) and the neighbours (OVapi, NMBS SNCB, SNCF, opentransportdata.swiss, CZPTT,
  PKP Intercity, mkuran.pl), each with the provider's name, the country and a kind (`timetable`, `realtime`,
  `iris`, `neighbours`).
- **Source of truth.** The rows the recorder writes, read only: `recordedAt` is the newest `raw_object.observed_at`
  of the entry's recorder sources (an unchanged or not modified answer stores no row, so it can trail the
  recorder's last success by one period; a timetable by days), and a running `record` run in `ingest_run` says
  the recorder fetches it now. From Valkey: `dataTime` is the newest payload of those sources the live engine
  folded (`live:detail:feeds`, as on the train card), the frame age is the age of its last confirmed tick
  (`live:detail:confirmed`). Recorder status files are not read: the API does not have the recordings in
  production.
- **States.** `ok` within the threshold; `stale` past it, or when the map's payload is older than it; `down` after
  an hour without a new payload (or three thresholds, if longer) or without a running record run; `not_recorded`
  without any stored payload (DB IRIS while the recorder's lane is off). Thresholds are the recorder's
  (`recorder status`, 300 to 1200 s; DB IRIS 540 s); timetables have none and are `ok` while they are fetched. The
  live engine is stale after 30 s, down after 15 min or without a confirmation, `not_recorded` when Valkey is not
  set or does not answer. A crashed recorder leaves its run `running` (no heartbeat, `finished_at` stays null), so
  its feeds read stale past their threshold and down after an hour without a stored payload; a timetable, which has
  no threshold, stays `ok`.
- **The popover** (`apps/web/src/status/`) measures the live line from the viewer's own map first: the wall time of
  the newest live head that moved the time on, from the live worker. So it holds with `LIVE_DETAIL=0`, when the
  engine writes no `live:detail:confirmed` and this route says the engine is down, and it is as old as the frame now.
  Without such a head (a replay, none yet) it takes `frameAgeSeconds` plus the answer's age, 30 s less `max-age`
  plus a CDN's `Age`, plus the time since it arrived; the request skips the browser cache. Map times per source need
  the engine's details: without a confirmation the rows leave them out instead of saying Not on the map.
- **Caching and errors.** One read per 30 s shared by all requests (`Cache-Control: public, max-age` with the
  seconds left), about 8 ms on `gerlines` (11 source rows by the `(source_id, observed_at)` index). 503
  `not_configured` without a database; 503 `status_unavailable` while the rows cannot be read: a failed read is held
  for its 30 s like an answer, so a slow or stopped database gets one read per 30 s, and `Retry-After` names the
  seconds left; a Valkey failure only empties the live fields. Answers and logs carry no address,
  path or key of a store (logs name the error class only).

### `GET /api/v1/journeys`

| Parameter | Meaning |
| --- | --- |
| `from`, `to` | DELFI stop ids without the dataset tag, the `stopId` of a search answer: a DHID such as `de:11000:900003201`, or the feed's own id of a station without one such as `ch:1:sloid:10` |
| `time` | ISO 8601 with an offset, `Z` (`2026-10-27T06:00:00Z`) or a numeric one with the plus encoded as `%2B` (`2026-10-27T07:00:00%2B01:00`); a plus sent unencoded arrives as a space and is read back as the offset sign; now when left out |
| `arriveBy` | `true` or `false` (default) |
| `categories` | comma list of `hsr`, `ld`, `night`, `rfast`, `reg`, `sbahn`, `urban`, `bus`, `other`; all when left out |
| `exclude` | comma list of `ic`, `flx`: long-distance products to leave out |
| `operators` | comma list of up to 5 operator names; every leg must run with one of them |
| `avoidOperators` | comma list of up to 5 operator names no leg may run with |
| `maxChanges` | 0 to 8, sent to MOTIS as `maxTransfers`; 0 means direct trains only |
| `sort` | `fastest`, `fewestChanges`, `earliestArrival` (default), `latestDeparture` (default with `arriveBy=true`) or `mostReliable` (journeys v2) |
| `results` | 1 to 10 (default 5): at least this many journeys wanted after the filters, when the router has them; a minimum, not a cap: the answer holds every journey of the pages searched that passes the filters, so a filtered search can answer a dozen journeys for `results=1` |
| `cursor` | `earlierCursor` or `laterCursor` of a previous answer (`EARLIER\|<digits>` or `LATER\|<digits>`), with the same other parameters |
| `via` | journeys v2: comma list of one or two stop ids, validated like `from` and `to`, different from each other and from `from` and `to`; the journey passes them in this order |
| `viaStay` | journeys v2: comma list of minutes, one per via stop, 0 to 720 each and at most 720 together; 0 (the default) also lets the journey stay in the train |
| `preset` | journeys v2: `all`, `regional` or `fast` |
| `transferBuffer` | journeys v2: `0`, `5` or `10` minutes added to every change (MOTIS `additionalTransferTime`) |
| `stepFree` | journeys v2: `true` asks for the wheelchair walking profile; no promise of a step-free journey (below) |
| `bikes` | journeys v2: `true` keeps journeys whose every train carries bicycles by the timetable (below) |

The categories become MOTIS `transitModes`; without `categories`, or with all nine, the API sends no
`transitModes` and MOTIS searches every mode. `FUNICULAR` is asked for with `urban` (route type 7) and with `other`
(route types 1400 and up); the deprecated `METRO` is never sent. The API asks with `joinInterlinedLegs=false`, so each
trip of a stay-seated run is its own leg with its own route type, and a later leg of the run has `staySeated: true`.
Every leg's category comes from its GTFS route type in the enriched
feed (our own rules, D-025) and, for route type 106, the line name (`rfast` for RE, IRE, MEX, FEX and the other
prefixes of `pipelines/static_import`), never from the MOTIS mode alone: MOTIS reports one class for a whole
stay-seated run. A journey with any leg outside the chosen categories or products is removed and counted in
`removedByFilter`. When `rfast` and `reg` are split, or a product is excluded while `ld` is chosen, the API asks MOTIS for 12
instead of 5 itineraries first. With a `cursor`, `query.time` is `null` (MOTIS pages from the cursor, not a time).
A transit leg's `run` names the train's trip instance (the id of `GET /api/v1/trains/{id}`) with its planned first
departure and last arrival, read from the MOTIS trip id (service date and DELFI trip key) through the search index;
it is null when the index does not hold that service day, and when the index's run under that trip key does not start
at the trip id's first departure, does not hold the leg's planned departure or carries another train number:
DELFI trip ids belong to one feed version, and after a rollover the index may load a newer version than MOTIS routes
on until MOTIS is reimported, so a reused id must not link another train.

An operator name matches when a word of the operator's name starts with it, ignoring case and accents (`DB` matches
`DB Regio AG Bayern` but not `ODEG`, `Flix` matches `FlixTrain-de` and `FlixBus-de`, `Osterreichische` matches
`Österreichische Bundesbahnen`). A leg without an operator fails `operators` and passes `avoidOperators`. Operator
filters, like the RE against RB split, are post-filters: MOTIS cannot apply them, so the API asks for 12 itineraries.
They only see the journeys MOTIS finds optimal for the chosen categories: between München and Augsburg with all
categories MOTIS answers ICE and IC only, so `operators=Arverio` finds nothing there unless `categories` is narrowed to
regional trains.

Fill-up: when fewer than `results` journeys pass the filters, the API follows `laterCursor` (or `earlierCursor` with
`arriveBy=true` or an `EARLIER` cursor) and searches the next page with the same query, at most three MOTIS calls per
request and none started after 4 s. Each fill-up page may take only what is left of the 4 s (at least 1 s, never more
than the 20 s plan timeout), so a late page cannot hold one of the six router slots for long; a page that runs out of
time counts like a failing one. Journeys seen on an earlier page are dropped. The answer's cursors are those of
the outermost pages searched, so the next request continues where this one stopped. A failing later page (busy,
unavailable, rejected, timed out) ends the search with what was found and `partial: true`.

Ranking: the journeys are ordered by `sort`, each order breaking ties by the other criteria and finally by `id`, so it
is total. `tags` names the criteria on which a journey is the best of the answer (each criterion tags one journey).
`id` is 16 hex digits of a SHA-256 over the trips, stops and times of the legs: the same journey keeps its id across
pages and sorts.

Answers: 200 with the `JourneysResponse` contract of `@gerlines/schema/journeys`: `query` (the parsed query, `time`
`null` with a cursor), `journeys` (id, times, transfers, categories, operators, tags, legs with category, line, trip
number, `product`, operator, stop ids, times, realtime flag, `staySeated`), `removedByFilter` with `removedBy` per reason
(`category`, `product`, `operator`; a journey counts once, by the first reason in that order), `routerCalls`, `partial`,
`earlierCursor` and `laterCursor`. Errors: 400 `invalid_request` with `issues`; 404 `stop_not_found`; 422
`router_rejected` (for example a time outside the timetable); 429 `rate_limited` with `Retry-After` after 30 requests per
client and minute (client address as in [Clients and limits](#clients-and-limits)); 503 `router_unavailable` or `not_configured`;
503 `router_busy` with `Retry-After: 1` when 6 MOTIS calls are already in flight (each page of a fill-up is one call).
When MOTIS answers 404 naming the origin or destination (a station the importer built from platform ids, without a
stops.txt row), the request is asked again once per side with a platform row of that station, and those calls count
toward the three; `stop_not_found` comes only after that retry, and the retry can answer `router_busy`.
404 and 422 carry a fixed `message` per code; the router's own text goes only to the server log. Every answer is
`Cache-Control: no-store`.

A transit leg's `product` (additive to v1; absent from older answers) is the product its train runs as, as the train
detail names it: the product of its timetable trip (`trip_product`, from DELFI's route names and numbers or from
gtfs.de's long-distance timetable), read from the leg's own run in the search index or, for a day the index does not
hold, from the same trip key of the index's version when the train number and the first departure of the trip id
agree; else the product the line's name starts with (FEX, S of S2); `null` when neither names one. It is never taken
from the category alone. A product read from the index names the index's timetable, and gtfs.de's beside it where that
named the product, in the answer's sources block.

Journeys v2 (WP-15.1). Every new parameter is optional, and a query without them answers as before apart from the
fields added to every v1 answer since (the sources block and each transit leg's `product`):
`src/journeys/compat.test.ts` pins 17 such queries by the SHA-256 of the body without those additions and every MOTIS
URL, and checks the additions on their own. The new fields of the answer appear only when the query uses them.

- **Via stops.** `via` and `viaStay` go to MOTIS as `via` and `viaMinimumStay` (one stay per via stop, 0 when left
  out). Each journey then carries `via`: per via stop the asked `stopId`, `minimumStayS`, `found`, `matchedBy`,
  `visitedStopId` (the journey's stop matched), the stop `name`, `arrival` there, `departure` of the next train,
  `stayS` and `inTrain` (the journey stays in the train, allowed with a stay of 0: then arrival and departure are the
  train's own at that stop). The points looked at, in order: the first train's boarding stop (reached on foot from
  the origin), every stop a train calls at, every change (arriving and departing stop, a walk between them; times
  from the stop that matched), and the last train's alighting stop (left on foot). A stop matches with `matchedBy:
  "stop"` when its own or parent id is the asked or routed id or lies under it in the DHID tree (`_G` ids read as
  their stop: MOTIS waits a stay at Erfurt Hbf's FlixTrain stop `de:16051:8010101_G`), with `"station"` when the
  search index gives both the same station (`SearchIndex.stationIdOfStop`), and with `"name"` on the display name
  alone, tried only when nothing matched by id or station and never when the search knows two different stations; a
  client should show a name match as such. Of the matching points the first that keeps the stay is taken, else the
  first; a via stop no stop matches is `found: false` with the rest null. A via station the router does not hold is asked again with a
  routable row, like origin and destination, within the three router calls. The stay cap of 12 hours, each and in sum,
  keeps a search to one travel day: measured on the local router, one via stop costs 0.4 s with a stay of 0, 1.3 s with
  60 minutes, 1.6 s with 720 minutes, and two stays of 720 minutes 4.6 s; a longer trip with a night at B is two
  searches. `query` echoes `via` and the `viaStay` used. A `cursor` request must repeat the via stops. Because a via
  search takes the router 2 to 12 times as long, it costs the client's journeys budget 1 plus 1 per via stop, plus 1
  when the stays sum to more than 120 minutes (2 to 4 of the 30 a minute; over budget 429 `rate_limited`), and its
  router call gives up after 8 s instead of 20 s.
- **Presets.** Rules over train categories, not fare rules: a preset says nothing about which ticket a journey
  needs. `regional` leaves `hsr`, `ld` and `night` out of the categories (also out of chosen ones; a query whose
  categories are all three is 400) and drops the MOTIS class `COACH` (route types 200 to 209) from `transitModes` and
  every leg, since the `bus` category holds coach lines too (measured: without that, Berlin to München answered coach
  lines via Prague; on feed 2026-11-02 all 287 route type 201 routes are one coach operator's). `fast` searches with
  12 itineraries and keeps the journeys that ride a `hsr` or `ld` train for at least one leg, however short, when the
  answer has any, counting the others in `removedBy.preset` and `removedByFilter`; with none it keeps all. `all`
  changes nothing.
- **Transfer buffer.** Sent only when above 0; MOTIS adds it to its own minimum change time (Bremen to Hamburg: the
  smallest change went from 13 to 23 minutes with 10).
- **Step-free and bicycles** are off unless the server lists them in `JOURNEY_EXPERIMENTAL_OPTIONS` (comma list of
  `bikes`, `stepFree`; empty by default, an unknown name stops the start). While off, `bikes=true` or `stepFree=true`
  answers 400 `option_unavailable` with `options`: per refused option its `reason` code (`bike_flags_sparse`,
  `no_step_free_data`) and the reason in words; the router is not asked, and an option sent as `false` asks for
  nothing. The DELFI feed of 2026-11-02 marks no rail trip as wheelchair accessible and 16 % of rail trips (22,789
  of 141,536) as carrying bicycles, and the router counts an unmarked trip as not carrying them: `bikes=true` found no
  journey on the four pairs tried, and `stepFree=true` answered the same journeys as without it, so either answer
  would read missing data as a negative or as a promise. Where the server allows one, an answer that used it carries
  `notices`: per option the same `reason` code and what the timetable lacks in words (trains carrying bicycles
  without a mark are missing; the journeys are not known to be step-free).
- **Realtime (`at`).** The router plans on the timetable alone. With the boards' database configured, each leg is joined
  to the trip instance of its service day by the board rule (`src/boards/identity.ts`: train number and planned time
  within a minute, here at both stations, and the same kind of train) and gets the times known at `at` (now when left
  out): departure, arrival, platforms, cancelled, product, run and `live` (source, `knownAt`, delays). `live: null` is the
  timetable only. One timetable read per service day for all legs, then their histories together. `realtime` says how
  many legs it covers, or `unavailable` after 2.5 s. A journey with a cancelled train or a missed change
  (`@gerlines/schema/connection`) earns no tag.
- **Replacement buses.** `replacementBuses=true` adds journeys with buses that run in place of trains, found by one more
  router search beside the first page and marked `replacementBus` on the leg; ordinary buses and coaches stay out when
  `categories` leaves out `bus`. The feed does not mark them, so the line's name and operator decide
  (`src/router/replacement-bus.ts`). Not with via stops.
- **Most reliable.** Each journey gets `reliability`: the share of arrivals less than 6 minutes late of its least
  punctual train with at least 5 recorded runs (`punctual6`, `runs`, `legIndex`, `unrated` trains), or `missing` with
  the first train's reason or `few_runs`. Fully rated journeys (`unrated` 0) come first, then partly rated ones (a
  train without a record could be the weak one), then those without a rating; within each, the higher share first,
  then fewer unrated trains, then the default order. The trains are read like `GET /api/v1/journeys/reliability` (same cache, read gate and per-client
  budget of 60, one per uncached train, at most 30 trains, the first 30 in the default order), one at a time within
  2 s in all and only while the client waits (the request's abort signal). A train past that cap or not read by the
  deadline answers `not_read`; when the budget, the gate or the statistics refuse, every journey answers
  `unavailable` and the default order holds. After the deadline no read starts and the answer does not wait; a read
  already running keeps its three statistics slots until the database answers, since the statistics service cannot
  cancel a statement (bounded by its 10 s statement timeout), and its answer fills the cache. Measured on the
  statistics copy (hsr, ld and night rollups of November 2025, 1,025 train numbers) with the trains
  of the recorded answers, 7 rounds each with a cold API cache (`scripts/time-most-reliable.mjs`): 10 trains median
  27 ms, worst 66 ms; 20 trains 51 and 54 ms; 30 trains 74 and 85 ms; about 3 ms a train, every train read within
  the deadline. `tags` keep their four criteria.

Example: `GET /api/v1/journeys?from=de:11000:900003201&to=de:09162:100&time=2026-11-17T06:00:00Z&via=de:16051:8010101&viaStay=60`
answers five journeys that change at Erfurt Hbf, the first with
`"via":[{"stopId":"de:16051:8010101","minimumStayS":3600,"found":true,"name":"Erfurt Hbf","arrival":"2026-11-17T08:33:00Z","departure":"2026-11-17T10:14:00Z","stayS":6060,"inTrain":false}]`.

## Configuration

Each part of the API starts only with its settings; without them its routes answer 503 `not_configured` (or the
detail keeps the field null) and the server says so once at start.

| Variable | Enables |
| --- | --- |
| `ROUTER_BASE_URL` (`ROUTER_DATASET_TAG`, default `de-DELFI`), `APP_NAME`, `APP_CONTACT` | journeys and router health |
| `JOURNEY_EXPERIMENTAL_OPTIONS` (comma list of `bikes`, `stepFree`; empty by default) | the journeys options without enough timetable data; unlisted they answer 400 `option_unavailable` |
| `SEARCH_DATABASE_URL`, `SEARCH_PLACES_FILE` | search and stations; the forecast reads stop names and EVA numbers from this index |
| `STATS_DATABASE_URL` (falls back to `SEARCH_DATABASE_URL`) | statistics, the segment profile and journey punctuality |
| `STATUS_DATABASE_URL` (falls back to `STATS_DATABASE_URL`, then `SEARCH_DATABASE_URL`) | the data status; a read-only role on the database the recorder writes is enough, and its connections open with `default_transaction_read_only=on` whichever role they use |
| `BOARDS_DATABASE_URL` (falls back to `SEARCH_DATABASE_URL`, then `STATS_DATABASE_URL`) | boards, lines and pickers, read only; `BOARDS_WARM_AT` (ISO 8601 instant, default now) names the moment whose first answers are prepared at start |
| `BOARDS_OPENBOARDS=1` with `DB_CLIENT_ID`, `DB_API_KEY`, `APP_NAME`, `APP_CONTACT` | boards of the present from DB OpenBoards, one request per list, station and minute for everybody, of one fixed window that each answer is cut from, and at most 120 HTTP requests a minute in all; the database board for a window above 60 minutes, past that budget and when DB does not answer within 4 s |
| `VALKEY_URL` | the train detail and live keys the engine writes; the live engine's frame age and map times in the data status |
| `VEHICLE_DATABASE_URL` (`VEHICLE_SEQUENCE_ENABLED=1` for the bahn.de coach sequence) | `vehicle` in the train detail |
| `PHOTO_DIR` (absolute path) with `VEHICLE_DATABASE_URL` | the photo routes and `photo` in the train detail |
| `PREDICTION_TABLE` (absolute path) | `forecast` in the train detail |
| `FORECAST_ARTEFACTS_DIR` (absolute path, need not exist at start) | the weather-delay route (Forecast artefacts below); the track record needs no setting |
| `API_TRUSTED_PROXIES`, `API_CLOUDFLARE_RANGES` | the client address behind a proxy (Clients and limits) |
| `API_HOST`, `API_PORT` | listening address (default `127.0.0.1`, `0.0.0.0` in the production container), port |

`.env.example` (root) lists most of them; `VALKEY_URL`, `VEHICLE_DATABASE_URL`, `VEHICLE_SEQUENCE_ENABLED`,
`PHOTO_DIR` and `ROUTER_DATASET_TAG` are read by the code but not listed there yet.

The statistics role reads only; beside the rollups it needs `SELECT` on `stat_stop`, `stat_segment`,
`trip_instance`, `stop_place_land`, `feed_version`, `source`, `stop_place_display_name` and `ingest_run`, and on
`_timescaledb_catalog.continuous_agg`, `_timescaledb_catalog.continuous_aggs_hypertable_invalidation_log` and
`_timescaledb_catalog.continuous_aggs_materialization_invalidation_log` for the settled marker of the sources blocks
(`STATS_READ_GRANTS`). The API checks them once at start and names in its log every one it may not read. Without
`ingest_run` or the logs that part of the marker stays unknown: held days count as not stale and are read again after
a day at the latest.

### Forecast artefacts and the model registry

The model registry (`packages/schema/src/model-registry.json`, read through `@gerlines/schema/model-registry-file`)
is the only place a forecast route learns whether anything of a producer may be shown. Each entry names its artefact
by a path below `FORECAST_ARTEFACTS_DIR` and by the sha256 of the file itself; the route serves a file only when its
bytes have that sha256, its format and evidence match the entry and, for statements, its statement ids equal the
entry's list. For one producer **the newest version in the registry wins**: the weather route reads the entry of
`weather-delay` with the highest version, and the track record lists every version, newest first. So a registry
entry and its artefact go out together: a deploy that brings a new version's entry before its file is in place, or a
file before its entry, answers `available: false` (`artefact_missing` or `registry_mismatch`) until both are there,
and the earlier version's statements are not served in the meantime. Write the artefact with `gerlines-weather
statements --out data/weather --target <FORECAST_ARTEFACTS_DIR>/weather-delay/v<version>` ([pipelines/weather
README](../../pipelines/weather/README.md)); the file is replaced by a rename, so a running server reads the old or
the new bytes, never a half-written file, and reads it again only when it changes.

## Clients and limits

Every limit counts per client in the memory of one API process (`src/limits.ts`, `src/client-limit.ts`); the per-IP
limit at the edge stays the outer guard.

- **Client address.** A socket peer outside `API_TRUSTED_PROXIES` is the client. Behind a trusted peer (Caddy) the
  rightmost `X-Forwarded-For` hop that is not itself a trusted proxy is the client. `CF-Connecting-IP` counts only when
  that hop, or the socket peer, is in `API_CLOUDFLARE_RANGES` (the ranges of https://www.cloudflare.com/ips/), so a
  visitor who reaches the origin directly cannot pick its own key by sending the header.
- **Key.** An IPv4 address as it is, an IPv6 address by its /64. When a limiter holds 50,000 keys, a new key is counted
  in an overflow table by its /48 (IPv4 as it is) under four times the limit, so one network that fills the table
  locks out only itself. When the overflow table holds 50,000 keys too, a newcomer is counted in a network table by
  its IPv6 /32 or IPv4 /16 under four times the limit, so one provider that fills both tables locks out only itself;
  only when the network table holds 10,000 keys as well do newcomers share one window. A full limiter (110,000
  windows) holds about 16 MB of heap and drops them in about 15 ms once they expire (measured on an M1 Pro with
  Node 24), so the ten limiters of one process hold at most about 165 MB; the edge limit keeps them far
  from full.
- **Per minute.** Search and stations 120, statistics 60 (10 more for periods over 31 days), journeys 30 (a via
  search costs 2 to 4), punctuality lookups 60 (one per uncached train number), train details 120, live keys 120,
  data status 60, photo files 300.
- **Journeys in flight.** Each client key may have 3 journeys requests running at once (3, since people behind one
  IPv4 address share a key), each making one MOTIS call at a time; a fourth answers 429 `client_busy` with
  `Retry-After: 1`. An IPv6 /48 may also have only 3 in flight over all its /64 keys (`aggregateKey`), so a host
  with a routed prefix cannot take every MOTIS slot; an IPv4 address keeps its own 3. A request whose client goes
  away ends its MOTIS call and gives its turn back. The planner aborts
  a superseded search's request and answers `client_busy` with one retry after `Retry-After`, showing the busy
  message only when that retry is busy too.
- **Gates.** At most 6 statistics queries at once over the statistics and punctuality routes, as many as the pool has
  connections: each read takes the queries it runs at once (network 6, Land 5, station 4, train and line 3), a
  punctuality request reads one train at a time and so holds at most 3 (503 `stats_unavailable` with
  `Retry-After: 5` past them; the pool waits at most 2 s for a connection; a failing read is logged at most once a
  minute with the count of the lines held back), 6 MOTIS calls, 4 vehicle identity reads (a detail past them answers
  with `vehicle: null`). Each client, an IPv6 /48 or an IPv4 address, may cause at most 30 bahn.de coach sequence
  calls an hour (`VEHICLE_SEQUENCE_ENABLED=1` only).
- **Reach calls.** The router runs at most 2 reach calls at once, one per client key or IPv6 /48, and each reach gets
  one router timeout (10 s) for all its calls together. A client that finds both calls taken waits in a first come
  first served line of 2 for at most 11 s, so it is served before a client whose call just ended asks again; past the
  line, at the end of the wait or when it goes away it gets 503 `router_busy` with `Retry-After: 1` and the router is
  not asked (`src/reach/turns.ts`).
- **Deadlines.** Every route has a deadline (`src/route-deadlines.ts`): the sum of its own waits (a turn in a read
  gate, a pooled connection, a statement, a router call) and 5 s, at most 34 s (boards). A HEAD request counts as its
  GET. Past it the request answers 503 `deadline_passed` with a Retry-After of at least 5 s and at least the longest
  single wait the route may still hold, the request's signal aborts (a statistics or punctuality read still waiting
  in line then leaves it), an error the route throws later is not logged, and the route is logged at most once a
  minute. The route test resolves a concrete path of every entry and fails for a route without one. A read in line
  that several requests share leaves only when all of them have given up. Inside it, `GET /journeys/reliability`
  stops after 10 s with 503 `stats_unavailable`, `sort=mostReliable` after 2 s; a read already running keeps its
  slots until its statement ends (10 s statement timeout).
- With `NODE_ENV=production` the server refuses to start unless `APP_NAME`, `APP_CONTACT`, `API_TRUSTED_PROXIES` and
  `API_CLOUDFLARE_RANGES` are set, and refuses an entry of either list with a prefix shorter than /8 (IPv4) or /16
  (IPv6): without them every visitor would share the edge's limiter key, or could forge `X-Forwarded-For` or
  `CF-Connecting-IP` (`checkProductionSettings`
  in `src/config.ts`; the production stack in [docs/runbooks/deploy.md](../../docs/runbooks/deploy.md)).

## Tests

`pnpm --filter @gerlines/api test` runs over recorded MOTIS answers in `test/fixtures/motis-plan-*.json` (made with
`scripts/record-router-fixture.mjs`, geometry dropped). Of the journeys v2 answers (via, presets, buffer, step-free,
bicycles; recorded for 2026-11-17 on run `rail-2026-11-02b`) only `motis-plan-berlin-muenchen-via-erfurt-0.json`
keeps each leg's intermediate stops, which locate a via stop the journey passes in the train (the recording script
drops them); `node scripts/trim-plan-fixture.mjs <fixture>...` leaves them out of a fixture that does not need them. `src/journeys/live.integration.test.ts` (12 tests: every filter, each sort, paging, fill-up, `maxChanges`, `arriveBy`) and
`src/journeys/via.integration.test.ts` (20 scripted via queries; `VIA_RUN_OUT=<file>` writes their table) run only when
`ROUTER_BASE_URL`, `APP_NAME` and `APP_CONTACT` are set and the router is up; they ask for the next Tuesday 07:00
Berlin time and skip with a reason when that day is outside the loaded timetable.

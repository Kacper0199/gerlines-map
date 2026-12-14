# Decisions

Short records of the project decisions that the code and the documents cite as `D-0NN`. Decisions with a longer
context and their consequences are ADRs in [adr/](adr/). Each entry states what was decided, not how it was reached.

- **D-003** Design scope. The interface is designed as a product for web on phone, tablet, desktop and large
  screens; [DESIGN.md](../DESIGN.md) at the project root is the single source of truth for design decisions.
- **D-004** Key gating. Every API that needs a key is listed in [KEYS.md](KEYS.md) with where to get it and its
  environment variable; work against it starts only after the key is in `.env` and `scripts/check-keys.sh` passes.
- **D-008** Third-party screenshots stay local. `design/references/` is git-ignored: screenshots of other sites are a
  local design record and are not published.
- **D-012** pnpm 11. The repository pins pnpm 11.28.8; pnpm 12 follows once it works in every supported development
  setup.
- **D-017** Motion kernel. `packages/geo` is the motion kernel of the browser worker and the reference for the
  server's motion plans: square-root limited catch-up and a feasibility floor with counted adjustments, all along the
  matched shape in arc length ([ADR-0001](adr/0001-computed-positions-on-matched-track.md)).
- **D-018** Rendering tiers. The level-of-detail thresholds of [architecture.md](architecture.md) section 8.2 hold
  with count caps: dots and icons 15,000, slices 1,500, 3D cars for 300 trains with a hard cap of 600. The worker
  advances trains in view plus a margin every frame and the rest at a lower rate.
- **D-022** Messages with Paraglide. Paraglide JS 2 (pinned) compiles the messages of English, German, Czech, Danish, Spanish, French, Italian, Dutch and Polish; the
  generated `src/paraglide/` is not committed and is built by the `@gerlines/i18n#compile` task; `changeLocale` is
  the only language switch.
- **D-024** MOTIS configuration. The journey planner runs MOTIS 2.11.4 on DELFI plus a rail-only OSM extract, with
  `route_shapes` for rail, no tiles and no geocoding, the timetable to the feed end and the dataset key `de-DELFI`;
  journeys are searched from station to station.
- **D-025** Versioned timetable. Timetable tables are keyed by feed version and GTFS key and loaded in one
  transaction per version; a reload replaces a version, deletes cascade, an advisory lock guards each source, and the
  stop counts and first and last times of every trip are reconciled in SQL before the commit.
- **D-027** Recorder storage. The recorder stores every payload byte for byte, per source and UTC hour, as zstd
  frames with a sidecar line per object; the files are the source of truth and the database (`raw_object`,
  `raw_object_segment`) is an index of them.
- **D-028** Shape method. Shapes come from MOTIS `route_shapes` and from pfaedle (`-m rail`) for each trip pattern;
  MOTIS is the primary method (domestic stop distance p95 23 m against 48 m). D-037 refines the fallback.
- **D-037** Per-pattern fallback. A pattern whose shape from its group's method fails the quality gate takes the
  other method's shape when that one passes; only when both fail is the pattern marked `low_quality`.
- **D-038** Trains without a usable shape. Trains whose pattern has no usable shape are not drawn and are counted as
  having no track geometry in the legend; fully cancelled trains stay out of the live frames but remain in search
  and on the train card.
- **D-039** Liveries on 3D cars. Every 3D car wears its sourced livery, or the neutral vehicle palette when none is
  sourced, never the category colour as a made-up livery; a roof band on each car carries the active colour mode
  (category by default, delay or operator).
- **D-040** Realtime ingest. Realtime feeds are decoded by our own GTFS-RT reader with limits, adapted per source
  into canonical events, matched to trips by id, by stops and times or by train numbers, and folded into
  `stop_event`, `stop_event_forecast`, `segment_obs`, `event` and `rt_payload`. Service dates are in Europe/Berlin,
  and a delay earlier than minus 30 minutes counts as no data.
- **D-041** Realtime sources. A live IRIS poller covers long-distance trains from a greedy station cover within the
  API's rate limit; the official Mobilithek DELFI GTFS-RT is the primary DELFI realtime source, with the community
  mirror as fallback; long-distance history comes from Bahn-Vorhersage, piebro and our own recordings.
- **D-045** Car triangle budget. A 3D car may use up to 6,000 triangles at LOD0, 1,200 at LOD1 and 300 at LOD2.
- **D-048** One unexplained turn. A matched shape whose only fault is a single unexplained turn is kept, with the
  turn cut to a chord where every stop stays near the line, and flagged for review: drawing a running train as a
  straight line is worse than one wrong turn.
- **D-051** ICE 50 at the Breckenheim junction. Matched shapes of ICE 50 turned at the Breckenheim junction, which
  has no platforms and where no train reverses (the Wallauer Spange is planned, not built). The leg is rerouted on
  our own rail graph instead of raising pfaedle's turn penalty for the whole run.
- **D-053** Lamps on train fronts. Each lamp cluster is one filled component placed where the photo shows it; the
  white lens is filled and dominant, a small dark unlit red lens appears only where the real cluster has one, and
  there is no rim stroke (a hairline edge up to 1.5 cm is allowed round a white lens on a white body). Which lamps are
  lit is a renderer state, not part of the model colours.
- **D-055** Cars at a shape's ends. A train is drawn as 3D cars only when its whole consist lies on the shape,
  otherwise as its chevron. Later, shapes are extended along the matched track beyond the first and the last stop
  (about 400 m) so that trains standing at a terminus show as cars; a straight extension off the track is rejected
  ([ADR-0001](adr/0001-computed-positions-on-matched-track.md)).
- **D-057** Address state. The address holds the train, station, land and map view through the History API
  (`replaceState` for camera moves, `pushState` for new selections), without a router; the search index lives in
  memory per Berlin service day.
- **D-060** Vehicle identification. Line rules name a series with a confidence of 0.3 to 0.9 and do not fall back to
  a weaker layer that could name a series the line source excludes; the bahn.de coach sequence adapter stays off by
  default.
- **D-065** Forecast on the card. Where the live feed predicts a delay for a later stop, the card shows that
  prediction with an upper bound (8 in 10 under) from our model's spread; our model's own expected value shows only
  where the feed has none. On a replay of 313,863 stop pairs the feed's prediction was the closer one.
- **D-067** Straight links across borders. Where the rail graph has no matched geometry for a cross-border link, the
  pattern keeps a straight link between the two stops; trains still move along it in arc length, but that shape is
  not the track. This is a known deviation from requirement R-04, closed once the neighbouring countries' rail data is
  in the rail graph.
- **D-070** Accessibility of the map. The map's text alternative is a list of the trains in view (the 20 nearest the
  map centre) with a polite view summary at most every 10 s after a user move; keyboard shortcuts can be switched
  off; the timeline speed buttons are 40 px (44 on a phone); the profile tooltip is hoverable, persistent and
  dismissable; colour and label modes are radio groups.
- **D-071** A stop passed while cancelled stays passed. The live engine draws a train past a cancelled stop it has
  already passed. When a later update serves that stop again, the motion plan keeps it cancelled and keeps its time,
  so no passed stop moves and the train never jumps backwards (ADR-0001). The same holds the other way: a served stop
  the train has reached stays served in the motion plan when the source cancels it while the train dwells there. The
  card and the detail API read a stop's state and times from the source rows, so they still show the source's answer.
- **D-083** Journeys v2, search memory, CI. The bicycle and step-free options of the journeys route stay off behind a
  server setting and answer 400 `option_unavailable` with the reason, because the feed marks bicycles on 16 % of rail
  trips and has no step-free data; `mostReliable` has a total deadline and fully rated journeys rank first; via
  queries cost more in the rate limit; preset texts state their rule and make no fare claim. The search's planned
  heap of 80 MiB is read as a recorded total instead: 106 MiB for records and index on the national data, against
  94 MiB for the index it replaced, with the peak during a day changeover to be measured as well. CI compares the changed files
  with a commit whose aggregate check passed, has no `pull_request` trigger, and is the one check a ruleset on `main` would
  require.
- **D-084** Reference areas. A station's warning cell is the DWD cell whose polygon holds it; the BKG municipality is
  only a check. Cells within 250 m of a station are stored as their own relation for the warnings, and no station is
  labelled with a cell's name. Beside the nearest DWD site, each station gets the nearest site within 300 m of its own
  height for temperature, wind and gusts, read first; a station beyond the distance limits has no site and shows no
  value. Outlines of cells not credited to BKG are not drawn from our copy; a named city sub-cell carries the
  OpenStreetMap credit.
- **D-085** Forecast gates. Days are not independent, so intervals used for a decision run across days (Newey-West,
  lag 3, with a 7-day block bootstrap as a second view and at least 20 day clusters). A chance is shown only when it
  passes its calibration gate (bins with enough pairs, a gap of at most 3 points, an interval inside plus or minus 5
  points) and beats its reference on a window that starts at least 2 days after every fitted artefact, keeps one month
  untouched and holds at least 28 scored days in whole weeks, with Holm correction over the primary cells and an
  improvement of at least 2 % over all; a model is shown only in the cells that pass. Late by 6 or 16 minutes means
  360 or 960 seconds or more, as DB counts it. D-092 amends the intervals and the gates.
- **D-086** Notices and the persons rule. Rule 1 of [signals.md](signals.md) is enforced in four layers: a neutral
  row holds no source code, category, priority, detail or validity and carries a keyed hash in place of the message
  id; grouped reads use a view without the neutral class, boards and cards a view with card fields only; a lint over
  our SQL; a test in every consumer. Retention keeps daily counts per station and cause without the neutral class,
  which is kept as one daily count for the whole network.
- **D-087** Weather against delay. A difference between weather bins is shown only when intervals across days
  (Newey-West and 7-day blocks) lie above zero, the bin holds at least 20 days with its effective days and spells
  stated, it passes Holm correction on a primary set stated in advance, and it beats a placebo (the weather of 28 days
  earlier). It is said as a difference to a reference bin in one fixed sentence ending in: An association in past
  data, not a forecast and not a cause. D-089 adds an episode gate.
- **D-089** Weather against delay, the episode gate. Days of snow cover hang together for weeks, so a statement also
  needs at least 2 effective episodes (runs of days in the bin with gaps of at most 7 days). On one year heat and rain
  pass; with two years pooled six statements pass, one of them about snow
  ([weather-delay.md](weather-delay.md)). The gate was set after results had been seen, and the method note says so.
- **D-088** The feed's forecast error. The first measurement, on 33 days of the Bahn-Vorhersage archive from November
  and December 2025, gives distances to IRIS's own last word, not errors against observed arrivals. It is reported as
  a bracket (all pairs, and pairs whose final came after the forecast time) with the feed's coverage beside every
  figure and a feed-or-plan reference scored too; days with crawl gaps are found by a rule at minute resolution. Until
  an arrival source independent of IRIS exists, one reviewed sentence may be quoted, and nothing may call these
  figures the error of the GerLines card.
- **D-090** The number checker guards nothing alone. Every number in an assistant answer is read or the answer fails,
  and is traced to the row it is about; a complement stands only beside the opposite label; derivations come from a
  short written list; refusals and sources are graded by what the service states and builds; every figure about the
  checker names the answer set it was measured on. The service may run the checker only in shadow mode (log, never
  block) until a set its author has not seen shows false alarms under 3 % and misses under 10 %.
- **D-092** Forecast gates, fixed-b. Intervals and p-values across days use fixed-b critical values for the Bartlett
  kernel (lag 3), verified against the published source or a committed simulation. A gate that fails shows no cell;
  when it passes, a cell is shown only if it is one of the display's own cells and passes with Holm correction over
  them. A calibration bin passes with a gap of at most 3 points and its interval inside plus or minus 5, fails only
  when its whole interval lies outside plus or minus 3, and otherwise has not enough data. Whole minutes are seconds
  truncated toward zero.
- **D-093** The forecast sample's days. Rows flagged `crawl_gap` are left out, and a whole day is left out when the
  coverage-hole rule marks it or more than 5 % of its rows are flagged; that leaves 28 days in four whole weeks, fixed
  before any model was scored. The archive's event times are whole minutes, so a stop counts as passed only once its
  reported minute has ended.
- **D-095** Numbers in assistant answers by reference. The model writes every number as a reference to a value in the
  turn's tool results, code renders it with its unit in the answer's language, and a bare number in the model's prose
  is refused before the answer is sent; names of trains, lines and stations keep their numbers through the id ledger.
  The rule-based number checker stays as a grader of the golden set and as a shadow detector that never blocks.
- **D-096** E1 and its reference. Every version of E1 and every later model around the feed is judged against the
  feed plus one error table per minutes-ahead bucket, fitted on the same window; the feed as a bound stays in reports
  as context only. The one sentence that may be said about E1 is in [forecasting.md](forecasting.md) (E1 as built),
  and E1 is not shown. Before E1 is fitted again it gets finer feed-delay keys, a weighted isotonic fit across
  neighbouring keys, DB's void rule for cancelled stops scored beside the contract's rule, and a window of at least
  four test weeks with a month declared untouched.
- **D-098** What may refuse an assistant answer. At run time a draft is refused only for what code can decide without
  judging meaning: a bare number outside names and references, a unit word written directly after a reference, and
  structural rules on the reference itself. Every rule that judges whether words are true runs in shadow mode and as a
  grader of the golden set until an unseen set shows under 3 % refusals of correct drafts and that it catches most of
  its own kind. Code writes the direction of a difference and the unit.
- **D-101** gtfs.de alerts under the persons rule. An alert keeps the code of a known cause only when every text it
  carries is, after folding (Unicode form, whitespace, case, umlauts), exactly one of the known harmless cause texts.
  Every other alert keeps only the neutral class and no text. On the 47,303 alerts recorded from 2026-10-25 to
  2026-11-14 that leaves 3,400 with a known cause and 43,903 neutral. A word list was rejected because it can only err
  toward showing. Free text becomes useful again by classification, not by a looser rule.
- **D-103** The neutral class, widened. IRIS codes 67 (official order) and 13 (passport and customs check) join the
  neutral codes of D-086: every recorded gtfs.de alert with their texts carried the cause police activity (75 and 35
  alerts). For gtfs.de alerts the feed's own cause wins over any text when it is police activity, a medical emergency
  or an accident. Staff shortage (50) stays an operational cause, and only its code is kept. For IRIS notices map
  version 2 and migration 0106 make both codes neutral in the parser, in the views over stored rows and in the API,
  before any notice is shown; the days held are parsed again.
- **D-115** The recorder is off and nothing is deployed. Cards use dark red and the map magenta for 15 or more minutes late, the rule for greens holds in Terrain
  too, and the phone has the short credit line.
- **D-116** A recorded day is shown as if live, with one clock per screen. The local site runs on a world: a database and a
  render of recorded days. Every API read that depends on now takes `at`, the web passes the instant the map shows, and the
  interface names the recording and its date and never calls it live.
- **D-117** A failed or undecided pre-registered gate is not waived after the result is seen. Transfer success therefore stayed
  collecting until a frozen table passed on data not used before.
- **D-118** Transfer success may be shown in the 200 cells that pass both on the archive of 2025 and on the piebro window. No
  waiver was used; a mild optimism stays, since the display cells passed on windows that were also judged. The chance from
  the third train of a disruption is shown in 15 of 22 classes; the second version of the line outlook failed and is not shown.
- **D-119** A stop leaves the plan only once the drawn train has left it. A leg whose reported times no train of its
  category can keep is timed by the category's highest speed and marked in the engine's plan (`retimed`), so the
  server's plan and the one the client draws have the same times. Before, a plan allowed 1.4 km in one second, the
  stop behind was dropped and one S-Bahn ran through a reversal. The delay shown stays the reported one. A train that
  has left a stop is not put back by a new plan either, and not taken off the map between stops. When the plan built
  from the report has its target more than 1 m behind the published one's, or leaves no plan mid-leg, the leg under the
  train stays as published until the train reaches its end: a later arrival becomes a longer stand at that station, and
  a stop the report cancels stays the end of the leg as a plan point without dwell. A cancelled stop is kept only then:
  where passing it puts nothing back, it is passed as reported. A hold point at the approach still takes a delay that
  it fits. Where stop arcs fall, the stop behind stays in the plan, since the client raises the next arc to it. Should
  even the kept leg lie behind, the published plan stays whole for 60 s at most, then the report is taken. The kept leg
  is bounded by the leg: it ends at the next station or hold point. Until then the map and the card can disagree: the
  card shows the report (the later arrival, the cancelled or served stop), the map the leg as it was drawn. The display
  catches up at no more than 1.1 times the top speed of the leg it is in (the category's, or the leg's speed limit),
  1.25 times while it is more than 1 km behind, and a display that has been more than 1 km behind for 60 s is crossfaded
  to its target. Before, the ceiling was 1.5 times the target's speed plus 8 m/s: up to 1.71 times top speed behind a
  fast target and 8 m/s towards a target waiting at a stop. On the replayed hour of 2026-11-13 from 15:00Z, plan
  changes that put a train under way back by more than 10 m went from 424 to 0, the seconds a drawn train stood waiting
  for its target from 2,515 to 1, and the longest time a train was drawn more than 1 km behind its target from 164 s
  to 60 s, at the price of 15 more crossfades in the hour. A train that is never put back stays ahead of a delay that
  is reported late, until the report catches up with it.
- **D-120** The scheduled platform of a stop may come from DB Timetables (IRIS) when the timetable names none or only a stop
  number. It is the one exception to one source per stop: times, delays and cancellations keep theirs. The fold takes the track
  IRIS plans for the same trip instance and stop, never from a later answer, and platform changes compare against it.
  No column names the platform's own source or when its plan was known, so a board for an earlier instant can show a track
  first recorded after it.
- **D-121** Distribution bands follow the map's Delay classes. The delay distribution and the line profiles use one
  threshold system on screen, the map's Delay classes: Early, 0 to 2, 3 to 5, 6 to 14, 15 to 29, 30 to 59, 60 and more
  minutes. The punctuality headline keeps the DB definition (under 6 minutes), said behind its info button.
- **D-122** Boards show the planned time big. Station boards and the hall display show the planned time as the big time
  with the expected time under it (beside it on the hall display) in its delay class colour; single-train and journey
  views keep the expected time over the struck planned one, so a list in planned order reads sorted and its rows do not
  jump when predictions change.
- **D-137** Glass on floating surfaces. Every surface that floats over the map (the side panel, popovers, menus, the
  cards tied to a place and the small controls) draws one glass material, on by default with a Glass effect switch in
  the settings. It draws opaque on phones, under reduced transparency, more contrast and forced colours, and where the
  browser has no backdrop filter ([DESIGN.md](../DESIGN.md), Translucency).
- **D-138** Locale order. The language menu lists English, German, then the rest alphabetically by native name:
  Čeština, Dansk, Español, Français, Italiano, Nederlands, Polski.
- **D-139** FlixTrain series. FlixTrain trains get their own series `flixtrain-ld` with its own model, livery and photo,
  defined from sourced 2026 stock, instead of drawing as the generic long-distance train.
- **D-140** A 3D preview for every train. The Vehicle section shows the turning model for every train. A train identified
  only by line, operator or category shows the model of its series or category with a caption that says it is the
  typical vehicle, not this train.
- **D-141** Fleet rules carry over past the timetable year. A line or operator fleet rule past its end date stays in
  force, marked as carried over with its end date and a lower confidence that is never shown as confirmed, until a rule
  of the new timetable year for the same line or operator replaces it, so trains do not fall back to generic models
  while the new year's rules are not yet read ([pipelines/catalog/README.md](../pipelines/catalog/README.md), Fleet
  rules for a new timetable year).
- **D-145** Forecast minutes on one base. The forecast adds the trained change to the start minute it shows, truncated
  toward zero as D-092 says, so an early train never reads On time and one minute early in the same block; only the
  table's band lookup keeps the start rounded down that the table was trained on. The scorer's card reference
  reproduces these served minutes ([predictions.md](predictions.md), the minute rule).

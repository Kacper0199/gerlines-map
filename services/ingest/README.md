# @gerlines/ingest: the recorder

The recorder fetches every realtime and static source on its own schedule and keeps each payload so that it can be
recovered byte for byte. The files under `RECORDINGS_DIR` are the source of truth; the database tables `raw_object`,
`raw_object_segment`, `ingest_run` and `recording_gap` are an index of them that `reindex` rebuilds at any time.
Architecture: [docs/architecture.md](../../docs/architecture.md) §5. Licences: [docs/data-sources.md](../../docs/data-sources.md).

## Sources

| Source id | What | Cadence (UTC) | Segment |
| --- | --- | --- | --- |
| `delfi-mobilithek-rt` | official DELFI GTFS-RT from the Mobilithek subscription (K3), the primary DELFI source (D-041): mutual TLS with the machine account's PKCS#12 certificate, gzip, a 304 for an unchanged minute; only when `MOBILITHEK_CERT_P12`, `MOBILITHEK_CERT_PASSWORD` and `MOBILITHEK_DELFI_RT_SUBSCRIPTION_ID` are set | 60 s at hh:mm:12 | hour |
| `delfi-gtfs-rt` | DELFI GTFS-RT as published (incremental), traines.eu mirror `latest.original.gtfs-rt.pbf`, the fallback | 60 s at hh:mm:20 | hour |
| `delfi-gtfs-rt-deincr` | the mirror's de-incremented accumulation of the last 6 h, `latest.gtfs-rt.pbf` | hourly at hh:25:40 | day |
| `delfi-gtfs-sa` | DELFI service alerts, `latest.original.gtfs-sa.pbf` | 5 min | hour |
| `delfi-gtfs` | DELFI national GTFS: the keyless sharing link (303 to the Monday file), downloaded when the target changes | daily at 08:15 | raw file |
| `gtfsde-rt` | gtfs.de realtime, full dataset | 60 s | hour |
| `gtfsde-static-rv`, `gtfsde-static-fv` | gtfs.de regional and long distance rail GTFS | daily at 06:30, conditional GET | raw file |
| `vbb-gtfs-rt`, `vbn-gtfs-rt` | VBB and VBN GTFS-RT | 60 s | hour |
| `ovapi-train-updates`, `cz-czptt-gtfs-rt`, `pl-trains-gtfs-rt`, `pl-pkpic-gtfs-rt`, `fr-sncf-gtfs-rt` | neighbouring countries | 60 s | hour |
| `be-sncb-gtfs-rt`, `be-sncb-gtfs-sa` | NMBS-SNCB trip updates and service alerts from the Belgian Mobility Company gateway, only when `SNCB_API_KEY` is set (sent as the header `bmc-partner-key`, never stored or logged) | 60 s, alerts 5 min | hour |
| `ch-otd-gtfs-rt` | opentransportdata.swiss, only when `OTD_CH_API_KEY` is set (Bearer header) | 60 s | hour |
| `db-iris-fchg-<eva>` | DB Timetables (IRIS) full changes for the 100 EVAs of `IRIS_LONG_DISTANCE_COVER` (`src/db-apis/stations.ts`, D-041; at least two in every Land since WP-12.1a), only with `RECORDER_DB_APIS=1` | 3 min, staggered | hour |
| `db-iris-plan-<eva>` | DB Timetables plan of the German local hour three hours ahead (`IRIS_PLAN_AHEAD_HOURS`); after each poll the hours a gap left unstored, the one that leaves DB's window soonest first (`src/db-apis/plan-catch-up.ts`), same switch | hourly, staggered | day |
| `db-stada-stations` | DB StaDa full station list, same switch | daily at 05:40 | day |
| `db-fasta-facilities` | DB FaSta lift and escalator states, same switch | 15 min | day |
| `dwd-cap-warnings-de`, `dwd-cap-warnings-en` | DWD CAP warnings for Gemeinde cells, the LATEST zip in German and English (WP-12.1a); off with `RECORDER_HAZARDS=0` | 5 min, 1:05 and 1:35 into each 5-minute slot | day |
| `nina-mowas-map`, `nina-police-map` | NINA map data of MoWaS and police warnings, same switch | 5 min, 2:20 and 2:50 into the slot | day |
| `lhp-flood-gauges`, `lhp-flood-alerts` | LHP flood class at the gauges and regional flood warnings (GeoJSON), same switch | 10 min, 3:40 and 4:10 into each 10-minute slot | day |
| `pegelonline-water-levels` | PEGELONLINE gauges of the federal waterways with their current water level, same switch | hourly at hh:22:30 | day |
| `dwd-heat-index` | DWD thermal hazard index `gt.json`, same switch | 6 h at 01:05, 07:05, 13:05 and 19:05 | day |
| `nina-mowas-details`, `nina-police-details` | sweep: the detail document and GeoJSON area of each NINA warning id and version in the recorded map data (WP-12.1c), same switch | 5 min, 3:05 and 3:20 into the slot | day |
| `dwd-cap-diff-listing` | the listing of DWD's CAP DIFF folder for Gemeinde cells, same switch | 30 min, 4:40 into each 30-minute slot | day |
| `dwd-cap-diff` | sweep: each German and English DIFF file (updates and cancels) of the newest recorded listing, once, same switch | 10 min, 5:20 into the slot | day |
| `strecken-info-disruptions`, `strecken-info-works`, `vrr-efa-notices` | disruptions and works on the track from strecken.info and the notices of the VRR, only with `RECORDER_WORKS=1` ([docs/data-sources.md](../../docs/data-sources.md)) | 10 min, daily, 10 min | day |
| `dwd-obs-{precipitation,gust,wind,temperature}-now` | sweep: DWD 10-minute observations of the current day for the sites of the site list in the seed folder, same switch; not configured without that list | 6 h at 00:11, 00:31, 00:36 and 00:41 and every 6 hours | day |

The DB sources are off unless `RECORDER_DB_APIS=1`, so a recorder rebuilt from main never polls IRIS by accident.
They need `DB_CLIENT_ID` and `DB_API_KEY` (K1, sent as the headers `DB-Client-Id` and `DB-Api-Key`, never stored or
logged; the keys are read only when the switch is on) and share the `db-timetables` bucket of at most 41 IRIS
requests in any minute against the plan's 60 (the cover's 100 EVAs need 35 a minute). IRIS has its own lane: one
request at a time, its token taken once it holds a shared in-flight slot. A first start queues the 200 regular
requests at once; the bucket drains them at 40 a minute, so for the first 10 minutes full changes come up to 6
minutes apart instead of 3. Nothing is lost: a full-changes answer holds every change IRIS knows at that moment, so
a late one carries what the skipped slot would have.

**Plan catch-up.** The regular poll asks each plan hour once, three hours ahead, so a gap (a start, the disk
floor, a pause of the machine, a failure streak) leaves hours without a plan, and the boards and notices of those
hours without planned times or train numbers. After each regular poll a plan source reads its own sidecars and owes
every hour whose poll came due and that DB still serves, oldest first, since the oldest leaves DB's window soonest: DB
serves the plan hours from 13 hours before the current hour began and answers 404 with an empty body for older ones,
the hour 14 hours back going in the first three minutes of the hour (`IRIS_PLAN_SERVED_HOURS_BACK`, 17 probes on
2026-11-13). An hour is done once an answer is stored or DB answered 404 or 410 for it when it was 12 hours old or
more (not available, recorded once and never asked again), and given up after three answers that were neither; a 404
or 410 for a younger hour is one of those three, since DB serves an hour for 14 hours and such an answer is something
else; a time-out, 429 or 5xx is asked again while DB serves the hour. What is owed comes from the files alone, so a
restart owes what the run before it owed. A catch-up request's sidecar line carries `provenance: "plan-catch-up"`, and
its answer stays out of the source's failure count, back-off and `lastError` (so out of `failing`) unless DB asked to
slow down (a 429, or a `Retry-After`); `status` adds a line per plan source, `catch-up: N plan hours owed, newest …,
oldest …; M found not available, newest …` (`catchUp` in `--json`). The hours share the lane's bucket through one
`CatchUpPacer`: one catch-up request at a time, at most one every 12 s, 20 s after one that waited more than a token
for admission (full changes or plans were queued before it), the oldest hour of all waiting sources first, and a
source stops catching up when its next regular poll is due, when the recorder holds it back, or after a failed request
(it owes the rest after its next poll). An hour DB no longer serves (a 404 or 410 for an hour 12 hours old or more) is
not a failure of the turn: the next, newer hour is asked. A 404 for a younger hour is one of that hour's tries and the
turn goes on too, so a station whose window is shorter than 14 hours does not keep the hours DB still serves behind
the two hours between its window and 12 hours; three young 404s in a row, a time-out, a 5xx, a 429, a `Retry-After` or
any other answer end it. A plan poll that fell due during a pause of the machine (wall time passed beyond monotonic
time by more than 30 s since its due time was set) is left to the catch-up, so the hundred hourly plan polls do not
queue after it before the full changes (see "Pauses of the machine" below). Simulated on the real gate
(`src/recorder/iris-cold-start.test.ts`, IRIS's measured 53 ms answers, the sources' 2 s jitter, DB answering 404 for
an hour asked 14 hours or more after it began): after a pause of 7 hours the 100 plan sources owe 709 hours, all
stored by the catch-up in about 3.2 hours at most 40 requests in any minute; the worst wait of a full-changes poll is
149 s, no station's full changes are more than 3 minutes and 4 s apart, and from 30 minutes on no wait more than one
token (1.5 s) longer than before. After a pause of 10, 12 or 13 hours every hour DB still serves is stored, since the
oldest goes first. A first start owes every hour DB serves (16 or 17 a station) and is on time after 10 minutes; a
restart after a few minutes owes only the hours whose poll fell in the gap.

**Pauses of the machine.** When the machine is suspended, its timers stand still with it. Every wait of the recorder
(`systemClock`, `wallClock` in `src/clock.ts`) therefore looks at the wall clock at least every 15 s and ends when the
wall clock has passed its target or its length of monotonic time has passed, whichever comes first: a source due during a
pause asks within 15 s of the end of it, a wall clock stepped backwards never makes a wait longer, and an abort still
ends it at once. A plan source whose poll fell due during a pause (wall time beyond monotonic time by more than 30 s)
leaves that poll to its catch-up. The rule looks at the pause itself, not at how late a poll is: a poll can be late
without any pause (a slow answer before it, up to its 60 s deadline, or a wait for admission), and stays a regular poll
then. A request's deadlines (`src/fetch/http-fetch.ts`, `https-fetch.ts`, `startDeadline` in `src/clock.ts`) follow the
wall clock too, so a request in flight across a pause ends within 15 s of the machine's next run.

`src/recorder/wake-burst.test.ts` simulates the end of a long pause with all 236 sources on the real gate, lanes and
`SourceRunner` loops (`src/testing/wake-simulation.ts`): no train feed waits 5 s or more for a slot, IRIS stays at 40
requests a minute at most, one hazard slot is used at most, the worst wait of a full-changes poll is 137 s, and the 432
plan hours owed are stored within about 2 hours. Short wake-ups during a pause do not change this: every source asks at
most once in each, and the worst full-changes wait is 139 s.

A 429 or 503 pauses every source of that provider (`Retry-After`, else 60 s, at most 15 min). Only one process may
poll IRIS: the recorder and `pnpm db-apis sample` or `iris-run` share the lease file
`.db-timetables.lease` in the recordings folder (renewed every 20 s, free after 90 s). The recorder skips its IRIS
sources, logged once, while another process holds it; the CLI refuses to start while the recorder holds it (pass
`--recordings <host recordings folder>`). IRIS, StaDa and FaSta answers are recorded byte for byte
(`http-document`); an XML answer whose root is not `<timetable>`, or JSON that does not parse, is kept with outcome
`invalid`.

The hazard feeds (`src/hazards/sources.ts`, WP-12.1a) are on by default because their history cannot be fetched
later (DWD keeps about 48 hours of warnings and has no archive); `RECORDER_HAZARDS=0` turns the whole group off at
the next start, and `RECORDER_SOURCES` can still name single feeds. They are `http-document` sources with
conditional GETs where the server supports them (all five answered 304 on 2026-11-12); an identical body is not
stored again (`unchanged`), and the day segment patches each new payload against the one before (the DWD LATEST zip
changes about every 10 minutes, mostly in the zip member times). Each feed checks its body (`payloadCheck`,
`src/hazards/contract.ts`, in place of the generic JSON or XML check): the DWD zip must be a whole archive of `.xml`
members, NINA a list of warnings with id and version, LHP a successful FeatureCollection with `updated`, PEGELONLINE
gauges with a current measurement, the heat index its `last_update` and city list; anything else is kept as
`invalid`. An `invalid` body never lends its ETag or Last-Modified to the next request (for every source), so an
error page cached by the server cannot come back as a 304 that counts as success. A feed whose publisher renews it
declares `staleAfterMs`, and status calls it stale when its payload stays byte for byte the same for longer: DWD
warnings and LHP gauges 1 h, PEGELONLINE 3 h, the heat index 30 h; NINA lists and LHP alerts may legitimately stay
the same for weeks and have no such limit. Together they download about 74 to 81 MB a day (measured 2026-11-12; the
two DWD zips, renewed 155 to 171 times a day, are 90 % of it) and keep about 4 MB a day on disk (a new DWD snapshot
is a patch frame of 0.6 to 4.7 KB).

Sweep sources (`src/hazards/sweep.ts`, `sweep-runner.ts`, WP-12.1c) fetch many documents a run, one request at a
time through the provider gate. A redirect is followed only one hop and only to a target the item itself names (the
NINA archive URL of the same id, where NINA serves a cancelled warning); any other redirect is recorded and not
followed. What a sweep owes is derived from recorded state only: a follower (`nina-*-details`, `dwd-cap-diff`) reads
the valid payloads its parent stored (NINA map data of the last 7 days, the newest DIFF listing) and its own
sidecars, so a restart neither fetches again what it holds nor forgets what it still owes; each item is tried at most
three times. A NINA id must match a strict pattern before it becomes a path on `warnung.bund.de`, and a DIFF file
name must match DWD's pattern before it becomes a path in the DIFF folder. The observation sources (`dwd-obs-*-now`)
read the site list `RECORDER_SEED_DIR/dwd-reference/observation-sites-10_minutes.json`; without it they are not
configured, fetch nothing and status says so. Write it from a database that holds `stop_place_weather_site`, with the
credentials from the root `.env` (nothing on the command line but the database name):

```bash
cd services/ingest
POSTGRES_DB=<database> node --env-file=../../.env src/hazards/cli.ts observation-sites \
  --feed-version <id> --seed-dir <absolute folder, data/inputs for the container>
```

Each site's file is fetched once a 6-hour slot (precipitation 00:11, gusts 00:31, wind 00:36, temperature 00:41 UTC
and every 6 hours), conditional on its last valid answer; a sweep cut by a restart resumes with what the slot still
owes, and what a slot still owes after its sweep (a 404, an invalid body, the wall time) is asked again 30 and 60
minutes later.

Every hazard source, the polled feeds of WP-12.1a included, asks through one gate lane (`HAZARD_LANE`): one hazard
request in flight at a time, so together they hold at most one of the recorder's in-flight slots
(`RECORDER_MAX_IN_FLIGHT`, 3) and a slow or hanging DWD or NINA cannot delay the train feeds. A request waits out
its provider's pause and takes its token before it takes the lane, and gives the lane back when a pause begins
while it waits, so a paused or rate-limited provider never blocks the others; polled requests go ahead of sweep
requests; a polled hazard request gives up after 45 s, a sweep request after 30 s (or less). The NINA details have
a bucket of their own (`warnung.bund.de/details`), so they never take a map's token. Simulated on the real gate
(`src/recorder/hazard-lane.test.ts`, `src/testing/lane-simulation.ts`, 60 minutes): with DWD answering after 25 s
or hanging, a NINA or flood fetch waited at most 40 s, with DWD paused for 15 minutes not at all; GTFS-RT waited at
most 0.38 s for a slot. A 429 or 503 pauses every key of its host (`opendata.dwd.de` and `opendata.dwd.de/sweep`,
`warnung.bund.de` and `warnung.bund.de/details`). Caps: NINA details 20 requests a sweep and 400 a day each,
4 minutes a sweep; DIFF files 120 a sweep, 1,000 and 256 MiB a day, 8 minutes a sweep; the observation sources share
one count of 10,000 requests a day, whatever the site list says (a list of more than 2,500 sites is refused), 50
minutes a sweep. A sweep ends after three (observations five) host failures in a row, an answer slower than 10 s
counting as one, and backs off. The DIFF files and the observations share the bucket `opendata.dwd.de/sweep` of one
request a second. At every cap and without restarts the recorder asks the DWD server at most 11,628 times a day (the
polled feeds once a period, the sweeps up to their daily caps); a request cut by a shutdown leaves no record and is
not counted, so restarts can add a few. Status adds a sweep line (items, done, owed with the oldest wait, given up,
refused, today's requests and bytes against the caps, the shared count for the observations). A follower is stale
only when an owed fetch waits longer than 30 (DIFF 70) minutes, never for quiet hours; an observation source is
stale when items are still owed 2 hours after their slot began, when no fetch succeeded for 12 hours, or when no
file changed for 18 hours. `RECORDER_SOURCES_OFF` (a comma list of source ids) leaves sources out at the next
start without a rebuild; an id no source has is a warning in the log and a line in status, and the recorder starts
anyway.

Licence, attribution and homepage of each source are in `src/sources.ts` and `src/hazards/sources.ts` and are
written to the `source` table.

## Storage format, version 1

```
RECORDINGS_DIR/
  recorder-events.jsonl                  start, stop, disk pause and resume
  .recorder.lock                         heartbeat of the running recorder (one writer per directory)
  <source>/runs.jsonl                    run-start and run-end lines, one run per process lifetime and job
  <source>/<YYYY-MM-DD>/<HH>.seg.zst     payloads fetched in that UTC hour (day segments: day.seg.zst)
  <source>/<YYYY-MM-DD>/<HH>.jsonl       one sidecar line per fetch, also failures and 304s
  <source>/<YYYY-MM-DD>/<HH>.backfill.*  the same for payloads filled in by backfill-recent
  <source>/<YYYY-MM-DD>/<HH>.archive.*   the same for payloads filled in from a mirror day archive
  .archive-manifests/<source>/<day>.jsonl  sha256 of every snapshot of a mirror day archive (backfill-archive)
  retention.jsonl                        one line per file retention deleted, written before the delete
  golden-days.jsonl                      days marked with `golden add`, kept whole by retention
  .recorder-mode.json                    full, travel or paused (`mode`); missing means full
  <source>/<YYYY-MM-DD>/<HHMMSS>Z-<name> static files, kept whole (already compressed)
```

All names use UTC; local German time appears nowhere, so the DST switch changes nothing.

A **segment** starts with a zstd skippable frame holding `{"format":"gerlines-segment","version":1,...}`, then
one zstd frame per stored payload. The first payload of a segment, and the first after a restart, is a keyframe;
every later one is compressed with the previous payload of the same segment as a raw-content dictionary (zstd
patch-from: level 9, long-distance matching, window sized to hold both, content size and checksum in the frame).
Recovering payload `n` therefore decodes the segment from its last keyframe up to `n`.

A **sidecar line** (`"type":"fetch"`, `"v":1`) holds: source, run id, writer (`live`, `backfill` or `archive`), the request URL
without secrets, start time, the time the payload represents (`observedAt`), duration, HTTP status, the response
headers ETag, Last-Modified, Content-Length, Content-Type, Content-Encoding, Retry-After and Location, the outcome
(`stored`, `unchanged`, `not-modified`, `redirect`, `http-error`, `failure`, `too-large`, `invalid`), and for a
payload its sha256 and length as received (after HTTP transfer decoding). GTFS-RT payloads also carry the feed
header (version, incrementality, timestamp) and entity counts. A stored payload names its object: id (UUIDv7),
key `<source>/<date>/<HH>/<seq>`, file, encoding (`zstd-patch-v1` or `identity`), and for segments `seq`, `base`,
`offset` and `length` of its frame. A payload whose sha256 equals the previous one is not stored again: its line
has `unchanged` and `sameAs` with the earlier key.

**Commit order.** The frame is written and synced, then the sidecar line is appended and synced. A crash between
the two leaves bytes that no line points at; the next writer cuts the segment back to the last committed frame and
drops a torn last sidecar line, so no payload is half recorded and none is counted twice. A segment file that holds
committed frames is never rewritten: when it cannot be appended to (another format version, foreign bytes, a header
of an unexpected length, or a file shorter than its committed frames) the writer rotates to `<HH>.1.seg.zst`,
`<HH>.2.seg.zst` and so on, and leaves the old file as it is. Static files are synced before their rename, and new
files sync their directory. A line that is not JSON is skipped and reported by `verify`.

A 2xx body that is not a GTFS-RT feed (for `http-document` sources: not the declared XML root or JSON) is stored as
well, with outcome `invalid` and its scanner error, so a scanner bug never drops a provider's bytes; `invalid` counts
as a failure for gaps and status.

**Retention** (`retention`, dry run unless `--apply`) never loses history. A segment or stored file goes only when
it ends more than 3 days before now (`--keep-days`, at least 3), touches no golden day (UTC or German local date;
2026-10-25 and 2026-10-26 in the code, more with `golden add`), every payload in it is in a public archive (its
sha256 is in a complete `.archive-manifests` file) or was processed into the database (`rt_payload` without an
error, with `--processed-db`, which reads only the shared database `gerlines`), no remaining sidecar line names it
by `sameAs` (a target goes only together with the line naming it, when that line's bytes are archived too; a file
an earlier apply pruned counts as gone), and it does not hold the newest object of its source. Files of the
`archive` and `backfill` writers go only once processed (`unprocessed` until then), since they were stored to be
processed. A sidecar with an unreadable line keeps every file of its hour and the object stored last before it
(`unindexed`); so does a segment whose frame numbers are not all named by sidecar lines; an unreadable line in
`golden-days.jsonl` stops the plan. Symlinks and anything but regular files are never candidates. Sidecars are
never deleted. `--apply` takes `.backfill.lock` before planning and keeps it alive until the last delete, plans as
of now, checks each file again (regular file, same size, inside the recordings folder), appends its sha256 and the
evidence to `retention.jsonl`, then unlinks it; `verify` counts payloads of journalled files as `pruned`. Today only
`delfi-gtfs-rt` minutes can qualify (the mirror's archives); everything else stays until the realtime processor
writes `rt_payload` for it.

## Commands

From the repository root with Node 24 (`RECORDINGS_DIR` must be absolute):

| Command | What it does |
| --- | --- |
| `pnpm --filter @gerlines/ingest recorder run` | record until SIGTERM or SIGINT (normally the container does this) |
| `pnpm --filter @gerlines/ingest recorder:status` | the database index state (Migrations at start), then per source: last success, last error, objects and bytes today, staleness, gaps of the last 3 days |
| `pnpm --filter @gerlines/ingest recorder verify --from <ISO> --to <ISO>` | recover every payload stored in the window and compare its sha256 and length with the sidecar; exit 1 on any mismatch |
| `pnpm --filter @gerlines/ingest recorder reindex [--since YYYY-MM-DD]` | rebuild the index rows from the files; repeatable; a full run replaces the gap rows |
| `pnpm --filter @gerlines/ingest recorder backfill-recent [--days 2 \| --from <ISO>] [--dry-run]` | fill `delfi-gtfs-rt` gaps from the mirror, one file every 2 s; stops on a transport or HTTP error; a mirror file that is not a GTFS-RT feed is stored as `invalid`, listed in the report, and the run continues; `--from` starts later than `--days` and leaves earlier minutes alone |
| `pnpm --filter @gerlines/ingest recorder backfill-archive --day YYYY-MM-DD [--dry-run] [--max-rate 8]` | stream the mirror's day archive of a German date once (8 MiB/s cap by default): write its sha256 manifest to `.archive-manifests/`, store the minutes the recordings miss as writer `archive`, report how many recorded minutes match the archived bytes; `--store-root` and `--manifest-root` write elsewhere for a later merge. Bounded against a broken mirror: 60 s for headers and between chunks, 6 GiB compressed, 1,600 payload limits decompressed, 3,000 members, names up to 1 KiB, the recorder's disk floor; minutes outside the day or repeated are only counted; the manifest says `complete: false` when the tar has no end block; a rerun never stores a minute the archive writer already holds |
| `pnpm --filter @gerlines/ingest recorder retention [--as-of <ISO>] [--out plan.json] [--processed-db] [--apply]` | plan (default) or apply retention, see Storage format; the plan lists every file with its reason (`recent`, `golden`, `not-recoverable`, `unprocessed`, `same-as-target`, `newest`, `unindexed`, `deletable`) |
| `pnpm --filter @gerlines/ingest recorder golden [add YYYY-MM-DD --reason TEXT]` | list or mark golden days |
| `pnpm --filter @gerlines/ingest recorder mode [full\|travel\|paused] [--reason TEXT]` | show or set what the running recorder records, read within a minute without a restart; travel keeps Mobilithek every 5 min (about 430 MB a day) and the DELFI alerts every 15 min, or the mirror's hourly de-incremented copy without Mobilithek, plus the warning lists no server keeps a history of: DWD warnings in German, NINA MoWaS and police with their details and LHP flood alerts every 15 min and the DWD heat index at its 6 h (at most about 21 MB a day; the DWD DIFF folder keeps 48 hours for the catch-up); every other source waits and shows a gap |
| `pnpm --filter @gerlines/ingest recorder migrate [--check]` | the deploy step of check mode (Migrations at start, below): apply the migrations of `RECORDER_MIGRATIONS_DIR` with the runner (waits up to 30 s for the lock; exit 1 on a failure), or with `--check` only compare and print the comparison as JSON: exit 0 when the database is equal or ahead, 1 when it is behind or cannot be read |
| `pnpm --filter @gerlines/ingest db-apis <budget\|sample\|iris-run\|download\|report\|stada-join>` | the DB API tools of WP-2.4 outside the recorder (live IRIS run, StaDa and FaSta downloads, reports) |
| `pnpm --filter @gerlines/ingest build` | bundle `dist/recorder.mjs` with rolldown (the container runs the bundle) |
| `pnpm --filter @gerlines/ingest test`, `GERLINES_DB_TESTS=required pnpm --filter @gerlines/ingest test:integration` | unit tests; reindex against a throwaway database |

In the container the same commands run as `docker exec gerlines-recorder-1 node /app/recorder.mjs <command>`.

Environment: `RECORDINGS_DIR`, `APP_NAME`, `APP_CONTACT` (User-Agent), `OTD_CH_API_KEY`, `SNCB_API_KEY`,
`MOBILITHEK_CERT_P12` (absolute, or relative to the workspace root), `MOBILITHEK_CERT_PASSWORD` (read from the
environment only, kept out of argv, logs and sidecars), `MOBILITHEK_DELFI_RT_SUBSCRIPTION_ID` (redacted in stored
URLs), `NODE_USE_ENV_PROXY=1` to send requests, mutual TLS included, through `HTTPS_PROXY`, `RECORDER_DB_APIS` (`1`
adds the DB sources, default `0`) with `DB_CLIENT_ID` and `DB_API_KEY`, `RECORDER_HAZARDS` (`0` drops the warning and
water level feeds, default `1`), `RECORDER_WORKS` (`1` adds strecken.info and the VRR notices, default `0`),
`RECORDER_IRIS_CATCH_UP` (`0` leaves the IRIS plan catch-up out at the next start, the regular polls stay; default
`1`), `DATABASE_URL` or `POSTGRES_*`, `RECORDER_DISK_FLOOR_GIB` (default 20), `RECORDER_MAX_IN_FLIGHT` (default 3),
`RECORDER_SOURCES` (comma list to record only some), `RECORDER_SOURCES_OFF` (comma list of source ids not to start),
`RECORDER_SEED_DIR` (earlier downloads with a `<file>.json` sidecar holding `url` and `sha256`; reused instead of
downloading the same URL again), `RECORDER_DATABASE` (`off` records files only), `RECORDER_MIGRATIONS_DIR` (this
build's migrations), `RECORDER_MIGRATIONS` (`apply`, the default, or `check`; see Migrations at start). A malformed
optional setting of `src/env.ts` (`RECORDER_DB_APIS`, `RECORDER_HAZARDS`, `RECORDER_IRIS_CATCH_UP`,
`RECORDER_DISK_FLOOR_GIB`, `RECORDER_MAX_IN_FLIGHT` as a whole number of 1 or more, `RECORDER_SEED_DIR` as an absolute
path) never stops the recorder: the default is used, and `run` logs one warning at start, `optional setting malformed,
default used` with the variable, what was expected and the default, never the value (a pasted URL or key can land in
any variable); the other commands, the health check every minute among them, do not log it, but `status` shows them
(`settings.malformed` in `--json`, the line `optional settings malformed, defaults used: …` in the text) and `health
--index` names them after `; ` and exits 1, since a default can drop sources (`RECORDER_DB_APIS=yes` leaves out the
200 IRIS sources, StaDa and FaSta; a relative `RECORDER_SEED_DIR` leaves the four observation sweeps not configured);
plain `health`, the container's health check, stays the heartbeat alone . A missing or relative `RECORDINGS_DIR`, and
a missing `APP_NAME` or `APP_CONTACT`, still refuse it. A malformed `RECORDER_DISK_FLOOR_GIB` never lowers the floor:
it takes the larger of the default (20) and the `floorBytes` of the last disk event in `recorder-events.jsonl`, the
floor the recorder last ran with. `RECORDER_DATABASE` keeps its own rule and never falls back to `on`, which would
migrate the shared database on a typo that meant off: `run` takes an unknown value as off (`database setting refused`,
see Migrations at start), every other command refuses it.

## Running it

The Compose service `recorder` (profile `recorder`, `infra/compose.yaml`) builds the image from the sources
(multi-stage `Dockerfile`, context limited by `Dockerfile.dockerignore`), runs with `restart: unless-stopped`, a 1 GiB
memory limit, a read-only root file system with a `/tmp` tmpfs, all capabilities dropped, `no-new-privileges`, at most
128 processes and a heartbeat health check, and bind-mounts `${RECORDINGS_DIR:-../data/recordings}` (host path) at
`/recordings` and `${RECORDER_SEED_DIR:-../data/inputs}` read-only at `/seed`:

```bash
bash infra/compose.sh --profile recorder up -d --build recorder
docker exec gerlines-recorder-1 node /app/recorder.mjs status
docker logs --tail 50 gerlines-recorder-1
```

On SIGTERM the recorder stops fetching, lets the write in progress finish and closes every run as `succeeded`
(`stop_grace_period` is 30 s). A run left `running` by a crash or a killed container is closed as `failed` at the next
start, in `runs.jsonl` and in `ingest_run`. The recorder does not wait for the database: it records first, logs a
failed index write, and at start and every hour applies pending migrations (in the default mode, below) and reindexes
the last two UTC days from the files. While a write has failed (the index is dirty, as after a cold start before
Postgres accepts connections) it reconciles again after 1, 2 and 5 minutes, then hourly; the first write that succeeds
after failures starts that backoff again, and `database index healed from files` is logged once a reconcile leaves the
index clean. A reconcile stops between sources at shutdown. Source and run rows the database refused are written again
before the next object or gap that needs them, so new objects land as soon as the database answers; objects refused
meanwhile wait for the reconcile. An idle pool connection that Postgres ends is logged and never ends the
process, and a connect gives up after 5 s. No fetch waits for the database: the recorder's index writes start and
return at once, so a write held back by a lock on a recorder table (a migration running beside the recorder) never
holds a provider slot, and every index statement is bounded (10 s statement timeout, 5 s lock timeout, 15 s for the
client to stop waiting); a write that fails that way is written again by the reconcile. Measured with `raw_object`
locked for a minute: three sources on two slots made 36 fetches. The writes wait in a queue and at most two run at
once, so the reconcile, which has a connection of its own, and other work keep the rest of the pool; objects beyond
2,000 waiting are not queued but left to the reconcile (one warning per episode). A failing database is logged at its
first failure and once at its recovery, `database index writes recovered` with the count and since when. Measured with
`ingest_run` locked for 12 s at the start of 240 sources: 1 warning line, and the index complete before the stop. At
shutdown the recorder waits up to 20 s for the writes still under way; while writes are failing it gives the queue up
at once and waits only for the two running (7.7 s to stop against a database that never answers). A reconcile rewrites
the index from the day of the oldest write the database refused, or that a stop gave up, when that is earlier than
yesterday, so an index held back for days is filled completely. The raw object's `observed_at` is the instant the
payload represents (for a backfilled minute the mirror snapshot time), `fetched_at` the time we fetched it.

One writer per recordings directory: `.recorder.lock` is created exclusively; a lock without a heartbeat for 90 s
(or one left by the same host and pid, as a restarted container has) is judged again and replaced only while holding
`.recorder.lock.takeover`, created exclusively, so only one waiting writer can win it and none can remove a lock
another has just created. Every heartbeat checks that the lock is still ours; a writer that
lost it (after a pause of the machine past 90 s, say) stops and exits with an error.

### Migrations at start

`RECORDER_MIGRATIONS` chooses what the recorder does with the migrations of `RECORDER_MIGRATIONS_DIR`
(`src/recorder/start.ts`). `apply` is the default, also when the variable is empty or unset, so the local recorder
behaves as before: it migrates at start, waiting up to 30 s for the runner's lock, before it records, and again before
every reconcile. The one exception: after a start run that succeeded, the reconcile right after start does not run
them a second time; after a start run that failed it does, at once. So a database that is still starting gets its
migrations from that second run. `check` is for production, where a deploy step migrates (`recorder migrate`, then
`recorder migrate --check`): the recorder never takes the lock, runs no DDL, and compares over a read-only connection
with a 5 s timeout, at start and before every reconcile (`checkMigrations`, `packages/db/README.md`). In check mode
the index is written only while the last comparison found the database equal or ahead; while it is behind, or no
comparison could be made, every index write is refused at once without touching the database, a refused write starts a
new comparison in the background at most once a minute (and never waits for it; a comparison that has not answered in
20 s counts as failed), and the index resumes by itself once the deploy step migrated or the database answers. An
unknown value is logged once as an error and acts as `check`, which never changes the schema. A value that is not a
short word (a pasted URL) is not echoed, and a database URL with an `@` after its host (an unencoded `/` in the
password) is refused before any line could carry part of it.

No database failure stops the recorder; each is logged, never with credentials, and then it records to disk exactly
as when the database is away:

| At start | `apply` (default) | `check` |
| --- | --- | --- |
| database equal | `migrations checked` with `applied: []`; index written | `database schema checked, migrations are left to the deploy step` with `state: equal`; index written |
| database ahead (a newer image migrated it) | warning `migrations not applied ...`: `applied migration <n> <name> has no file`, at start and again at the first reconcile; nothing applied; index written into the newer schema | the same info line with `state: ahead` and the `unknown` versions; index written |
| database behind | the pending migrations are applied first (`migrations checked` with their versions), then the index is written; if that start run fails, the first reconcile runs them again right after start | error `database schema is behind this build's migrations ...` with `pending`; nothing applied; no index row until a comparison finds it equal or ahead |
| a migration fails | warning `migrations not applied ...` naming it, at start and again at the first reconcile; the migrations before it stay applied; index written into the schema reached | not reached: check mode applies nothing, the deploy step's failure leaves the database behind (row above) |
| database unreachable (refused, or a connect that hangs: given up after 5 s) | warning `migrations not applied ...`, at start and again at the first reconcile; index writes fail and reconcile later | warning `database schema not checked ...`; index writes refused until a comparison succeeds |
| bad setting (`DATABASE_URL` or `POSTGRES_*` that cannot form a postgres URL with a database name, or an unknown `RECORDER_DATABASE`) | error `database setting refused, recording continues to disk without the database index`; no database for this process, nothing migrated | the same |
| `RECORDER_MIGRATIONS_DIR` unset | nothing is migrated, index written (as before) | warning `database schema not checked ...` naming the variable; no index row |

The recorder that holds the recordings lock leaves its index state in `.recorder-index.json` (written atomically, and
only once it holds the lock): the mode, the state (`open`, `closed` while check mode refuses index writes, `off` with
`RECORDER_DATABASE=off`, `refused` after a database setting it cannot use), since when, the reason and the pending
versions; in the default mode the reason names a migrate run that failed. It also says since when index writes
fail and how many failed (and when they recovered), and since when the index lacks rows the files hold
(`unindexedSince`): the next process reads that instant back, so a restart does not shrink the repair. `recorder
status` prints the state as its first line (`index: CLOSED since ... (check mode, db:5432/gerlines): the database
schema is behind this build's migrations (pending 104, 105)`, or `index: open since ... (apply mode, ...); writes
failing since ... (12 failed); rows missing since ..., the reconcile writes them`) and under `index` in `--json`.
`recorder health` means alive only: exit 0 while the heartbeat is under 120 s old, 1 otherwise; it is the
container's health check, so nothing that acts on it can restart a recorder that records. `recorder health
--index` exits 1 also while the index is closed, a database setting is refused or index writes are failing,
naming the reason after the heartbeat age: that is the check for a deploy step. A state left by another process
(its pid or host differ from the lock's owner) is ignored.

Without the database (any row above where no index row is written): fetching, segments, sidecars, `runs.jsonl`,
`recorder-events.jsonl`, the gap and staleness computation, `recorder status`, the `.recorder.lock` heartbeat, the
IRIS lease file and `.backfill.lock` all work, since they are files. What lags: the index rows `source`, `ingest_run`,
`raw_object`, `raw_object_segment` and `recording_gap`, and with them the API's data status (`GET /api/v1/status`
reads `raw_object.observed_at` and the running `record` run, so the sources look stale), and the realtime processor,
which adds missing `raw_object` rows itself but skips the payloads of a source the recorder never registered in
`source`. Once the database takes writes again, the reconcile rewrites the index from the files, from the day of the
oldest refused write on, within minutes, across restarts too; a bad setting lasts until a restart with a good one,
and that restart's reconcile rewrites from the start of the process that had no database.

## Politeness

Every request sends `User-Agent: <APP_NAME>/<version> (+<APP_CONTACT>)`. Sources are polled on fixed UTC slots
with up to 3 s of jitter (the DELFI original feed 20 s after the mirror's own hh:mm:01 fetch, so our bytes equal
the mirror's minute file). Every source is https; redirects are never followed (a 3xx is recorded with its
`Location` redacted), except one hop to a host the source lists (opentransportdata.swiss answers with a 302 to a
signed URL on `largeapi.opentransportdata.swiss`; the hop drops the Authorization header and the sidecar stores the
final URL with `Signature` and `Key-Pair-Id` redacted) and the DELFI timetable's sharing link; no redirect may
downgrade the scheme. The DELFI
timetable is downloaded again when the target's file name or its Last-Modified (checked with HEAD) changes.
Conditional GET with the ETag and Last-Modified of the payload we hold. A token bucket
per provider (`PROVIDER_LIMITS` in `src/sources.ts`, for example 5 per minute for opentransportdata.swiss), at
most 3 requests in flight overall, a headers deadline (20 s) and a total deadline (5 s under the cadence), a body
limit per source, capped exponential backoff after failures (base the cadence, cap 15 min; ±20 % jitter) and
`Retry-After` in seconds or as an HTTP date (honoured up to one day). A source polled every 5 minutes or less is
capped at three periods, so a minute feed is asked again within 3 minutes of a host's return: the Polish
feed's ten-minute outage of 2026-11-13 replayed with its recorded jitter left a gap of 14 minutes instead of 18
(`src/policy/backoff.test.ts`). Three, because a time-out holds one of the three in-flight slots for up to 20 s,
and the twelve minute feeds failing together then hold about 1.3 of them. A 429 or any `Retry-After` since the last
success keeps the 15-minute cap, so a rate-limited host is asked no more often than before.

## Gaps and backfill

A gap is an interval of more than twice the cadence without a successful fetch (`stored`, `unchanged`,
`not-modified` or `redirect`), computed from the sidecars, so the process being down, the machine paused and a failing
provider all show up the same way. `status` lists them; the recorder logs and indexes each gap when it closes.

`backfill-recent` compares, minute by minute, the mirror snapshots (`hh:mm:01` UTC) since `--days` ago with the
successful records, starting from the last success before that window however old it is, and fetches every minute
that no success covers, also one lost to a single failed fetch that makes no gap. It reads the mirror's day folders
(`https://stc.traines.eu/mirror/german-delfi-gtfs-rt/YYYY-MM-DD/`, named by German local date, files named in local
time with offset) at most one file every 2 s, stops at the first error, and stores them in `<HH>.backfill.seg.zst`
with `provenance: backfill:traines-mirror-day-folder` and the file URL. Minutes whose day already left the folders
are reported with the daily archive that holds them (`https://mirror.traines.eu/german-delfi-gtfs-rt/YYYY-MM-DD.tar.br`),
which `backfill-archive --day <date>` streams once. Afterwards it replaces only the gap rows that reach into its window.
Minutes that are empty files in the archive (the mirror's own failed fetches) are stored as `invalid` and stay gaps.
Other sources have no known archive; their gaps stay recorded.

## Realtime processing (`src/realtime`)

A separate process, never part of the recorder: it reads payloads the recorder committed (sidecar lines and
segment frames, the same reader as `verify`), so a failure in processing never stops recording and no source is
fetched twice. It is not wired to the shared `gerlines` database: every command refuses any database but a throwaway
one (`gerlines_wp<n>`, `gerlines_rt…`, `gerlines_test…`), checked on the name as pg reads it (`%67erlines` is
`gerlines`) and again on the server's `current_database()`, unless `--allow-shared` is given on purpose.

| Step | What it does |
| --- | --- |
| decode | `src/gtfs-rt/decode.ts` reads GTFS-RT trip updates, vehicle positions and alerts with the package's own wire reader; a feed over `DECODE_LIMITS` (250,000 entities, 1,000 stop time updates per trip, 64 translations, 250,000 informed entities per alert, 6 million nested messages, strings over 1 MiB) is a payload error |
| adapt | `adaptGtfsRt(payload, observedAt, profile)` is pure (no clock, no database) and gives the canonical events of `@gerlines/schema` (`TripObservation`, `VehicleObservation`, `AlertObservation`); profiles name each source's stop references and train numbers; stop times further than two days from the observation and delays beyond a day are left out, NUL is stripped, ids are cut to 1,024 and texts to 65,536 characters |
| match | DELFI by trip id and start date against the timetable version the payload's `feed_version` names (at most two versions in memory, about 220 MB of heap each, stops shared); an id that version lacks is read in the other loaded version when three in four reported stops agree (`trip_id_other_version`: DELFI keeps some previous-version ids for a while after a switch); a payload naming a version not loaded yet is matched by stops and times against the newest loaded one, the rest waits as `feed_version_not_loaded` and `Processor.timetableLoaded` folds the service days those payloads named again once the version arrives; a payload naming none, and every other source, reads a service day against the newest version published before that day; calendar checked, trips past midnight by GTFS time; trips DELFI adds become `is_added` instances when every stop is a known rail stop point; gtfs.de by its recorded rail timetables (`gtfsde-static-rv`, `-fv`) and stops and scheduled times, ties broken by fewest stops left over, then exact minutes, and runs with identical places and times taking the smallest trip key; VBB (when named) by its DHID stops and times; matching by stops and times looks at the runs of the Europe/Berlin day of the first stop and the days before and after, and every candidate at the best score is compared before a match is called unique; neighbours by UIC or EVA stops and times, else by train number against trips calling in the feed's own country whose times agree (scheduled times when the feed sends delays, else a shift of its stop sequence with a steady delay, `train_number_times_differ` otherwise), stops then placed by that alignment; unmatched trains go to `match_backlog` with a reason, buses and trams are counted as out of scope |
| fold | per source, in observation order: GTFS-RT delay propagation, cancelled and skipped stops, delays more than 30 minutes early read as no data, predicted times kept in order along the run (a time that would run backwards moves to the latest earlier one; finals stay), a forecast row only when a prediction changes, finals when the observation time passes the prediction, one `segment_obs` per leg of served stops, outbox events; a later feed version's stops move onto an instance's stop list by place |
| write | one transaction per payload with its `rt_payload` log row (`source_id` the recorded feed, `fold_source_id` the logical source its rows carry) and a `pg_notify` on `realtime_payload` delivered at commit; `trip_instance_source` keeps when each source named an instance first and last; alerts are `alert_message` (one row per version of the text) and `alert_scope` (each trip instance and stop place named, first seen, last hour); trips of a source without a usable static timetable (`no_static_for_source`) are counted in `rt_payload.counts`, not backlogged; a payload that fails in any step is logged with its error and no rows, and the run goes on |

Duplicates are skipped by raw object id. DELFI from Mobilithek (`delfi-mobilithek-rt`, primary) and from the traines
mirror (`delfi-gtfs-rt`, fallback) fold as one logical source `delfi-gtfs-rt`: a snapshot (the feed header's
timestamp) is folded once, the mirror's copy waits 60 s so Mobilithek's comes first (not while Mobilithek has
delivered nothing for 5 minutes), and its payload is logged as skipped. A payload older than the newest one a source
has folded (a backfilled minute) marks the service days it touches; `flush` deletes those days' stop events,
forecasts and segments, folds them again from the first payload that touched them and sends `realtime_rebuild`; the
outbox (`event`) is kept, since a refold writes the same event ids. So a run with late or repeated payloads writes
the rows an in-order run writes (the outbox may hold events an in-order run would not have sent).

```bash
DATABASE_URL=<throwaway database with the timetable loaded and the recordings reindexed> \
RECORDINGS_DIR=/abs/path/data/recordings \
node --max-old-space-size=1536 src/realtime/cli.ts live [--since ISO] [--checkpoint /abs/state.gz] \
  [--sources a,b] [--horizon-hours 48] [--poll-seconds 5] [--duration-minutes N]
node --max-old-space-size=2200 src/realtime/cli.ts replay --from 2026-10-26T21:00:00Z --to 2026-10-27T07:00:00Z \
  [--sources a,b] [--speed N] [--shuffle-seed N --rounds 3 --duplicates 0.1] \
  [--split-at 2026-10-27T02:43:00Z] [--feed-version-ids 1,3] [--report FILE]
node src/realtime/cli.ts check         # invariants, data facts, table fingerprints, sizes
node src/realtime/cli.ts reset --yes   # empty the realtime tables of the throwaway database
```

`live` follows the sidecars as the recorder appends them (backfill sidecars too), decodes each new frame against
the last one of its segment, adds the index rows the recorder has not written yet (only for sources it registered),
and processes every payload once, oldest first. Without `--since` it starts at the oldest payload processed in the
horizon, else ten minutes back. Every 5 minutes it takes a `delfi-gtfs` version that reached `loaded` (the days its
payloads named are folded again); a version no payload named for 30 hours leaves memory; per-day caches are dropped
when the local day changes, payload bookkeeping after the horizon; newer gtfs.de statics are reloaded. With
`--checkpoint` it writes its fold state every 10 minutes and at stop, and a restart with the same versions loaded
goes on from it (otherwise the processed payloads of the horizon are folded again). It logs JSON lines, a memory line
every minute and the database size every hour.

`--speed N` runs a virtual clock at N times real time (0 delivers as fast as processing goes). The timetables are the
newest two loaded `delfi-gtfs` versions published by `--to` (or exactly `--feed-version-ids`); load each with
`gerlines-static-import load` and index the recordings with `recorder reindex` first. The report gives, per source,
the match rate and the reasons, delays read as no data, times kept in order and payloads per feed version (with
`--split-at`, also apart before and after that instant), and per category the timetable runs under way in the window
that any source matched (`timetableCoverage`). `check` counts, among others, `segment_negative_run` and
`forecast_backwards` (a stop reached before the one before it was left), both 0 on a correct run.

### DB Timetables (IRIS) as a realtime source

With `--sources` naming `db-iris`, the processor folds every recorded `db-iris-plan-<eva>` and `db-iris-fchg-<eva>`
answer (and `db-iris-rchg-<eva>`, which the recorder does not poll) under the one logical source `db-iris`
(`src/realtime/iris.ts`, registered by `fold-sources.ts` with the DB Timetables licence). The XML parser refuses
impossible dates, reads the repeated autumn hour by the request time, and maps meta EVA numbers to their station.
Plans and change answers are kept in books per fold; a train is matched by its number and planned time, or by its
planned stops, and a numbered train needs two stops, or one when its label's category equals the run's. Only `hsr`,
`ld` and `night` runs take IRIS rows (others are out of scope as `iris_not_long_distance`), and among the sources of
an `hsr` or `ld` run the D-041 priority decides (`chooseSource`, shared with `services/live` and the detail API). An
answer waits 30 s on the processing clock (`IRIS_HOLD_MS`) so answers that arrive out of order fold in order (0
rebuilds against 30 without the hold on a shuffled replay of the probe fixture), and a positive delay at the first
stop an answer names is carried back, as propagated, to the unreported stops before it. The checkpoint holds the books
(`iris-plan`, `iris-change` lines), and a rebuild reaches back to the first answer of the trips it touches. The
recorder runs the lane only with `RECORDER_DB_APIS=1` (the cover comes from
`spikes/sp-2-coverage/scripts/iris-cover-weekday.sh`); [docs/KEYS.md](../../docs/KEYS.md) has the call budget. A
replay of the evening of 2026-11-08 raised live coverage from 66 to 95 % for high-speed and from 39 to 92 % for
long-distance runs, and a restart from the checkpoint kept every IRIS row. No live processor runs yet, so IRIS delays
reach the map in replays only.

## Notices and lift states (`src/signals`)

`node --max-old-space-size=1024 src/signals/cli.ts parse --from DAY [--to DAY]` reads the recorded IRIS answers and
FaSta states of whole UTC days into `train_notice`, `facility_state` and `signal_payload` (WP-12.4,
[architecture](../../docs/architecture.md) section 5, [ADR-0015](../../docs/adr/0015-notice-links-to-trains.md));
`report` prints totals and row digests. A notice whose cause involves persons is stored under an HMAC of its message
id, so IRIS answers are parsed only with `SIGNALS_NOTICE_KEY` (at least 32 characters, for example
`openssl rand -hex 32`): without it the command exits 2 and marks nothing read; `--only fasta` parses lift states
without a key. The database keeps a fingerprint of the key that wrote it (`signal_notice_key`) and refuses a run with
another key. **Keep the key with the database's backups.** If it is lost, the neutral rows can no longer be matched
across runs: empty `train_notice`, `signal_payload` and `signal_notice_key` and parse again from the recordings that
still exist (the raw files of older days may already be gone).

## Disk guard

Every minute the recorder checks free space under `RECORDINGS_DIR` (available blocks times the fragment size) and
pauses fetching below `RECORDER_DISK_FLOOR_GIB`; pause and resume go to the log and to `recorder-events.jsonl`.

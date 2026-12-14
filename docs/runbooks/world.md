# Runbook: the local world

The local world shows a recorded day as if it were live: one database (`gerlines_world`), one rendered window of
frames with its shape packs, and the API, whose clock is the replay's. Nothing is fetched from a realtime source and
the recorder is never started.

## Start, look, stop

```bash
pnpm world:up        # Docker if needed, database, Valkey, replay server, API, assistant, web; prints the address to open
pnpm world:status    # what answers, with pids; exit 1 when something is down
pnpm world:down      # stops the four processes; the database and Valkey stay up
```

- The train models come from `tools/trainforge/dist`, which the world serves as it is: after a change to the models run
  `pnpm --filter @gerlines/trainforge build` and reload the page. After a catalogue change run `pnpm db:migrate` and
  `uv run gerlines-catalog load` then `photos load --include-pending` (pipelines/catalog) against the world database.
- It needs Node 24, `pnpm install`, the containers `gerlines-db-1` and `gerlines-valkey-1`, and `world.json` in
  `data/world/` (`WORLD_DATA` names another data folder, `WORLD_FILE` another world file). Logs and pids are in
  `run/` beside the world file.
- The assistant answers from recorded streams only (`ASSISTANT_MODE=recorded`, no model key passed on). The boards are
  prepared for `start` (`BOARDS_WARM_AT`).
- The forecasts come from `forecasts/` beside the world file. `world:up` copies there only files whose sha256 is the one
  `packages/schema/src/model-registry.json` names, and prints the names it found no such file for.
- Every process listens on 127.0.0.1 only, whatever the shell sets, and gets the variables `scripts/world/plan.mjs`
  names for it and `PATH`, `HOME` and the like, never the keys of `.env`.
- Ports: replay 8798, API 8797, assistant 8921, web 5950. A port held by a process the command did not start is an
  error, never a reason to stop that process.
- The replay runs at real speed from `start` and begins again at the first head after the last one. The API reads the
  replay's time once at its start, so `world:up` restarts the API whenever it had to start the replay.

## world.json

| Key | Meaning |
| --- | --- |
| `database` | `gerlines_world`, or a name that starts with `gerlines_world_` |
| `render`, `report` | a finished `live render` and its report (the report names the trip behind every frame key) |
| `packs` | the packs directory of the render's shape epoch; packs of another epoch draw nothing |
| `playback` | the playback cache (`live playback render`) |
| `start` | the instant the replay starts at, inside the render |
| `router` | optional, for example `http://127.0.0.1:8092`: `world:up` then also starts the container `gerlines-router-1` (measured 1.5 GB, its limit is 3 GB) and journeys answer. The run the container mounts must cover the world's days; the timetable of the run may be older than the database's |

Paths are absolute or relative to the folder of `world.json`.

## Router and reach

Journeys and the reach (How far from here) need a router run, the `router` key of `world.json`. MOTIS limits the search
behind the reach to 90 minutes unless the run's configuration says more, and the panel then says how far it looks. To switch
a run imported earlier to six hours (no new import; replace `<run>` with the run the container mounts):

```bash
bash services/router/scripts/container-config.sh <run>
docker restart gerlines-router-1
```

Run it in the folder that holds `data/router`. Restart the API only when its code is older than the reach. A restart of the
router was measured only on a separate copy of `rail-2026-11-02b`, where 360 minutes took 0.08 to 0.12 s a search. Journeys plan
on the timetable of the run, which may be older than the database's.

## What `world:up` writes

- Logs and pids in `run/`, the forecasts of the registry in `forecasts/`, both beside the world file.
- Pack sets: the replay runs with `--pack-sets` and writes `sets/<epoch>/` into the folder `packs` names, so that
  folder must be writable. The test run of 2026-12-03 wrote 32 MB there, its first set in 15.5 s; with simplified
  shapes a set is about 13 MB on disk (plain, brotli and gzip) and takes about 8 s. A new set is due every 10 minutes
  and older ones are pruned (`PACK_SETS_KEPT`, 6); the folder's size after several windows was not measured. A replay
  that was already running when the flag came needs `pnpm world:down` and `pnpm world:up`.
- A page opened before the first set is built asks for single packs, about 2,100 instead of about 85 requests.

## Pack sets after a change of their coding

A replay names its sets by the replay's clock, so the same ids come back on every loop and after every restart, and
a set that is on disk for an id is adopted as it is. Sets written by an older build therefore stay in use until they
are moved away. To let the world serve the sets of the current build (since 2026-12-07 simplified shapes, format 1.5:
5 parts of about 3.1 MB brotli instead of 14 to 15 parts of 8.0 MB):

```bash
pnpm world:down
mv data/world/live/packs/sets data/world/live/packs/sets-before-1.5    # or delete it; nothing else reads it
pnpm world:up                                                           # the replay builds the first set in about 10 s
ls data/world/live/packs/sets/1/b/*/                                    # 0.bin to 4.bin with .br and .gz, shapes.json
```

A page built before format 1.5 (an open tab from before the merge) reads the simplified shapes as full ones and
draws within 5 m of the track at every zoom: reload it.

The single packs (`s/<epoch>/`) and the render are not touched. A browser profile that loaded the world before holds
the old parts of those ids as immutable for a year: use a fresh profile or clear its cache, else it mixes old parts
with the new part count (it still draws every train, the missing shapes come as single packs). `window.gerlinesLive.diagnostics()`
on the page shows what arrived: `packSets.sets` 5, `shapes.simplified` about 2,100 at the national zoom, and
`transferredBytes.packs` about 3.2 to 3.7 MB after a first load instead of about 8.1 MB.

## Pack sets of the playback hours

A played hour reads its tracks from the window's own pack set. Windows rendered before 2026-12-07 have none and
fall back to one request per shape (622 on a first pick). To build them, once, with the world down or up:

```bash
cd services/live
node src/cli.ts playback sets --cache <abs>/data/world/live/playback --packs <abs>/data/world/live/packs
```

It prints one line per window (`built`, parts, shapes, bytes; `failed` with the reason for a window whose set could
not be built, the others are still built); 25 hours took 107 s and added 155 MB. Exit 75 means a render job holds
the cache (`render.lock`). The replay serves the new parts as soon as it runs the code that knows
the route, so restart it once after the merge (`pnpm world:down`, `pnpm world:up`); a window's index is read again
whenever its file changes. `live playback render` builds the set of every hour it renders from then on.

CI does not start the world and has none of its data: the end-to-end suite runs on recorded and invented fixtures. A green
CI run says nothing about the world; look at it with `pnpm world:status` and a browser.

## Disk

- The files of the world in `data/world/` (renders, packs, playback) were 2.9 GB on 2026-12-03 with one peak render and one
  day of playback; the database `gerlines_world` is extra and grows by the day
  (`select pg_size_pretty(pg_database_size('gerlines_world'))`).
- Keep 62 GiB free before another day is loaded: load no day under that, since a replay needs rowstore room
  before anything is compressed.
- Finals of a year of history do not fit on the laptop: 14 to 17 GB a year and about 10 GB of peak a month
  ([history.md](../history.md)).

## Load another day

One day took 2 h 11 min on a busy machine. The steps, for a Berlin day `D` with its recording in `data/recordings/`,
one at a time and at low priority:

1. `realtime replay --from <D-1>T23:00:00Z --to <D>T23:00:00Z --speed 0 --fresh-fold --allow-shared` with the timetable
   versions of the days (`--feed-version-ids`), the sources that match trains and a `--report`. Count the stop events of the
   other days before and after: a replay must not lose any.
2. `realtime check --allow-shared`. Stop when it fails.
3. `gerlines-rollups refresh --from D --to D`. Never refresh an open period: the fragments of neighbouring days would become
   days in the statistics and read as a bad punctuality.
4. `signals parse --from D` and the day after, then `signals link --from D`, only for days with an IRIS recording (from
   2026-11-08). The parser needs the notice key of this database in the variable `SIGNALS_NOTICE_KEY`. The key is a secret in
   a private file and is never committed, logged or copied into a document. The database keeps its fingerprint and refuses
   a run with another key (`services/ingest/README.md`, Notices).
5. Render the hours for playback (`live playback render`), then restart the API.

Stop when a check fails, when rows are lost or under 62 GiB of free disk.

## Rebuild

1. Copy a database that holds the timetable and shapes, migrate it, and switch its TimescaleDB jobs off: its days lie
   weeks back, so compression and refresh policies would act on them while they are being filled.
2. Load the DELFI versions of the days ([delfi-rollover.md](delfi-rollover.md), sections 1 and 2), then names,
   products, station tiers, Länder, warn areas, catalogue and aliases, and index the recordings (`recorder reindex`).
   Section 2 means all of it: `reuse` links only the patterns an earlier version already had, and the rest stay
   undrawn until they are built and loaded. Go on only when `gerlines-rail-graph unlinked --feed-version <N>` exits 0.
3. Replay one window at a time (`services/ingest`, `realtime replay`), each later window with `--fresh-fold`.
   Without it the replay folds earlier payloads again and rebuilds the days they touch.
4. Build the packs of every version (`live packs build`), then render with `--packs` and `--version-available`.
5. Render the playback hours with frame keys (next section).

## Frame keys of the playback hours

A played hour names its trains by frame key. Since 2026-12-07 `live playback render` keeps the key of every trip beside
the revision (`keys.json`, part of the revision hash), and the replay serves them at
`/playback/v1/w/<start>/<revision>/keys/<key>` and `.../trips/<id>` ([architecture.md](../architecture.md), section 7,
Playback). A revision rendered before has no keys and answers 404 `NO_KEYS`: the History card of a train picked from a
list or a link is then the recorded card without Follow and Route, and only a train picked on the map gets the frame
card. Render the world's hours again once, with the world up or down, one job at a time:

```bash
cd services/live
DATABASE_URL='<the world database, read only>' \
  node src/cli.ts playback render --cache <abs>/data/world/live/playback --packs <abs>/data/world/live/packs \
  --from 2026-11-12T23:00:00Z --to 2026-11-13T23:00:00Z --now 2026-11-14T00:00:00Z --force \
  --version-available <version id>=<the instant it was loaded>
```

- `--force` renders windows that are already in the cache; without it only missing windows are rendered.
- `--now` must lie at least 30 minutes after the last window's end (a window is rendered once it has settled), and
  the 7 day limit of the cache counts back from it, so a `--now` far after the world's day drops its windows.
- `--version-available` is the timetable version and its load time, as for the render of the world (Rebuild, step 4).
- Measured on 2026-12-07: 155 to 162 s an hour, 4,506 and 4,610 keys in the hours 10:00 and 11:00Z of 2026-11-13.
- Then restart the replay, which holds the routes of the cache (`pnpm world:down`, `pnpm world:up`). Check one hour:
  `curl -s http://127.0.0.1:8798/playback/v1/w/<start>/<revision>/keys/<key>` names a trip instead of `NO_KEYS`.

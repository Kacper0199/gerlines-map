# Development

See the whole product on a recorded day, on a machine that holds a built world in `data/world/` (the data are not in the
repository; building a world is in [runbooks/world.md](runbooks/world.md)):

```bash
pnpm install
pnpm world:up      # then open http://127.0.0.1:5950/?replay=1
```

How to set up, check and extend the GerLines monorepo. Architecture lives in [architecture.md](architecture.md),
milestones in [PLAN.md](PLAN.md), keys in [KEYS.md](KEYS.md).

## Layout

| Path | Contents | Guide |
| --- | --- | --- |
| `apps/web` | web client: React, MapLibre GL JS, deck.gl, the live worker, the 3D car layer, the side panel with the train card, stations and boards, lines, statistics, outlook, the journey planner and the assistant, playback, the legal and credits pages | `apps/web/README.md` |
| `apps/api` | HTTP API (Hono): journeys and their punctuality, router health, search, stations, boards, lines, the reach of a station, map layers, notices, warnings and weather, forecasts, statistics, train detail with vehicle identity, live keys, vehicle photos, data status | `apps/api/README.md` |
| `services/ingest` | recorder (every source, stored byte for byte), realtime processor (`src/realtime`), DB API adapters | `services/ingest/README.md` |
| `services/live` | live engine: motion plans, keyframes and deltas, shape packs, the frame server, the train detail writer | this file, section Live engine |
| `services/router` | MOTIS 2 configuration, import and measurement scripts | `services/router/README.md` |
| `services/assistant` | the assistant service: answers with a model key, or from recorded streams without one | `services/assistant/README.md` |
| `services/assistant-mcp` | read-only MCP server over the assistant's tools, on stdio | [assistant.md](assistant.md) section 13 |
| `packages/config` | shared TypeScript and Biome profiles, tests of the secret rules | |
| `packages/schema` | shared contracts (zod), among them `TrainDetail` | |
| `packages/db` | SQL migrations, the migration runner, Kysely types | `packages/db/README.md` |
| `packages/geo` | linear referencing and the motion kernel shared by server and browser | |
| `packages/live-frame` | binary live frame codec | `packages/live-frame/README.md`, `FORMAT.md` |
| `packages/i18n` | messages in nine languages (en, de, cs, da, es, fr, it, nl, pl; Paraglide), the copy lint | `packages/i18n/README.md` |
| `packages/ui` | design system components, theme tokens, the icon set and the logo | `DESIGN.md` |
| `packages/assistant-{contract,tools,grounding,evals}` | the stream contract of the chat panel, the read-only tools, numbers by reference, the golden set | [assistant.md](assistant.md) |
| `pipelines/common` | shared Python code | |
| `pipelines/static_import` | DELFI timetable import for trains (`gerlines-static-import`) | `pipelines/static_import/README.md` |
| `pipelines/rail_graph` | rail graph from OpenStreetMap and track shapes per trip pattern (`gerlines-rail-graph`, own dependency group) | `pipelines/rail_graph/README.md` |
| `pipelines/geo_base` | Germany mask, Länder, neighbours (`geo-base`) | `pipelines/geo_base/README.md` |
| `pipelines/catalog` | loads `catalog/` into the database, generates fleet rules, finds and stores vehicle photos (`gerlines-catalog`) | `pipelines/catalog/README.md` |
| `pipelines/rollups` | statistics rollups: Land areas, refresh, policy control, recomputation check (`gerlines-rollups`) | `pipelines/rollups/README.md` |
| `pipelines/backfill` | history backfill from piebro (`gerlines-backfill`) | `pipelines/backfill/README.md`, [history.md](history.md) |
| `pipelines/predict` | B1 delay forecast table, backtest, live shadow check, the forecast scorer and the outlooks (`gerlines-predict`) | `pipelines/predict/README.md`, [predictions.md](predictions.md) |
| `pipelines/signals` | warn cells, weather sites and the station alias table (`gerlines-signals`) | `pipelines/signals/README.md` |
| `pipelines/weather` | weather history per station and weather against delay (`gerlines-weather`) | `pipelines/weather/README.md`, [weather-delay.md](weather-delay.md) |
| `catalog/` | categories, operators, transport associations, vehicle series, vehicle geometry, liveries, line colours, sources | `catalog/README.md` |
| `spikes/*` | time-boxed experiments kept for their measurements (`sp-2-coverage`, `sp-4-render`, `sp-5-i18n`) | README in each |
| `infra/` | local Compose stack: db, valkey, centrifugo, live, recorder, realtime, router | `infra/README.md` |
| `scripts/` | repository checks (copy lint, data licence guard, secret scan helpers, key check), screenshot capture, the local world (`scripts/world`) | this file, [runbooks/world.md](runbooks/world.md) |
| `tools/trainforge` | procedural glTF train models from `catalog/vehicles.yaml` and `catalog/liveries.yaml`, a preview page, photo fitting scripts | `tools/trainforge/README.md` |
| `tools/photo-review` | local page to approve or reject vehicle photo candidates | `tools/photo-review/README.md` |

Every TypeScript package is private, ESM only (`"type": "module"`), licensed `AGPL-3.0-or-later`, exports its
`src/index.ts` directly (no build step for internal packages) and has the scripts `lint`, `typecheck` and `test`.

## Prerequisites

| Tool | Version | Install |
| --- | --- | --- |
| Node | 24 LTS (`.nvmrc`) | `nvm install && nvm use`; make it the default with `nvm alias default 24` |
| pnpm | 11.28.8 (`packageManager` in `package.json`) | `npm install --global pnpm@11.28.8` or `corepack enable` |
| uv | 0.13.5 or newer (`required-version` in `pyproject.toml`) | <https://docs.astral.sh/uv/getting-started/installation/>, then `uv self update` |
| Python | 3.13 (`.python-version`) | `uv python install 3.13` (uv picks it up automatically) |
| Docker | Desktop or Engine | needed for the database, Valkey, Centrifugo, the recorder, the realtime processor, the live engine and the router; not for the web client alone |
| zstd | 1.4 or newer, the command line tool | `brew install zstd` or `apt-get install zstd`; `gerlines-static-import station-tiers` decodes the recorded StaDa payloads with it (Python 3.13 has no zstd module), and its tests fail without it when `CI` is set or database tests are required |

pnpm 12 is not used yet (decision D-012). uv older
than 0.13.4 trusts the compromised emSign root certificate (advisory GHSA-hq85-5cpj-mr62), hence the floor.
`nvm alias default node` would follow every new major release (Node 26 included), which `engines` rejects.

## First-time setup

```bash
nvm use
pnpm install            # installs JS dependencies; never installs git hooks
uv sync                 # creates .venv with ruff, pytest and the pipeline packages
pnpm hooks:install      # installs the lefthook pre-commit hook into .git/hooks (once per clone)
cp .env.example .env    # then fill it in, see docs/KEYS.md
```

`pnpm install` never writes git hooks: the lefthook postinstall script is denied in `pnpm-workspace.yaml`
(`allowBuilds`) and `lefthook.yml` sets `no_auto_install`. After changing `lefthook.yml`, run
`pnpm hooks:install` again.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm check` | `turbo run lint typecheck test` over every package |
| `pnpm check:quick`, `pnpm check:full`, `pnpm check:e2e`, `pnpm check:merge` | the CI checks on this machine at four depths (section Local checks) |
| `pnpm turbo run lint typecheck test` | the same, as CI runs it; a second run with no changes is a full cache hit |
| `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` | one turbo task over every package |
| `pnpm turbo run test --filter=@gerlines/schema` | one task for one package |
| `pnpm infra:up`, `pnpm infra:down`, `pnpm infra:ps`, `pnpm infra:psql` | local Compose stack (db and valkey; `pnpm infra:up:live` adds Centrifugo; `pnpm live:packs` then `pnpm live:up` start the `live` service on `127.0.0.1:8790`), see `infra/README.md` |
| `pnpm world:up`, `pnpm world:status`, `pnpm world:down` | the local world: a recorded day shown as if live, with replay, API, assistant in recorded mode and web; never starts the recorder ([runbooks/world.md](runbooks/world.md)) |
| `node scripts/demo/record.mjs` | films the silent demo clips of the README on the local world; they show recorded data of 13 November 2026; options, needs and checks in [scripts/demo/README.md](../scripts/demo/README.md) |
| `playwright-cli -s=probe run-code --filename=apps/web/scripts/<probe>.js` | the browser probes: `fps-probe-scenes.js` (one named scene: national, city, follow, line), `soak-probe.js` (heap and WebGL objects over time), `fps-probe.js`, `motion-probe.js`, `lcp-probe.js` (how to open the page first: `apps/web/README.md`) |
| `pnpm db:migrate`, `pnpm db:status`, `pnpm db:reset`, `pnpm db:types` | migrations and Kysely types, see `packages/db/README.md` |
| `GERLINES_DB_TESTS=required pnpm db:test` | database integration tests; without the variable they skip only when no server answers |
| `pnpm --filter @gerlines/web dev` | the map on 127.0.0.1; it draws our live engine's trains from `/live/v1` (set `LIVE_PROXY_TARGET` to a `live run` or `live replay` server). Without one the map draws no trains and the time dock says No live server is running; nothing else needs setting up for the map itself |
| `bash scripts/serve-variants.sh` | the design variants on `http://127.0.0.1:8765/design/variants/index.html` (another port as the first argument); it serves a folder of symlinks that holds only `design`, `apps/web/public` and the maplibre-gl package, so the project root with `.env` is never served |
| `pnpm --filter @gerlines/api dev` | the HTTP API on `127.0.0.1:8787`, or `API_PORT` (empty means the default) (`apps/api/README.md`) |
| `pnpm lint:copy` | the copy lint over every message (section Copy lint) |
| `pnpm format` | Biome: format and apply safe fixes to TS, JS, JSON and CSS |
| `pnpm lint:root` | Biome on root config files (also runs before every package `lint`) |
| `pnpm deploy:check` | `bash scripts/check-deploy.sh`: renders the production overlay with dummy values and fails on a published port other than the edge, a default secret or a dev flag; needs Docker, starts no service ([docs/runbooks/deploy.md](runbooks/deploy.md)) |
| `pnpm --filter @gerlines/web operator-groups` | regenerates `apps/web/src/modes/operator-groups.generated.ts` from `catalog/operators.yaml` after a catalogue change (a web test fails while it is stale) |
| `bash scripts/check-keys.sh` | checks every API key in `.env` against its provider, prints PASS, WARN, FAIL or SKIP, never the values (docs/KEYS.md) |
| `pnpm secrets:scan` | secretlint over the working tree |
| `pnpm secrets:staged` | secretlint over the staged content (what the pre-commit hook runs) |
| `pnpm exec lefthook run pre-commit` | run the pre-commit hook without committing |
| `pnpm turbo run test --filter=@gerlines/config` | secretlint fixture tests for this project's key formats |
| `node scripts/check-gitleaks-rules.mjs <path to gitleaks>` | the same fixtures against `.gitleaks.toml` |
| `gitleaks git --config .gitleaks.toml --redact --log-opts=--all .` | gitleaks over the full history, as CI runs it |
| `uv sync --frozen` | install Python dependencies exactly as locked |
| `uv run ruff check .` and `uv run ruff format --check .` | Python lint and format check |
| `uv run ruff format .` | format Python |
| `uv run pytest -m "not db" --ignore=pipelines/rail_graph` | Python tests without a database, as CI runs them |
| `uv run pytest -m db --ignore=pipelines/rail_graph` | Python database tests (throwaway databases on the local `db`) |
| `uv sync --group rail-graph` then `uv run --group rail-graph pytest pipelines/rail_graph` | rail graph tests (need osmium and scipy); plain `uv run pytest` fails on them without the group |
| `uv run --frozen reuse lint` | REUSE licence compliance (reuse and its dependencies locked in `uv.lock`) |
| `node scripts/check-data-licences.mjs <reuse spdx output>` | no data file only under the AGPL catch-all (Licensing) |
| `actionlint` | workflow lint; install the pinned binary from the actionlint release page |

The pre-commit hook runs Biome on staged TS, JS, JSON and CSS files, ruff on staged Python files and secretlint on
the staged content (an export of the index, so a secret that is staged but removed from the working tree is still
caught). It works offline. Biome and ruff read the working-tree copy of each staged file, so with partial staging
they may check slightly different content than the commit; the secret scan always checks the index.

Without an installed hook, run `pnpm secrets:staged` before every commit.

## Copy lint

Every interface message lives in `packages/i18n/messages/` (one file per language, nine languages). `pnpm lint:copy`
(also part of the `@gerlines/i18n` `lint` task, so of every `turbo run lint` and of CI) fails on:

- double dashes, slashes, quotation marks, semicolons, middle dots, em and en dashes in any message, after NFKC
  normalisation so lookalike characters count too (URLs and `{placeholders}` are ignored);
- a key missing in a locale or extra to it, and placeholders or plural forms that lose a placeholder of English;
- a key that no component reads.

A message that really needs one of these characters goes into `packages/i18n/copy-lint.allow.json` with a reason;
a stale or invalid entry fails as well. Details and the rule for adding a message or a language:
`packages/i18n/README.md`.

## Database and migrations

The local database is TimescaleDB with PostGIS in Docker on `127.0.0.1:5433` (`pnpm infra:up`); the PostgreSQL that
may be installed on the host (port 5432) is not used. Migrations are plain SQL pairs in `packages/db/migrations/`
(`NNNN_name.up.sql`, `NNNN_name.down.sql`); `main` holds 47 migrations from 0001 to 0111, numbered with gaps
(`packages/db/README.md`, Tables, names the migration of each table).

```bash
pnpm infra:up                               # db and valkey, waits until healthy
pnpm db:migrate                             # apply pending migrations
pnpm db:status                              # applied and pending; fails when an applied file changed
GERLINES_DB_TESTS=required pnpm db:test     # integration tests on a throwaway database
```

Before it runs, rolls back or reports status, the runner checks the recorded history against the files
(`verifyHistory` in `packages/db/src/migrations.ts`). It refuses when:

- an applied migration has no file any more, or its file was renamed;
- the checksum of an applied up or down file changed (never edit an applied migration; add a new one);
- a pending migration is numbered below the highest applied one.

The last rule decides how to number a new migration: take a number above the highest applied in every database the
change will meet, and below the numbers already used on unmerged branches, so the branches can merge in any order
without renumbering. A migration that waits on a branch while a higher number is applied elsewhere must be
renumbered before it can run there. Rules for statements that cannot run in a transaction and for correcting a down
file are in `packages/db/README.md`.

### Migration safety

A database is often ahead of code that still runs against it: the recorder migrates at start and runs for days. An
older runner meets migrations it does not know with `applied migration <n> <name> has no file` and applies nothing;
the recorder logs `migrations not applied, recording continues` and keeps writing into the newer schema. So migrations
are expand and contract: a release adds, a later release removes what no running code reads or writes any more. Two
checks hold that line (details and the marker in `packages/db/README.md`, "Migration safety"):

```bash
pnpm lint:migrations                              # under a second; also in check:merge and CI's policy job
pnpm db:smoke-previous                            # the base's writer tests on this branch's migrations, about 15 s
pnpm db:smoke-previous --seed /tmp/drop.sql       # proves a break fails: a seeded migration numbered after HEAD's
```

- The lint fails on a migration without its pair, a bad or out-of-order number, any edit of a migration that exists on
  the base, and a destructive statement above the baseline 0101 without `-- contract: <earlier migration, release or
  commit> <reason>`; SQL it cannot read fails too. Its base is the merge base with `main`, on a branch in CI too, so a
  branch may fix its own unmerged migration; on `main` CI compares with the green base or the push's previous commit,
  else with `HEAD^1` (said in the header: all a `--no-ff` merge made on `main` brought in, only the last commit after a
  fast-forward), and a commit that already has a green `ci-ok` is not linted again. A detached HEAD at the tip of
  `origin/main` counts as `main`. A marker's commit or release tag must be an ancestor of HEAD.
  A migration is never edited once applied.
- The smoke migrates a throwaway database with HEAD's migrations, asks the base's runner what an older recorder would
  do there, then runs the base's own writer tests (schema rows, recorder index, realtime, signals, warnings) against
  HEAD's migrations. It runs only when the migrations differ from the base (`--base <ref>`, else the merge base with
  `main`), and CI runs it in the `db` job only when a migration changed. It does not cover the Python writers
  (timetable import, catalogue, reference areas, backfill, rollups, weather) or the readers of `apps/api` and
  `services/live`; the README says why.

## Recorder

The recorder fetches every realtime and static source on its own schedule and stores each payload byte for byte in
compressed segment files under `data/recordings/` (git-ignored), with an index in the database and gap tracking.
It runs as the Compose service `recorder`:

```bash
pnpm infra:up
pnpm recorder:up        # builds the image and starts recording; it applies pending migrations at start
pnpm recorder:status    # per source: last success, last error, objects and bytes today, gaps
pnpm recorder:logs
```

Sources, cadences, the storage format, retention, golden days, backfill from the DELFI mirror's archive and the
disk guard are described in `services/ingest/README.md`. Sources that need a key (Mobilithek, DB, Switzerland,
Belgium) stay off until the key is in `.env` and passes `bash scripts/check-keys.sh` ([KEYS.md](KEYS.md)).

## Realtime processing

The realtime processor (`services/ingest/src/realtime`) reads the payloads the recorder stored, matches them to
timetable trips and writes stop events, forecasts, per-segment observations and alerts. It never fetches a source
itself. Every command refuses any database but a throwaway one (`gerlines_rt…`, `gerlines_wp<n>`,
`gerlines_test…`) unless `--allow-shared` is given.

```bash
export POSTGRES_HOST=127.0.0.1 POSTGRES_DB=gerlines_rt   # the other POSTGRES_* come from .env or the Compose defaults
export RECORDINGS_DIR="$PWD/data/recordings"     # absolute path
pnpm --filter @gerlines/ingest realtime replay --from 2026-10-26T21:00:00Z --to 2026-10-27T07:00:00Z --speed 0
pnpm --filter @gerlines/ingest realtime check     # invariants, data quality counts, table sizes
pnpm --filter @gerlines/ingest realtime platform-fill --days 2026-11-13 --feed-version-ids 53   # planned tracks IRIS names, counted; --apply writes
pnpm --filter @gerlines/ingest realtime live      # follow the recordings as they are written
pnpm --filter @gerlines/ingest realtime --help
```

The database needs the timetable loaded first (`uv run gerlines-static-import load`, see
`pipelines/static_import/README.md`) and the recordings indexed (`recorder reindex`). The Compose profile
`realtime` runs `live` as a service against the shared database (`--allow-shared`); on `main` it is defined but not
started by any `pnpm` script.

## Live engine

`services/live` turns the timetable and the realtime forecasts into a motion plan per train and publishes them as
binary keyframes and deltas (`packages/live-frame/FORMAT.md`), plus one shape pack per track shape. Clients evaluate
the plans by distance along the shapes ([ADR 0001](adr/0001-computed-positions-on-matched-track.md)). The engine
reads the database only (`DATABASE_URL` or `POSTGRES_*`; `SHAPES_DATABASE_URL` optionally supplies the shapes from
another database).

```bash
cd services/live
pnpm live packs build --out /abs/live --timetable-version <feed_version_id>
pnpm live render --from 2026-10-25T15:00:00Z --to 2026-10-25T17:00:00Z --out /abs/render --report /abs/render.json
pnpm live verify continuity --out /abs/render --packs /abs/live --report /abs/render.json --time-scale 10
pnpm live verify compare /abs/render-a /abs/render-b
pnpm live run --out /abs/live --memory-keys
pnpm live --help
```

| Command | What it does |
| --- | --- |
| `packs build` | writes `DIR/s/<epoch>/<shape number>.bin` for every drawable shape of a timetable version and runs the geometry gate: hairpins (turns above 160 degrees not at an intermediate stop), U-turns and falling M; exits 1 when a shape has a fault that its `--allow-*` list does not name by shape number (none by default) or when no shape is linked to the version (`--timetable-version` is required). The packs are written either way; `DIR/s/<epoch>/complete.json` marks the version only after a full build of more than 0 shapes without failures that passed the gate, and a new build of that version drops its mark first. Build again for every new shape epoch |
| `render` | runs the engine over a past window on a virtual clock against the recorded forecasts and writes every keyframe and delta under `--out`; `--report` writes the run's report with the heads the `verify` commands read, `--detail-check` also builds and checks every train detail; `--restart-at` restarts the engine once from its own frames, with `--restart-lost-keys` on an empty key store |
| `verify continuity` | a headless client follows a render with the packs and counts jumps, stalls, backward motion and positions off the track |
| `replay` | serves a finished render as if it were live: `/live/v1/head` follows a virtual clock over the render's heads at `--speed`, objects from `--out`, shape packs from `--packs`; no database (default port 8788). `--pack-sets` also builds pack sets (below) |
| `verify chain`, `verify compare` | simulated clients joining at random heads; sha256 of two renders (determinism) |
| `run` | follows realtime, publishes frames under `--out`, serves `/live/v1/head`, `/live/v1/k/…`, `/live/v1/d/…`, `/live/v1/s/<epoch>/…` and `/healthz` on `127.0.0.1:8790` (`--port`; the API keeps 8787); writes train details to Valkey (`VALKEY_URL`, or `--memory-keys` without Valkey and without details) and pushes notices to Centrifugo when `CENTRIFUGO_URL` is set. Until `--out/s/<epoch>/complete.json` marks the packs of the current shape epoch for the newest loaded timetable version it answers 503 on every path and logs once a minute |
| `playback render` | renders each settled UTC hour of the window (default the last `--last 24` hours) that the cache `--cache` lacks, at a delta every 10 s and a keyframe every 300 s, then drops windows older than 7 days, replaced revisions after two hours and the oldest windows above `--budget-mb`; one job per cache (`render.lock`, exit 75 while it is held), niced; `--packs` is the pack gate of `run` ([ADR 0014](adr/0014-playback-windows-from-history.md)) |
| `playback sets` | builds the pack set of every window of `--cache` that has none, from the single packs of `--packs`: the shapes the window's frames name, in a few parts under its revision, named in its index; no database, the cache's lock as `playback render`, which builds the same set for every window it renders or finds without one |
| `playback serve` | serves `/playback/v1/*` from a cache and `/live/v1/s/*` from `--packs` for development; `--render-on-miss` renders a missing window on request, on loopback hosts only. `run` serves the same routes read only when `LIVE_PLAYBACK_DIR` names the cache |

A restart of `run` on the same `--out` continues the published chain (the head, its keyframe and the deltas after it)
and needs no cleanup, also with `--memory-keys` or after Valkey lost its keys or came back older: new trip keys start
above the clock floor and above every key of the newest frames on disk (`live starting` logs this `keyFloor`), and a
key goes on only as the train it stood for (same train number, line, category and shape). Beside each keyframe, and
each delta that adds keys, `run` (and `render` with `--restart-at`) writes the trip instance behind every key to
`--out/ids/k<seq>.json` and `ids/d<seq>.json` (never served, pruned with the frames), and a restart reads the restored
chain's keys from those lists before it asks the key store, and writes them back to Valkey where it has no mapping
(SET NX, the mappings' TTL), so the API resolves those keys again. So a train keeps its key and its published plan
whether Valkey kept the key or not; only a train no list names leaves and re-enters once under a new key in the first
delta. When the chain cannot be read back it starts a new one above every sequence on disk and every key of the newest
frames, with the reason in the same log line; a read that fails for another cause than a missing file (EIO, EACCES)
gives the reason `unreadable: <code>` and also starts a new chain above the highest sequence it could list (0 when the
folder itself cannot be listed: the clock floor then decides), instead of a start that fails for ever; a transient
error (EMFILE, ENFILE, EAGAIN, EBUSY, EINTR) is retried and, if it stays, fails the start. One engine holds
`--out/engine.lock` (pid, host, start; the file's modification time is the heartbeat, touched every 10 s): `run` and
`render` on a held folder exit with `OutputLocked`, naming the holder; a lock without a heartbeat for 60 s, one whose
pid no longer runs on this host, or this pid's from an earlier life (a restarted container) is taken over (`run` logs
`took over a stale engine lock`). An engine whose lock was taken over or removed while it ran (a long sleep or pause)
writes nothing more, logs `engine lock lost` and exits with `LockLost`. `pnpm --filter @gerlines/live
test:integration` with `VALKEY_TEST_URL` runs this restart against a real Valkey on database 15 of that server, which
the test owns and flushes; `GERLINES_VALKEY_TESTS=required` fails the run when no Valkey answers.

`/healthz` of `run` answers 503 with `engineSilentS` once no tick has completed for 30 s (`ENGINE_STALL_MS`): a
tick completes when it wrote its head, and a tick that throws or hangs sends no heartbeat, nor do the steps of the
same second after it. Both answers carry `tripsLeftOut`, the trips out of the frames because their evaluation threw
or the frame encoder refused their record (each such trip leaves at once, is logged once as `trip left out` and
comes back when a plan of it passes; the minute `tick` line carries the same count). A failing tick is logged
as `tick failed` with `failedInARow` on the first failure, then every 60th in a row and whenever the error changes,
and `tick recovered` gives the count. The status the API and the web show follows the same ticks: the engine
confirms only a tick that reached its end, and `GET /api/v1/status` reports the live engine stale after 30 s and
down after 15 minutes without one.

Relative paths are resolved against `services/live` (pnpm runs the script there), so pass absolute paths. The
Compose service `live` (profile `live`) runs `run` with `LIVE_DIR` (default `data/live/run`) mounted at `/live`;
build the packs into that directory first, as `infra/README.md` describes. The train detail writer can also run
alone: `pnpm detail render --at <ISO instant>` (in `services/live`, `--help` for options) builds every running
train's detail and checks it against the `TrainDetail` schema; `apps/api` serves it at `/api/v1/trains/{id}`.

### Shape epochs and packs

Frames name shapes by number within a shape epoch: the highest epoch in `shape_registry` of the database the engine
reads (`DATABASE_URL`), carried in every frame header and in a render's report (`shapeEpoch`). Packs sit at
`DIR/s/<epoch>/`, so a render or a running engine is served with the packs of its own epoch: `replay --packs` and the
`live` directory must hold `s/<epoch>/` of that epoch. A new set of shapes, a new shapes load or a
`SHAPES_DATABASE_URL` that points at another load, is a new epoch:

1. Register it in the database the engine reads, above every epoch there (the registry is append only, migration
   0057): `INSERT INTO shape_registry (epoch, note) VALUES (<highest + 1>, '<which shapes, from which load>')`.
2. Build its packs with the same `DATABASE_URL` and `SHAPES_DATABASE_URL` the engine will use:
   `pnpm live packs build --out <dir> --timetable-version <id>`. Known faulty shapes are allowed by number only
   (`--allow-u-turn-shapes <no>,<no>`, repeated options merge). Without a passing, full build there is no `complete.json`.
3. Start `live run` again, or render again: a running engine keeps the epoch it started with, and a new one waits for
   `complete.json`.

Loading other shapes or links into the database a registered epoch was built from, without a new epoch, makes frames
name shape numbers that the epoch's packs do not hold. A packs directory built before `complete.json` existed gets it
from one more `packs build` run (the packs are kept, about 2 minutes for a national timetable).

To watch a render in the browser without a database, serve it with `replay` and point the web dev server at it
(`LIVE_PROXY_TARGET` forwards `/live` and `/replay`, so the page stays on one origin):

```bash
cd services/live && pnpm live replay --out /abs/render --packs /abs/live --report /abs/render.json \
  --speed 10 --loop --port 8788
LIVE_PROXY_TARGET=http://127.0.0.1:8788 pnpm --filter @gerlines/web dev    # then open /?replay=10
```

A recorded render names no pack sets, so a joining browser asks for the track of every train in the country by itself.
`replay --pack-sets` builds a set for the window of the replay's time, writes it below the `--packs` folder
(`sets/<epoch>/`) and names it in the head. That folder must be writable; `pnpm world:up` passes the flag. Measured on
2026-12-03 over the peak render, first load of 22 s at 1440 and 390: 2,147 pack requests without sets, 85 with them (15
set parts, 70 single packs). The first set held 2,101 shapes (8.1 MB brotli) and took 15.5 s to build; a page loaded
before that gets single packs. The second window and a loop back to the start were not watched.

Since format 1.5 the shapes of a set are simplified within 5 m (FORMAT.md 5.6): the same first set is 5 parts of
3.07 MB brotli and takes 8.3 s (measured 2026-12-07, 706,836 of 2,136,746 vertices). `LIVE_PACK_SET_TOLERANCE_M=0`
in the environment of `run` or `replay` builds full shapes again, a number from 0.5 to 50 another limit. A set
already on disk is adopted as it is, whatever its coding, so a folder that holds sets of an older build keeps
serving them for their ids: a replay repeats its ids on every loop, see [the world runbook](runbooks/world.md), Pack
sets after a change of their coding.

### Deadlines and back-off in the web client

Reads of our API go through `apiFetch` (`apps/web/src/api-fetch.ts`), never the bare `fetch`. Its deadline covers the body:

| Read | Deadline |
| --- | --- |
| lookups and everything not named below | 15 s |
| boards, statistics, journeys, profiles, the day ribbon, the fastest sections | 30 s |
| the reach | 60 s |

The assistant's chat and capabilities, and callers of the status client that pass a fetch of their own, keep theirs.

| Failure | What the client does |
| --- | --- |
| a read of a panel or list | `useAutoRetry` asks again after 15, 30, 60 and then every 120 s, later when `Retry-After` says so; never for not configured, not found or invalid. Try again stays |
| the live head | reads again ever more rarely, at most 15 s apart |
| shape packs | after 8 failures in a row the queue pauses 2 s, doubling to 15 s, and one pack probes |
| a timed answer of a map layer without the fields its reader needs | counts as an error and is asked for again after 30 s |
| tiles of the base map | after 3 lost in a row, or a lost tile description, a notice; asked for again every 30 s |

A new panel that reads the API uses both `apiFetch` and `useAutoRetry`. The board does not abort a running read when the
clock moves on. The deadlines have unit tests only; no hanging connection was forced in a browser.

The web client's address parameters (`?live=`, `?replay=`, `?probe=1`) and its continuity
probe are described in `apps/web/README.md`, section Our own trains.

## Train models and the 3D cars

The map draws our engine's trains as 3D cars once a car is wide enough on screen (about zoom 16;
[architecture.md](architecture.md), section 8.4, and [ADR-0013](adr/0013-3d-car-hand-over-by-screen-width.md)). The
models come from `tools/trainforge` and are not in git, so build them once per clone and after every change under
`catalog/` or `tools/trainforge`:

```bash
pnpm --filter @gerlines/trainforge build    # writes tools/trainforge/dist: manifest.json, palette.png, models/
```

The web dev and preview servers serve `tools/trainforge/dist` at `/trains/`, and `vite build` copies it into
`apps/web/dist/trains/`; `pnpm build` (turbo) builds the forge first. Without a forge build the page draws chevrons
only, `vite build` warns "no forge build", and the browser console shows `[cars] train models failed to load` with
a retry delay that doubles from 1 s to 1 min. For frame budget runs, `?probe=1&carRadiusKm=<km>` widens the radius
in which trains are drawn as cars (still at most 300 trains). The forge's own commands, preview page and output
format are in `tools/trainforge/README.md`.

## Journey router

MOTIS 2 runs as the Compose service `router` (`pnpm router:up`) from a data folder imported by
`services/router/scripts/import.sh`; `apps/api` serves `/api/v1/journeys` when `ROUTER_BASE_URL`, `APP_NAME` and
`APP_CONTACT` are set. The import needs several GB of memory and disk: `services/router/README.md`.

## Secret scanning

Two scanners share one set of project rules:

- **secretlint** (`.secretlintrc.json`): the recommended preset plus pattern rules for the keys this project uses:
  DB API Marketplace client id and key (as variables and as the `DB-Client-Id` and `DB-Api-Key` headers),
  opentransportdata.swiss keys and bearer JWTs, Cloudflare and R2 credentials, Hetzner Cloud tokens, GlitchTip or
  Sentry DSNs with a key, and Postgres passwords with a real value. It runs in the pre-commit hook, in
  `pnpm secrets:scan` and in CI.
- **gitleaks** (`.gitleaks.toml`): the default gitleaks rules plus the same project rules, over the full git
  history in CI, and over the commits since `origin/main` in `pnpm check:merge` (Local checks), so a value that only
  the history scan reports is found before a push.

Invented keys, tokens and hashes in tests and fixtures use the sequential hex `0123456789abcdef`, repeated to the
length the code needs: `.gitleaks.toml` allows exactly that value, so it passes both the tree and the history scan.
Any other made-up value in the shape of a key (64 hex characters, for one) is reported by gitleaks' default rules, and
once it is committed it stays in the history that CI scans.

Empty values, `<placeholders>`, `${VARIABLE}` references, reads from `os.environ` or `process.env` and the
`.env.example` value `change-me-locally` are allowed. The made-up fixtures in `packages/config/secret-fixtures.json`
(values are assembled at test time, so the file itself holds no key-shaped text) must be reported by both tools,
and the placeholders must not be; `packages/config` tests secretlint, `scripts/check-gitleaks-rules.mjs` tests
gitleaks. To cover a new key format, add a rule to both configuration files and a `mustFail` fixture.

Neither scanner reads binary files (a NUL byte, images, archives such as `.gz`): never put a secret into a binary
file, and review binary additions by hand.

## Local checks

Four commands run the checks of the CI workflow on this machine. They read `.github/workflows/ci.yml` itself (the
area lists of the `changes` job and the step scripts of every job), so for the same list of changed files a local
run and a CI run choose the same jobs and run the same commands. The list itself can differ, because the base
differs: `check:quick` compares with the merge base with `main`, CI with the nearest commit that has a green `ci-ok`.

| Command | Run it | What it runs |
| --- | --- | --- |
| `pnpm check:quick` | before each commit and before handing a branch over | the jobs CI's area map selects for the diff between the merge base with `main` (with `origin/main` when on `main`) and the working tree, staged, unstaged and untracked files included: the policy job, the typescript job, the python job without the database tests and the rail graph job. The database job, the web build, the end-to-end suite and the audit are named with the command that runs them |
| `pnpm check:full` | before a branch is pushed, and after a change to ingest, the database, a migration or a Python pipeline | every job of a run by hand except the end-to-end suite: the policy job with actionlint, zizmor and gitleaks, the typescript job, the Python tests both ways, the database job against the local database, the rail graph tests, the web build and the dependency audit |
| `pnpm check:e2e` | after a change to `apps/web` or a package it loads | the web build without the 3D car models and the Playwright suite on this machine; screenshots are compared only in CI's Linux container, the arrangement of the shell is checked here too |
| `pnpm check:merge` | after every merge into `main`, and before a push | the test quarantine check, the migration lint, the REUSE SPDX document and the data licence guard, REUSE lint, copy lint, root lint, secretlint over the tree, gitleaks over the commits since `origin/main` (when the pinned gitleaks is found), the workspace typecheck and the legal page tests |

- Every command stops at the first failing step, prints its number, job and name and the command that reruns it alone,
  and exits with 1. `--keep-going` runs on and fails at the end; `--plan` prints the steps without running them;
  `--base <ref>` (or `CHECK_BASE`) sets the base of `check:quick`. An unknown base, or a shallow clone in which the
  base and `HEAD` share no commit, prints one line and exits 2. Ctrl-C or SIGTERM stops the run after the running step
  (which gets the signal too) and exits 130 or 143.
- `check:quick` stays under two minutes when the turbo cache already holds the packages the diff does not touch and the
  diff touches a package few others import. Measured here: a docs change 27 s, one `packages/geo` file 91 s cold and
  24 s warm. It takes longer, often several minutes, in these cases, which rerun most of the turbo tasks or every job:
  the first run in a checkout whose turbo cache does not hold the base yet; a change to the root `package.json`,
  `pnpm-lock.yaml` or `turbo.json`; a change to `packages/schema`, `packages/config`, `packages/i18n` or
  `packages/geo` on a cold cache, which most packages import; a change under `.github/workflows/`, which turns every
  area on; and a run that finds no base, which also takes every area.
- No step needs a secret, and no step receives the shared database. Every step's environment loses the database
  variables of the shell and of `.env`; the steps of the database job (and a quarantined integration test) get the
  connection variables (`POSTGRES_*`, `DATABASE_URL`) of `.env`, or of the main checkout's `.env` when a worktree has
  none, with the name of one throwaway database that the run creates first and drops at its end, also after a failure
  or a signal. The integration tests create and drop their own databases inside it, and the migration round trip (up,
  down four, up) runs in a further throwaway database of its own. `scripts/throwaway-db.mjs` names these databases
  `gerlines_check_<UTC time>_<random>`, drops its database on SIGINT and SIGTERM, drops at every start such databases
  older than six hours that have no connection, and never drops a database with any other name.
- actionlint, zizmor and gitleaks come from `PATH` or from the folder in `GERLINES_TOOLS_DIR`, at the versions pinned in
  `ci.yml`. `check:quick` runs the workflow linters only when a file under `.github/` changed and leaves gitleaks out
  when it is not installed; `check:full` fails when any of the three is missing.
- The history scan of `check:merge` runs the gitleaks named in `GITLEAKS_BIN`, else the first one in
  `GERLINES_TOOLS_DIR` or on `PATH`, only when `gitleaks version` prints the version that the policy job of `ci.yml`
  pins, as `gitleaks git --config .gitleaks.toml --redact --no-banner --exit-code 1 --verbose
  --log-opts=origin/main..HEAD .`: the commits that are not pushed yet, in about a second. A finding fails the step
  with its rule, file, line and commit, the value redacted. Without such a binary, with another version or in a clone
  without `origin/main`, the step is listed as not run with its reason and two commands: one fetches the release
  archive for this machine and the release's checksum list, the other checks that the list holds the checksum pinned in
  `ci.yml`, verifies the archive against it and unpacks `gitleaks`. The check never downloads anything itself.
- What runs differently from CI, each with its reason in `scripts/check.mjs`: no install steps (the checkout's own
  install is used), no pruning of the turbo cache (other checkouts share it), `reuse --no-multiprocessing` (some
  sandboxes block process pools), `uv sync --locked --inexact` (an exact sync would remove the checkout's rail graph
  group), gitleaks reads the history of `HEAD` instead of `--all` (a clone with worktrees holds every branch and
  stash), and a step with a condition of its own is not run unless the condition always holds on a local run.
- A step added to a job of `ci.yml` runs locally as well. `scripts/check.test.mjs` fails when a job has no local
  counterpart, when a CI step is neither run locally nor named with a reason, and when `check:quick` chooses other jobs
  than the expected ones for a docs change, one package, a Python file, a migration, a check script, the root package
  file, a lock file or a workflow.

### Tests that fail under load

A test that fails only on a loaded machine is not rerun until it passes. The first answer is to fix it: a deadline that
counts work (requests, rows) instead of milliseconds, a fake clock where the code takes one, or no dependence on a
background scheduler. Until the fix lands it may go into `scripts/test-quarantine.json` with its runner, file and name
(the name of a `describe`, `it` or `test` call, or of its describe block when the tests of the block depend on each
other), the reason, an owner, the task that fixes it, the day it was added and an expiry at most 14 days later; at
most five tests at a time. The file is empty today.

A quarantined test never disappears silently. The plan and the summary of every check list it as "quarantined, not
run" with its expiry; the check commands leave it out of the gate (vitest `-t`, pytest `--deselect`, Playwright
`--grep-invert`, node `--test-skip-pattern`), and `check:quick` (for the packages its diff touches) and `check:full`
(for all) end with a step that runs the quarantined tests once and reports pass or fail without failing the check. CI
still runs them in the gate. `pnpm check:quarantine` runs each quarantined test alone five times (`--repeat <n>`) and
prints the load average beside each result, which is how a fix is shown before the entry is removed.
`node scripts/quarantine.mjs check` runs in CI's policy job, in `check:quick`, `check:full` and `check:merge`, and fails
on an expired entry, on an entry whose file or test no longer exists and on a sixth entry.

## Continuous integration

Two workflows live in `.github/workflows/`. `ci.yml` (CI) runs on every push to `main`, on every
pull request against `main`, also from a fork, and by hand. A pull request run gets a read-only token and no secret. `audit.yml` (Dependency audit) is called by `ci.yml`, runs on Mondays at 04:23 UTC and by hand; its weekly and
manual runs also lint the workflows with zizmor's online audits (impostor commits, known vulnerable actions) using the
job's own read-only token, which the CI policy job leaves out to stay deterministic.

The job `changes` decides which jobs a run needs. It lists the files changed since the base: the nearest ancestor
(first parent first, at most 200 commits back) whose `ci.yml` run passed `ci-ok` within the latest 100 green runs of
`ci.yml`. The run itself is left out of that list, so a re-run of a green run tests its commit again instead of
finding itself. A commit is only ever compared with a tested one, so changes of a run that was cancelled, superseded or
red are tested again by the next run. It sorts the files into areas with the `AREA_*` lists of its step `Sort the
changed files into areas`. The lists are bash patterns in which `*` also matches `/`. A changed workflow, a run by
hand or no base within that depth turns every area on (the API failing counts as no base). A commit that already
has a green `ci-ok` from another run (a branch tested and then fast-forwarded into `main`) turns every area off. In a
pull request run the commit is GitHub's merge into `main`, so the base is the nearest tested commit of `main` the pull
request stands on; when that merge has another shape than expected, every area runs. Only runs of a push or by hand count
as tests of a commit: a pull request brings its own copy of the workflow, so its green run proves nothing for `main`. The
step summary of `changes` names the base, each area and the first file that asked for it. `changes` also exports the
base (empty when every area runs) and whether a file under `packages/db/migrations` changed since it, for the migration
lint and the smoke of older code.

| Job | Runner | Runs when | Steps |
| --- | --- | --- | --- |
| `changes` | ubuntu-slim | always | the area decision above |
| `policy` | ubuntu-slim | every commit without a green `ci-ok`, docs-only commits included | actionlint, zizmor (offline), REUSE lint, the data licence guard and its tests, the screenshot and demo clip script tests, the copy lint (it reads only the messages and the i18n, web and ui sources, so on a docs-only commit it repeats a known result; it costs about a second), the check that turbo test inputs cover every file a test reads outside its package (`scripts/check-turbo-inputs.mjs`) and its tests, the legal page test that reads `docs/data-sources.md`, secretlint over the tree, the gitleaks fixtures and gitleaks over the full history, every script test under `scripts/` and `infra/` (`node --test scripts/*.test.mjs infra/*.test.mjs`), the test quarantine check and the migration lint (`--ci`: the merge base with `origin/main` on a branch, the base of `changes`, the push's previous commit or else `HEAD^1` on `main`); each step runs even when an earlier one failed |
| `typescript` | ubuntu-24.04 | any change outside docs, design, Python, licence and community files and `README.md` files (`docs/KEYS.md`, `docs/development.md`, `design/variants/data` and `pipelines/predict/tests/fixtures/minute-rule.json` still count, since tests read them; `scripts/check-turbo-inputs.mjs` fails when a test reads a `README.md`) | `pnpm turbo run lint typecheck test --concurrency=2` (two tasks at a time on the two-core runner; includes the copy lint and the secretlint fixtures) with the turbo cache restored from earlier runs, then the recorder and realtime bundle build; cache entries older than seven days are pruned before saving |
| `python` | ubuntu-slim | Python files, `pyproject.toml` and `ruff.toml` files, `uv.lock`, `.python-version`, and what the Python tests read (`catalog`, `packages/db/migrations`, `packages/schema/test-vectors`, `packages/schema/src/model-registry.json`, `packages/schema/src/products.ts`, `apps/api/test/fixtures/weather-delay.json`, `apps/web/public/geo`) | `uv sync --locked`, ruff check, ruff format check, `pytest -m "not db" --ignore=pipelines/rail_graph` |
| `db` | ubuntu-24.04 with a TimescaleDB service container (the image pinned in `infra/compose.yaml`) | `services/ingest`, `services/live`, `apps/api`, `pipelines`, `catalog`, `infra`, `apps/web/public/geo`, the packages `db`, `config`, `geo`, `live-frame`, `schema`, the lock and version files; `README.md` files excepted | `pnpm db:test`, the recorder index, live engine and search index integration tests, the Python database tests (`pytest -m db`), and migrate up, roll back four, migrate up again through the CLI; when a file under `packages/db/migrations` changed since the base of `changes`, that base is checked out into `.ci-base` and the smoke of its writer tests on HEAD's migrations runs (`packages/db/README.md`, Migration safety) |
| `rail-graph` | ubuntu-slim | `pipelines/rail_graph`, `pipelines/common`, the uv files, `services/router/scripts`, `services/live/src/shapes` | `uv sync --locked --group rail-graph`, then the rail graph tests (osmium, scipy) |
| `web-build` | ubuntu-slim | `apps/web`, the packages it imports (`config`, `geo`, `i18n`, `live-frame`, `schema`, `ui`), the root package and lock files, `.nvmrc` | compiles the messages, builds the web app without the 3D car models and keeps `apps/web/dist` for one day as the artifact `web-dist` |
| `e2e` | ubuntu-24.04 in the pinned Playwright image | after `web-build` | the suite of `apps/web/e2e` on the downloaded build, four shards with one worker each; the report and the failed screenshots are kept for seven days only when a shard fails |
| `audit` | ubuntu-slim (`audit.yml`) | `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `package.json`, `uv.lock`, `pyproject.toml`, the pip-audit filter script and its test | `pnpm audit --prod --audit-level high` over `pnpm-lock.yaml`; `uv export --all-packages --no-dev` of `uv.lock` audited by pip-audit (pinned, hashes required), then `scripts/check-pip-audit.mjs` fails on a high, critical or unrated advisory, with the OSV record or its GitHub alias as the source of the rating (pip-audit has no severity filter); moderate and low findings are listed without failing |
| `ci-ok` | ubuntu-slim | always | the one check to require on `main`: it fails when a needed job failed or was cancelled, or was skipped although its area changed, and passes when gated jobs were skipped |

A run by hand tests every area and offers three inputs: `update-e2e-baselines` (make the missing Linux baselines of
the visual tests instead of running the suite, so deleting one component's folder refreshes that component, as
`apps/web/e2e/README.md` describes), `e2e-shards` (1 to 4, 4 by default) and `e2e-workers` (1 or 2), to measure the
end-to-end time. The suite step deals the specs to the shards by their measured runner time
(`apps/web/e2e/support/parts.ts`, `E2E_PART`), not by Playwright's count of tests. A run with `update-e2e-baselines`
does not run the suite: it runs `visual.spec.ts` alone, writes only missing images and goes on after a failing check,
so its green shards say nothing about the suite. `ci-ok` therefore always fails in such a run. Commit the images,
push, and let a normal run pass before `main` moves. An outdated image is not missing: delete it first. A newer push
to a branch other than `main` cancels the older run. Runs on `main` are not cancelled once started, but GitHub keeps
at most one pending run per branch: when several pushes land during one run, only the last one runs next, and its base
is the nearest commit with a green `ci-ok`, so the skipped pushes are tested with it.

`ubuntu-slim` is a container with one CPU, 5 GB of memory, no Docker and a 15-minute job limit, billed at a third of
the two-core rate; every GitHub job is billed in whole minutes. Jobs that need Docker (service containers, the
Playwright image) or two cores stay on `ubuntu-24.04`.

To add a check, put it into the job of its area. When a test reads a file outside its own package, add that path to
the area list in `ci.yml` (and to the package's turbo inputs, or the turbo cache replays an old result). A check that
must run on every commit, docs included, belongs in `policy`.

Actions are pinned to full commit SHAs with the version in a comment. Dependabot proposes grouped monthly updates for
GitHub Actions, npm, uv, Docker Compose images and Dockerfiles, at most five open pull requests each. The actionlint,
gitleaks and zizmor binaries are downloaded at pinned versions, retried five times when GitHub's release downloads
fail, and verified against their sha256 checksums.

## Versions and the TypeScript compiler

Shared dependency versions live once in the `catalog:` of `pnpm-workspace.yaml` and are referenced as `"catalog:"`.
Versions are exact (`saveExact: true`); `pnpm install --frozen-lockfile` fails when `package.json` and
`pnpm-lock.yaml` disagree. `packageManager` pins pnpm with the sha512 of its npm tarball; when pnpm is upgraded,
take the new value from `npm view pnpm@<version> dist.integrity` (base64) and write it as hex after `+sha512.`.

The workspace uses TypeScript 7 (the native compiler) for `tsc` and the editor. TypeScript 7 does not ship the
JavaScript compiler API of TypeScript 6 and earlier. A tool that imports that API gets TypeScript 6 under the alias
`@typescript/typescript6`:

- a tool that requires `typescript` without declaring it (kysely-codegen): add it under `packageExtensions` in
  `pnpm-workspace.yaml` with `typescript: npm:@typescript/typescript6@6.0.2`;
- a tool that declares `typescript` as a peer (openapi-typescript): install it in the package that runs it,
  together with `"typescript": "npm:@typescript/typescript6@6.0.2"` in that package's `devDependencies`. Keep such
  code generation in a package that does not need `tsc` 7 for its own sources.

## Adding a package

TypeScript package (for example `packages/frames`):

1. Create `package.json` like the existing ones: `"name": "@gerlines/frames"`, `"private": true`,
   `"type": "module"`, `"license": "AGPL-3.0-or-later"`, `"exports": { ".": "./src/index.ts" }`, the three scripts
   `lint` (`biome check .`), `typecheck` (`tsc`), `test` (`vitest run --passWithNoTests`), and devDependencies
   `@biomejs/biome`, `typescript`, `vitest` as `"catalog:"` plus `"@gerlines/config": "workspace:*"`.
2. Create `tsconfig.json` extending one profile from `packages/config/tsconfig/`: `base.json` (runs in Node and
   the browser), `node.json` (Node only, adds `@types/node`, also add `"@types/node": "catalog:"`) or `dom.json`
   (browser and React).
3. Add `src/index.ts`, then `pnpm install`.
4. Depend on another workspace package with `"@gerlines/<name>": "workspace:*"`. Relative imports carry the `.ts`
   extension (Biome `useImportExtensions`), so files run unchanged under Node type stripping in the workspace.
   Node refuses to strip types for files under `node_modules` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`), so a
   service shipped in a container (after `pnpm deploy` or with copied packages) is bundled first; WP-1.3 chooses
   the bundler.

The workspace globs in `pnpm-workspace.yaml` (`apps/*`, `services/*`, `packages/*`, `tools/*`, `spikes/*`), the
tasks in `turbo.json`, `biome.json` and CI pick a new package up without further changes.

### Package-level task settings

A package changes its own turbo tasks in a `turbo.json` next to its `package.json`, without touching root files.
Turborepo runs in strict environment mode: a task sees only the variables it declares. A package whose tests need
a database URL declares it like this:

```json
{
  "$schema": "../../node_modules/turbo/schema.json",
  "extends": ["//"],
  "tasks": {
    "test": {
      "env": ["DATABASE_URL"]
    }
  }
}
```

`env` passes the variable and makes its value part of the cache key (a different database gives a different
cache entry); `passThroughEnv` passes it without affecting the cache key, for values such as credentials that do
not change the result. Extra inputs outside the package use `"inputs": ["$TURBO_EXTENDS$", "$TURBO_ROOT$/<path>"]`,
as `packages/config/turbo.json` does for the secret rules. A test that imports a file from a package it does not
depend on must list that file the same way, or turbo replays a stale result from its cache.

Generated code: `packages/i18n` compiles its messages into `src/paraglide/` (git-ignored) with its own `compile`
task. A package that imports it names the task as `@gerlines/i18n#compile` in `dependsOn` of its `typecheck`,
`test`, `build` and `dev` (`^compile` fails because turbo wants the task in every dependency).

### Root files that are reviewed on their own

Some changes need a root file, which is reviewed on its own:

- `allowBuilds` in `pnpm-workspace.yaml` for a dependency that must run an install script;
- `packageExtensions` in `pnpm-workspace.yaml` (for example kysely-codegen and TypeScript 6, see above);
- new shared versions in the `catalog:`;
- a shared persistent task such as `dev` (`"cache": false, "persistent": true`) in the root `turbo.json`;
- service containers (Postgres and others) and new jobs in `.github/workflows/ci.yml`;
- new workspace globs in `pnpm-workspace.yaml` or new members outside `pipelines/*` in `pyproject.toml`;
- root scripts in `package.json`, `biome.json`, `lefthook.yml`, `.gitignore`, `REUSE.toml` and the secret rules.

Python pipeline (for example `pipelines/static_import`):

1. `uv init --lib --build-backend uv pipelines/static_import` or copy `pipelines/common`: a `pyproject.toml` with
   `requires-python = ">=3.13"`, `license = "AGPL-3.0-or-later"`, the `uv_build` backend, sources in
   `src/<package>/`, tests in `tests/`.
2. Depend on shared code with `dependencies = ["gerlines-common"]` and
   `[tool.uv.sources] gerlines-common = { workspace = true }` in the member.
3. Pin third-party versions exactly, then `uv lock` and commit `uv.lock`.

The root `pyproject.toml` already includes `pipelines/*` as members and holds the ruff and pytest settings.

## Licensing

The repository follows the [REUSE](https://reuse.software) specification: `REUSE.toml` annotates every file as
`AGPL-3.0-or-later`, the licence text is in `LICENSES/` (and in `LICENSE`). Data and third-party assets get their
own `[[annotations]]` entry in `REUSE.toml` when they are added; later entries take precedence. Before committing a
file derived from a feed, keep only records of feeds whose licence allows redistribution and name each of them in the
entry; [data-sources.md](data-sources.md) lists the licences.

`scripts/check-data-licences.mjs` guards this in CI next to `reuse lint`: it reads the output of `reuse spdx`
and fails when a data file resolves only to the `**` AGPL catch-all. Data means a file under a `fixtures`,
`test-vectors`, `results` or `data` directory, or any `*.pb`, `*.gz`, `*.geojson`, `*.csv` or `*.xml` file. Files
that really are ours (synthetic vectors, our own measurements, code beside fixtures) go on
`scripts/data-licence-exemptions.json` with a reason; an exemption that no longer matches fails too. Run it locally:

```bash
uv run --frozen reuse spdx --output "$TMPDIR/reuse.spdx"
node scripts/check-data-licences.mjs "$TMPDIR/reuse.spdx"
node --test scripts/check-data-licences.test.mjs
```

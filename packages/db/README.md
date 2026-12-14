# @gerlines/db

Plain SQL migrations, a small migration runner, and the Kysely table types for the GerLines database
(PostgreSQL 18, TimescaleDB 2.31, PostGIS 3.6). Architecture: [docs/architecture.md](../../docs/architecture.md) §4.

## Commands

From the repository root (the package scripts load the root `.env` when it exists):

| Command | What it does |
| --- | --- |
| `pnpm db:migrate`, `pnpm db:migrate --to 3` | apply every pending migration, or up to a version |
| `pnpm db:rollback`, `pnpm db:rollback --steps 2` | revert the newest applied migration, or several |
| `pnpm db:status` | list migrations as applied or pending; also fails when an applied file changed |
| `pnpm db:reset` | revert everything, then apply everything; loopback databases only |
| `pnpm db:types` | regenerate `src/generated/database.ts` from a fully migrated database |
| `pnpm db:test` | integration tests against a throwaway database on the local `db` service |
| `pnpm turbo run test --filter=@gerlines/db` | unit tests (no database needed) |
| `pnpm lint:migrations` | the migration lint (below, Migration safety); under a second, no database |
| `pnpm db:smoke-previous` | the writer tests of the comparison base on this branch's migrations (below), in a throwaway database |

The database comes from `DATABASE_URL`, or from `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`,
`POSTGRES_PASSWORD`, `POSTGRES_DB` with the local Compose defaults (`127.0.0.1:5433`, `gerlines`).

## Migrations

Files live in `migrations/` as pairs `NNNN_snake_name.up.sql` and `NNNN_snake_name.down.sql`. The runner:

- applies each migration in its own transaction together with its row in `gerlines_meta.migration`, so a failing
  file leaves no trace;
- stores the SHA-256 of both files (line endings normalised to LF) and refuses to run, roll back or report
  status when an applied file changed, was renamed or deleted, or when a pending file is older than the newest
  applied one;
- holds the session advisory lock `7244618842011453289` for the whole run and waits up to 10 s for it, so
  concurrent runs (two services starting at once) never interleave;
- sets `lock_timeout` to 30 s so a migration never waits forever behind a long query;
- refuses any file that contains a transaction control statement (`BEGIN`, `COMMIT`, `ROLLBACK`, `END`,
  `ABORT`, `SAVEPOINT`, `RELEASE`, `START TRANSACTION`, `PREPARE TRANSACTION`), so a history row can never be
  committed apart from its migration. `BEGIN` and `END` inside a function body are fine;
- gives up connecting after `connectTimeoutMs` when the caller sets it (the recorder: 5 s); without it pg waits as
  long as the socket lives, which is what the `db:*` scripts do.

`checkMigrations({ databaseUrl, migrationsDir, timeoutMs })` only compares and changes nothing: no advisory lock, no
DDL (it does not create `gerlines_meta`), a read-only connection, `timeoutMs` (default 10 s) for connecting and for
each query, and it does not wait for the connection to close. It refuses a URL that sets `options` (they would
replace the read-only setting) and never throws on a history `verifyHistory` refuses. `parseDatabaseUrl`, and with it
every URL of this package, refuses an `@` after the host: an unencoded `/` in a password moves the `@` into the path,
so write `/` and `@` in a user name or password as `%2F` and `%40`. `createDatabase` takes an optional
`lockTimeoutMs` beside `statementTimeoutMs` and `queryTimeoutMs`. `compareMigrations` gives `behind` when a file is not
applied under its version and name (the missing versions in `pending`), else `ahead` when the database holds a
migration with no file (`unknown`), else `equal`; `changed` lists versions applied under the same name whose
checksums differ, without making the database behind. The recorder's check-only mode and its `migrate --check`
command use it (`services/ingest/README.md`, Migrations at start).

Rolling back past `0001_extensions` (also `db:reset`) drops TimescaleDB. Connections that were open before and
had loaded TimescaleDB then fail with `could not open relation with OID …`; restart long-lived services
afterwards. The integration test opens a fresh connection for each catalog query for this reason.

Never edit an applied migration; add a new one. Every up file needs a down file that restores the previous state
exactly; the integration test migrates all the way down to an empty `public` schema and up again.

### Statements that cannot run in a transaction

`CREATE INDEX CONCURRENTLY`, `DROP INDEX CONCURRENTLY`, `VACUUM` and `CALL refresh_continuous_aggregate(…)`
cannot run inside a transaction. A file whose **first line** is exactly

```sql
-- gerlines:no-transaction
```

runs statement by statement outside a transaction; its history row is written in its own transaction after the
last statement succeeded. If a statement fails, the statements before it stay applied and no history row is
written: the error names the failing statement, and the database must be repaired by hand (usually with
`IF NOT EXISTS` and `IF EXISTS` guards the file can simply run again). Keep such files to the statements that
need it; the up and down file of one migration choose independently. Any other `-- gerlines:` first line is
refused as a typo.

Continuous aggregates (ADR-0009 rollups) do not need the opt-out: create them `WITH NO DATA` and add a refresh
policy with `add_continuous_aggregate_policy`, both inside the normal transaction, except a continuous aggregate
on a continuous aggregate: its policy is added after its threshold refresh in a no-transaction file (0064, and the
template in `pipelines/rollups/README.md`, "Changing a rule"). A manual `refresh_continuous_aggregate` call needs
a no-transaction file, as in 0064, which sets the level-2 thresholds before any level-1 row exists
(`pipelines/rollups/README.md`, "Why level 2 looks a week ahead"). Its first two statements refresh `station_day`
and `segment_day`, which set the thresholds on both level-1 rollups, so a failure further down leaves no level-1
write unlogged. A failed 0064 is repaired with the level-1 policies paused, not by hand: `gerlines-rollups pause`,
`pnpm db:migrate` (the refreshes do nothing a second time and the policies are added with `if_not_exists`), then
`gerlines-rollups resume`. The Python test fixtures apply such a file one statement at a time with
`gerlines_common.migration_statements`, which splits it as the runner does (both are checked against
`src/split-golden.json`; `GERLINES_UPDATE_SPLIT_GOLDEN=1` rewrites it from the runner after a new migration).

### Correcting a down file after it was applied

Both checksums are stored, so a fixed down file makes every command refuse with `checksum mismatch`. When a down
file of an applied migration is wrong (and the up file is unchanged):

1. Fix the down file and review it like any migration; test it on a throwaway database first
   (`pnpm db:test`, or `pnpm db:reset` locally).
2. Compute its checksum the way the runner does (SHA-256 of the file with CRLF turned into LF):
   `node -e 'const fs=require("node:fs");const c=require("node:crypto");process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1],"utf8").replaceAll("\r\n","\n")).digest("hex"))' packages/db/migrations/NNNN_name.down.sql`
3. On every database where the migration is applied, record the new checksum in one statement and check that it
   changed exactly one row:
   `UPDATE gerlines_meta.migration SET down_checksum = '<new hex>' WHERE version = NNNN AND name = '<name>';`
4. Run `pnpm db:status`; it must list the migration as applied without an error.

An up file is never corrected this way: its effect is already in the database, so the fix is a new migration.

After a schema change: `pnpm db:reset` (or `db:migrate`), `pnpm db:types`, commit the regenerated types. The
integration test fails when the committed types differ from what kysely-codegen produces from the migrated schema.
kysely-codegen needs the TypeScript 6 compiler API, which it gets through `packageExtensions` in
`pnpm-workspace.yaml` (see [docs/development.md](../../docs/development.md)).

## Migration safety

By default (`RECORDER_MIGRATIONS=apply`) the recorder migrates the database it writes to at start
(`RECORDER_MIGRATIONS_DIR`, the image's copy of `migrations/`), keeps running for days, and cannot lose data. So a
database is often ahead of code that still runs against it: the recorder of an older image, or an API not yet
redeployed. With `RECORDER_MIGRATIONS=check` (meant for production, where a deploy step migrates) it only compares.

**What older code does beside a newer database.** The runner's `verifyHistory` throws `applied migration <n> <name>
has no file` for every applied row it has no file for, before it applies anything; `migrate`, `rollback` and `status`
all refuse. The recorder in its default mode catches that error at start (`services/ingest/src/recorder/start.ts`,
`applyMigrations`), logs `migrations not applied, recording continues and the index reconciles later`, and records
on; its reconcile loop repeats the check and the warning before every later reconcile. In check mode a database
ahead is normal and logged as `ahead`. No other service migrates at start. An older recorder therefore neither
refuses to start nor migrates: it writes its index rows into the newer schema. Measured by the smoke below
(WP-18.5): the base's runner refuses, nothing is applied, and the base's writers pass on the newer schema.

**Expand and contract.** Hence the deploy order is the new code's migrations first, then the services, and every
migration must leave the schema usable by the code that is still running. Release N only adds: new tables, nullable
columns or columns with a default, new indexes. The release after the last reader and writer of an object is gone
removes it, with a marker that names where that happened. A rename is an add, a copy and a later drop.

**Rolling back a migration whose column code reads.** A down file that drops a column breaks every reader that
selects it, so the code goes back with the migration. 0110 (`fleet_rule.train_numbers`): its down drops the column
that `services/live/src/vehicle/database.ts` and `apps/api/src/vehicle/repository.ts` select, and the catalogue loader
writes. Roll back those services and the catalogue to code before the change that added it first, or keep 0110 applied:
older code reads `fleet_rule` without the column and simply answers every line rule for all trains.

**A migration that makes the database refuse a write.** 0111 (the persons guard on `train_notice` and `cause_map`,
[docs/signals.md](../../docs/signals.md)) adds nothing a reader needs and removes nothing, so an API of any build
keeps reading. It narrows what a writer may store: a notice parser from before 0106 stores IRIS 13 and 67 with their
code and is refused, `cause_map` rows can no longer be changed, removed or loosened, and the neutral row of
`cause_code` can no longer be changed. So every notice parser of an
older build is stopped before 0111 runs. The smoke below leaves out the base's tests that store such rows or change
`cause_map` by hand, each with its reason (`SIGNALS_TEST_SKIPS`).

### The lint

`node scripts/lint-migrations.mjs` (`pnpm lint:migrations`) reads every file of `migrations/` with a tokenizer that
knows comments, strings, quoted names and dollar quoting, and compares with the comparison base: `--base <ref>` or
`CHECK_BASE`, else the merge base with `main` (`origin/main` on `main`), as `pnpm check:quick` does. In CI the policy
job runs it with `--ci`:

- on a branch the base stays the merge base with `origin/main`, so a branch may correct or renumber its own unmerged
  migration after a green push; a file that is on `origin/main` may not change;
- on `main`, and on a detached HEAD at the tip of `origin/main` (a manual dispatch on a tag), the base is the nearest
  commit with a green `ci-ok` (the `changes` job's base), else the push's previous commit (`github.event.before`,
  ignored when it is all zeros or unknown). When neither exists (a manual dispatch, or a force push whose previous
  commit is gone) the base is `HEAD^1`, and the header says so: for a `--no-ff` merge made on `main` that is
  everything the merge brought in; after a fast-forward, or for an ordinary commit, only the last commit. Only a HEAD
  without a parent, or a shallow clone without HEAD's parent, is compared with itself; the lint then refuses with exit
  2 when `CI` is set and HEAD has a file in `migrations/`, and for a shallow clone says to fetch the history
  (`fetch-depth: 0`);
- a commit that already has a green `ci-ok` (mode `tested` of `changes`, a branch fast-forwarded into `main`) runs no
  policy job, so the lint does not run there by design: that commit was linted on its branch.

It fails on:

1. an up file without its down file or the reverse, a name that is not `NNNN_snake_name`, one number used by two
   names, a gap in the numbers above the baseline, and a new migration numbered at or below the newest migration of the
   base (the runner would refuse it wherever the newer one is applied);
2. any change to a migration file that exists on the base, its removal included: an applied migration is never edited;
3. in up files above the baseline, unless the statement carries a contract marker (deny by default):
   - every `DROP` statement except of an index, a trigger, a policy or extended statistics. An index changes how fast
     a query runs, not what it returns or what may be stored; a policy only widens row access; statistics only steer the
     planner; a trigger is allowed, with one caution: a trigger that fills a column older writers
     leave out (as 0006's `observed_at` trigger does) is a contract change and deserves a marker anyway. Everything
     else fails: tables, views, materialised views, schemas, types, domains, functions, procedures, routines,
     aggregates, sequences, extensions, rules, casts and any other kind;
   - `ALTER TYPE`, `DOMAIN`, `FUNCTION`, `PROCEDURE`, `ROUTINE`, `AGGREGATE`, `SEQUENCE` or `SCHEMA` with `RENAME`
     (`RENAME VALUE` too, not `RENAME CONSTRAINT`), `DROP` (not `DROP CONSTRAINT`, `DEFAULT` or `NOT NULL`),
     `SET SCHEMA`, `SET NOT NULL`, or `ALTER ATTRIBUTE ... TYPE`;
   - on a table: a dropped column, a renamed table or column (`SET SCHEMA` counts as a rename), `ALTER COLUMN ...
     TYPE`, `SET NOT NULL`, `ALTER COLUMN ... DROP IDENTITY` or `DROP EXPRESSION`, a `NOT NULL` column added without a
     default, and a column added with a `CHECK` and no default (older writers leave it NULL, which the check may
     refuse); `DROP CONSTRAINT`, `DROP DEFAULT` and `DROP NOT NULL` pass;
   - `TRUNCATE`, `DELETE` or `UPDATE` without `WHERE` (in a CTE too), on a table this migration did not create, and
     calls of TimescaleDB's `drop_chunks` and `add_retention_policy`, also schema-qualified or quoted.

   Statements inside a `DO` block are read the same way, and so is the body of a function or procedure that this
   migration creates and then calls (`SELECT f()`, `CALL p()`, `PERFORM f()`, also from another body): a routine
   called once during a migration is a `DO` block with a name, so the same reader applies, and a clean body passes.
   An `EXECUTE` in such a body fails, because its SQL cannot be read, and so does a called routine in another
   language than SQL or PL/pgSQL. Routines of earlier migrations are not followed;
4. SQL it cannot read above the baseline: an unclosed string, comment or dollar quote, a psql command, a `BEGIN ATOMIC`
   body, `COPY FROM STDIN`. Never a pass.

The marker is a `--` comment before the statement, or on the line of its semicolon:

```sql
-- contract: 0104 the recorder stopped writing http_status in 0104's release (WP-19.2)
ALTER TABLE raw_object DROP COLUMN http_status;
```

The reference is checked: a migration number must exist in `migrations/` and be lower than the file's own, a commit
must exist in the repository (`git cat-file -e`) and be an ancestor of HEAD (`git merge-base --is-ancestor`, so a
commit of another branch fails), a release tag `vN.N.N` must exist as a tag whose commit is an ancestor of HEAD
(`git merge-base --is-ancestor refs/tags/<tag>^{commit} HEAD`, lightweight or annotated); the reason follows it.
Inside a `DO` block, or the body of a routine the migration calls, each destructive statement carries its own marker
(a `--` comment in the body before it or on its line); a marker before the block or the call covers none of them and
is reported as a note. A marker on a statement with nothing destructive is a note. Objects created earlier in the same file are exempt, so a table can be
created and altered in one migration, but only by a plain `CREATE`: `CREATE ... IF NOT EXISTS` and `CREATE OR
REPLACE` may meet an object that already exists, so they excuse nothing. Functions, procedures and aggregates are
known by their signature (argument types, with `int` read as `integer` and the like; `OUT` arguments left out, as
Postgres does), so creating a new overload does not excuse dropping or renaming the old one. An object renamed with
`RENAME TO` keeps the mark under its new name. Notes that never fail: an index without `CONCURRENTLY` on an existing table, an
`ALTER` of a hypertable an earlier migration created, a constraint added to an existing table, and a `DROP` without
`IF EXISTS` in a down file. A function body is read only when this migration calls the function; otherwise it runs
when called later, not when the migration runs.

The baseline is `BASELINE` in the script, today 0101: what 0001 to 0101 would be flagged for is listed once at the end
of the report (`--verbose` lists every note) and never fails. Four would fail today: 0006 and 0041 each backfill a
column with an `UPDATE` without `WHERE` (`raw_object`, `rt_payload`), and 0041 drops the table `alert` and sets
`rt_payload.fold_source_id` to `NOT NULL`. The lint takes about 0.2 s and runs in `pnpm check:merge` and in CI's
policy job.

### The smoke of older code on the newer schema

`node scripts/smoke-previous-schema.mjs` (`pnpm db:smoke-previous`) runs the writer tests of the comparison base
against this checkout's migrations:

1. HEAD's runner migrates a fresh throwaway database (`gerlines_smoke_<UTC time>_<random>`, `--db-prefix` changes the
   prefix) with the migrations of the working tree, plus each `--seed <file.sql>` numbered after them.
2. The base is checked out into a temporary git worktree, or taken from `--base-dir <folder>`, and installs its
   dependencies (`pnpm install --frozen-lockfile --prefer-offline --ignore-scripts`, filtered to the packages it
   tests). With `--base-dir` the smoke installs into that folder and overwrites its `packages/db/migrations/`, so give it
   a throwaway checkout. CI checks the base out into the workspace (`actions/checkout` allows no other path) and moves
   it to `$RUNNER_TEMP` before the smoke, so a dependency the base lacks cannot resolve from HEAD's `node_modules`
   further up. The base's runner then migrates that database with the base's own files, as an older recorder does at
   start.
   The smoke prints the answer and fails only when the runner applies migrations of its own (HEAD lost or renumbered
   one) or ends with another error.
3. The base's `migrations/` is replaced with HEAD's, and the base's own writer tests run: `src/schema.integration.test.ts`
   of this package (the rows every writer stores and the constraints that refuse broken ones), and of
   `services/ingest` the recorder index (`source`, `ingest_run`, `raw_object`, `raw_object_segment`, `recording_gap`),
   the cold start, the realtime writer and fold sources, the signals writers and the warnings writer, when the base has
   them. Each test file creates its database from `template0` and migrates it, now with HEAD's files, so the base's code
   writes into HEAD's schema. A writer test that exists here but not at the base (new since the base, or renamed or
   moved there) is not run and is named as `NOT RUN` in the plan and in the summary.

The schema test's catalogue and runner tests are left out by their exact full name (`SCHEMA_TEST_SKIPS` in the
script: the suite name, ` > `, the test's title, each with its reason, matched by vitest's `-t` as a whole): they list
the base's own tables, constraints, indexes, geometry columns and types, which any newer schema extends, or they test
the runner and rollbacks. Of the signals writers, `seeds the cause tables exactly as the code maps causes` is left out
(`SIGNALS_TEST_SKIPS`): it pins the cause map rows its own code seeds, which a newer migration extends (0105, 0106), and the
base's writers never read `cause_map`. An older notice parser beside the newer schema therefore keeps storing a HIM
category or code it does not map as an ordinary row; the signal routes and `train_notice_statistic` still hide it (deny by
default, 0105). A skipped title the base does not have is named in the plan; a writer test whose title
merely contains the words of a skipped one still runs. Quarantined tests are left out too, by the quarantine's own
rule (the name anywhere in the full name). The summary prints the first line of each failure's message beside the
test's name. When a deliberate change makes a base test fail
(a base test that expects a constraint this branch loosens, say), the failure is the question to answer: either the
running code breaks, or the test only asserts what the base looked like; in the second case add its name with the
reason to the skip list in the same change.

Nothing runs when the base holds the same migration files. Measured on an M1 Pro: about 15 s and
0.5 GB peak for HEAD at 0101 against main before 0101, and 19 s for HEAD at 0102 against the main before it. The smoke drops its database and removes the worktree on every
exit. On SIGINT or SIGTERM the running base tests finish first, so they drop their own `gerlines_test_` databases; a
second signal stops them at once and names the `gerlines_test_` databases that appeared meanwhile, without dropping
them, since another checkout's tests use the same prefix.

CI runs the smoke in the `db` job only when a file under `migrations/` changed since the nearest commit with a green
`ci-ok`, against that commit. A run by hand and a run without such a commit skip it.

What the smoke does not cover, so a pass says nothing about it:

- **The Python writers**: the timetable import (`pipelines/static_import`), the catalogue (`pipelines/catalog`), the
  reference areas (`pipelines/signals`), the backfill (`pipelines/backfill`), the rollups (`pipelines/rollups`) and
  the weather load (`pipelines/weather`). Their database tests are pytest tests (`pytest -m db`) with fixtures of their
  own; running the base's would need the base's Python environment (`uv sync` in the base checkout) and a chosen list
  of writer tests, which is not built yet. On a pull request their tests run with HEAD's code only, which proves
  nothing about the code still running.
- **The readers**: the integration tests of `apps/api` (seven files: journeys, search, statistics, trains, vehicles)
  and `services/live` (six: train detail, playback, realtime readers, vehicles). An older API or live service reading
  a newer schema is the other half of a deploy; they were left out because this smoke was scoped to writers and each
  file adds run time.
- Routines that earlier migrations created and this one calls (the lint does not follow them either), and whatever
  the base's own writer tests do not exercise.

## Tables

All timestamps are `timestamptz`. Names are English and snake_case. The time-series tables of migration 0030
(`stop_event`, `stop_event_forecast`, `segment_obs`, `event`) are TimescaleDB hypertables.

| Table | Key | Purpose |
| --- | --- | --- |
| `source` | `source_id` | one data provider feed, with licence (SPDX expression), licence URL and attribution text, so every value shown can name its source |
| `source_holder` | `(source_id, position)` | the holders a source's licence asks to name, in order (`publisher`, `aggregator`, `mirror`), so clients join them per locale (0055) |
| `ingest_run` | `ingest_run_id` | one continuous execution of a job for one source: a recorder process lifetime or one static import, not one poll. `status` is `running`, `succeeded` or `failed`; `finished_at` is set exactly when it is not `running` |
| `raw_object` | `raw_object_id` | one fetched payload: storage `object_key` (relative, unique), `sha256` and `bytes` of the payload as received, `content_type`, storage `content_encoding`, `fetched_at`, `observed_at` (the instant the payload represents, for example a backfilled mirror minute; filled from `fetched_at` by a trigger when a writer omits it), `http_status` (null for non-HTTP sources), `request_url` without credentials. Its `(ingest_run_id, source_id)` must match the run, so a payload can never be attributed to the wrong source |
| `raw_object_segment` | `raw_object_id` | where a recorder payload lives inside a segment file (`services/ingest/README.md`): `segment_key` (relative path of the `.seg.zst` file), `seq` (unique per segment), `base_seq` (the earlier frame it is patched against, null for a keyframe), `frame_offset` and `frame_bytes` of its zstd frame, storage `format_version`. Deleted with its `raw_object` |
| `recording_gap` | `(source_id, gap_start)` | a UTC interval in which the recorder had no successful fetch of a source for more than twice its cadence; rebuilt from the recording files by `reindex`, replaced per source after a backfill |
| `stop_place` | `stop_place_id` | a station or stop with typed identifiers where they exist: `dhid` (German stop id, `de:11000:900003201`, unique), `eva` (EVA or IBNR number, indexed), `ifopt` (stop ids outside the German DHID profile, unique), `uic` (UIC station code, indexed), `country_code` (ISO 3166-1), and `geom` (point, EPSG:4326, GiST index). `name_source_id` and `geom_source_id` name the `source` that supplied the name and the coordinates; each is set exactly when its value is |
| `stop_point` | `stop_point_id` | a platform or quay of a stop place: `platform_code`, `dhid` (`de:11000:900003201:1:50`), `ifopt`, `geom` (point, EPSG:4326, GiST index), with `name_source_id` and `geom_source_id` like `stop_place` |
| `stop_place_display_name` | `stop_place_id` | the name a stop place is shown with where the timetable name does not name its town, with its source and the rule that chose it (0055) |
| `stop_place_search_name` | `(stop_place_id, name)` | other names search finds a stop place by but never shows: the timetable name where the display name differs, DB StaDa's and the EVA copy's names (0092) |
| `id_map` | `(source_id, entity, source_key)` | every source's own key for an entity, mapped to the canonical id, with `first_seen_at` and `last_seen_at`. `entity` is `stop_place` or `stop_point` so far; later migrations widen the check |
| `category` | `category_code` | the canonical categories of architecture §9 (`hsr`, `ld`, `night`, `rfast`, `reg`, `sbahn`, `urban`, `bus`, `other`), seeded by the migration, with the MOTIS classes (`rfast` is `REGIONAL_RAIL`: MOTIS has no fast regional class), `is_train` and the display order; the catalogue adds German and Polish names (`name_de`, `name_pl`, `names_source_id`) |
| `operator` | `operator_id` | an operator under a stable lowercase slug, its name, the `source` of the name and the ISO country where it is known; `updated_at` trigger. The catalogue (`pipelines/catalog`) adds brand and legal name, Wikidata id with its role (`company`, `parent_company`, `brand`, `network`) and the source the item was chosen from, website, parents, validity dates, `catalog_source_id` (set exactly when `brand_name` is), `field_sources` and `missing` |
| `operator_alias` | `(source_id, alias)` | every name a source uses for an operator (DELFI agency names with and without their counters), with `first_seen_at` and `last_seen_at`; a changed alias is never overwritten, like `id_map`. Catalogue aliases (former official names from Wikidata) carry `valid_from` and `valid_to` where known |
| `verbund` | `verbund_id` | a Verkehrsverbund from the catalogue (`catalog/verbuende.yaml`): abbreviation, name, the Länder it covers (ISO 3166-2 codes), the SPNV flag (null when no source states it), Wikidata id and website, `source_id`, `field_sources` and `missing` (reasons for empty values); `updated_at` trigger |
| `vehicle_series` | `series_id` | a vehicle series of the catalogue (BR, manufacturers, traction, unit kind, cars, unit length, maximum speed, priority P1 to P3, Wikidata id, Commons category, German Wikipedia title) with `source_id`, `field_sources` and `missing`; `updated_at` trigger |
| `vehicle_series_operator` | `(series_id, operator_id)` | which catalogue operators run a series, with the source of that link |
| `livery`, `livery_series`, `livery_colour` | `livery_id`; `(livery_id, series_id)`; `(livery_id, colour_index)` | a livery of an operator and period, the series that carry it, and its colours in order: role, name, RAL code and a hex value only together with `hex_source_id` |
| `line_colour` | `line_colour_id` | a line badge colour (Träwelling line-colors, CC0): line name, DELFI agency, catalogue operator, background, text and border colours, shape, Wikidata id of the line |
| `fleet_rule` | `rule_id` | a rule of `catalog/fleet-rules.yaml` for the vehicle identity (ADR-0011): scope `line` (L2: operator, line keys, series), `operator` (L3: one series with its fleet share) or `category` (L4: a generic model), units, validity, source and evidence (0086) |
| `formation_observation` | `(source_id, service_date, train_number)` | an exact formation (L0): the series read from the vehicle numbers, units, cars, length, unit names and the sha256 of the raw answer; L1 takes the majority over the last 14 days, read through the service-date index of 0091 (0085) |
| `vehicle_photo` | `photo_id` | an approved Commons photo of a series (WP-6.3): rank 1 or 2, file title, page, author, licence with its name and link, focus point, the sizes and SHA-256 of the 330 and 960 px copies, who approved it and whether the maintainer reviewed it (0089) |
| `catalog_version` | `content_sha256` | each distinct catalogue content loaded, with its row counts; loading the same seeds again adds nothing |
| `feed_version` | `feed_version_id` | one timetable file (`UNIQUE (source_id, sha256)`), its `raw_object`, publication day, `feed_info` version and validity, the category set it was loaded with, the stored row counts and `status` (`loading`, `loaded`; `loaded_at` set exactly when loaded). Deleting it removes the whole version |
| `route` | `(feed_version_id, route_key)` | a GTFS route with its operator, GTFS route type, `category_code`, the rule that chose it and `is_foreign` |
| `service_calendar`, `service_calendar_date` | `(feed_version_id, service_key)`, plus `service_date` | GTFS calendar with `weekdays` as a bit mask (Monday bit 0 to Sunday bit 6) and the dated exceptions (`exception_type` 1 added, 2 removed) |
| `trip_pattern`, `trip_pattern_stop` | `(feed_version_id, trip_pattern_id)`, plus `stop_index` | a distinct route, stop sequence and DELFI `shape_key`, with its `stop_point`s in order (UUIDv5 content id) |
| `trip` | `(feed_version_id, trip_key)` | a GTFS trip: route, service, pattern, `shape_key`, headsign, train number (`short_name`), direction, block, `category_code`, `is_foreign`, first departure and last arrival in seconds |
| `stop_time` | `(feed_version_id, trip_key, stop_index)` | arrival and departure in seconds after noon minus 12 h of the service day (GTFS times, above 86,400 for trips past midnight: 4,907 train trips of the 2026-10-19 feed start 24 h or more after that reference, the latest arrival is at 38.97 h), GTFS `stop_sequence`, pickup and drop-off types; the stop is the pattern's stop at `stop_index`. The trains of day D come from the services of days D and D−1 |
| `station_tier` | `(feed_version_id, station_id)` | one row per station of a feed version (WP-13.1, 0098): the stop places clustered into it (`member_ids`, `station_id` is the member it is named and placed by), name, point, Land, EVA and DHID, the zoom tier 1 to 4 and the rule tier before the grid guarantee, which input decided it (`decided_by`: `stada_price_class`, `long_distance`, `trains`, `served`, `grid`) and its `source`, the train and long-distance counts of the reference `service_date`, the StaDa station with the key that joined it (`stada_match`: `eva` or `ifopt`), its price class (the rule's input) and older category, the sha256 of the StaDa payload, and the rule version; written by `gerlines-static-import station-tiers` |
| `trip_product` | `(feed_version_id, trip_key)` | the product a timetable trip runs as (ICE, IC, NJ, RE) where the route name alone does not say it, with its source and rule (migration 0055) |
| `shape_pattern` | `shape_hash` | a track shape: SHA-256 content hash (64 lowercase hex) and a stable `shape_no` (identity, unique, never reused; live frames refer to shapes by it), `geom` LineStringZM in EPSG:4326 with M in metres from 0 along the shape (WGS84 geodesic, equal to `length_m` at the end) and Z in metres from the Mapterhorn DEM (straight grade across bridges and tunnels), `stop_arc_m` (the stops' M in stop order, checked element by element), `method` (`motis`, `pfaedle`, `straight`), `qa_status` (`pass`, `fail`, `unmeasured`, `low_quality`; `straight` exactly when `low_quality` or `unmeasured`), `tunnel_spans` and `bridge_spans` (flat start and end M pairs), `elevation_source`, `source_note`, `licence` (ODbL-1.0 for OSM-based shapes) and `provenance`. Rows are never deleted when a feed version stops using them |
| `trip_pattern_shape` | `(feed_version_id, trip_pattern_id)` | the shape of each trip pattern (`pipelines/rail_graph` load step), the method chosen for its route and direction (`group_method`), every candidate's gate verdict, the chosen candidate's gate `metrics` and the pattern's `review_flags` (per pattern, since patterns sharing a shape can differ); removed with its pattern |
| `shape_stub` | `(shape_no, side)` | the track beyond a shape's first (`before`) or last (`after`) vertex (D-055, `pipelines/rail_graph` step `stubs`, written by its load step): `geom` LineStringZM in EPSG:4326 that starts at the shape's end vertex and runs outward along OSM track, M the ground distance in metres from that vertex, growing strictly (0 at it, `length_m` at the far end, at most 400.5 m), Z held at the end vertex's height; `end_reason` (`limit`, `buffer` for a track end, `no_continuation`), `stub_version` of the walk, `source_note`, `licence` (ODbL-1.0) and `provenance`. A shape end with no aligned track has no row. M, stop arcs and the hash of the shape are untouched; removed with its shape (migration 0065) |
| `shape_registry` | `epoch` | the shape number epochs live frames carry (`services/live`: the current epoch is the highest), with `created_at` and a `note` on what the epoch's shapes are; append only (migration 0057) |
| `trip_instance` | `trip_instance_id` | one real run: UUIDv5 of service date, operator, train number, origin stop place and origin departure (`services/ingest` `tripInstanceId`); the timetable trip it stands for (`feed_version_id`, `trip_key`; the smallest trip key when the timetable files one train twice), or `is_added` for a trip a source added, or `backfill` for a run of the history backfill, which has a category and no timetable link (0087); the first source, instant and raw object that named it (the earliest wins under any order) |
| `trip_instance_source` | `(trip_instance_id, source_id)` | when each source named a run first and last, with its last raw object; a source counts as reporting a train while `last_observed_at` moves (0041) |
| `match_backlog` | `(source_id, entity_key, service_date, reason)` | a realtime trip no run was found for, with the reason, detail of its first sighting, `first_observed_at` and its raw object, and `last_seen_hour` |
| `stop_event` (hypertable on `service_date`) | `(service_date, trip_instance_id, stop_index, source_id)` | one stop of a run as one source sees it: scheduled, predicted (`prediction_kind` explicit or propagated) and final arrival and departure with delays, `final_quality` (`live` when the trip was in the payload that passed the time, `carried` from its last prediction, `final_only` for a backfilled stop, 0087), scheduled and actual platform, cancelled, additional, the instant and raw object of its last change |
| `stop_event_forecast` (hypertable on `observed_at`) | `(trip_instance_id, stop_index, source_id, observed_at)` | a row only when a stop's prediction changes, while the stop is not final |
| `segment_obs` (hypertable on `service_date`) | `(service_date, trip_instance_id, from_index, source_id)` | written when a run reaches the next served stop: departure delay, arrival delay, delay gain, scheduled and actual run time, dwell delay; distance and speeds stay null until shapes exist |
| `alert_message` | `(source_id, alert_key, content_hash)` | each version of a service alert: cause, effect, severity, active periods, texts, URL, selector count, first sighting and `last_seen_hour` (0041 replaced the `alert` table of 0030) |
| `alert_scope` | message key plus a trip instance or a stop place | each trip instance or stop place an alert version names (exactly one of the two), first sighting and `last_seen_hour` |
| `event` (hypertable on `occurred_at`) | `(event_id, occurred_at)` | outbox: `TripDelayChanged` (a move of a minute or more), `TripCancelled`, `PlatformChanged`, with a UUIDv5 id |
| `rt_payload` | `raw_object_id` | processing log of realtime payloads: source, observed instant, processing time, counts, error |
| `rt_rebuild_job`, `rt_rebuild_stop_event`, `rt_rebuild_forecast`, `rt_rebuild_segment` (unlogged) | one job; the realtime keys | staging of a late payload's rebuild: the rows from the first changed payload on, of which only those that differ are swapped in (`services/ingest/src/realtime`, 0041) |
| `land`, `land_area` | `land_code` | the 16 Länder (ISO 3166-2, ARS) plus `foreign`; `land_area` holds each Land's BKG VG250 area including its water (GF 1 to 4, EPSG:25832) with edition, URL, sha256, licence and attribution (migration 0060) |
| `stop_place_land` | `stop_place_id` | the Land of each stop place, kept by statement triggers on `stop_place`: `within`, `nearest` (a German-coded place at most 100 m outside), `outside` (`foreign`) or `no_geometry` |
| `area`, `area_place` | `(area_kind, area_id)`; `(feed_version_id, stop_place_id, area_kind)` | DWD warn cells (`WARNCELLID`) of the `municipality`, `county`, `land`, `coast` and `lake` layers with name, AGS and county where given, Land (none for the 8 coast and sea cells), height range, polygon (EPSG:4326, as DWD generalised it), the geometry credit DWD names per cell with the licence it names (null where none) and whether our copy of the outline may be drawn (BKG-credited cells only), and the source release (date, sha256); `area_place` gives each German stop place of a feed version one cell of each kind (`relation` `inside`, an overlap taking the cell whose border is farthest, or `nearest` outside all cells within 500 m, else the build fails) and, for municipality cells, every other cell within 250 m as a `near` row, with the distance to the cell and to its border (WP-12.2, 0099); written by `gerlines-signals reference-areas` |
| `weather_site`, `weather_site_product`, `stop_place_weather_site` | `site_id`; `(site_id, parameter_group, resolution)`; `(feed_version_id, stop_place_id, parameter_group, resolution)` | DWD observation sites (name, Land, point, height) and the product lists that name them (`temperature`, `precipitation`, `wind`, `gust` at `10_minutes` and `hourly`) with first and last date, released on the open data server and active (reporting within 3 days of the newest site of the list); the nearest active site per product for each German stop place with its distance, the limit (30 km temperature, 20 km precipitation, 40 km wind and gusts; `site_id` is null beyond it) and the height difference of the site; for temperature, wind and gusts also the band site, the nearest within the limit and 300 m of height, which readers take first (WP-12.2, 0099) |
| `stop_place_height` | `(feed_version_id, stop_place_id)` | the ground height of each German stop place of a feed version, once, with the source and sha256 of the elevation file (the Mapterhorn extract); read for the site height difference and for the altitude limits of warnings (WP-12.2, 0099) |
| `cause_code`, `cause_map` | `cause_code`; `(scheme, source_value, map_version)` | the one cause taxonomy (family, primary or secondary, label key) with exactly one neutral code `external.emergency` for causes that involve persons, and the map from IRIS codes, IRIS HIM categories and the GTFS-RT cause enum to it (null where a value names no cause) (WP-12.4, 0100; version 2 rows for IRIS codes 13 and 67, 0106) |
| `cause_map_current` (view) | `(scheme, source_value)` | the highest version of each source value of `cause_map`; every reader of the map reads this view, so a replaced version cannot pass a code as harmless (0106) |
| `train_notice` (hypertable on `service_date`, columnstore after 2 days) | `(service_date, source_id, stop_key, notice_key, variant)` | one row per distinct IRIS notice at a stop and per version of its code, category and validity: kind, station and stop EVA, train category, number, line and filter, planned time, code, HIM category, priority, validity, issue time, cause code, detail, first and last sighting, deletion, withdrawal, supersession, the count of free messages on a stop's one `free` row, and the trip link once one exists. A neutral row is kind `neutral` under a keyed hash of its message id with nothing from the source (check constraint). Read by the notice parser only; every other reader uses the views `train_notice_statistic` (the neutral class left out) or `train_notice_board` (neutral rows reduced to station, train and time) (WP-12.4, 0100) |
| `track_reading`, `track_notice`, `track_sighting`, `track_withheld`, `track_place`, `track_section`, view `track_notice_shown` | (source, observed time); notice id; both; (source, keyed hash); operating point code; (from, to) | works and disruptions on the track (0108): each recorded answer, the versions of its notices in closed terms, which answer carried which, the messages withheld under the persons rule, operating points, and sections cut from matched shapes; display reads the view only |
| `notice_link` (hypertable on `service_date`) | `(service_date, source_id, stop_key)` | one row per IRIS stop the link pass read (ADR-0015): `linked` with trip instance, stop index, method (`train_number`, `stops_and_times`) and choice (`only_candidate`, `more_stops`), or `contested`, `unplaced` or `unmatched` with the reason; the competing trains weighed, the instant from which the match no longer changed, producer. No notice, cause or text; joined to a notice view by trip and stop index it gives a neutral row's stop key back, so only the link pass, the notice parser and the API's notice reads read it, and no view or function does (0107) |
| `notice_link_reach` | `(service_date, source_id, train_class)` | for each IRIS start date the link pass has read and each IRIS class, the notices counted over `train_notice_statistic` (no neutral row) by link outcome, for the whole network: never per station, stop or train (0107) |
| `facility_state` (hypertable on `observed_at`), `facility_equipment` | `(equipment_number, observed_at)`; `equipment_number` | one row per change of a lift's or escalator's state, explanation or planned return, with the previous state and a `missing` row (state UNKNOWN) after an hour without a sighting; the first and last sighting of each equipment (WP-12.4, 0100) |
| `signal_payload` | `raw_object_id` | each recorded payload the signal parser read, with its producer, counts and error, written in the transaction of its rows (WP-12.4, 0100) |
| `signal_notice_key` | one row | the fingerprint (HMAC of a fixed label) of the `SIGNALS_NOTICE_KEY` that wrote the neutral notices; a run with another key is refused, and the key is kept with the backups (WP-12.4, 0100) |
| `warning_version` | `warning_version_id` (UUIDv5 of feed, message id, variant) | one version of an official warning (a DWD CAP message with its German and English text as one version, a NINA map item, an LHP alert area): message type, status, sender, sent, effective, onset, start and expiry, event code and groups, severity, urgency, certainty, the referenced message ids, the LHP area as given, the other source fields, display class, licence and attribution, police flag, first and last sighting, and the closing (cancelled, updated, changed, expired, vanished) with what closed it (WP-12.3, 0101) |
| `warning_text`, view `warning_text_shown` | `(warning_version_id, language, text_variant)` | the texts of a version per language exactly as issued, with the source line to show next to them; police texts expire with their warning and at most 30 days after they were seen; the view is the only read for display (shown sources, police left out) (WP-12.3, 0101) |
| `warning_area` | `(warning_version_id, area_kind, area_id)` | the DWD warn cells of a version with the CAP altitude and ceiling in feet; police versions are refused by a trigger. Functions `warning_versions_in_force(at, as_of)` and `stop_place_warnings(feed_version, at, as_of)` read what was in force at an instant as known at an instant, through `area_place` and `stop_place_height` (WP-12.3, 0101) |
| `weather_obs_file` | `file_id`; unique `(url, sha256)` | each pinned DWD station file a loader read: product (`temperature`, `precipitation`, `gust`, `snow_depth`), site, URL, sha256, bytes and fetch time from the download manifest, the product member, its first and last stamp, rows and missing values (-999), and when and by which producer it was first read (WP-12.6a, 0103) |
| `weather_obs_hour` (hypertable on `obs_hour`, 30-day chunks, columnstore by site after 45 days) | `(site_id, obs_hour)` | DWD hourly observations per site: `obs_hour` is the end of the hour in UTC as DWD stamps it; `temperature_c` (TT_TU at that instant), `precipitation_mm` (R1) and `gust_m_s` (FX_911) for the hour before it, each with DWD's quality level and the file it came from; null where DWD marks the value missing (-999 never reaches the table: range checks refuse it); `produced_at` and `producer` of the row's last change. Read through `weather_at_stop_place(feed_version, stop_place, obs_hour, as_of)`: the band site of `stop_place_weather_site` first, else the nearest within the limit, with site, role, distance and height difference beside every value, a status (`value`, `missing`, `no_hour`, `no_file`, `no_site`, `produced_later`) and the snow depth of the precipitation site (WP-12.6a, 0103) |
| `weather_obs_period` | `(file_id, first_date)` | the periods in which a site measured the parameter of a DWD file, as DWD lists them; a value outside them reads as not measured (0103) |
| `warning_gap` | `(warning_version_id, closed_at)` | a time in which a warning had left every source that carried it and was then carried again (0101) |
| `place_alias`, `place_region` | folded name with its target; `region_id` | other names of German towns, Länder and regions for search, from pinned Wikidata answers, each with its item and field; the counties and municipalities of a region (0102) |
| `history_archive_day` | `service_date` | service days whose raw rows were dropped after their rollups (0096, [docs/history.md](../../docs/history.md)) |
| `weather_obs_day` | `(site_id, obs_date)` | DWD daily values per site: `snow_depth_cm` (SH_TAG), read once at the 06 UTC term of the date, with its quality level and file; never spread over hours (WP-12.6a, 0103) |
| `stat_bin` | `(kind, bin)` | the fixed histogram bins (`delay`, `gain`, `speed`) the `stat_*_bin` functions implement (0061) |
| `stat_stop`, `stat_segment` (continuous aggregates) | `(day, trip_instance_id, stop_index)`; `(day, trip_instance_id, from_index)` | level 1: one row per stop and leg of a run, each value taken from the best source with a final (`stat_source_key`: live before carried, then rank, then source id) (0062) |
| `station_day`, `station_hour`, `train_day`, `line_day`, `segment_day` (continuous aggregates) | day plus their dimensions | level 2: counts, punctuality shares, delay and gain histograms per day (0063); `pipelines/rollups/README.md` defines every column |
| `land_category_day`, `land_category_hour` (continuous aggregates) | day, Land, category (and local hour) | level 3: level 2 summed per Land and category over `stop_place_land`, read by the statistics routes (0066, [docs/statistics.md](../../docs/statistics.md)) |
| `land_day`, `land_hour` (views) | day, Land plus dimensions | Land figures summed at read time from `station_day` and `station_hour` joined to the current `stop_place_land` |

Realtime rows are keyed per source, so each source's rows depend only on its own payloads in order; the
processor in `services/ingest/src/realtime` folds a source again from its first payload when a payload arrives late.

The timetable tables are filled by `pipelines/static_import` (its README describes the load). A
version is loaded in one transaction and the same file loaded again replaces its rows under the
same `feed_version_id`.

`updated_at` on `stop_place` and `stop_point` is maintained by the `set_updated_at` trigger: it moves to the
transaction time when an `UPDATE` changes the row and stays when the update changes nothing.

`shape_registry` is append only: the `shape_registry_append_only` triggers refuse `UPDATE`, `DELETE`, `TRUNCATE` and
an insert whose epoch is not above every registered one (`restrict_violation`), so an epoch is never reused and the
current epoch only moves forward. A shape switch registers the epoch, builds its packs (`packs build` writes under
the newest epoch) and then restarts `live` (docs/development.md, Live engine); a separate database that needs other
epochs is dropped and copied again. Inserts take a transaction advisory lock, so two sessions cannot register epochs
out of order. A mistyped epoch stays: only the database owner can undo it, by disabling the trigger for that one
statement or by reverting 0057.

`raw_object.request_url` must not carry credentials: a URL with userinfo (`scheme://user@host`) is rejected by
`raw_object_request_url_no_userinfo`. Key query parameters are stripped by the adapters (WP-1.3).

### EVA and UIC numbers

EVA and UIC numbers are not unique on `stop_place`: DELFI models a station more finely than EVA (for example
`de:11000:900003201` and `de:11000:900003200` at Berlin Hbf), so several places can carry the same EVA. Which
place a source means by an EVA or UIC number is decided in `id_map` (`entity = 'stop_place'`, `source_key` =
the number as the source sends it), not by the column.

### Writing id_map

Ingest records a mapping with this upsert, so repeats refresh `last_seen_at` and a changed mapping is never
overwritten silently:

```sql
INSERT INTO id_map (source_id, entity, source_key, canonical_id, first_seen_at, last_seen_at)
VALUES ($1, $2, $3, $4, $5, $5)
ON CONFLICT (source_id, entity, source_key)
DO UPDATE SET last_seen_at = excluded.last_seen_at
WHERE id_map.canonical_id = excluded.canonical_id;
```

One affected row means inserted or confirmed. **Zero rows means the source now maps that key to another
canonical id**: report it as a conflict (log and count it) and leave the stored mapping unchanged until it is
resolved.

`gerlines_meta.migration` belongs to the runner: version, name, both checksums, `applied_at`, `duration_ms`.

## Identifier strategy

- Provenance rows (`ingest_run`, `raw_object`) get `uuidv7()` defaults from PostgreSQL 18: unique without
  coordination and ordered by creation time, so indexes stay compact.
- `source_id` is a stable lowercase slug chosen by us (for example `db-ris-timetables`, `gtfs-de`) and never
  reused for another feed.
- Canonical entity ids (`stop_place_id`, `stop_point_id`, later trips and trip instances) are UUIDs computed by
  the ingest code, not by the database: UUIDv5 over a fixed GerLines namespace and the preferred natural key
  (DHID, then EVA, then UIC, then `source_id:source_key`). They are assigned once, stored, and never recomputed;
  when a stop later gains a better identifier, `id_map` gains a row and the canonical id stays. This keeps URLs
  and history stable and makes a replay into an empty database produce the same ids.
- `id_map.canonical_id` points at the table named by `entity`. It has no foreign key because the target table
  depends on `entity`; ingest writes the entity row and its mapping in one transaction.

## Typed access

```ts
import { createDatabase, resolveDatabaseUrl } from "@gerlines/db";

const db = createDatabase({
  databaseUrl: resolveDatabaseUrl(process.env),
  applicationName: "gerlines-ingest",
});
const sources = await db.selectFrom("source").select(["source_id", "licence"]).execute();
```

`bigint` columns arrive as strings (`Int8`), `geometry` columns as hex EWKB strings; convert with PostGIS
functions (`ST_AsGeoJSON`, `ST_X`, `ST_Y`) in the query when coordinates are needed.

## Tests

- Unit tests (`*.test.ts`): file name rules, pairing, checksums, history verification, planning, URL handling.
- Integration test (`schema.integration.test.ts`): creates `gerlines_test_<random>` from `template0`, migrates
  up, checks extensions and the Timescale License build, the exact set of tables, constraints and indexes,
  geometry columns, the committed types, data rules through Kysely, the `updated_at` trigger and the `id_map`
  upsert rule, checksum and lock refusal, atomic failure, a no-transaction migration, two concurrent runs on a
  fresh database, then migrates down to an empty schema and up again, and drops the databases.
- Integration test (`migration-check.integration.test.ts`): `checkMigrations` on a new database (behind by every
  file, creates nothing), one migration short (behind by it), migrated (equal), while another connection holds the
  migration lock (answers in under 2 s), and with a migration the files lack (ahead).
- `pnpm db:test` loads the root `.env` like the `db:*` scripts. The test is skipped, with the reason in the suite
  name, only when the server is unreachable (connection refused, timed out or host unreachable). Any other error,
  such as a wrong password or a missing database, fails the run. With `GERLINES_DB_TESTS=required` or `CI=true`
  an unreachable server fails the run too; use `GERLINES_DB_TESTS=required pnpm db:test` to verify a change.

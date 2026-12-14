# Deployment options

**Status.** Nothing is deployed. The prices and the recommendation below come from a price survey of 2026-11-12. On
that day a dedicated server with 64 GB gave the most memory for its price, and the 16 GB cloud server with the lowest
price could not be ordered. The plan for delivery is M18 in [PLAN.md](PLAN.md).

This document compares realistic ways to run GerLines as a public service and recommends one. The constraints are
those of the project: AGPL-3.0, non-commercial, run on a volunteer basis, a few users at first (R-39).

The repository prepares one path in detail: one server behind Cloudflare, with a hardened Docker Compose overlay
([infra/compose.production.yaml](../infra/compose.production.yaml), [infra/production/](../infra/production/),
[runbooks/deploy.md](runbooks/deploy.md), checked by `bash scripts/check-deploy.sh`). The other options below are
not prepared in the repository.

**Prices.** Every price is per month without VAT, read on the provider's page on 2026-11-12 unless the row says
otherwise, and not verified since. USD amounts are converted at the ECB rate of that day (1 EUR = 1.1081 USD).
Hetzner raised its prices on 1 April and 15 June 2026 and names a shortage of memory and storage as the cause, so
prices may move again: check the pricing pages before deciding: [Hetzner Cloud](https://www.hetzner.com/cloud/),
[Hetzner dedicated servers](https://www.hetzner.com/dedicated-rootserver/matrix-ax/),
[Cloudflare plans](https://www.cloudflare.com/plans/), [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/),
[AWS pricing calculator](https://calculator.aws/), [Tiger Cloud (managed TimescaleDB)](https://www.tigerdata.com/pricing).

## 1. What has to run

Taken from [infra/compose.yaml](../infra/compose.yaml) and the production overlay. Memory limits are the ones in the
Compose files. They were sized for a 16 GB laptop ([infra/README.md](../infra/README.md), Resource limits) and the
runbook says to revisit them for a server.

| Component | Compose service | Kind | State | Memory in the repo |
| --- | --- | --- | --- | --- |
| PostgreSQL 18 with TimescaleDB 2.31 and PostGIS 3.6 (`timescale/timescaledb-ha` image) | `db` | always on | stateful: timetable, stop events, forecasts, rollups | limit 2 GB, `shared_buffers` 512 MB |
| Valkey 9 | `valkey` | always on | train details with a TTL, append-only file and snapshots; rebuilt by `live` | limit 512 MB, `maxmemory` 256 MB, `noeviction` |
| Centrifugo 6 (WebSocket push of frame notices) | `centrifugo` | always on | none (in-memory engine) | 512 MB in the overlay; 148 MiB measured at 3,000 clients on the laptop |
| Recorder (`services/ingest`) | `recorder` | always on, single process per data folder | stateful files in `RECORDINGS_DIR`, index in the database | 1 GB |
| Realtime processor (`services/ingest`) | `realtime` | always on, the only writer | checkpoint in `REALTIME_STATE_DIR`; reads the recordings | heap 1.5 GB, container 2.5 GB |
| Live engine (`services/live`) | `live` | always on, one instance | frames and shape packs in `LIVE_DIR` | 768 MB |
| Journey router (MOTIS 2) | `router` | always on, read-only data folder | imported data in `ROUTER_RUN_DIR` | 3 GiB; peak 2,391 MiB under 8 parallel clients, about 1.5 GiB idle ([services/router/README.md](../services/router/README.md)) |
| API (`apps/api`) | `api` (overlay only) | always on, stateless | none; reads `API_DATA_DIR` | 1.5 GB; about 470 MB more with the forecast table |
| Edge (Caddy) | `edge` (overlay only) | always on | TLS material in `EDGE_TLS_DIR` | 256 MB |
| Web client (`apps/web` build, with the 3D train models under `/trains/`) | served by `edge` | static files | none | n/a |

The sum of these limits is about 12 GB. On a 16 GB server that leaves little for the operating system, the page
cache and any batch job.

Phase 2 adds parts that are not in the Compose files yet. Their sizes are estimates of the price survey, not
measurements: pollers and parsers for the new sources 0.3 to 0.5 GB, the assistant service 0.2 to 0.4 GB, model
training and scoring on the CPU 2 to 8 GB for some hours a week, a monitoring stack 0.5 to 1.5 GB. Typo-tolerant
search runs inside the API (106 MiB of records and index on the national data, D-083; about 107 MiB with the aliases,
measured on the development machine, 2026-11-13). The survey's reading: 16 GB holds only the serving stack with the
heavy jobs elsewhere, 32 GB holds it with the weekly jobs at night, and 64 GB holds everything plus staging.

Batch jobs are not Compose services. They run by hand or on a schedule:

| Job | When | Load, as the repo states it |
| --- | --- | --- |
| Timetable import (`pipelines/static_import`) | weekly | DELFI GTFS of about 515 MB; validating the full feed needs more than a 9 GiB JVM heap ([architecture.md](architecture.md) section 6) |
| Rail graph and shape matching (`pipelines/rail_graph`, pfaedle over the OSM rail graph) | weekly or on timetable change | heavy; the steps refuse to start below 40 % free memory ([pipelines/rail_graph/README.md](../pipelines/rail_graph/README.md)) |
| Shape packs (`live packs build`) | per timetable version and shape epoch | about 10 minutes for a national timetable ([infra/README.md](../infra/README.md)) |
| MOTIS import (`services/router/scripts/import.sh`) | per timetable version | several GB of memory and disk; the full street-routing import was never measured |
| Playback render (`live playback render`) | hourly, niced | a separate process with a byte budget; not wired into the overlay (no `LIVE_PLAYBACK_DIR`) |
| Rollup refresh | every 30 minutes | runs inside the database as TimescaleDB jobs |

Measured on the development machine (approximate):

- The recorder stores about 4 to 6 GiB of raw feed recordings per weekday (5.20 GiB on 2026-11-06, 6.00 GiB on
  2026-11-09) and downloads about 40 to 60 GB a day, about 1.2 to 1.8 TB a month inbound (measured on the development
  machine). Retention keeps 3 days plus marked days on disk.
- Realtime processing writes about 2.6 GB of rows a day, of which about 0.45 GB stay after compression
  ([history.md](history.md)).
- A national render follows about 2,900 trains at a weekday peak (architecture section 11).
- A local push test held 3,000 WebSocket clients.
- A browser's first load takes about 3.2 to 3.7 MB of shape packs (since the simplified shapes of 2026-12-07), 1.6 MB
  of static files and 74 KB of frames; after that a client uses about 34 KB a minute of heads, deltas and push
  notices, plus about 90 to 190 KB a minute of shape packs in the first ten minutes
  ([architecture.md](architecture.md) section 11).

Map tiles are not served by GerLines today. The browser loads the basemap and glyphs from OpenFreeMap, satellite
imagery from VersaTiles and terrain from Mapterhorn (`apps/web/src/map/style/build-style.ts`). Self-hosting them as
PMTiles is planned for the deployment milestone ([PLAN.md](PLAN.md)). The Mapterhorn terrain for the Germany box at
zoom 12 is about 1.07 GB ([pipelines/rail_graph/README.md](../pipelines/rail_graph/README.md)).

Two constraints shape every option:

- **Single writers.** The recorder, the realtime processor and the live engine each run as one instance. They do not
  scale out by adding replicas.
- **Shared files.** The recorder writes `RECORDINGS_DIR` and the realtime processor reads it. `live packs build`
  writes `LIVE_DIR` and the live engine serves it. Each pair needs the same file system, which is easy on one host and
  costly on a serverless container platform.

## 2. Option A: one server behind a CDN (the prepared path)

The shape of [runbooks/deploy.md](runbooks/deploy.md): one Hetzner server running the Compose stack, Cloudflare in
front for DNS, TLS, caching and one rate limiting rule, and object storage for backups and archives
([architecture.md](architecture.md) section 14). The runbook takes the AX41 as its
reference size. The same stack runs unchanged on a cloud server.

| Server | Size | Price | Read |
| --- | --- | --- | --- |
| Hetzner AX41, dedicated | Ryzen 5 3600, 6 cores, 64 GB, 2 x 512 GB NVMe, traffic unlimited | 59.00 EUR, no setup fee | 2026-11-12, not verified since; whether it could be ordered at once was not checked (the configurator did not load) |
| Hetzner AX42, dedicated | Ryzen 7 PRO 8700GE, 8 cores, 64 GB DDR5 with ECC | 79.00 to 99.00 EUR, setup 49 EUR | 2026-11-12, not verified since |
| Hetzner server auction | cheapest of 92 offers, for example an i7-6700 with 64 GB and 2 x 512 GB NVMe | from 78.70 EUR with an IPv4 address | 2026-11-12, not verified since |
| Hetzner Cloud CX43 and CX53 (Cost-Optimized) | 8 cores 16 GB, 16 cores 32 GB | 16.49 and 29.99 EUR, marked not available | 2026-11-12, not verified since |
| Hetzner Cloud CPX42 and CPX62 | 8 cores 16 GB 320 GB, 16 cores 32 GB 640 GB, 20 TB traffic | 59.49 and 110.99 EUR in Helsinki, 69.99 and 130.49 EUR in Nuremberg | 2026-11-12, not verified since |
| netcup RS 2000 and RS 4000 G12.5 | 8 dedicated cores 16 GB 256 GB, 12 cores 32 GB 512 GB | 40.70 and 77.83 EUR with a 12-month term; traffic terms not shown | 2026-11-12, not verified since |
| OVH VPS-4 | 8 vCores, 24 GB, 200 GB | from 19.96 EUR, marked currently not available | 2026-11-12, not verified since |

Storage beside the server, for backups and the raw archive:

| Storage | Price | Read |
| --- | --- | --- |
| Hetzner Object Storage (S3 API) | 6.49 EUR with 1 TB stored and 1 TB egress, then about 6.47 EUR per further TB; ingress, internal traffic and API calls free | 2026-11-12, not verified since |
| Hetzner Storage Box (SFTP, rsync, borg; no S3) | 1 TB 3.20 EUR, 5 TB 10.90 EUR, 10 TB 20.80 EUR | 2026-11-12, not verified since |
| Cloudflare R2 | 0.015 USD per GB-month (Standard), 0.01 (Infrequent Access); no egress fee; 10 GB free | 2026-11-12, not verified since |
| AWS S3 in Frankfurt | 0.0245 USD per GB-month Standard, 0.005 Glacier Instant Retrieval, 0.0018 Deep Archive (180 days minimum) | 2026-11-12, not verified since |

```mermaid
flowchart LR
  v[Visitors] -->|HTTPS| cf[Cloudflare: DNS, TLS, cache, rate rule]
  cf -->|HTTPS, client certificate| edge
  subgraph server[One server, nftables: 443 from Cloudflare and SSH only]
    edge[edge: Caddy] --> web[web build]
    edge --> api[api]
    edge --> live[live]
    edge --> cen[centrifugo]
    api --> db[(db)]
    api --> vk[(valkey)]
    api --> router[router: MOTIS]
    live --> db
    live --> vk
    live --> cen
    rec[recorder] --> db
    rt[realtime] --> db
    rec -. recordings .-> rt
  end
  rec -->|egress network| feeds[Open data feeds]
  server -. backups .-> r2[(Object storage)]
```

What the repository already provides:

- Only the edge publishes a port (443). The database, Valkey, Centrifugo, live and MOTIS have no published port and
  sit on internal networks without a route out. Apart from the edge, only the recorder can reach the internet (the
  `egress` network).
- Every secret is required (`${VAR:?}`); `check-deploy.sh` fails on defaults, placeholders, dev flags and unpinned
  images. The runbook records a last run of 39 checks passing on a laptop.
- Cloudflare is the only trusted proxy. Per-hostname Authenticated Origin Pulls with the project's own CA make the
  origin refuse other Cloudflare zones. An nftables firewall admits 443 from Cloudflare ranges and SSH from named
  addresses (`infra/production/firewall.sh`, with a 60 s rollback).
- Immutable objects (frames, shape packs, `/assets/*`) carry long cache lifetimes, so the CDN serves most bytes and
  the origin sees each object about once per data centre.

Strengths:

- Lowest cost per GB of memory: the AX41 gives 64 GB for 59.00 EUR, the price of a 16 GB cloud server (CPX42, 59.49
  EUR; both read 2026-11-12, not verified since). Cloudflare Free costs nothing. Hetzner's dedicated servers carry
  unlimited traffic and its cloud servers 20 TB, so the recorder's 1.2 to 1.8 TB of downloads a month costs nothing
  extra.
- With 64 GB the weekly heavy jobs (the timetable validation, pfaedle, the MOTIS import), model training at night and
  staging fit on the same host, so the split of section 4 is no longer needed.
- One host means the shared folders, the single writers and the batch jobs need no extra design.
- The Compose files run unchanged on any Linux host with Docker Engine and Compose 2.24 or newer, so the lock-in is
  small. The Cloudflare-specific parts are the origin pull CA, the IP ranges and the rate limiting rule.
- Data stays in the EU at the origin (Hetzner locations in Germany and Finland).

Limits:

- One host is one failure domain. A server or disk failure stops the map until a restore. The recorder misses data
  while it is down, and only DELFI can be refilled from the mirror's archive. The AX41 has no ECC memory; its two
  disks in RAID 1 cover a disk, not the board, and give about 476 GB, of which the one-year set-up of section 5 leaves
  about 200 GB free (an estimate).
- On a 16 GB host memory is tight. The laptop limits add up to about 12 GB, and a full validator run or a pfaedle run
  cannot share such a host with the serving stack.
- Disk is the first resource to run out. About 2.6 GB a day pass through the database's rowstore and about 0.45 GB a day stay
  after compression, about 14 GB a month ([history.md](history.md)); a month's rollup refresh peaks at about 10 GB. The
  recordings take 15 to 20 GB at any time. Plan for an attached volume or a larger disk, and watch the recorder's disk
  floor (`RECORDER_DISK_FLOOR_GIB`, default 20).
- Cloudflare Free allows one rate limiting rule, counted per data centre ([runbooks/deploy.md](runbooks/deploy.md)
  section 5). Requests for objects that do not exist miss the cache and are not limited at the edge.

Not yet tested, according to the repository:

- No server, DNS record, Cloudflare zone or firewall on a host exists. The firewall rules were checked with `nft -c`
  and in a container network namespace only.
- The API image (`infra/production/api.Dockerfile`) has not been built. No image has been scanned.
- The read-only database role for the API (SQL in runbook step 7) has not been run. Live, recorder and realtime still
  use the owner role.
- The Content-Security-Policy is in Report-Only mode.
- The memory limits, log rotation (only `realtime` sets it), backups and monitoring are open items in runbook
  section 7.
- The start steps in runbook section 4 start `recorder`, `router`, `centrifugo`, `live`, `api` and `edge`, but not
  `realtime`, although step 6 builds it. Without it the live map has no realtime delays.
- Playback is routed by the edge (`/playback/v1/*`) but the overlay sets no `LIVE_PLAYBACK_DIR` and runs no render job.
- Push fan-out, API latency and live traffic were measured on the laptop, not on a server.

## 3. Option B: AWS

A mapping that keeps the code as it is. AWS is a reasonable platform for this stack, but the managed database does
not fit and the managed version of every other part costs more than the whole of option A.

```mermaid
flowchart LR
  v[Visitors] --> cfr[CloudFront]
  cfr -->|static| s3[(S3: web, tiles, models)]
  cfr -->|/api, /live, /playback, /connection/websocket| alb[ALB]
  alb --> api[ECS: api]
  alb --> live[ECS: live]
  alb --> cen[ECS: centrifugo]
  api --> db[(EC2: PostgreSQL with TimescaleDB)]
  api --> ec[(ElastiCache for Valkey)]
  api --> router[ECS on EC2: MOTIS]
  live --> db
  live --> ec
  live --> cen
  subgraph ingest[EC2 host with EBS]
    rec[recorder] -. recordings .-> rt[realtime]
  end
  rec --> nat[NAT gateway or public IP] --> feeds[Open data feeds]
  rt --> db
  rec -. archive .-> s3b[(S3: recordings, backups)]
  db -. backups .-> s3b
```

### The database catch: TimescaleDB is not available on RDS or Aurora

Amazon RDS for PostgreSQL and Aurora PostgreSQL do not offer the TimescaleDB extension. It is not on the RDS extension
list ([RDS extension
versions](https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-extensions.html)). The likely
reason is the licence: TimescaleDB ships as an Apache-2.0 edition and a community edition under the Timescale License
(TSL), and the TSL does not allow a cloud provider to offer the community edition as a database service ([TimescaleDB
editions](https://www.tigerdata.com/docs/about/latest/timescaledb-editions)). The Apache-2.0 edition lacks continuous
aggregates and compression.

GerLines needs the community edition. The migrations in `packages/db/migrations` create hypertables, continuous
aggregates for the statistics rollups and columnstore (compressed) chunks for older data. The TSL allows running the
community edition yourself for your own service, which is what the Compose stack does.

The choices on AWS are:

1. **Self-managed PostgreSQL on EC2** with the same `timescale/timescaledb-ha` image, an EBS gp3 volume and backups
   to S3 (for example with pgBackRest or WAL-G). This keeps the code and the migrations unchanged. Upgrades,
   failover and restore tests are yours. It is the realistic choice.
2. **Tiger Cloud**, Timescale's own managed service, which runs on AWS and offers EU regions. It removes database
   operations but adds a separate bill in the order of tens to hundreds of USD a month for the needed size (an
   estimate of 2026-11-10, not read from its price page, not verified since). The
   PostGIS extension and the migration tooling would need a check against it.
3. **Replace hypertables** with native partitioning (for example `pg_partman`, which RDS supports) and the continuous
   aggregates with scheduled refreshes of ordinary tables. That rewrites the storage and rollup layer, which the
   repository validates against DB's published punctuality. Not worth it for a hosting choice.

### Mapping of the other components

| Component | AWS service | Notes |
| --- | --- | --- |
| api, centrifugo | ECS on Fargate | stateless; the ALB passes WebSockets, keep its idle timeout above Centrifugo's ping interval |
| live | ECS on EC2, one task | serves frames and packs from `LIVE_DIR`, which `packs build` writes; Fargate would need EFS for that folder. Packs could move to S3 behind CloudFront, which changes how they are published |
| router (MOTIS) | ECS on EC2 or Fargate with 4 GB or more | read-only data folder; ship it in the image or on EFS |
| recorder, realtime | one EC2 instance with EBS, both containers on it | they share `RECORDINGS_DIR`; EFS works but adds throughput cost for 4 to 5 GB a day |
| Valkey | ElastiCache for Valkey, smallest node | the data is small (256 MB limit); a container next to `live` is cheaper |
| Web client, 3D models, tiles, terrain | S3 behind CloudFront | the PMTiles archives work from S3 with range requests |
| Recordings archive, backups | S3, with lifecycle rules to cheaper classes | about 120 to 180 GB of new recordings a month at 4 to 6 GiB a day if all are kept |
| Batch jobs | a short-lived large EC2 instance (32 to 64 GB), started by hand or by a scheduled task | spot instances fit, since the jobs can be rerun |
| Secrets | Secrets Manager or SSM Parameter Store, injected into ECS task definitions | replaces the env file |
| Edge rules | CloudFront cache behaviours, AWS WAF rate-based rule | WAF has a monthly base fee per web ACL and rule |

### Data transfer on AWS

- **Recorder.** Inbound internet traffic is free on AWS, but the recorder's 1.2 to 1.8 TB a month passes a NAT
  gateway if it runs in a private subnet. A NAT gateway in Frankfurt charges 0.052 USD an hour and 0.052 USD per GB
  processed, about 116 USD a month at this volume (rates from third-party readings of AWS's price list on
  2026-11-12, not checked on an AWS page, not verified since). Running the recorder host in a public subnet with a
  public IPv4 address (0.005 USD an hour, 3.65 USD a month, read 2026-11-12, not verified since) avoids the
  processing fee.
- **Serving.** A first page load moves about 5 MB, mostly shape packs; at 1,000 visitors a day that is in the order
  of 160 GB a month. CloudFront's flat-rate Free plan covers 100 GB and 1 million requests a month and is not offered
  to accounts on AWS's Free plan; the Pro plan at 15 USD a month bundles WAF and DDoS protection; data out to the
  internet otherwise costs 0.09 USD per GB after the free tier (all read 2026-11-12, not verified since; the
  pay-as-you-go free allowance was not confirmed). Cloudflare and R2 charge nothing per GB for the same traffic.
  Traffic between Availability Zones is also charged, so keep the services in one zone.

### Cost and fit

Sums for the one-year set-up of section 5 (S2), computed from the prices read on 2026-11-12, not verified since:

| Layout on AWS in `eu-central-1` (Frankfurt) | Per month, from prices read 2026-11-12, not verified since |
| --- | --- |
| One EC2 instance with the same Compose stack (r7g.xlarge, 4 cores, 32 GiB, 188.63 USD on demand; gp3 500 GB, S3, CloudWatch) | about 237 EUR, about 186 EUR with a one-year savings plan (the discount is an estimate) |
| Lightsail (16 GB bundle about 82.4 USD, 32 GB bundle about 141.3 USD, IPv4 included) | 76 EUR for the minimal set-up, about 166 EUR for S2 (block storage price not read) |
| Managed: ECS on Fargate, an EC2 database, ALB, WAF | about 415 EUR (an estimate) |
| EKS control plane alone, per cluster | 73 USD |

The same set-up costs about three times as much on one EC2 instance as on the dedicated server of section 2, and about
five times as much managed, while the parts AWS manages do not remove the work that matters here: the stack has three
single writers and TimescaleDB is not on RDS (0 mentions on the RDS extension list read on 2026-11-12). A sound pure
AWS shape, if one is wanted: one VPC with public subnets only and no NAT gateway, one Graviton instance with the
Compose overlay, SSH replaced by SSM Session Manager, S3 for the archive and the backups, an IAM role on the instance
and a GitHub OIDC role for CI, Budgets with an action that stops the instance, logs kept on the host (CloudWatch Logs
ingest at 0.63 USD per GB is the usual surprise, read 2026-11-12, not verified since).

AWS Lambda does not fit the minute recorder: it patches each payload against the previous one, keeps ETags, token
buckets and back-off across calls, holds a single-writer lease and writes hourly segments that the realtime processor
reads on the same disk. It fits pollers that run hourly or every few minutes, but the recorder stays the only
input, so a function would only mirror a source the recorder also fetches.

## 4. Option C: other routes

**A small managed container platform** (for example Fly.io, Render, Railway, Scaleway Serverless Containers). These
run the stateless parts well: the API, Centrifugo and the web build. They fit the rest less well. The recorder and the
realtime processor share files and must run as single instances, and the live engine serves a large pack folder.
Managed PostgreSQL on these platforms rarely includes the TSL edition of TimescaleDB, so the database would run as a
container on a volume, which brings back the operations work without the price of a plain server. Memory costs more
per GB than on a rented server: Fly.io 101.60 USD for a shared 8-core machine with 16 GB, Railway 10 USD per GB and
20 USD per vCPU a month with volumes of at most 5 GB on its Hobby plan, Render 300 USD for 8 CPUs and 16 GB (all read
2026-11-12, not verified since). Worth a look only for the stateless front, combined with a server for the rest.

**A Kubernetes cluster** (k3s on rented servers, or a managed cluster such as Scaleway Kapsule or OVHcloud Managed
Kubernetes, which have EU regions). It gives rolling updates, self-healing and a path to several app nodes. For one
operator the cost is the operations load: manifests or charts for every service, persistent volumes for the
database and the shared folders, an ingress with WebSockets, certificate handling and cluster upgrades. Three of the
always-on services are single writers and gain nothing from replicas, and the hardening of the Compose overlay would
have to be built again. Kubernetes becomes useful for GerLines at stage 3 of [architecture.md](architecture.md)
section 14 (several stateless app nodes), not before. EKS's control plane alone costs 73 USD a month (read 2026-11-12, not
verified since).

**A split: batch jobs elsewhere, only the serving path always on.** Needed only on a host with 16 GB; a 64 GB host
runs the jobs itself (section 2). The weekly jobs need the most memory for the shortest time: the full GTFS validation
(more than 9 GiB of heap), pfaedle over the OSM rail graph and the MOTIS import. Run them on a machine of the operator
or on a short-lived 32 to 64 GB cloud server billed by the hour, then copy the results to the serving host (the MOTIS
data folder, the shape packs, the enriched GTFS). The always-on server then needs only the memory of section 1. Two
cautions from the repository:

- The timetable load and the shape epoch live in the production database. A batch host must write to that database
  (over an SSH tunnel, never a published port) or produce a dump to load, and `packs build` must read the same
  `shape_registry` as the live engine ([development.md](development.md), Shape epochs and packs).
- A MOTIS data folder imported on one architecture loaded unchanged in a Linux arm64 container
  ([services/router/README.md](../services/router/README.md)); check the same for the server's architecture.

The price survey of 2026-11-12 did not price a short-lived server for this case.

## 5. Comparison and recommendation

Three reference set-ups of the price survey:

- **S1, minimal:** the serving stack, the new pollers and the assistant; 90 days of rows, 7 days of raw recordings, no
  archive; the weekly heavy jobs elsewhere.
- **S2, standard:** one year of rows and of raw recordings (R-41), the heavy jobs on the host, an archive
  of about 1.6 TB, backups.
- **S3, comfortable:** S2 plus staging, a monitoring stack, model training on the CPU and
  a second off-site backup.

Sums in EUR a month without VAT, from the prices of sections 2 to 4 read on 2026-11-12, not verified since:

| Option | S1 (2026-11-12, not verified since) | S2 (2026-11-12, not verified since) | S3 (2026-11-12, not verified since) | Operations effort | Lock-in | EU data location |
| --- | --- | --- | --- | --- | --- | --- |
| H: Hetzner dedicated and Cloudflare Free (the prepared path) | 62 (AX41 and a Storage Box) | 75 (AX41, 2 TB of Object Storage, a Storage Box) | 199 (AX102, 3 TB of Object Storage, a 5 TB box, a small monitoring server) and 129 setup | moderate: a dedicated server's hardware faults are yours to notice | low; the Cloudflare parts are replaceable | origin in Germany or Finland; the Cloudflare edge is global, a US company |
| HA: H with a small AWS share outside the data path | about 65 | about 84 (Hetzner about 69, AWS about 16 with the S3 archive, Lambda pollers and a model provider trial) | about 215 | moderate | low | as H, with AWS in Frankfurt |
| N: netcup root server and Hetzner storage | 44 (RS 2000, 16 GB) | 91 (RS 4000, 32 GB) | about 170 (RS 8000, 64 GB, an estimate) | moderate | low | Germany |
| Hetzner Cloud only | 59 (CPX42, 16 GB) | 111 (CPX62, 32 GB) and storage | two CPX62 | low | low | Germany or Finland |
| AWS Lightsail | 76 | about 166 | not priced | low to moderate | moderate | Frankfurt |
| AWS, one EC2 instance with Compose | 126 | 237, about 186 with a savings plan | 542 | moderate | low to moderate | Frankfurt |
| AWS managed (Fargate, an EC2 database, ALB, WAF) | about 300 | about 415 | 600 or more | high | high (ECS, IAM, CloudFront, WAF) | Frankfurt |
| Azure Poland Central, Google Cloud Warsaw (Google from third-party price rows) | about 110 to 145 | about 145 to 190 and disks | 400 or more | moderate | moderate | Poland |
| Fly.io, Railway, Render | 150 or more | 300 or more | not priced | low, but volumes and single writers do not fit | moderate | depends on the region chosen |
| Oracle Always Free | does not fit (12 GB, reclaimed when idle) | does not fit | does not fit | low | low | depends on the home region |

The assistant's model tokens come on top in every option: an estimate of 20 to 60 USD a month for a few users and 10
to 30 conversations a day (assumed token counts and prices read 2026-11-12, not verified since). Twenty turns have been measured
([assistant.md](assistant.md) section 16.3).

**Technical recommendation: H, one dedicated server with 64 GB behind Cloudflare Free, at the size of S2.** AWS adds
something only where it is the cheapest fit (HA), and never holds a part that feeds data in.

- A Hetzner AX41 (64 GB, in Falkenstein or Nuremberg) runs the prepared Compose overlay unchanged in shape, plus the
  new pollers and parsers, the assistant, model training at night, monitoring and staging. Cloudflare Free stands in
  front with the prepared origin lock, and an identity gate (Cloudflare Access, free up to 50 users, read 2026-11-12,
  not verified since) guards the assistant, staging and the admin pages.
- If AWS is used at all, it holds only what is not an input: the raw archive in S3 with a lifecycle per source (Glacier
  Instant Retrieval, then expiry after a year, sooner where a source's terms ask for it), identity through GitHub OIDC
  with no stored keys, and Budgets with alarms and an action. No VPC, no NAT gateway, no EC2.
- Backups with pgBackRest to Hetzner Object Storage and a weekly copy to a Storage Box.
- Why: the lowest cost per GB of memory found on 2026-11-12, one failure domain that one person can reason about,
  every heavy job fits, and the hardening already written is reused.

Alternatives, with the sums of 2026-11-12, not verified since:

1. **HA** (about 84 EUR at S2): the same host with the raw archive in S3.
2. **N, a netcup RS 4000** (91 EUR, 32 GB, 12 dedicated cores, a 12-month term): if no Hetzner dedicated server can be
   ordered; 32 GB is tighter.
3. **AWS, one EC2 r7g.xlarge with Compose** (237 EUR, about 186 with a savings plan): only for AWS end to end, in a
   public subnet without a NAT gateway, with SSM instead of SSH and a Budgets action as the brake.

The smallest start is S1 on a netcup RS 2000 (44 EUR) or an AX41 (62 EUR; both 2026-11-12, not verified since) with
90 days of rows, grown in place. A shorter retention of the raw recordings lowers the storage in every option. Before
launch, close the items in section 2 that are not yet tested, above all the API image, the read-only role, the
`realtime` start, the backups with one restore, and the legal pages of section 6.

**If traffic grows.** The CDN already absorbs the static and immutable bytes, so growth first shows in API reads,
WebSocket connections and the database. Follow the stages of [architecture.md](architecture.md) section 14: move the
database to its own server with a read replica for statistics, run Centrifugo with the Valkey broker so several
Centrifugo nodes share channels, then add stateless API nodes while the recorder, the realtime processor and the live
engine stay single instances. A paid Cloudflare plan adds rate limiting rules before any of this is needed. AWS or
Kubernetes become worth their cost only with more traffic than one server holds, or with a team.

## 6. Cross-cutting items

**Backups and restore.** The database is the only store that cannot be rebuilt from public sources. The rollups are
rebuildable from the source tables, so backups cover the source tables ([architecture.md](architecture.md)
section 4). Take base backups with archived write-ahead logs to S3-compatible object storage in another location,
encrypted, with a second copy at another provider: pgBackRest (MIT) or WAL-G (Apache-2.0); an `archive_timeout` of
300 s bounds the loss to about 5 minutes. Keep the recordings archive separately; the recorder's retention deletes
only what a public archive or the database still holds (`services/ingest/README.md`). The plan asks for a restore
drill before going public (WP-18.9): restore into a fresh database, run the migrations' status check and the realtime
`check` command, and write down the time it took; the survey suggests a target of 4 hours and a drill every quarter.
Staging can be restored from the newest production backup every night, which doubles as the drill.

**Secrets.** The overlay reads `/etc/gerlines/production.env` (mode 600, outside the repository) and requires every
secret. SOPS files are planned ([architecture.md](architecture.md) section 12). The Mobilithek client certificate is
mounted read-only from `secrets/mobilithek`. Provider keys pass `bash scripts/check-keys.sh` before use
([KEYS.md](KEYS.md)). Rotate the Valkey, Centrifugo and database passwords on a schedule; renew the origin pull
client certificate before it expires (730 days in the runbook).

**Observability.** Today there are health checks per container, `GET /api/v1/status` for source freshness and the
recorder's own status command; Centrifugo's Prometheus endpoint is off. Add at least: external uptime checks on
`/api/health` and `/live/v1/head` through the CDN, an alert when the head stops advancing or a source is down for an
hour, disk usage alerts below the recorder's floor, a backup older than 26 hours, certificate expiry, and container
log rotation. A small Prometheus and Grafana pair (about 1 GB, an estimate) or a hosted free tier is enough at this
size. Keep logs free of client addresses, as the edge does now.

**Spend caps.** A spend limit at the model provider's console, AWS Budgets with an action, a per-client rate limit
and a daily token budget inside the assistant ([assistant.md](assistant.md)). Without a per-client limit a public
assistant endpoint can drain a month's budget in hours.

**Staging on the same host** (WP-18.14). Staging is a second Compose project under its own folder, with its own
networks, env file and memory, CPU and process limits, no recorder and a database restored from the newest backup;
Cloudflare Access guards its hostname. Nothing of it is built.

**AGPL source offer.** The AGPL requires a public service that runs a modified version to offer its users the
corresponding source. Link the public repository and the deployed commit from the site, for example on the credits
page, and show the commit in the health answer. The web app does not link to its source
repository yet.

**Legal pages.** A site aimed at a German audience most likely needs an Impressum. § 5 of the Digitale-Dienste-Gesetz
(DDG) covers digital services offered commercially, as a rule for payment, so a non-commercial site may fall outside
it, but § 18 (1) of the Medienstaatsvertrag asks for name and address from every telemedia service that does not serve
only personal or family purposes (§ 5 DDG read on gesetze-im-internet.de, § 18 MStV only in search snippets, both on
2026-11-12; research, not legal advice). Treat it as required and have the text checked. The web client has an
Impressum shell whose fields are marked missing and a privacy policy draft (`apps/web/src/legal/`). Before launch:
fill both, name the hosting provider, Cloudflare and, where used, AWS and the model provider as processors with data
processing agreements, and keep the privacy page's list of third-party hosts (basemap, satellite and terrain tiles) in
line with what the site loads.

**Licence attribution of the data.** Every source has a licence and an attribution text
([data-sources.md](data-sources.md), [NOTICE.md](../NOTICE.md)). The map shows the sources of the current style.
Data the site publishes that derives from share-alike sources keeps their licence: the shape packs derive from
OpenStreetMap (ODbL), and the realtime data from DELFI and some regional feeds is CC BY-SA. Self-hosted tiles carry the
attribution of their sources.

**Rate limits of upstream providers.** The recorder follows each provider's limits with a token bucket, conditional
requests, backoff and `Retry-After` ([architecture.md](architecture.md) section 5). Known limits include 60 calls a
minute for DB Timetables and for VBB, and five calls a minute for the Swiss GTFS-RT feed
([data-sources.md](data-sources.md)). Every outbound request names `APP_NAME` and `APP_CONTACT` in its headers, and
the production overlay requires both. The DELFI community mirror is run by volunteers; the de-incremented feed is 20
to 42 MB per fetch, so prefer the official Mobilithek delivery in production and keep the mirror as the fallback.
Transitous is for development only and is not used by the production stack. Only one recorder may fetch per data
folder; a second deployment (staging) must not run its own recorder against the same providers without need.

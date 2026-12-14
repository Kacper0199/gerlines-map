# gerlines-signals

Reference data of the signal plane ([docs/signals.md](../../docs/signals.md), sections 5 and 8): which DWD warn cell
each stop place lies in, and which DWD observation site is nearest to it per parameter group. Built per feed version
(WP-12.2); warnings (WP-12.3), weather values (WP-12.6) and segments (WP-12.2b) read these tables.

## Commands

| Command | What it does |
| --- | --- |
| `gerlines-signals fetch-reference [--out <dir>]` | downloads the five DWD warn cell layers (GeoServer WFS, GeoJSON in pages of 2,000 sorted by `WARNCELLID`) and the eight observation site lists into `<data>/inputs/dwd-reference/<UTC date>/`, with `SOURCE.json` naming URL, pages, bytes, sha256 and release date of every file. Before anything is pinned, every layer must parse with unique cell ids, no page may repeat a cell, each count must equal the server's `numberMatched` and every site list must parse; the files go to `<dir>.part` and become `<dir>` only then. An existing folder is never overwritten (pass another `--out`). Needs `APP_NAME` and `APP_CONTACT` for the User-Agent |
| `gerlines-signals reference-areas --feed-version <id> [--inputs <dir>] [--download] [--dem <pmtiles>] [--no-dem] [--vg250 <zip>] [--no-vg250] [--report <json>]` | checks the newest release folder (or `--inputs`) against its manifest, then fills `area`, `area_place`, `weather_site`, `weather_site_product` and `stop_place_weather_site` in one transaction; prints a summary and writes the full report; needs `DATABASE_URL` |
| `gerlines-signals check-warning-cells <zip>...` | lists the `WARNCELLID` geocodes of DWD CAP zips (`COMMUNEUNION_DWD_STAT`) and how many resolve in `area` |

Exit codes: 0 done; 1 a fetch, a pin or the build failed (the message names the file or the stations); 2 a warn
cell file or a site list cannot be read.

`--data` (before the command) points at the data folder; the default is `<repository root>/data`. The DEM defaults to
`<data>/rail_graph/dem/mapterhorn-z12-de.pmtiles` (the extract `pipelines/rail_graph` reads; nothing is fetched), the
VG250 archive to `<data>/geo/bkg-vg250/vg250_01-01.utm32s.gpkg.ebenen.zip` (only for the check).

## Rules

- **Pinned inputs.** The WFS answers carry a time stamp and session-bound feature ids, so each layer is written as one
  canonical GeoJSON (sorted by cell id, ids and paging fields dropped); two fetches of the same DWD data give the same
  sha256 (measured on 2026-11-12). The site lists are kept byte for byte. A file that differs from its manifest stops
  the build.
- **Cells per stop place.** Every stop place a pattern of the feed version calls at and whose `stop_place_land` is a
  German Land gets one municipality, one county and one Land cell: the cell that covers its point; where several
  cover it, the one whose border is farthest away, then the lower id; outside all cells, the nearest within
  `CELL_NEAREST_LIMIT_M` = 500 m (feed 2026-10-19: at most 408 m). A German stop place with no cell within 500 m
  fails the build with its name, because a cell missing from a release must not move its stations to a neighbour
  without notice. `distance_m` is 0 inside, `border_m` the
  geodesic distance to the cell's border. The `relation` column says which: `inside` (with `cells_covering` above 1
  for an overlap) or `nearest`; exactly one such row per stop place and kind. Coast and lake cells are loaded so
  that every cell of a warning resolves, but stop places are not placed in them.
- **Near cells at a border.** DWD generalises its cells, so a station within metres of a border can lie in the
  neighbour's cell while the town it serves is on the other side. For municipality cells only, every other cell
  within `NEAR_CELL_M` = 250 m of the stop place is stored as its own row with `relation = 'near'` and its
  `distance_m`, so that WP-12.3 can decide whether the neighbour's warnings reach the station. Nothing in this
  package names a station by its cell: a cell name (Berl. - Moabit, Gemeinde Linsengericht) is the name of a warn
  area, not of the town a station serves, and is never shown as if it were.
- **Sites per stop place.** A site is active in a list when the list marks it `Frei` and it reported within 3 days of
  the newest site of that list. For each parameter group (temperature, precipitation, wind, gusts) and resolution
  (10 minutes, hourly) the nearest active site by geodesic distance (ties by the lower id) is stored with its
  distance; `site_id` is null when it is farther than 30 km (temperature), 20 km (precipitation) or 40 km (wind and
  gusts). `height_diff_m` is the site height minus the ground height at the stop place.
- **Height band.** For temperature, wind and gusts a second choice is stored: the nearest active site within the
  distance limit whose height differs from the stop place by at most `HEIGHT_BAND_M` = 300 m (`band_site_id`,
  `band_distance_m`, `band_height_diff_m`; null when no site qualifies or the place has no height). 300 m is about
  2 K of temperature at 0.65 K per 100 m, and a summit or ridge site does not measure the wind of the valley below.
  The same tie rule applies (lower site id). **WP-12.6 reads the band site first** and falls back to the nearest
  site only when the band is empty; precipitation has no band.
- **Height per stop place.** `stop_place_height` holds the ground height of each German stop place once per feed
  version, bilinear from the Mapterhorn DEM at zoom 12, with the source and the sha256 of the elevation file; no row
  where the file has no tile, and none with `--no-dem`. WP-12.3 compares it with the altitude limits of warnings
  (`<altitude>`/`<ceiling>`, some warnings apply only above 800 or 1,000 m).
- **One release at a time.** When the sha256 of the pinned files differ from those in `area` and
  `weather_site_product`, the place rows of every feed version that has some are rebuilt in the same transaction, so
  all rows refer to one release; with the same files only the requested feed version is rebuilt. A second run with
  the same files and stop places writes identical rows. Each build holds the advisory transaction lock
  `hashtextextended('gerlines-signals reference-areas', 0)`, so two builds wait for each other instead of colliding.
- **Joining station tiers.** Rows are keyed by stop place. A station of `station_tier` takes the cells and sites of
  the stop place it is named and placed by: `JOIN area_place ap ON ap.feed_version_id = st.feed_version_id AND
  ap.stop_place_id = st.station_id`; its other members (`member_ids`) have their own rows.

## Sources and licences

DWD warn cells and site lists: CC BY 4.0, "Source: Deutscher Wetterdienst". Each cell keeps the credit DWD gives
it, verbatim (`area.geometry_credit`), and the licence that credit names (`area.geometry_licence`): DL-DE BY 2.0 for
the BKG cells ("© GeoBasis-DE / BKG 2021 (Daten modifiziert)", BKG's licence for its open GeoBasis-DE data) and for
the Stuttgart and Dortmund parts, ODbL for 112 OpenStreetMap city parts, CC BY-NC-SA 3.0 DE for 10 Nürnberg parts
(no licensor named), and null for the 108 credits that name none (Berlin, Düsseldorf, Saarbrücken, Kaiserslautern,
Freiburg); never a guess. `SOURCE.json` lists the same per layer (`geometry_credits`).

**Rule.** The polygons are kept for the join of stations to cells, which is internal use. Our copy of an outline is
drawn only where `area.outline_drawable` is true, which holds for BKG-credited cells only; outlines of the other
cells are not drawn from our copy. Wherever a city part is named, its credit goes with it, "© OpenStreetMap
contributors" for the ODbL parts. Whether DWD's own map service (WMS) may be drawn with only the DWD credit is
unverified.

Heights: Mapterhorn, German Länder DGM. Test fixtures are small real excerpts of Saarland (BKG-credited cells only),
annotated in `REUSE.toml`.

## Run on a separate database

```sh
uv run gerlines-signals --data data fetch-reference
DATABASE_URL=postgresql://…/<database> uv run gerlines-signals --data data \
  reference-areas --feed-version 1 --report report.json
uv run gerlines-signals check-warning-cells <decoded CAP zip>
```

Feed 2026-10-19 (6,658 German stop places): about 35 s, peak 240 MB of the Python process; tests with
`GERLINES_DB_TESTS=required uv run pytest pipelines/signals`.

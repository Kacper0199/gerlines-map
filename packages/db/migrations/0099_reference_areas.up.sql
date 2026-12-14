CREATE TABLE area (
  area_kind text NOT NULL,
  area_id integer NOT NULL,
  name text NOT NULL,
  short_name text,
  cell_type smallint NOT NULL,
  land_code text REFERENCES land (land_code),
  ags text,
  county_id text,
  min_height_m real,
  max_height_m real,
  geom geometry(MultiPolygon, 4326) NOT NULL,
  geometry_credit text NOT NULL,
  geometry_licence text,
  outline_drawable boolean NOT NULL,
  source_id text NOT NULL REFERENCES source (source_id),
  release_date date NOT NULL,
  source_sha256 text NOT NULL,
  CONSTRAINT area_pkey PRIMARY KEY (area_kind, area_id),
  CONSTRAINT area_kind_known CHECK (area_kind IN ('municipality', 'county', 'land', 'coast', 'lake')),
  CONSTRAINT area_id_rule CHECK (
    CASE area_kind
      WHEN 'municipality' THEN area_id / 100000000 IN (7, 8)
      WHEN 'county' THEN area_id / 100000000 = 1 OR (area_id / 100000000 = 9 AND area_id % 1000000 <> 0)
      WHEN 'coast' THEN area_id / 100000000 = 5
      WHEN 'lake' THEN area_id / 100000000 = 2
      ELSE area_id / 100000000 = 9 AND area_id % 1000000 = 0
    END
  ),
  CONSTRAINT area_land_german CHECK (land_code <> 'foreign'),
  CONSTRAINT area_land_present CHECK ((land_code IS NULL) = (area_kind = 'coast')),
  CONSTRAINT area_name_not_blank CHECK (btrim(name) <> ''),
  CONSTRAINT area_ags_format CHECK (ags ~ '^[0-9]{8}$'),
  CONSTRAINT area_ags_only_municipal CHECK (area_kind = 'municipality' OR (ags IS NULL AND county_id IS NULL)),
  CONSTRAINT area_county_id_format CHECK (county_id ~ '^[0-9]{5}$'),
  CONSTRAINT area_heights_order CHECK (min_height_m <= max_height_m),
  CONSTRAINT area_geom_valid CHECK (ST_IsValid(geom) AND NOT ST_IsEmpty(geom)),
  CONSTRAINT area_geometry_credit_not_blank CHECK (btrim(geometry_credit) <> ''),
  CONSTRAINT area_geometry_licence_format CHECK (geometry_licence ~ '^[A-Za-z0-9][A-Za-z0-9.+-]*$'),
  CONSTRAINT area_outline_drawable_rule CHECK (
    NOT outline_drawable OR geometry_licence IS NOT DISTINCT FROM 'DL-DE-BY-2.0'
  ),
  CONSTRAINT area_source_sha256_hex CHECK (source_sha256 ~ '^[0-9a-f]{64}$')
);

CREATE INDEX area_geom_idx ON area USING gist (geom);

COMMENT ON TABLE area IS
  'DWD warn cells (WARNCELLID) of the municipality, county, Land, coast and lake layers of one source release, '
  'with the geometry credit DWD gives per cell, the licence that credit names (null where it names none) and '
  'whether our copy of the outline may be drawn (BKG-credited cells only); the polygons serve the station '
  'join; rebuilt by gerlines-signals reference-areas.';

CREATE TABLE area_place (
  feed_version_id integer NOT NULL REFERENCES feed_version (feed_version_id) ON DELETE CASCADE,
  stop_place_id uuid NOT NULL REFERENCES stop_place (stop_place_id) ON DELETE CASCADE,
  area_kind text NOT NULL,
  area_id integer NOT NULL,
  relation text NOT NULL,
  cells_covering smallint NOT NULL,
  distance_m double precision NOT NULL,
  border_m double precision NOT NULL,
  CONSTRAINT area_place_pkey PRIMARY KEY (feed_version_id, stop_place_id, area_kind, area_id),
  CONSTRAINT area_place_area_fkey FOREIGN KEY (area_kind, area_id) REFERENCES area (area_kind, area_id),
  CONSTRAINT area_place_kind_placed CHECK (area_kind IN ('municipality', 'county', 'land')),
  CONSTRAINT area_place_relation_known CHECK (relation IN ('inside', 'nearest', 'near')),
  CONSTRAINT area_place_relation_rule CHECK (
    CASE relation
      WHEN 'inside' THEN cells_covering >= 1 AND distance_m = 0
      WHEN 'nearest' THEN cells_covering = 0 AND border_m = distance_m AND distance_m <= 500
      ELSE area_kind = 'municipality' AND distance_m <= 250
    END
  ),
  CONSTRAINT area_place_distances_non_negative CHECK (border_m >= 0 AND distance_m >= 0)
);

CREATE UNIQUE INDEX area_place_one_cell_idx ON area_place (feed_version_id, stop_place_id, area_kind)
  WHERE relation <> 'near';
CREATE INDEX area_place_area_idx ON area_place (area_kind, area_id, feed_version_id);

COMMENT ON TABLE area_place IS
  'The warn cells of a German stop place of a feed version. One row per kind is its own cell: inside '
  '(cells_covering > 1 is an overlap, the cell whose border is farthest wins) or nearest within 500 m '
  'outside all cells. For municipality cells, every other cell within 250 m is a near row, so '
  'that a warning of the neighbouring cell can reach a station at the border. border_m is the distance '
  'to the border of that cell.';

CREATE TABLE weather_site (
  site_id integer PRIMARY KEY,
  name text NOT NULL,
  state_name text NOT NULL,
  land_code text REFERENCES land (land_code),
  geom geometry(Point, 4326) NOT NULL,
  height_m real NOT NULL,
  source_id text NOT NULL REFERENCES source (source_id),
  CONSTRAINT weather_site_id_range CHECK (site_id BETWEEN 1 AND 99999),
  CONSTRAINT weather_site_name_not_blank CHECK (btrim(name) <> ''),
  CONSTRAINT weather_site_land_german CHECK (land_code <> 'foreign'),
  CONSTRAINT weather_site_geom_lon_lat CHECK (
    NOT ST_IsEmpty(geom) AND ST_X(geom) BETWEEN -180 AND 180 AND ST_Y(geom) BETWEEN -90 AND 90
  )
);

CREATE INDEX weather_site_geom_idx ON weather_site USING gist (geom);

COMMENT ON TABLE weather_site IS
  'DWD observation sites named by the site lists of the Climate Data Center: name, Land as DWD writes '
  'it (land_code null abroad), point and height from the product of the site with the newest last date; '
  'the products themselves are in weather_site_product.';

CREATE TABLE weather_site_product (
  site_id integer NOT NULL REFERENCES weather_site (site_id) ON DELETE CASCADE,
  parameter_group text NOT NULL,
  resolution text NOT NULL,
  first_date date NOT NULL,
  last_date date NOT NULL,
  released boolean NOT NULL,
  active boolean NOT NULL,
  release_date date NOT NULL,
  source_url text NOT NULL,
  source_sha256 text NOT NULL,
  CONSTRAINT weather_site_product_pkey PRIMARY KEY (site_id, parameter_group, resolution),
  CONSTRAINT weather_site_product_group_known CHECK (
    parameter_group IN ('temperature', 'precipitation', 'wind', 'gust')
  ),
  CONSTRAINT weather_site_product_resolution_known CHECK (resolution IN ('10_minutes', 'hourly')),
  CONSTRAINT weather_site_product_dates_order CHECK (first_date <= last_date),
  CONSTRAINT weather_site_product_active_released CHECK (NOT active OR released),
  CONSTRAINT weather_site_product_source_url_https CHECK (source_url ~ '^https://'),
  CONSTRAINT weather_site_product_sha256_hex CHECK (source_sha256 ~ '^[0-9a-f]{64}$')
);

CREATE INDEX weather_site_product_active_idx ON weather_site_product (parameter_group, resolution)
  WHERE active;

COMMENT ON TABLE weather_site_product IS
  'One row per DWD observation site and product list (parameter group and resolution): first and '
  'last date, released on the open data server, active when it reported within 3 days of the newest '
  'site in the same list.';

CREATE TABLE stop_place_weather_site (
  feed_version_id integer NOT NULL REFERENCES feed_version (feed_version_id) ON DELETE CASCADE,
  stop_place_id uuid NOT NULL REFERENCES stop_place (stop_place_id) ON DELETE CASCADE,
  parameter_group text NOT NULL,
  resolution text NOT NULL,
  site_id integer,
  distance_m double precision NOT NULL,
  nearest_site_id integer NOT NULL,
  limit_m integer NOT NULL,
  height_diff_m real,
  band_site_id integer,
  band_distance_m double precision,
  band_height_diff_m real,
  CONSTRAINT stop_place_weather_site_pkey
    PRIMARY KEY (feed_version_id, stop_place_id, parameter_group, resolution),
  CONSTRAINT stop_place_weather_site_nearest_fkey FOREIGN KEY (nearest_site_id, parameter_group, resolution)
    REFERENCES weather_site_product (site_id, parameter_group, resolution),
  CONSTRAINT stop_place_weather_site_site_is_nearest CHECK (site_id IS NULL OR site_id = nearest_site_id),
  CONSTRAINT stop_place_weather_site_limit_rule CHECK ((site_id IS NULL) = (distance_m > limit_m)),
  CONSTRAINT stop_place_weather_site_limit_positive CHECK (limit_m > 0),
  CONSTRAINT stop_place_weather_site_distance_non_negative CHECK (distance_m >= 0),
  CONSTRAINT stop_place_weather_site_height_rule CHECK (height_diff_m IS NULL OR site_id IS NOT NULL),
  CONSTRAINT stop_place_weather_site_band_fkey FOREIGN KEY (band_site_id, parameter_group, resolution)
    REFERENCES weather_site_product (site_id, parameter_group, resolution),
  CONSTRAINT stop_place_weather_site_band_complete CHECK (
    (band_site_id IS NULL) = (band_distance_m IS NULL) AND (band_site_id IS NULL) = (band_height_diff_m IS NULL)
  ),
  CONSTRAINT stop_place_weather_site_band_rule CHECK (
    band_site_id IS NULL OR (
      parameter_group IN ('temperature', 'wind', 'gust') AND band_distance_m <= limit_m
      AND band_distance_m >= distance_m AND abs(band_height_diff_m) <= 300
    )
  )
);

CREATE INDEX stop_place_weather_site_site_idx ON stop_place_weather_site (site_id, parameter_group, resolution)
  WHERE site_id IS NOT NULL;

COMMENT ON TABLE stop_place_weather_site IS
  'The nearest active DWD site per parameter group and resolution for each German stop place of a feed '
  'version: site_id is null when that site is farther than limit_m; height_diff_m is the site height '
  'minus the ground height in stop_place_height. For temperature, wind and gusts band_site_id is the '
  'nearest active site within limit_m whose height differs from the stop place by at most 300 m (null '
  'when none or without a height); readers take the band site first.';

CREATE TABLE stop_place_height (
  feed_version_id integer NOT NULL REFERENCES feed_version (feed_version_id) ON DELETE CASCADE,
  stop_place_id uuid NOT NULL REFERENCES stop_place (stop_place_id) ON DELETE CASCADE,
  height_m real NOT NULL,
  elevation_source text NOT NULL,
  elevation_sha256 text NOT NULL,
  CONSTRAINT stop_place_height_pkey PRIMARY KEY (feed_version_id, stop_place_id),
  CONSTRAINT stop_place_height_range CHECK (height_m BETWEEN -500 AND 5000),
  CONSTRAINT stop_place_height_source_not_blank CHECK (btrim(elevation_source) <> ''),
  CONSTRAINT stop_place_height_sha256_hex CHECK (elevation_sha256 ~ '^[0-9a-f]{64}$')
);

COMMENT ON TABLE stop_place_height IS
  'Ground height in metres at each German stop place of a feed version, bilinear from the elevation '
  'file named by source and sha256; read for the height of weather sites and the altitude limits of '
  'warnings. No row where the file has no tile.';

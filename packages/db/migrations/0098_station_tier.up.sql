CREATE TABLE station_tier (
  feed_version_id integer NOT NULL REFERENCES feed_version (feed_version_id) ON DELETE CASCADE,
  station_id uuid NOT NULL REFERENCES stop_place (stop_place_id),
  service_date date NOT NULL,
  name text NOT NULL,
  geom geometry(Point, 4326) NOT NULL,
  land_code text REFERENCES land (land_code),
  eva integer,
  dhid text,
  member_ids uuid[] NOT NULL,
  tier smallint NOT NULL,
  rule_tier smallint NOT NULL,
  decided_by text NOT NULL,
  decided_source_id text NOT NULL REFERENCES source (source_id),
  trains integer NOT NULL,
  long_distance integer NOT NULL,
  stada_number integer,
  stada_match text,
  stada_price_class smallint,
  stada_category smallint,
  stada_sha256 text,
  stada_observed_at timestamptz,
  rule_version text NOT NULL,
  built_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT station_tier_pkey PRIMARY KEY (feed_version_id, station_id),
  CONSTRAINT station_tier_name_not_blank CHECK (btrim(name) <> ''),
  CONSTRAINT station_tier_geom_lon_lat CHECK (
    NOT ST_IsEmpty(geom) AND ST_X(geom) BETWEEN -180 AND 180 AND ST_Y(geom) BETWEEN -90 AND 90
  ),
  CONSTRAINT station_tier_members_hold_station CHECK (
    cardinality(member_ids) > 0 AND station_id = ANY (member_ids)
  ),
  CONSTRAINT station_tier_tier_range CHECK (tier BETWEEN 1 AND 4 AND rule_tier BETWEEN 1 AND 4),
  CONSTRAINT station_tier_grid_only_promotes CHECK (
    CASE WHEN decided_by = 'grid' THEN tier = 1 AND rule_tier > 1 ELSE tier = rule_tier END
  ),
  CONSTRAINT station_tier_decided_by_known CHECK (
    decided_by IN ('stada_price_class', 'long_distance', 'trains', 'served', 'grid')
  ),
  CONSTRAINT station_tier_stada_decides_with_price_class CHECK (
    decided_by <> 'stada_price_class' OR stada_price_class IS NOT NULL
  ),
  CONSTRAINT station_tier_counts CHECK (trains > 0 AND long_distance BETWEEN 0 AND trains),
  CONSTRAINT station_tier_stada_complete CHECK (
    (stada_price_class IS NULL OR stada_price_class BETWEEN 1 AND 7)
    AND (stada_category IS NULL OR stada_category BETWEEN 1 AND 7)
    AND (stada_number IS NOT NULL OR (stada_price_class IS NULL AND stada_category IS NULL))
    AND (stada_number IS NULL OR stada_sha256 IS NOT NULL)
    AND (stada_observed_at IS NULL OR stada_sha256 IS NOT NULL)
  ),
  CONSTRAINT station_tier_stada_match_known CHECK (
    (stada_match IS NULL) = (stada_number IS NULL)
    AND (stada_match IS NULL OR stada_match IN ('eva', 'ifopt'))
  ),
  CONSTRAINT station_tier_stada_sha256_hex CHECK (stada_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT station_tier_eva_range CHECK (eva BETWEEN 1 AND 9999999),
  CONSTRAINT station_tier_rule_version_format CHECK (rule_version ~ '^[a-z0-9][a-z0-9.-]{0,62}$')
);

CREATE INDEX station_tier_tier_idx ON station_tier (feed_version_id, tier);
CREATE INDEX station_tier_geom_idx ON station_tier USING gist (geom);
CREATE INDEX station_tier_member_ids_idx ON station_tier USING gin (member_ids);

COMMENT ON TABLE station_tier IS
  'One row per station of a feed version: stop places clustered into stations, the zoom tier of each (1 national to '
  '4 close), the inputs that decided it (DB price class from StaDa, long-distance trains, trains on the reference '
  'service day, or the grid guarantee) and their source (pipelines/static_import, station-tiers, WP-13.1).';

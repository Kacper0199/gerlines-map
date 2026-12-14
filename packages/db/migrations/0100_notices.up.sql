-- Notices and lift states from the recordings (WP-12.4, docs/signals.md sections 4, 5 and 12): the cause taxonomy and
-- its maps, IRIS notices per stop, FaSta lift and escalator state changes, and the proof that a recorded payload was
-- read. Causes that involve persons have one neutral code; a notice with it is kind neutral under a keyed hash of its
-- message id and keeps no source code, category, priority, validity, issue time or detail.
CREATE TABLE cause_code (
  cause_code text PRIMARY KEY,
  family text NOT NULL,
  is_primary boolean NOT NULL,
  neutral boolean NOT NULL,
  label_key text NOT NULL,
  CONSTRAINT cause_code_format CHECK (cause_code ~ '^[a-z][a-z_]*(\.[a-z][a-z_]*)?$'),
  CONSTRAINT cause_code_family_known CHECK (family IN ('construction', 'infrastructure', 'external', 'weather',
    'operational', 'strike', 'event', 'facility', 'quality', 'unknown')),
  CONSTRAINT cause_code_in_family CHECK (cause_code = family OR cause_code LIKE family || '.%'),
  CONSTRAINT cause_code_label_key CHECK (label_key = 'cause.' || cause_code)
);

CREATE UNIQUE INDEX cause_code_one_neutral ON cause_code ((true)) WHERE neutral;

CREATE TABLE cause_map (
  scheme text NOT NULL,
  source_value text NOT NULL,
  map_version smallint NOT NULL,
  cause_code text REFERENCES cause_code (cause_code),
  CONSTRAINT cause_map_pkey PRIMARY KEY (scheme, source_value, map_version),
  CONSTRAINT cause_map_scheme_known CHECK (scheme IN ('iris_code', 'iris_him_category', 'gtfs_rt_cause')),
  CONSTRAINT cause_map_value_not_blank CHECK (btrim(source_value) <> ''),
  CONSTRAINT cause_map_version_positive CHECK (map_version > 0)
);

CREATE TABLE train_notice (
  service_date date NOT NULL,
  source_id text NOT NULL REFERENCES source (source_id),
  stop_key text NOT NULL,
  notice_key text NOT NULL,
  kind text NOT NULL,
  station_eva integer NOT NULL,
  eva integer NOT NULL,
  train_category text,
  train_number text,
  train_line text,
  train_filter text,
  scheduled_at timestamptz,
  code smallint,
  category text,
  priority smallint,
  valid_from timestamptz,
  valid_to timestamptz,
  issued_at timestamptz,
  cause_code text REFERENCES cause_code (cause_code),
  detail jsonb NOT NULL DEFAULT '{}',
  first_observed_at timestamptz NOT NULL,
  last_observed_at timestamptz NOT NULL,
  deleted_at timestamptz,
  withdrawn_at timestamptz,
  variant text NOT NULL DEFAULT '',
  superseded_at timestamptz,
  message_count integer,
  first_raw_object_id uuid NOT NULL REFERENCES raw_object (raw_object_id),
  producer text NOT NULL,
  trip_instance_id uuid,
  stop_index smallint,
  CONSTRAINT train_notice_pkey PRIMARY KEY (service_date, source_id, stop_key, notice_key, variant),
  CONSTRAINT train_notice_kind_known CHECK (kind IN ('neutral', 'delay_cause', 'quality', 'him', 'free', 'ibis',
    'other_message', 'platform_change', 'path_change', 'cancelled', 'added', 'planned_cancelled')),
  CONSTRAINT train_notice_keys_not_blank CHECK (btrim(stop_key) <> '' AND btrim(notice_key) <> ''),
  CONSTRAINT train_notice_seen_order CHECK (last_observed_at >= first_observed_at),
  CONSTRAINT train_notice_deleted_seen CHECK (deleted_at IS NULL OR deleted_at BETWEEN first_observed_at AND last_observed_at),
  CONSTRAINT train_notice_withdrawn_after CHECK (withdrawn_at IS NULL OR withdrawn_at > last_observed_at),
  CONSTRAINT train_notice_superseded_after CHECK (superseded_at IS NULL OR superseded_at > last_observed_at),
  CONSTRAINT train_notice_closed_once CHECK (withdrawn_at IS NULL OR superseded_at IS NULL),
  CONSTRAINT train_notice_variant_format CHECK (variant ~ '^([0-9a-f]{12})?$'),
  CONSTRAINT train_notice_free_count CHECK (
    (notice_key = 'free') = (message_count IS NOT NULL) AND (message_count IS NULL OR message_count > 0)
  ),
  CONSTRAINT train_notice_validity_order CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from),
  CONSTRAINT train_notice_neutral_keeps_no_source_value CHECK (
    (kind = 'neutral') = (cause_code IS NOT DISTINCT FROM 'external.emergency')
    AND (kind <> 'neutral' OR (code IS NULL AND category IS NULL AND priority IS NULL AND valid_from IS NULL
      AND valid_to IS NULL AND issued_at IS NULL AND detail = '{}'::jsonb AND notice_key ~ '^[0-9a-f]{64}$'))
  ),
  CONSTRAINT train_notice_link_complete CHECK ((trip_instance_id IS NULL) = (stop_index IS NULL)),
  CONSTRAINT train_notice_producer_format CHECK (producer ~ '^[a-z][a-z.-]*@[0-9]+$')
);

SELECT create_hypertable(
  'train_notice', by_range('service_date', INTERVAL '1 day'), create_default_indexes => false
);

ALTER TABLE train_notice SET (
  timescaledb.enable_columnstore,
  timescaledb.segmentby = 'station_eva',
  timescaledb.orderby = 'scheduled_at'
);
CALL add_columnstore_policy('train_notice', after => INTERVAL '2 days');

CREATE INDEX train_notice_station_idx ON train_notice (station_eva, scheduled_at);
CREATE INDEX train_notice_train_idx ON train_notice (service_date, train_number);
COMMENT ON COLUMN train_notice.message_count IS 'Only on a stop''s one row with notice_key free: the most distinct '
  'free messages without a cause (no text in IRIS) one parser run saw at the stop. A free message whose code names a '
  'cause has its own row.';

CREATE INDEX train_notice_trip_idx ON train_notice (trip_instance_id, stop_index) WHERE trip_instance_id IS NOT NULL;

COMMENT ON TABLE train_notice IS 'Read by the notice parser only. Every other reader uses train_notice_statistic '
  '(statistics and any grouped read: the neutral class left out) or train_notice_board (boards and cards: neutral '
  'rows reduced to what a card may show). Rule 1 of docs/signals.md.';

CREATE VIEW train_notice_statistic AS
SELECT n.service_date, n.source_id, n.stop_key, n.kind, n.station_eva, n.eva, n.train_category, n.train_number,
       n.train_line, n.train_filter, n.scheduled_at, n.code, n.category, n.priority, n.valid_from, n.valid_to,
       n.issued_at, n.cause_code, n.first_observed_at, n.last_observed_at, n.deleted_at, n.withdrawn_at,
       n.variant, n.superseded_at, n.message_count, n.trip_instance_id, n.stop_index
  FROM train_notice n
 WHERE NOT EXISTS (SELECT 1 FROM cause_code c WHERE c.cause_code = n.cause_code AND c.neutral);

COMMENT ON VIEW train_notice_statistic IS 'Notices for statistics and every grouped read: causes that involve persons '
  '(the neutral class) are left out entirely, so no count per station, stop or time can contain them.';

CREATE VIEW train_notice_board AS
SELECT n.service_date, n.source_id, CASE WHEN c.neutral THEN NULL ELSE n.stop_key END AS stop_key, n.station_eva,
       n.eva, n.train_category, n.train_number, n.train_line, n.train_filter, n.scheduled_at, n.cause_code,
       coalesce(c.neutral, false) AS neutral,
       CASE WHEN c.neutral THEN NULL ELSE n.notice_key END AS notice_key,
       CASE WHEN c.neutral THEN NULL ELSE n.kind END AS kind,
       CASE WHEN c.neutral THEN NULL ELSE n.code END AS code,
       CASE WHEN c.neutral THEN NULL ELSE n.category END AS category,
       CASE WHEN c.neutral THEN NULL ELSE n.priority END AS priority,
       CASE WHEN c.neutral THEN NULL ELSE n.valid_from END AS valid_from,
       CASE WHEN c.neutral THEN NULL ELSE n.valid_to END AS valid_to,
       CASE WHEN c.neutral THEN NULL ELSE n.issued_at END AS issued_at,
       CASE WHEN c.neutral THEN NULL ELSE n.detail END AS detail, n.message_count,
       n.variant, n.first_observed_at, n.last_observed_at, n.deleted_at, n.withdrawn_at, n.superseded_at,
       n.trip_instance_id, n.stop_index
  FROM train_notice n
  LEFT JOIN cause_code c ON c.cause_code = n.cause_code;

COMMENT ON VIEW train_notice_board IS 'Notices for station boards and train cards, one row per notice: a neutral row '
  'carries its station, train, planned time, sighting times and the neutral cause only, no stop key. Its consumer '
  'serves one station or one trip over a bounded window and never groups it (use train_notice_statistic for any '
  'count); it never returns the recorded payload a row came from.';

CREATE TABLE facility_state (
  equipment_number bigint NOT NULL,
  observed_at timestamptz NOT NULL,
  source_id text NOT NULL REFERENCES source (source_id),
  station_number integer NOT NULL,
  type text NOT NULL,
  state text NOT NULL,
  state_explanation text,
  resume_on date,
  previous_state text,
  missing boolean NOT NULL DEFAULT false,
  description text,
  operator_name text,
  lon double precision,
  lat double precision,
  raw_object_id uuid NOT NULL REFERENCES raw_object (raw_object_id),
  producer text NOT NULL,
  CONSTRAINT facility_state_pkey PRIMARY KEY (equipment_number, observed_at),
  CONSTRAINT facility_state_type_known CHECK (type IN ('ELEVATOR', 'ESCALATOR')),
  CONSTRAINT facility_state_state_known CHECK (state IN ('ACTIVE', 'INACTIVE', 'UNKNOWN')),
  CONSTRAINT facility_state_previous_known CHECK (previous_state IS NULL OR previous_state IN ('ACTIVE', 'INACTIVE', 'UNKNOWN')),
  CONSTRAINT facility_state_position_pair CHECK ((lon IS NULL) = (lat IS NULL)),
  CONSTRAINT facility_state_missing_unknown CHECK (
    NOT missing OR (state = 'UNKNOWN' AND state_explanation IS NULL AND resume_on IS NULL)
  ),
  CONSTRAINT facility_state_producer_format CHECK (producer ~ '^[a-z][a-z.-]*@[0-9]+$')
);

SELECT create_hypertable(
  'facility_state', by_range('observed_at', INTERVAL '7 days'), create_default_indexes => false
);

CREATE INDEX facility_state_station_idx ON facility_state (station_number, observed_at DESC);

COMMENT ON COLUMN facility_state.missing IS 'Written by the parser, not by FaSta: the equipment was in no answer for '
  'an hour (four polls at the 15-minute cadence) and its state is unknown from here on.';

CREATE TABLE facility_equipment (
  equipment_number bigint PRIMARY KEY,
  source_id text NOT NULL REFERENCES source (source_id),
  station_number integer NOT NULL,
  type text NOT NULL,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  CONSTRAINT facility_equipment_type_known CHECK (type IN ('ELEVATOR', 'ESCALATOR')),
  CONSTRAINT facility_equipment_seen_order CHECK (last_seen_at >= first_seen_at)
);

CREATE TABLE signal_notice_key (
  singleton boolean PRIMARY KEY DEFAULT true,
  fingerprint text NOT NULL,
  first_used_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT signal_notice_key_singleton CHECK (singleton),
  CONSTRAINT signal_notice_key_fingerprint_format CHECK (fingerprint ~ '^[0-9a-f]{64}$')
);

COMMENT ON TABLE signal_notice_key IS 'The fingerprint (HMAC of a fixed label) of the SIGNALS_NOTICE_KEY that wrote '
  'the neutral notices of this database; a run with another key is refused. Keep the key with the backups.';

CREATE TABLE signal_payload (
  raw_object_id uuid PRIMARY KEY REFERENCES raw_object (raw_object_id),
  source_id text NOT NULL REFERENCES source (source_id),
  observed_at timestamptz NOT NULL,
  processed_at timestamptz NOT NULL,
  producer text NOT NULL,
  counts jsonb NOT NULL,
  error text,
  CONSTRAINT signal_payload_producer_format CHECK (producer ~ '^[a-z][a-z.-]*@[0-9]+$')
);

CREATE INDEX signal_payload_source_observed_idx ON signal_payload (source_id, observed_at);

INSERT INTO cause_code (cause_code, family, is_primary, neutral, label_key) VALUES
  ('construction', 'construction', true, false, 'cause.construction'),
  ('infrastructure.signal', 'infrastructure', true, false, 'cause.infrastructure.signal'),
  ('infrastructure.switch', 'infrastructure', true, false, 'cause.infrastructure.switch'),
  ('infrastructure.interlocking', 'infrastructure', true, false, 'cause.infrastructure.interlocking'),
  ('infrastructure.catenary', 'infrastructure', true, false, 'cause.infrastructure.catenary'),
  ('infrastructure.track', 'infrastructure', true, false, 'cause.infrastructure.track'),
  ('infrastructure.bridge', 'infrastructure', true, false, 'cause.infrastructure.bridge'),
  ('infrastructure.level_crossing', 'infrastructure', true, false, 'cause.infrastructure.level_crossing'),
  ('infrastructure.speed_restriction', 'infrastructure', true, false, 'cause.infrastructure.speed_restriction'),
  ('infrastructure.capacity', 'infrastructure', true, false, 'cause.infrastructure.capacity'),
  ('infrastructure.closure', 'infrastructure', true, false, 'cause.infrastructure.closure'),
  ('infrastructure.other', 'infrastructure', true, false, 'cause.infrastructure.other'),
  ('external.emergency', 'external', true, true, 'cause.external.emergency'),
  ('external.animal', 'external', true, false, 'cause.external.animal'),
  ('external.tree', 'external', true, false, 'cause.external.tree'),
  ('external.object', 'external', true, false, 'cause.external.object'),
  ('external.vandalism', 'external', true, false, 'cause.external.vandalism'),
  ('external.ordnance', 'external', true, false, 'cause.external.ordnance'),
  ('external.authority', 'external', true, false, 'cause.external.authority'),
  ('weather.storm', 'weather', true, false, 'cause.weather.storm'),
  ('weather.snow_ice', 'weather', true, false, 'cause.weather.snow_ice'),
  ('weather.flood', 'weather', true, false, 'cause.weather.flood'),
  ('weather.landslide', 'weather', true, false, 'cause.weather.landslide'),
  ('weather.heat', 'weather', true, false, 'cause.weather.heat'),
  ('weather.other', 'weather', true, false, 'cause.weather.other'),
  ('operational.preceding_train', 'operational', false, false, 'cause.operational.preceding_train'),
  ('operational.previous_trip', 'operational', false, false, 'cause.operational.previous_trip'),
  ('operational.crew', 'operational', false, false, 'cause.operational.crew'),
  ('operational.rolling_stock', 'operational', false, false, 'cause.operational.rolling_stock'),
  ('operational.connection', 'operational', false, false, 'cause.operational.connection'),
  ('operational.crossing', 'operational', false, false, 'cause.operational.crossing'),
  ('operational.overtaking', 'operational', false, false, 'cause.operational.overtaking'),
  ('operational.dwell', 'operational', false, false, 'cause.operational.dwell'),
  ('operational.diversion', 'operational', false, false, 'cause.operational.diversion'),
  ('operational.reduced_speed', 'operational', false, false, 'cause.operational.reduced_speed'),
  ('operational.border_control', 'operational', false, false, 'cause.operational.border_control'),
  ('operational.abroad', 'operational', false, false, 'cause.operational.abroad'),
  ('operational.congestion', 'operational', false, false, 'cause.operational.congestion'),
  ('operational.general', 'operational', false, false, 'cause.operational.general'),
  ('strike', 'strike', true, false, 'cause.strike'),
  ('event', 'event', true, false, 'cause.event'),
  ('facility.station', 'facility', true, false, 'cause.facility.station'),
  ('quality.wifi', 'quality', false, false, 'cause.quality.wifi'),
  ('quality.entertainment', 'quality', false, false, 'cause.quality.entertainment'),
  ('quality.coach_order', 'quality', false, false, 'cause.quality.coach_order'),
  ('quality.missing_coach', 'quality', false, false, 'cause.quality.missing_coach'),
  ('quality.accessibility', 'quality', false, false, 'cause.quality.accessibility'),
  ('quality.reservation', 'quality', false, false, 'cause.quality.reservation'),
  ('quality.catering', 'quality', false, false, 'cause.quality.catering'),
  ('quality.bike', 'quality', false, false, 'cause.quality.bike'),
  ('quality.crowding', 'quality', false, false, 'cause.quality.crowding'),
  ('quality.vehicle_swap', 'quality', false, false, 'cause.quality.vehicle_swap'),
  ('quality.restored', 'quality', false, false, 'cause.quality.restored'),
  ('quality.other', 'quality', false, false, 'cause.quality.other'),
  ('unknown', 'unknown', false, false, 'cause.unknown');

INSERT INTO cause_map (scheme, source_value, map_version, cause_code) VALUES
  ('gtfs_rt_cause', 'ACCIDENT', 1, 'external.emergency'),
  ('gtfs_rt_cause', 'CONSTRUCTION', 1, 'construction'),
  ('gtfs_rt_cause', 'DEMONSTRATION', 1, 'event'),
  ('gtfs_rt_cause', 'HOLIDAY', 1, 'event'),
  ('gtfs_rt_cause', 'MAINTENANCE', 1, 'construction'),
  ('gtfs_rt_cause', 'MEDICAL_EMERGENCY', 1, 'external.emergency'),
  ('gtfs_rt_cause', 'OTHER_CAUSE', 1, 'unknown'),
  ('gtfs_rt_cause', 'POLICE_ACTIVITY', 1, 'external.emergency'),
  ('gtfs_rt_cause', 'STRIKE', 1, 'strike'),
  ('gtfs_rt_cause', 'TECHNICAL_PROBLEM', 1, 'infrastructure.other'),
  ('gtfs_rt_cause', 'UNKNOWN_CAUSE', 1, 'unknown'),
  ('gtfs_rt_cause', 'WEATHER', 1, 'weather.other'),
  ('iris_code', '0', 1, NULL),
  ('iris_code', '1', 1, 'unknown'),
  ('iris_code', '2', 1, 'external.emergency'),
  ('iris_code', '3', 1, 'external.emergency'),
  ('iris_code', '4', 1, 'operational.crew'),
  ('iris_code', '5', 1, 'external.emergency'),
  ('iris_code', '6', 1, 'external.emergency'),
  ('iris_code', '7', 1, 'external.emergency'),
  ('iris_code', '8', 1, 'external.emergency'),
  ('iris_code', '9', 1, 'strike'),
  ('iris_code', '10', 1, 'external.animal'),
  ('iris_code', '11', 1, 'weather.storm'),
  ('iris_code', '12', 1, 'operational.connection'),
  ('iris_code', '13', 1, 'operational.border_control'),
  ('iris_code', '14', 1, 'facility.station'),
  ('iris_code', '15', 1, 'external.vandalism'),
  ('iris_code', '16', 1, 'external.ordnance'),
  ('iris_code', '17', 1, 'infrastructure.bridge'),
  ('iris_code', '18', 1, 'external.tree'),
  ('iris_code', '19', 1, 'external.emergency'),
  ('iris_code', '20', 1, 'external.animal'),
  ('iris_code', '21', 1, 'operational.connection'),
  ('iris_code', '22', 1, 'weather.other'),
  ('iris_code', '23', 1, 'external.emergency'),
  ('iris_code', '24', 1, 'operational.abroad'),
  ('iris_code', '25', 1, 'operational.rolling_stock'),
  ('iris_code', '26', 1, 'operational.rolling_stock'),
  ('iris_code', '27', 1, 'operational.rolling_stock'),
  ('iris_code', '28', 1, 'external.object'),
  ('iris_code', '29', 1, NULL),
  ('iris_code', '30', 1, 'operational.crew'),
  ('iris_code', '31', 1, 'construction'),
  ('iris_code', '32', 1, 'operational.dwell'),
  ('iris_code', '33', 1, 'infrastructure.catenary'),
  ('iris_code', '34', 1, 'infrastructure.signal'),
  ('iris_code', '35', 1, 'infrastructure.closure'),
  ('iris_code', '36', 1, 'operational.rolling_stock'),
  ('iris_code', '37', 1, 'operational.rolling_stock'),
  ('iris_code', '38', 1, 'infrastructure.track'),
  ('iris_code', '39', 1, 'operational.congestion'),
  ('iris_code', '40', 1, 'infrastructure.interlocking'),
  ('iris_code', '41', 1, 'infrastructure.level_crossing'),
  ('iris_code', '42', 1, 'infrastructure.speed_restriction'),
  ('iris_code', '43', 1, 'operational.preceding_train'),
  ('iris_code', '44', 1, 'operational.crossing'),
  ('iris_code', '45', 1, 'operational.overtaking'),
  ('iris_code', '46', 1, 'operational.overtaking'),
  ('iris_code', '47', 1, 'operational.rolling_stock'),
  ('iris_code', '48', 1, 'operational.previous_trip'),
  ('iris_code', '49', 1, 'operational.crew'),
  ('iris_code', '50', 1, 'operational.crew'),
  ('iris_code', '51', 1, 'operational.crew'),
  ('iris_code', '52', 1, 'strike'),
  ('iris_code', '53', 1, 'weather.storm'),
  ('iris_code', '54', 1, 'infrastructure.capacity'),
  ('iris_code', '55', 1, 'operational.preceding_train'),
  ('iris_code', '56', 1, 'operational.rolling_stock'),
  ('iris_code', '57', 1, 'operational.dwell'),
  ('iris_code', '58', 1, 'operational.diversion'),
  ('iris_code', '59', 1, 'weather.snow_ice'),
  ('iris_code', '60', 1, 'weather.other'),
  ('iris_code', '61', 1, 'operational.rolling_stock'),
  ('iris_code', '62', 1, 'operational.rolling_stock'),
  ('iris_code', '63', 1, 'operational.rolling_stock'),
  ('iris_code', '64', 1, 'infrastructure.switch'),
  ('iris_code', '65', 1, 'weather.landslide'),
  ('iris_code', '66', 1, 'weather.flood'),
  ('iris_code', '67', 1, 'external.authority'),
  ('iris_code', '68', 1, 'operational.dwell'),
  ('iris_code', '69', 1, 'operational.reduced_speed'),
  ('iris_code', '70', 1, 'quality.wifi'),
  ('iris_code', '71', 1, 'quality.wifi'),
  ('iris_code', '72', 1, 'quality.entertainment'),
  ('iris_code', '73', 1, 'quality.coach_order'),
  ('iris_code', '74', 1, 'quality.coach_order'),
  ('iris_code', '75', 1, 'quality.coach_order'),
  ('iris_code', '76', 1, 'quality.coach_order'),
  ('iris_code', '77', 1, 'quality.missing_coach'),
  ('iris_code', '78', 1, NULL),
  ('iris_code', '79', 1, 'quality.missing_coach'),
  ('iris_code', '80', 1, 'quality.coach_order'),
  ('iris_code', '81', 1, 'quality.vehicle_swap'),
  ('iris_code', '82', 1, 'quality.missing_coach'),
  ('iris_code', '83', 1, 'quality.accessibility'),
  ('iris_code', '84', 1, 'quality.restored'),
  ('iris_code', '85', 1, 'quality.missing_coach'),
  ('iris_code', '86', 1, 'quality.reservation'),
  ('iris_code', '87', 1, 'quality.reservation'),
  ('iris_code', '88', 1, 'quality.restored'),
  ('iris_code', '89', 1, 'quality.restored'),
  ('iris_code', '90', 1, 'quality.catering'),
  ('iris_code', '91', 1, 'quality.bike'),
  ('iris_code', '92', 1, 'quality.bike'),
  ('iris_code', '93', 1, 'quality.accessibility'),
  ('iris_code', '94', 1, 'quality.catering'),
  ('iris_code', '95', 1, 'quality.accessibility'),
  ('iris_code', '96', 1, 'quality.crowding'),
  ('iris_code', '97', 1, 'quality.crowding'),
  ('iris_code', '98', 1, 'quality.other'),
  ('iris_code', '99', 1, 'operational.general'),
  ('iris_him_category', 'BAUARBEITEN', 1, 'construction'),
  ('iris_him_category', 'POLIZEIEINSATZ', 1, 'external.emergency'),
  ('iris_him_category', 'TECHNISCHES_PROBLEM_FAHRZEUG', 1, 'operational.rolling_stock'),
  ('iris_him_category', 'TECHNISCHES_PROBLEM_STRECKE', 1, 'infrastructure.other'),
  ('iris_him_category', 'URSACHE_UNSPEZIFIZIERT', 1, 'unknown');

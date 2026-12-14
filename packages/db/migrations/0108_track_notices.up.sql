-- Construction works and disruptions on the track, parsed from recorded answers of strecken.info (DB InfraGO) and of
-- the VRR AddInfo request (docs/signals.md). Only closed terms are held, never a free text, a message id or anything of
-- a notice that may involve persons.
CREATE TABLE track_reading (
  source_id text NOT NULL REFERENCES source (source_id),
  observed_at timestamptz NOT NULL,
  sha256 text NOT NULL,
  key_fingerprint text NOT NULL,
  producer text NOT NULL,
  CONSTRAINT track_reading_pkey PRIMARY KEY (source_id, observed_at),
  CONSTRAINT track_reading_sha256_hex CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT track_reading_fingerprint_hex CHECK (key_fingerprint ~ '^[0-9a-f]{64}$'),
  CONSTRAINT track_reading_producer_format CHECK (producer ~ '^[a-z][a-z.-]*@[0-9]+$')
);

COMMENT ON TABLE track_reading IS
  'One recorded answer that was read: what the provider said at observed_at. A read at an instant takes the newest '
  'answer of each source at or before it and shows nothing when that answer is too old for its source.';

CREATE TABLE track_notice (
  track_notice_id uuid PRIMARY KEY,
  source_id text NOT NULL REFERENCES source (source_id),
  message_hash text NOT NULL,
  kind text NOT NULL,
  category text NOT NULL,
  term text,
  effects text[] NOT NULL,
  severe boolean NOT NULL,
  starts_at timestamptz,
  ends_at timestamptz,
  windows jsonb NOT NULL,
  sections jsonb NOT NULL,
  stop_dhids text[] NOT NULL,
  points geometry(MultiPoint, 4326),
  CONSTRAINT track_notice_message_hash_hex CHECK (message_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT track_notice_kind_known CHECK (kind IN ('works', 'disruption')),
  CONSTRAINT track_notice_category_known CHECK (category IN (
    'construction', 'track', 'bridge', 'switch', 'signal', 'interlocking', 'crossing', 'overhead', 'vehicle', 'staff'
  )),
  CONSTRAINT track_notice_effects_known CHECK (effects <@ ARRAY[
    'closure', 'cancelled', 'partly_cancelled', 'diversion', 'slower', 'opposite_track', 'held', 'other_times', 'other'
  ]::text[]),
  CONSTRAINT track_notice_term_not_blank CHECK (btrim(term) <> ''),
  CONSTRAINT track_notice_period_order CHECK (ends_at >= starts_at),
  CONSTRAINT track_notice_windows_array CHECK (jsonb_typeof(windows) = 'array'),
  CONSTRAINT track_notice_sections_array CHECK (jsonb_typeof(sections) = 'array')
);

CREATE INDEX track_notice_message_idx ON track_notice (source_id, message_hash);

COMMENT ON TABLE track_notice IS
  'One version of a notice, by its content. message_hash is an HMAC of the provider''s id under the notice key. term is '
  'a word of the provider''s own fixed vocabulary that the parser knows. sections are operating point codes with their '
  'line number.';

CREATE TABLE track_sighting (
  source_id text NOT NULL,
  observed_at timestamptz NOT NULL,
  track_notice_id uuid NOT NULL REFERENCES track_notice (track_notice_id) ON DELETE CASCADE,
  CONSTRAINT track_sighting_pkey PRIMARY KEY (source_id, observed_at, track_notice_id),
  CONSTRAINT track_sighting_reading_fkey FOREIGN KEY (source_id, observed_at)
    REFERENCES track_reading (source_id, observed_at) ON DELETE CASCADE
);

CREATE INDEX track_sighting_notice_idx ON track_sighting (track_notice_id);

COMMENT ON TABLE track_sighting IS 'Which answer carried which notice.';

CREATE TABLE track_withheld (
  source_id text NOT NULL REFERENCES source (source_id),
  message_hash text NOT NULL,
  CONSTRAINT track_withheld_pkey PRIMARY KEY (source_id, message_hash),
  CONSTRAINT track_withheld_message_hash_hex CHECK (message_hash ~ '^[0-9a-f]{64}$')
);

COMMENT ON TABLE track_withheld IS
  'Messages some version of which is not known to be free of persons, as a keyed hash without a time or a place: no '
  'version of them is shown, earlier and later ones included.';

CREATE TABLE track_place (
  ril100 text PRIMARY KEY,
  name text NOT NULL,
  geom geometry(Point, 4326) NOT NULL,
  CONSTRAINT track_place_ril100_not_blank CHECK (btrim(ril100) <> ''),
  CONSTRAINT track_place_name_not_blank CHECK (btrim(name) <> '')
);

COMMENT ON TABLE track_place IS 'Operating points of DB InfraGO as the works answers place them.';

CREATE TABLE track_section (
  from_ril100 text NOT NULL REFERENCES track_place (ril100) ON DELETE CASCADE,
  to_ril100 text NOT NULL REFERENCES track_place (ril100) ON DELETE CASCADE,
  geom geometry(LineString, 4326) NOT NULL,
  shape_hash text NOT NULL,
  CONSTRAINT track_section_pkey PRIMARY KEY (from_ril100, to_ril100)
);

COMMENT ON TABLE track_section IS
  'The rail line between two operating points, cut from a matched shape of the timetable. A pair without one is drawn '
  'as its two points, never as a straight line.';

CREATE VIEW track_notice_shown AS
SELECT s.observed_at, n.*
  FROM track_sighting s
  JOIN track_notice n USING (track_notice_id, source_id)
 WHERE NOT EXISTS (
   SELECT 1 FROM track_withheld w WHERE w.source_id = n.source_id AND w.message_hash = n.message_hash
 );

COMMENT ON VIEW track_notice_shown IS 'The only read of track notices for display: without every withheld message.';

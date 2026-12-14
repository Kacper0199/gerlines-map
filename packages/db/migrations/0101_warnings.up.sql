-- Official warnings parsed from the recordings (WP-12.3, docs/signals.md sections 3 to 5): DWD CAP warnings of the
-- municipality cells in German and English, NINA MoWaS and police map data, LHP regional flood warnings. One row per
-- version as the issuer sent it, its texts per language exactly as issued with the line shown next to them, its warn
-- cells, and a read of the warnings in force at a stop place through the reference areas of 0099. Every row carries
-- the instant the recorder first observed it (known_at, rule 5 of the corrections).
CREATE TABLE warning_version (
  warning_version_id uuid PRIMARY KEY,
  feed text NOT NULL,
  source_id text NOT NULL REFERENCES source (source_id),
  message_id text NOT NULL,
  variant text NOT NULL,
  msg_type text,
  status text,
  scope text,
  sender text,
  sent_at timestamptz,
  effective_at timestamptz,
  onset_at timestamptz,
  start_at timestamptz,
  expires_at timestamptz,
  categories text[],
  event_code text,
  event_groups text[],
  severity text,
  urgency text,
  certainty text,
  response_type text,
  reference_ids text[] NOT NULL DEFAULT '{}',
  geom geometry(Geometry, 4326),
  source_updated_at timestamptz,
  fields jsonb NOT NULL DEFAULT '{}',
  police boolean NOT NULL,
  display text NOT NULL,
  licence text NOT NULL,
  attribution text NOT NULL,
  known_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  first_raw_object_id uuid NOT NULL REFERENCES raw_object (raw_object_id),
  closed_at timestamptz,
  closed_reason text,
  closed_by text,
  producer text NOT NULL,
  CONSTRAINT warning_version_natural_key UNIQUE (feed, message_id, variant),
  CONSTRAINT warning_version_police_key UNIQUE (warning_version_id, police),
  CONSTRAINT warning_version_feed_known CHECK (feed IN ('dwd_cap', 'nina_mowas', 'nina_police', 'lhp_alert')),
  CONSTRAINT warning_version_message_id_not_blank CHECK (btrim(message_id) <> ''),
  CONSTRAINT warning_version_variant_format CHECK (variant ~ '^[0-9a-f]{16}$'),
  CONSTRAINT warning_version_msg_type_known CHECK (msg_type IN ('Alert', 'Update', 'Cancel', 'Ack', 'Error')),
  CONSTRAINT warning_version_police_feed CHECK (police = (feed = 'nina_police')),
  CONSTRAINT warning_version_display_known CHECK (display IN ('show', 'facts_link', 'model_only')),
  CONSTRAINT warning_version_police_not_shown CHECK (NOT police OR display <> 'show'),
  CONSTRAINT warning_version_attribution_not_blank CHECK (btrim(attribution) <> '' AND btrim(licence) <> ''),
  CONSTRAINT warning_version_geom_lhp_only CHECK (geom IS NULL OR feed = 'lhp_alert'),
  CONSTRAINT warning_version_source_updated_lhp_only CHECK (source_updated_at IS NULL OR feed = 'lhp_alert'),
  CONSTRAINT warning_version_seen_order CHECK (last_seen_at >= known_at),
  CONSTRAINT warning_version_closed_complete CHECK ((closed_at IS NULL) = (closed_reason IS NULL)),
  CONSTRAINT warning_version_closed_after_known CHECK (closed_at IS NULL OR closed_at >= known_at),
  CONSTRAINT warning_version_closed_reason_known CHECK (
    closed_reason IN ('cancelled', 'updated', 'changed', 'expired', 'vanished')
  ),
  CONSTRAINT warning_version_closed_by_rule CHECK (
    (closed_by IS NOT NULL) = (closed_reason IS NOT NULL AND closed_reason IN ('cancelled', 'updated', 'changed'))
  ),
  CONSTRAINT warning_version_producer_format CHECK (producer ~ '^[a-z][a-z.-]*@[0-9]+$')
);

CREATE INDEX warning_version_message_idx ON warning_version (feed, message_id);
CREATE INDEX warning_version_known_idx ON warning_version (known_at);
CREATE INDEX warning_version_references_idx ON warning_version USING gin (reference_ids);
CREATE INDEX warning_version_geom_idx ON warning_version USING gist (geom) WHERE geom IS NOT NULL;

COMMENT ON TABLE warning_version IS
  'One version of an official warning: a DWD CAP message (message_id is its identifier without the language part, '
  'so the German and the English message are one version), a NINA map item (id; the version number is a field) or '
  'an LHP alert area (feature id). variant is a hash of the fields the source states; another variant of the same '
  'message closes the earlier one (changed). known_at is the observed time of the first recorded payload that '
  'carried the version, last_seen_at of the last. closed_at: the version was referenced by an update or cancel '
  '(known_at of that message, closed_by its message_id), changed, or left the feed without one (vanished, or expired '
  'when it left after its expiry). Missing source values stay null. display, licence and attribution come from the '
  'source table of docs/signals.md; police rows are never shown as text and never joined to places.';

COMMENT ON COLUMN warning_version.start_at IS 'NINA map data startDate as given; DWD and LHP leave it null.';
COMMENT ON COLUMN warning_version.geom IS 'LHP alert area as the source gives it; DWD versions use warning_area.';
COMMENT ON COLUMN warning_version.source_updated_at IS 'LHP only: the collection''s own updated time at the '
  'version''s last sighting, the Stand that the LHP terms ask for beside the text.';

CREATE TABLE warning_text (
  warning_version_id uuid NOT NULL,
  language text NOT NULL,
  text_variant text NOT NULL,
  source_id text NOT NULL REFERENCES source (source_id),
  event text,
  headline text,
  description text,
  instruction text,
  sender_name text,
  web text,
  contact text,
  parameters jsonb NOT NULL DEFAULT '[]',
  police boolean NOT NULL,
  delete_after timestamptz,
  known_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  closed_at timestamptz,
  first_raw_object_id uuid NOT NULL REFERENCES raw_object (raw_object_id),
  CONSTRAINT warning_text_pkey PRIMARY KEY (warning_version_id, language, text_variant),
  CONSTRAINT warning_text_version_fkey FOREIGN KEY (warning_version_id, police)
    REFERENCES warning_version (warning_version_id, police) ON DELETE CASCADE,
  CONSTRAINT warning_text_language_not_blank CHECK (btrim(language) <> ''),
  CONSTRAINT warning_text_variant_format CHECK (text_variant ~ '^[0-9a-f]{16}$'),
  CONSTRAINT warning_text_police_expires CHECK (police = (delete_after IS NOT NULL)),
  CONSTRAINT warning_text_seen_order CHECK (last_seen_at >= known_at),
  CONSTRAINT warning_text_closed_after_known CHECK (closed_at IS NULL OR closed_at > known_at)
);

COMMENT ON TABLE warning_text IS
  'The texts of a warning version in one language exactly as the issuer wrote them (CAP event, headline, '
  'description, instruction; NINA title in headline; LHP alertHeadline in headline, lhpClassName in event). The '
  'line that must stand next to them is the attribution of their version, one per source. Nothing shortens, translates or merges them; a text of our own is '
  'never stored here. A changed text of the same version and language is a new text_variant that closes the earlier '
  'one. Police texts may name persons: they expire with their warning (delete_after) and are deleted by the parser; '
  'the foreign key on (warning_version_id, police) ties the police flag of a text to that of its version.';

CREATE TABLE warning_gap (
  warning_version_id uuid NOT NULL REFERENCES warning_version (warning_version_id) ON DELETE CASCADE,
  closed_at timestamptz NOT NULL,
  reopened_at timestamptz NOT NULL,
  closed_reason text NOT NULL,
  CONSTRAINT warning_gap_pkey PRIMARY KEY (warning_version_id, closed_at),
  CONSTRAINT warning_gap_reason_known CHECK (closed_reason IN ('expired', 'vanished')),
  CONSTRAINT warning_gap_order CHECK (reopened_at > closed_at)
);

COMMENT ON TABLE warning_gap IS
  'A time a version had left every source that carried it (both languages for DWD) and was then carried again: '
  'the closing it had then, and the payload that carried it again. The version stays one row and is open again; '
  'a read at an instant inside a gap does not return it.';

CREATE TABLE warning_area (
  warning_version_id uuid NOT NULL REFERENCES warning_version (warning_version_id) ON DELETE CASCADE,
  area_kind text NOT NULL,
  area_id integer NOT NULL,
  altitude_ft double precision,
  ceiling_ft double precision,
  CONSTRAINT warning_area_pkey PRIMARY KEY (warning_version_id, area_kind, area_id),
  CONSTRAINT warning_area_kind_known CHECK (area_kind IN ('municipality', 'county', 'land', 'coast', 'lake')),
  CONSTRAINT warning_area_limits_order CHECK (altitude_ft IS NULL OR ceiling_ft IS NULL OR altitude_ft <= ceiling_ft)
);

CREATE INDEX warning_area_cell_idx ON warning_area (area_kind, area_id);

COMMENT ON TABLE warning_area IS
  'The DWD warn cells (WARNCELLID) a version names, by the kind the cell id says, with the altitude and ceiling of '
  'the CAP area in feet as given (DWD writes 0 and 9842.5197, that is 3000 m, for no limit). No foreign key to area: '
  'a cell outside the loaded release stays visible as unresolved.';

CREATE FUNCTION warning_area_not_police() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM warning_version v WHERE v.warning_version_id = NEW.warning_version_id AND v.police) THEN
    RAISE EXCEPTION 'police warnings are never joined to places' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER warning_area_not_police BEFORE INSERT OR UPDATE ON warning_area
  FOR EACH ROW EXECUTE FUNCTION warning_area_not_police();

CREATE VIEW warning_text_shown AS
SELECT t.warning_version_id, v.feed, v.message_id, t.language, t.event, t.headline, t.description, t.instruction,
       t.sender_name, t.web, t.contact, v.attribution AS source_line, v.licence, v.source_updated_at,
       t.known_at, t.closed_at
  FROM warning_text t
  JOIN warning_version v ON v.warning_version_id = t.warning_version_id
 WHERE v.display = 'show' AND NOT t.police
   AND (v.feed NOT IN ('nina_mowas', 'nina_police') OR v.sender IS NOT NULL);

COMMENT ON VIEW warning_text_shown IS
  'The only read of warning texts for display: texts of sources whose display class is show, each with the source '
  'line of its source (DWD: Quelle: Deutscher Wetterdienst, beside the German and the English text), unchanged. '
  'NINA texts are left out until the sender is recorded (the map data does not hold it; the NINA terms ask for '
  'the sender beside the text); LHP texts come with source_updated_at, the time shown as Stand. A consumer that alters a text drops the source line and labels the '
  'text as its own (rule 3 of the corrections in docs/signals.md).';

CREATE FUNCTION warning_versions_in_force(p_at timestamptz, p_as_of timestamptz DEFAULT NULL)
RETURNS SETOF warning_version
LANGUAGE sql STABLE AS $$
  SELECT w.*
    FROM warning_version w
   WHERE w.known_at <= coalesce(p_as_of, p_at)
     AND (w.closed_at IS NULL OR w.closed_at > least(p_at, coalesce(p_as_of, p_at)))
     AND NOT EXISTS (
       SELECT 1 FROM warning_gap g
        WHERE g.warning_version_id = w.warning_version_id
          AND g.closed_at <= least(p_at, coalesce(p_as_of, p_at))
          AND g.reopened_at > least(p_at, coalesce(p_as_of, p_at))
     )
     AND w.msg_type IS DISTINCT FROM 'Cancel'
     AND (w.status IS NULL OR w.status = 'Actual')
     AND coalesce(w.onset_at, w.effective_at, w.start_at, w.sent_at, w.known_at) <= p_at
     AND (w.expires_at IS NULL OR w.expires_at > p_at)
$$;

COMMENT ON FUNCTION warning_versions_in_force(timestamptz, timestamptz) IS
  'Versions in force at p_at as known at p_as_of (default p_at): observed by the recorder by p_as_of, not closed by '
  'the earlier of the two instants (a closing after p_as_of was not known then, a closing after p_at did not end it '
  'at p_at) and not inside a gap at that instant, not a cancel, status Actual where the source states one, begun (onset, else effective, start, sent, '
  'else the time it became known) and not expired at p_at. With p_as_of after p_at an update and the version it '
  'replaced can both be returned for instants between the update''s onset and the instant it was observed; the '
  'update names the replaced one in reference_ids. Rule 5: a read that scores a served forecast also needs the '
  'time a row was produced, which is signal_payload.processed_at of the row''s first_raw_object_id (the run that '
  'first read that payload); take the later of known_at and processed_at.';

CREATE FUNCTION stop_place_warnings(
  p_feed_version_id integer, p_at timestamptz, p_as_of timestamptz DEFAULT NULL
)
RETURNS TABLE (
  stop_place_id uuid,
  warning_version_id uuid,
  relation text,
  area_kind text,
  area_id integer,
  distance_m double precision,
  height_m real,
  altitude_m double precision,
  ceiling_m double precision,
  height_rule text
)
LANGUAGE sql STABLE AS $$
  WITH v AS (
    SELECT w.warning_version_id, w.geom FROM warning_versions_in_force(p_at, p_as_of) w WHERE NOT w.police
  )
  SELECT ap.stop_place_id, v.warning_version_id, ap.relation, a.area_kind, a.area_id, ap.distance_m, h.height_m,
         l.altitude_m::double precision, l.ceiling_m::double precision,
         CASE
           WHEN coalesce(a.altitude_ft, 0) <= 0 AND coalesce(l.ceiling_m, 3000) >= 3000 THEN 'no_limit'
           WHEN h.height_m IS NULL THEN 'no_height'
           WHEN (coalesce(a.altitude_ft, 0) <= 0 OR h.height_m::numeric >= l.altitude_m)
            AND (l.ceiling_m IS NULL OR h.height_m::numeric <= l.ceiling_m) THEN 'inside'
           ELSE 'outside'
         END
    FROM v
    JOIN warning_area a ON a.warning_version_id = v.warning_version_id
    CROSS JOIN LATERAL (
      SELECT round((a.altitude_ft * 0.3048)::numeric, 2) AS altitude_m,
             round((a.ceiling_ft * 0.3048)::numeric, 2) AS ceiling_m
    ) l
    JOIN area_place ap ON ap.feed_version_id = p_feed_version_id AND ap.area_kind = a.area_kind
                      AND ap.area_id = a.area_id
    LEFT JOIN stop_place_height h ON h.feed_version_id = ap.feed_version_id AND h.stop_place_id = ap.stop_place_id
  UNION ALL
  SELECT sp.stop_place_id, v.warning_version_id, 'region', NULL, NULL, 0, h.height_m, NULL, NULL, 'no_limit'
    FROM v
    JOIN area_place ap ON ap.feed_version_id = p_feed_version_id AND ap.area_kind = 'land' AND ap.relation <> 'near'
    JOIN stop_place sp ON sp.stop_place_id = ap.stop_place_id
    LEFT JOIN stop_place_height h ON h.feed_version_id = ap.feed_version_id AND h.stop_place_id = ap.stop_place_id
   WHERE v.geom IS NOT NULL AND ST_Covers(v.geom, sp.geom)
$$;

COMMENT ON FUNCTION stop_place_warnings(integer, timestamptz, timestamptz) IS
  'Warnings in force (warning_versions_in_force) at the German stop places of a feed version: through area_place '
  'for DWD cells, with the relation of the stop place to the cell (inside or nearest is its own cell, near is a cell '
  'within 250 m and is marked so), and through the LHP area itself (region). height_rule compares the ground height '
  'of stop_place_height with the altitude and ceiling of the cell: no_limit, inside, outside, or no_height when a '
  'limit exists and the height is missing. The limits are converted from feet to metres and rounded to the '
  'centimetre (DWD writes whole metres in feet, 800 m as 2624.67192 ft) and both ends count as inside, so a '
  'station at exactly 800 m is inside a warning for 800 m and above; an altitude of 0 is no lower limit and a '
  'ceiling of 3000 m or more is no upper limit. Coast and lake cells have no stop '
  'places, police versions are never returned. Callers choose the relations and height rules they accept.';

-- Links of IRIS stops to trip instances (ADR-0015, docs/signals.md sections 5 and 11). The link pass matches every
-- IRIS trip once with the realtime matcher's IRIS rules, for every category, and writes one row per IRIS stop it read:
-- linked to a trip instance and stop index with the match method, or not linked with the reason. A run chosen among
-- competing trains by the kind IRIS names, or two trains the matcher cannot tell apart, give no link (contested); a
-- stop the matched run does not call at gives none either (unplaced). train_notice takes trip_instance_id and
-- stop_index from the linked row of its stop key. known_at is the first instant after which the match, read as the
-- answers fetched by then allowed, no longer changed; linked_at is when the pass wrote the row. A row holds no
-- notice, cause or text.
CREATE TABLE notice_link (
  service_date date NOT NULL,
  source_id text NOT NULL REFERENCES source (source_id),
  stop_key text NOT NULL,
  outcome text NOT NULL,
  trip_instance_id uuid,
  stop_index smallint,
  method text,
  decided_by text,
  competitors smallint NOT NULL,
  reason text,
  known_at timestamptz NOT NULL,
  producer text NOT NULL,
  linked_at timestamptz NOT NULL,
  CONSTRAINT notice_link_pkey PRIMARY KEY (service_date, source_id, stop_key),
  CONSTRAINT notice_link_stop_key_not_blank CHECK (btrim(stop_key) <> ''),
  CONSTRAINT notice_link_outcome_known CHECK (outcome IN ('linked', 'contested', 'unplaced', 'unmatched')),
  CONSTRAINT notice_link_method_known CHECK (method IS NULL OR method IN ('train_number', 'stops_and_times')),
  CONSTRAINT notice_link_decided_by_known CHECK (
    decided_by IS NULL OR decided_by IN ('only_candidate', 'more_stops', 'kind')
  ),
  CONSTRAINT notice_link_complete CHECK (
    (outcome = 'linked') = (trip_instance_id IS NOT NULL)
    AND (trip_instance_id IS NULL) = (stop_index IS NULL)
    AND (method IS NULL) = (decided_by IS NULL)
    AND (outcome <> 'linked' OR method IS NOT NULL)
    AND (outcome = 'linked') = (reason IS NULL)
  ),
  CONSTRAINT notice_link_linked_choice CHECK (outcome <> 'linked' OR decided_by IN ('only_candidate', 'more_stops')),
  CONSTRAINT notice_link_stop_index_positive CHECK (stop_index IS NULL OR stop_index >= 0),
  CONSTRAINT notice_link_competitors_positive CHECK (competitors >= 0),
  CONSTRAINT notice_link_producer_format CHECK (producer ~ '^[a-z][a-z.-]*@[0-9]+$')
);

SELECT create_hypertable(
  'notice_link', by_range('service_date', INTERVAL '1 day'), create_default_indexes => false
);

CREATE INDEX notice_link_trip_idx ON notice_link (trip_instance_id, stop_index) WHERE trip_instance_id IS NOT NULL;

COMMENT ON TABLE notice_link IS 'One row per IRIS stop the link pass read: the trip instance and stop index it is '
  'linked to with the match method, or why it is not linked. Written by the link pass only; train_notice copies the '
  'link of its stop key. Joined to a notice view by trip instance and stop index it gives back the stop key the board '
  'view hides for a neutral row: only the link pass, the notice parser and the API''s notice reads, which never '
  'serve a stop key, read it, and no view or function does.';

COMMENT ON VIEW train_notice_board IS 'Notices for station boards and train cards, one row per notice: a row whose '
  'stored cause, code or HIM category the current cause map sends to the neutral class or does not hold as a cause '
  'that involves no person carries its station, train, planned time, sighting times and the neutral cause only, no '
  'stop key, notice key, version or source value. Its trip instance and stop index lead to notice_link, whose row '
  'names the stop key, so a reader that joins the two must not serve it. Its consumer serves one station or one trip '
  'over a bounded window and never groups it (use train_notice_statistic for any count); it never returns the '
  'recorded payload a row came from.';

CREATE TABLE notice_link_reach (
  service_date date NOT NULL,
  source_id text NOT NULL REFERENCES source (source_id),
  train_class text NOT NULL,
  notices integer NOT NULL,
  by_train_number integer NOT NULL,
  by_stops_and_times integer NOT NULL,
  contested integer NOT NULL,
  unplaced integer NOT NULL,
  unmatched integer NOT NULL,
  not_read integer NOT NULL,
  producer text NOT NULL,
  computed_at timestamptz NOT NULL,
  CONSTRAINT notice_link_reach_pkey PRIMARY KEY (service_date, source_id, train_class),
  CONSTRAINT notice_link_reach_class_known CHECK (train_class IN ('F', 'N', 'S', 'D', 'other', 'none')),
  CONSTRAINT notice_link_reach_counts_positive CHECK (
    LEAST(notices, by_train_number, by_stops_and_times, contested, unplaced, unmatched, not_read) >= 0
  ),
  CONSTRAINT notice_link_reach_counts_add_up CHECK (
    notices = by_train_number + by_stops_and_times + contested + unplaced + unmatched + not_read
  ),
  CONSTRAINT notice_link_reach_producer_format CHECK (producer ~ '^[a-z][a-z.-]*@[0-9]+$')
);

COMMENT ON TABLE notice_link_reach IS 'How many notices of a service day (the IRIS start date) are linked, by the IRIS '
  'class of the train and the link outcome, for the whole network: never a count per station or stop. Counted over '
  'train_notice_statistic, so the neutral class is in no count. not_read: the link pass read no IRIS stop of the key.';

-- IRIS codes 13 (passport and customs check) and 67 (official measure) are operations of the police and join the
-- neutral class of rule 1 (docs/signals.md; D-086, D-103). Map version 2 sends both to external.emergency; their
-- version 1 rows stay as the history of the map. Every reader takes the highest version of a source value
-- (cause_map_current), so a replaced row can no longer pass a value as harmless. Both notice views judge each stored
-- row by the current map: a row stored with a code or HIM category the current map sends to the neutral class or
-- does not hold as a cause that involves no person is left out of the statistic and reduced on the board to what a
-- neutral row may show, with no stop key, notice key, version or source value. The statistic judges the message:
-- it also leaves out every row under a keyed hash and every version of a message whose other version at the same
-- stop it leaves out for its cause. No row of train_notice is touched: its message id cannot be replaced by the keyed
-- hash in SQL (the key is not in the database). The days held are parsed again: that stores such notices under the
-- keyed hash, and drops every stored version the current map sends to the neutral class, under the plain id or under
-- the keyed hash, at each stop where the parse saw the message neutral. A day not parsed again keeps its rows: both
-- views hide a row the current map sends to the neutral class, and the statistic its other versions too, but the
-- board still shows the ordinary version beside it, which only the notice routes of this release hide. So every API
-- and every notice parser of an older release is stopped before this migration runs.
INSERT INTO cause_map (scheme, source_value, map_version, cause_code) VALUES
  ('iris_code', '13', 2, 'external.emergency'),
  ('iris_code', '67', 2, 'external.emergency');

CREATE VIEW cause_map_current AS
SELECT DISTINCT ON (scheme, source_value) scheme, source_value, map_version, cause_code
  FROM cause_map
 ORDER BY scheme, source_value, map_version DESC;

COMMENT ON VIEW cause_map_current IS 'The current cause map: the highest version of each source value. A changed '
  'mapping is a new version, never an edited row, so every reader of the map reads this view and never cause_map '
  'itself (0106).';

CREATE OR REPLACE VIEW train_notice_statistic AS
SELECT n.service_date, n.source_id, n.stop_key, n.kind, n.station_eva, n.eva, n.train_category, n.train_number,
       n.train_line, n.train_filter, n.scheduled_at, n.code, n.category, n.priority, n.valid_from, n.valid_to,
       n.issued_at, n.cause_code, n.first_observed_at, n.last_observed_at, n.deleted_at, n.withdrawn_at,
       n.variant, n.superseded_at, n.message_count, n.trip_instance_id, n.stop_index
  FROM train_notice n
  LEFT JOIN cause_code stored ON stored.cause_code = n.cause_code
  LEFT JOIN cause_map_current code_map ON code_map.scheme = 'iris_code' AND code_map.source_value = n.code::text
  LEFT JOIN cause_code code_cause ON code_cause.cause_code = code_map.cause_code
  LEFT JOIN cause_map_current category_map
         ON category_map.scheme = 'iris_him_category' AND category_map.source_value = n.category
  LEFT JOIN cause_code category_cause ON category_cause.cause_code = category_map.cause_code
 WHERE NOT coalesce(stored.neutral, false)
   AND (n.category IS NULL OR NOT coalesce(category_cause.neutral, true))
   AND (n.code IS NULL OR CASE WHEN code_map.scheme IS NULL THEN n.kind NOT IN ('delay_cause', 'quality')
                               ELSE NOT coalesce(code_cause.neutral, false) END)
   AND n.notice_key !~ '^[0-9a-f]{64}$'
   AND NOT EXISTS (
         SELECT 1
           FROM train_notice x
           LEFT JOIN cause_code x_stored ON x_stored.cause_code = x.cause_code
           LEFT JOIN cause_map_current x_code_map
                  ON x_code_map.scheme = 'iris_code' AND x_code_map.source_value = x.code::text
           LEFT JOIN cause_code x_code_cause ON x_code_cause.cause_code = x_code_map.cause_code
           LEFT JOIN cause_map_current x_category_map
                  ON x_category_map.scheme = 'iris_him_category' AND x_category_map.source_value = x.category
           LEFT JOIN cause_code x_category_cause ON x_category_cause.cause_code = x_category_map.cause_code
          WHERE x.service_date = n.service_date AND x.source_id = n.source_id AND x.stop_key = n.stop_key
            AND x.notice_key = n.notice_key AND x.variant <> n.variant
            AND (coalesce(x_stored.neutral, false)
                 OR (x.category IS NOT NULL AND coalesce(x_category_cause.neutral, true))
                 OR (x.code IS NOT NULL AND CASE WHEN x_code_map.scheme IS NULL THEN x.kind IN ('delay_cause', 'quality')
                                                 ELSE coalesce(x_code_cause.neutral, false) END)));

COMMENT ON VIEW train_notice_statistic IS 'Notices for statistics and every grouped read, judged per message by the '
  'current cause map whatever cause a row was stored with: a notice is left out when its cause involves persons (the '
  'neutral class), when the current map does not hold its HIM category or delay or quality code as a cause that '
  'involves no person (deny by default, 0105 and 0106), when it is stored under a keyed hash (its message was in the '
  'neutral class in some version), and when another version of the same message at the same stop is left out for its '
  'cause; so no count per station, stop or time can contain them, nor the version beside them.';

CREATE OR REPLACE VIEW train_notice_board AS
SELECT b.service_date, b.source_id, CASE WHEN b.persons THEN NULL ELSE b.stop_key END AS stop_key, b.station_eva,
       b.eva, b.train_category, b.train_number, b.train_line, b.train_filter, b.scheduled_at,
       CASE WHEN b.persons THEN 'external.emergency' ELSE b.cause_code END AS cause_code,
       b.persons AS neutral,
       CASE WHEN b.persons THEN NULL ELSE b.notice_key END AS notice_key,
       CASE WHEN b.persons THEN NULL ELSE b.kind END AS kind,
       CASE WHEN b.persons THEN NULL ELSE b.code END AS code,
       CASE WHEN b.persons THEN NULL ELSE b.category END AS category,
       CASE WHEN b.persons THEN NULL ELSE b.priority END AS priority,
       CASE WHEN b.persons THEN NULL ELSE b.valid_from END AS valid_from,
       CASE WHEN b.persons THEN NULL ELSE b.valid_to END AS valid_to,
       CASE WHEN b.persons THEN NULL ELSE b.issued_at END AS issued_at,
       CASE WHEN b.persons THEN NULL ELSE b.detail END AS detail,
       CASE WHEN b.persons THEN NULL ELSE b.message_count END AS message_count,
       CASE WHEN b.persons THEN '' ELSE b.variant END AS variant,
       b.first_observed_at, b.last_observed_at, b.deleted_at, b.withdrawn_at, b.superseded_at,
       b.trip_instance_id, b.stop_index
  FROM (
    SELECT n.*,
           coalesce(stored.neutral, false)
             OR (n.category IS NOT NULL AND coalesce(category_cause.neutral, true))
             OR (n.code IS NOT NULL AND CASE WHEN code_map.scheme IS NULL THEN n.kind IN ('delay_cause', 'quality')
                                             ELSE coalesce(code_cause.neutral, false) END) AS persons
      FROM train_notice n
      LEFT JOIN cause_code stored ON stored.cause_code = n.cause_code
      LEFT JOIN cause_map_current code_map ON code_map.scheme = 'iris_code' AND code_map.source_value = n.code::text
      LEFT JOIN cause_code code_cause ON code_cause.cause_code = code_map.cause_code
      LEFT JOIN cause_map_current category_map
             ON category_map.scheme = 'iris_him_category' AND category_map.source_value = n.category
      LEFT JOIN cause_code category_cause ON category_cause.cause_code = category_map.cause_code
  ) b;

COMMENT ON VIEW train_notice_board IS 'Notices for station boards and train cards, one row per notice: a row whose '
  'stored cause, code or HIM category the current cause map sends to the neutral class or does not hold as a cause '
  'that involves no person carries its station, train, planned time, sighting times and the neutral cause only, no '
  'stop key, notice key, version or source value. Its consumer serves one station or one trip over a bounded window '
  'and never groups it (use train_notice_statistic for any count); it never returns the recorded payload a row came '
  'from.';

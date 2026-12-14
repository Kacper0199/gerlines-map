-- Restores the board view of 0100 and the statistic view of 0105, drops cause_map_current and the map version 2 rows.
-- What this reopens: a row stored with IRIS 13 or 67 under map version 1 and not parsed again is again shown on the
-- board and counted in the statistic as the harmless cause version 1 gave it, and the ordinary versions beside a
-- persons version are counted again, as before 0106. Rows parsed again under version 2 stay neutral under the keyed
-- hash, and the notice routes of the release that brought 0106 refuse to read without cause_map_current.
CREATE OR REPLACE VIEW train_notice_board AS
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

CREATE OR REPLACE VIEW train_notice_statistic AS
SELECT n.service_date, n.source_id, n.stop_key, n.kind, n.station_eva, n.eva, n.train_category, n.train_number,
       n.train_line, n.train_filter, n.scheduled_at, n.code, n.category, n.priority, n.valid_from, n.valid_to,
       n.issued_at, n.cause_code, n.first_observed_at, n.last_observed_at, n.deleted_at, n.withdrawn_at,
       n.variant, n.superseded_at, n.message_count, n.trip_instance_id, n.stop_index
  FROM train_notice n
 WHERE NOT EXISTS (SELECT 1 FROM cause_code c WHERE c.cause_code = n.cause_code AND c.neutral)
   AND (n.category IS NULL OR EXISTS (
         SELECT 1 FROM cause_map m JOIN cause_code c ON c.cause_code = m.cause_code
          WHERE m.scheme = 'iris_him_category' AND m.source_value = n.category AND NOT c.neutral))
   AND (n.code IS NULL OR n.kind NOT IN ('delay_cause', 'quality') OR EXISTS (
         SELECT 1 FROM cause_map m LEFT JOIN cause_code c ON c.cause_code = m.cause_code
          WHERE m.scheme = 'iris_code' AND m.source_value = n.code::text AND NOT coalesce(c.neutral, false)));

COMMENT ON VIEW train_notice_statistic IS 'Notices for statistics and every grouped read: causes that involve persons '
  '(the neutral class) are left out entirely, and so is every notice whose HIM category or delay or quality code the '
  'cause map does not hold as a cause that involves no person (deny by default, 0105), so no count per station, stop '
  'or time can contain them.';

DROP VIEW cause_map_current;

DELETE FROM cause_map WHERE scheme = 'iris_code' AND source_value IN ('13', '67') AND map_version = 2;

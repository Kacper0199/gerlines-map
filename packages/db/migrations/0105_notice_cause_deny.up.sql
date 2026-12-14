-- Causes not known to involve no person are held to rule 1 (WP-12.8a):
-- MEDIZINISCHER_NOTFALL, a HIM category of the recordings of 2026-11-12 the map lacked, maps to the neutral class;
-- the statistic view leaves out, beside the neutral class, every notice whose HIM category or delay or quality code
-- the map does not hold as a cause that involves no person, so no count per station can contain one. The parser
-- now stores such a notice in the neutral class itself (deny by default). No row of train_notice is touched: a
-- stored row cannot be rewritten under the keyed hash in SQL (the key is not in the database); days parsed before
-- this release are parsed again (docs/architecture.md, notices).
INSERT INTO cause_map (scheme, source_value, map_version, cause_code)
VALUES ('iris_him_category', 'MEDIZINISCHER_NOTFALL', 1, 'external.emergency');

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

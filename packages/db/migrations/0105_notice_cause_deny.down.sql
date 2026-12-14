CREATE OR REPLACE VIEW train_notice_statistic AS
SELECT n.service_date, n.source_id, n.stop_key, n.kind, n.station_eva, n.eva, n.train_category, n.train_number,
       n.train_line, n.train_filter, n.scheduled_at, n.code, n.category, n.priority, n.valid_from, n.valid_to,
       n.issued_at, n.cause_code, n.first_observed_at, n.last_observed_at, n.deleted_at, n.withdrawn_at,
       n.variant, n.superseded_at, n.message_count, n.trip_instance_id, n.stop_index
  FROM train_notice n
 WHERE NOT EXISTS (SELECT 1 FROM cause_code c WHERE c.cause_code = n.cause_code AND c.neutral);

COMMENT ON VIEW train_notice_statistic IS 'Notices for statistics and every grouped read: causes that involve persons '
  '(the neutral class) are left out entirely, so no count per station, stop or time can contain them.';

DELETE FROM cause_map
 WHERE scheme = 'iris_him_category' AND source_value = 'MEDIZINISCHER_NOTFALL' AND map_version = 1;

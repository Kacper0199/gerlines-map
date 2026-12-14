UPDATE train_notice SET trip_instance_id = NULL, stop_index = NULL WHERE trip_instance_id IS NOT NULL;
DROP TABLE notice_link_reach;
DROP TABLE notice_link;
COMMENT ON VIEW train_notice_board IS 'Notices for station boards and train cards, one row per notice: a row whose '
  'stored cause, code or HIM category the current cause map sends to the neutral class or does not hold as a cause '
  'that involves no person carries its station, train, planned time, sighting times and the neutral cause only, no '
  'stop key, notice key, version or source value. Its consumer serves one station or one trip over a bounded window '
  'and never groups it (use train_notice_statistic for any count); it never returns the recorded payload a row came '
  'from.';

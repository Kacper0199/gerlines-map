-- The suspect rule of the hourly weather read (WP-12.8a): a
-- value is judged with the six hours around it, the median of the three before and of the three after and the
-- nearest value on each side; gusts by the stretch of one to three hours they belong to, so two or three bad gusts
-- in a row are caught; a temperature drop in
-- an hour with rain at the same site is never marked (thunderstorm cooling); only neighbours and rain known at the
-- as-of time are read; and the newest days after the end of DWD's last period of a parameter read as missing, not as
-- not measured, while that period ends within 14 days of the file's last stamp. Only the function changes.
CREATE OR REPLACE FUNCTION weather_at_stop_place(
  p_feed_version_id integer,
  p_stop_place_id uuid,
  p_obs_hour timestamptz,
  p_as_of timestamptz DEFAULT NULL
)
RETURNS TABLE (
  parameter text,
  value real,
  quality smallint,
  status text,
  observed_at timestamptz,
  parameter_group text,
  site_id integer,
  site_name text,
  site_role text,
  distance_m double precision,
  height_diff_m real,
  file_id integer,
  source_id text,
  available_at timestamptz
)
LANGUAGE plpgsql STABLE
AS $$
BEGIN
  IF p_obs_hour IS NULL OR extract(epoch FROM p_obs_hour) % 3600 <> 0 THEN
    RAISE EXCEPTION 'p_obs_hour must be a whole hour, the end of a DWD hour in UTC, got %', p_obs_hour
      USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH wanted (parameter, parameter_group, product, ord, jump, stretch_max) AS (
    VALUES ('temperature_c', 'temperature', 'temperature', 1, 8.0::real, 1),
           ('precipitation_mm', 'precipitation', 'precipitation', 2, NULL::real, NULL::integer),
           ('gust_m_s', 'gust', 'gust', 3, 30.0::real, 3),
           ('snow_depth_cm', 'precipitation', 'snow_depth', 4, NULL::real, NULL::integer)
  ),
  known AS (
    SELECT EXISTS (
      SELECT 1 FROM stop_place_weather_site r
       WHERE r.feed_version_id = p_feed_version_id AND r.stop_place_id = p_stop_place_id
    ) AS any_row
  ),
  pick AS (
    SELECT w.parameter, w.parameter_group, w.product, w.ord, w.jump, w.stretch_max,
           coalesce(m.band_site_id, m.site_id) AS chosen,
           CASE WHEN m.band_site_id IS NOT NULL THEN m.band_site_id
                WHEN m.site_id IS NOT NULL THEN m.site_id
                ELSE m.nearest_site_id END AS shown,
           CASE WHEN m.band_site_id IS NOT NULL THEN 'band'
                WHEN m.site_id IS NOT NULL AND abs(m.height_diff_m) > 300 THEN 'nearest_out_of_band'
                WHEN m.site_id IS NOT NULL THEN 'nearest'
                WHEN m.nearest_site_id IS NOT NULL THEN 'beyond_limit' END AS role,
           CASE WHEN m.band_site_id IS NOT NULL THEN m.band_distance_m ELSE m.distance_m END AS dist,
           CASE WHEN m.band_site_id IS NOT NULL THEN m.band_height_diff_m
                WHEN m.site_id IS NOT NULL THEN m.height_diff_m
                ELSE (SELECT ws.height_m - h.height_m FROM weather_site ws JOIN stop_place_height h
                       ON h.feed_version_id = m.feed_version_id AND h.stop_place_id = m.stop_place_id
                      WHERE ws.site_id = m.nearest_site_id) END AS height_diff
      FROM wanted w
      LEFT JOIN stop_place_weather_site m
        ON m.feed_version_id = p_feed_version_id AND m.stop_place_id = p_stop_place_id
       AND m.parameter_group = w.parameter_group AND m.resolution = 'hourly'
  ),
  near AS (
    SELECT k.product, k.jump, k.stretch_max, h.obs_hour,
           CASE k.product WHEN 'temperature' THEN h.temperature_c ELSE h.gust_m_s END AS v,
           (k.product = 'temperature' AND h.precipitation_mm > 0
            AND (p_as_of IS NULL OR greatest(h.precipitation_produced_at, rf.fetched_at) <= p_as_of)) AS wet
      FROM pick k
      JOIN weather_obs_hour h
        ON k.jump IS NOT NULL AND h.site_id = k.chosen
       AND h.obs_hour BETWEEN p_obs_hour - interval '6 hours' AND p_obs_hour + interval '6 hours'
      LEFT JOIN weather_obs_file vf
        ON vf.file_id = CASE k.product WHEN 'temperature' THEN h.temperature_file_id ELSE h.gust_file_id END
      LEFT JOIN weather_obs_file rf ON rf.file_id = h.precipitation_file_id
     WHERE (CASE k.product WHEN 'temperature' THEN h.temperature_c ELSE h.gust_m_s END) IS NOT NULL
       AND (p_as_of IS NULL OR greatest(
             CASE k.product WHEN 'temperature' THEN h.temperature_produced_at ELSE h.gust_produced_at END,
             vf.fetched_at) <= p_as_of)
  ),
  stretch AS (
    SELECT t.product, t.jump, t.wet, p_obs_hour - a * interval '1 hour' AS run_start,
           p_obs_hour + b * interval '1 hour' AS run_end, a + b + 1 AS run_hours
      FROM near t
      CROSS JOIN generate_series(0, 2) a
      CROSS JOIN generate_series(0, 2) b
     WHERE t.obs_hour = p_obs_hour AND a + b < t.stretch_max
  ),
  bracket AS (
    SELECT s.product, s.jump, s.wet, s.run_hours, r.n_run, r.lo, r.hi, pre.n AS n_before, post.n AS n_after,
           greatest(pre.med, post.med, (
             SELECT n.v FROM near n
              WHERE n.product = s.product
                AND n.obs_hour BETWEEN s.run_start - interval '3 hours' AND s.run_start - interval '1 hour'
              ORDER BY n.obs_hour DESC LIMIT 1
           ), (
             SELECT n.v FROM near n
              WHERE n.product = s.product
                AND n.obs_hour BETWEEN s.run_end + interval '1 hour' AND s.run_end + interval '3 hours'
              ORDER BY n.obs_hour LIMIT 1
           )) AS ref_high,
           least(pre.med, post.med, (
             SELECT n.v FROM near n
              WHERE n.product = s.product
                AND n.obs_hour BETWEEN s.run_start - interval '3 hours' AND s.run_start - interval '1 hour'
              ORDER BY n.obs_hour DESC LIMIT 1
           ), (
             SELECT n.v FROM near n
              WHERE n.product = s.product
                AND n.obs_hour BETWEEN s.run_end + interval '1 hour' AND s.run_end + interval '3 hours'
              ORDER BY n.obs_hour LIMIT 1
           )) AS ref_low
      FROM stretch s
      CROSS JOIN LATERAL (
        SELECT count(*) AS n_run, min(n.v) AS lo, max(n.v) AS hi FROM near n
         WHERE n.product = s.product AND n.obs_hour BETWEEN s.run_start AND s.run_end
      ) r
      CROSS JOIN LATERAL (
        SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY n.v) AS med, count(*) AS n FROM near n
         WHERE n.product = s.product
           AND n.obs_hour BETWEEN s.run_start - interval '3 hours' AND s.run_start - interval '1 hour'
      ) pre
      CROSS JOIN LATERAL (
        SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY n.v) AS med, count(*) AS n FROM near n
         WHERE n.product = s.product
           AND n.obs_hour BETWEEN s.run_end + interval '1 hour' AND s.run_end + interval '3 hours'
      ) post
  ),
  verdict AS (
    SELECT b.product,
           bool_or(b.n_run = b.run_hours AND b.n_before >= 1 AND b.n_after >= 1
                   AND (b.lo - b.ref_high > b.jump
                        OR (b.product = 'temperature' AND NOT b.wet AND b.ref_low - b.hi > b.jump))) AS spike
      FROM bracket b
     GROUP BY b.product
  ),
  obs AS (
    SELECT k.*,
           CASE WHEN k.product = 'snow_depth' THEN ((p_obs_hour AT TIME ZONE 'UTC') - interval '6 hours')::date
                ELSE ((p_obs_hour AT TIME ZONE 'UTC') - interval '1 hour')::date END AS obs_date,
           CASE k.product WHEN 'temperature' THEN h.temperature_c WHEN 'precipitation' THEN h.precipitation_mm
                          WHEN 'gust' THEN h.gust_m_s ELSE d.snow_depth_cm END AS v,
           CASE k.product WHEN 'temperature' THEN h.temperature_qn WHEN 'precipitation' THEN h.precipitation_qn
                          WHEN 'gust' THEN h.gust_qn ELSE d.snow_depth_qn END AS qn,
           CASE k.product WHEN 'temperature' THEN h.temperature_file_id
                          WHEN 'precipitation' THEN h.precipitation_file_id
                          WHEN 'gust' THEN h.gust_file_id ELSE d.snow_depth_file_id END AS fid,
           CASE k.product WHEN 'temperature' THEN h.temperature_produced_at
                          WHEN 'precipitation' THEN h.precipitation_produced_at
                          WHEN 'gust' THEN h.gust_produced_at ELSE d.snow_depth_produced_at END AS produced,
           coalesce(vd.spike, false) AS spike,
           CASE WHEN k.product = 'snow_depth'
                THEN ((((p_obs_hour AT TIME ZONE 'UTC') - interval '6 hours')::date + time '06:00')
                      AT TIME ZONE 'UTC')
                ELSE p_obs_hour END AS obs_at,
           EXISTS (SELECT 1 FROM weather_obs_file f WHERE f.site_id = k.chosen AND f.product = k.product)
             AS has_file
      FROM pick k
      LEFT JOIN weather_obs_hour h
        ON k.product <> 'snow_depth' AND h.site_id = k.chosen AND h.obs_hour = p_obs_hour
      LEFT JOIN weather_obs_day d
        ON k.product = 'snow_depth' AND d.site_id = k.chosen
       AND d.obs_date = ((p_obs_hour AT TIME ZONE 'UTC') - interval '6 hours')::date
      LEFT JOIN verdict vd ON vd.product = k.product
  ),
  judged AS (
    SELECT o.*, f.source_id AS src, greatest(o.produced, f.fetched_at) AS avail,
           EXISTS (
             SELECT 1 FROM weather_obs_file pf
              WHERE pf.site_id = o.chosen AND pf.product = o.product AND pf.periods_listed
           ) AND NOT EXISTS (
             SELECT 1 FROM weather_obs_file pf JOIN weather_obs_period pp ON pp.file_id = pf.file_id
              WHERE pf.site_id = o.chosen AND pf.product = o.product
                AND o.obs_date BETWEEN pp.first_date AND pp.last_date
           ) AND NOT coalesce(o.obs_date > span.period_end
                              AND span.period_end >= (span.file_end AT TIME ZONE 'UTC')::date - 14, false)
             AS outside_periods
      FROM obs o
      LEFT JOIN weather_obs_file f ON f.file_id = o.fid
      LEFT JOIN LATERAL (
        SELECT max(pp.last_date) AS period_end, max(pf.last_at) AS file_end
          FROM weather_obs_file pf
          LEFT JOIN weather_obs_period pp ON pp.file_id = pf.file_id
         WHERE pf.site_id = o.chosen AND pf.product = o.product
      ) span ON true
  ),
  rated AS (
    SELECT j.*,
           CASE WHEN NOT (SELECT any_row FROM known) THEN 'no_reference'
                WHEN j.chosen IS NULL THEN 'no_site'
                WHEN NOT j.has_file THEN 'no_file'
                WHEN j.fid IS NOT NULL AND p_as_of IS NOT NULL AND j.avail > p_as_of THEN 'produced_later'
                WHEN j.v IS NOT NULL AND j.spike THEN 'suspect'
                WHEN j.v IS NOT NULL THEN 'value'
                WHEN j.outside_periods THEN 'not_measured'
                WHEN j.fid IS NULL THEN 'no_hour'
                ELSE 'missing' END AS st
      FROM judged j
  )
  SELECT r.parameter, CASE WHEN r.st IN ('value', 'suspect') THEN r.v END,
         CASE WHEN r.st IN ('value', 'suspect', 'missing') THEN r.qn END, r.st,
         CASE WHEN r.chosen IS NOT NULL THEN r.obs_at END, r.parameter_group, r.shown, ws.name, r.role,
         r.dist, r.height_diff, CASE WHEN r.st IN ('value', 'suspect', 'missing') THEN r.fid END, r.src,
         r.avail
    FROM rated r
    LEFT JOIN weather_site ws ON ws.site_id = r.shown
   ORDER BY r.ord;
END
$$;

COMMENT ON FUNCTION weather_at_stop_place(integer, uuid, timestamptz, timestamptz) IS
  'The weather of a stop place for one DWD hour (p_obs_hour: the end of the hour in UTC; dwd_hour_stamps maps a '
  'local hour), one row per parameter (temperature_c, precipitation_mm, gust_m_s, snow_depth_cm). The site is the '
  'band site of the feed version''s stop_place_weather_site row when there is one, else the nearest site within the '
  'limit; a gap at that site is never filled from another site. site_role: band, nearest, nearest_out_of_band (more '
  'than 300 m higher or lower, D-084), beyond_limit (the nearest site, farther than the limit; no value). Every row '
  'names the site, distance and height difference. Snow depth is the precipitation site''s reading of the 06 UTC '
  'term at or before the hour (observed_at). status: value; suspect (this project''s own rule, not DWD''s, 0104: the '
  'hour belongs to a stretch of consecutive hours at the same site, one hour for temperature and one to three for '
  'gusts, every value of which lies more than 8 K above or below (temperature) or more than 30 m/s above (gusts) '
  'the median of the three hours before the stretch, the median of the three hours after it and the nearest value on '
  'each side, each side with at least one value, so the first and last hour of a gap are not marked; only values '
  'known at p_as_of are read; a temperature below both sides in an hour with rain at the same site, known at '
  'p_as_of, is never suspect (thunderstorm cooling); a temperature that stays more than 8 K off for two hours or '
  'more is weather on the measured table (a hot morning before a storm), not marked; the value is returned and must '
  'not be shown as a measurement); missing (the file marks it missing or the loader '
  'refused it); not_measured (outside every period in which DWD lists the parameter for the site, except the days '
  'after the last period while that period ends within 14 days of the file''s last stamp, which DWD has not reported '
  'yet and read as missing or no_hour); no_hour (no file read covers the hour); no_file (no file of the site was '
  'read); no_site (none within the limits); no_reference (the stop place has no stop_place_weather_site row in that '
  'feed version); produced_later (p_as_of is before the value became known or its file was fetched, rule 5). value '
  'is null unless status is value or suspect. quality is the newest level stored: a change of the level alone does '
  'not move the time a value became known, so a read as of an earlier instant gets today''s level.';

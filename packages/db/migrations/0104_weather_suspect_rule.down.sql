-- Restores the read of 0103: the suspect rule against both neighbouring hours, every neighbour read whenever it
-- became known, and no open end of DWD's last period.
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
  WITH wanted (parameter, parameter_group, product, ord, jump) AS (
    VALUES ('temperature_c', 'temperature', 'temperature', 1, 8.0::real),
           ('precipitation_mm', 'precipitation', 'precipitation', 2, NULL::real),
           ('gust_m_s', 'gust', 'gust', 3, 30.0::real),
           ('snow_depth_cm', 'precipitation', 'snow_depth', 4, NULL::real)
  ),
  known AS (
    SELECT EXISTS (
      SELECT 1 FROM stop_place_weather_site r
       WHERE r.feed_version_id = p_feed_version_id AND r.stop_place_id = p_stop_place_id
    ) AS any_row
  ),
  pick AS (
    SELECT w.parameter, w.parameter_group, w.product, w.ord, w.jump,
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
           CASE k.product WHEN 'temperature' THEN hp.temperature_c WHEN 'gust' THEN hp.gust_m_s END AS v_before,
           CASE k.product WHEN 'temperature' THEN hn.temperature_c WHEN 'gust' THEN hn.gust_m_s END AS v_after,
           CASE WHEN k.product = 'snow_depth'
                THEN ((((p_obs_hour AT TIME ZONE 'UTC') - interval '6 hours')::date + time '06:00')
                      AT TIME ZONE 'UTC')
                ELSE p_obs_hour END AS obs_at,
           EXISTS (SELECT 1 FROM weather_obs_file f WHERE f.site_id = k.chosen AND f.product = k.product)
             AS has_file
      FROM pick k
      LEFT JOIN weather_obs_hour h
        ON k.product <> 'snow_depth' AND h.site_id = k.chosen AND h.obs_hour = p_obs_hour
      LEFT JOIN weather_obs_hour hp
        ON k.jump IS NOT NULL AND hp.site_id = k.chosen AND hp.obs_hour = p_obs_hour - interval '1 hour'
      LEFT JOIN weather_obs_hour hn
        ON k.jump IS NOT NULL AND hn.site_id = k.chosen AND hn.obs_hour = p_obs_hour + interval '1 hour'
      LEFT JOIN weather_obs_day d
        ON k.product = 'snow_depth' AND d.site_id = k.chosen
       AND d.obs_date = ((p_obs_hour AT TIME ZONE 'UTC') - interval '6 hours')::date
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
           ) AS outside_periods,
           (o.jump IS NOT NULL AND o.v IS NOT NULL AND o.v_before IS NOT NULL AND o.v_after IS NOT NULL
            AND (o.v - o.v_before) * (o.v - o.v_after) > 0
            AND least(abs(o.v - o.v_before), abs(o.v - o.v_after)) > o.jump) AS spike
      FROM obs o
      LEFT JOIN weather_obs_file f ON f.file_id = o.fid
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
  'term at or before the hour (observed_at). status: value; suspect (this project''s own rule, not DWD''s: the value '
  'differs from both neighbouring hours in the same direction by more than 8 K for temperature or 30 m/s for gusts; '
  'the value is returned and must not be shown as a measurement); missing (the file marks it missing or the loader '
  'refused it); not_measured (outside every period in which DWD lists the parameter for the site); no_hour (no file '
  'read covers the hour); no_file (no file of the site was read); no_site (none within the limits); no_reference '
  '(the stop place has no stop_place_weather_site row in that feed version); produced_later (p_as_of is before the '
  'value became known or its file was fetched, rule 5). value is null unless status is value or suspect.';

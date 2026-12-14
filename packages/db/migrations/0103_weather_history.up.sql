-- Weather per station, the hourly history (WP-12.6a, docs/signals.md sections 5 and 13): DWD hourly observations per
-- site and the snow depth of the day, each value with the pinned file it came from and the time it became known, DWD's
-- own periods of each parameter, and a read that gives a stop place its weather for an hour through the band site
-- first, then the nearest site, with the site, its role, distance and height difference beside every value.
CREATE TABLE weather_obs_file (
  file_id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id text NOT NULL REFERENCES source (source_id),
  product text NOT NULL,
  site_id integer NOT NULL,
  url text NOT NULL,
  sha256 text NOT NULL,
  bytes bigint NOT NULL,
  fetched_at timestamptz NOT NULL,
  member text NOT NULL,
  first_at timestamptz,
  last_at timestamptz,
  rows_in_file integer NOT NULL,
  missing_in_file integer NOT NULL,
  periods_listed boolean NOT NULL,
  produced_at timestamptz NOT NULL,
  producer text NOT NULL,
  CONSTRAINT weather_obs_file_url_sha256_key UNIQUE (url, sha256),
  CONSTRAINT weather_obs_file_product_known CHECK (
    product IN ('temperature', 'precipitation', 'gust', 'snow_depth')
  ),
  CONSTRAINT weather_obs_file_site_range CHECK (site_id BETWEEN 1 AND 99999),
  CONSTRAINT weather_obs_file_url_https CHECK (url ~ '^https://'),
  CONSTRAINT weather_obs_file_sha256_hex CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT weather_obs_file_bytes_positive CHECK (bytes > 0),
  CONSTRAINT weather_obs_file_member_product CHECK (member ~ '^produkt_[a-z_]+_[0-9]{8}_[0-9]{8}_[0-9]{5}\.txt$'),
  CONSTRAINT weather_obs_file_span CHECK (
    (first_at IS NULL) = (rows_in_file = 0) AND (last_at IS NULL) = (rows_in_file = 0) AND first_at <= last_at
  ),
  CONSTRAINT weather_obs_file_counts CHECK (rows_in_file >= 0 AND missing_in_file BETWEEN 0 AND rows_in_file),
  CONSTRAINT weather_obs_file_produced_after_fetch CHECK (produced_at >= fetched_at),
  CONSTRAINT weather_obs_file_producer_format CHECK (producer ~ '^[a-z][a-z.-]*@[0-9]+$')
);

CREATE INDEX weather_obs_file_site_idx ON weather_obs_file (site_id, product);

COMMENT ON TABLE weather_obs_file IS
  'One row per pinned DWD station file a loader read (gerlines-weather load-obs): product, site, URL, sha256, bytes '
  'and fetch time from the download manifest, the product member and its span, the rows and the missing values '
  '(-999) it holds, whether its Metadaten_Parameter listed the parameter periods, and when and by which producer it '
  'was first read. A file whose rows changed nothing still gets its row, as the proof that it was read.';

CREATE TABLE weather_obs_period (
  file_id integer NOT NULL REFERENCES weather_obs_file (file_id) ON DELETE CASCADE,
  first_date date NOT NULL,
  last_date date NOT NULL,
  CONSTRAINT weather_obs_period_pkey PRIMARY KEY (file_id, first_date),
  CONSTRAINT weather_obs_period_order CHECK (first_date <= last_date)
);

COMMENT ON TABLE weather_obs_period IS
  'The periods in which the site measured the file''s parameter (TT_TU, R1, FX_911 or SH_TAG), as DWD lists them in '
  'the Metadaten_Parameter member of the station zip, overlapping periods merged. A value outside every period of '
  'a file whose periods are listed reads as not_measured.';

CREATE TABLE weather_obs_hour (
  site_id integer NOT NULL,
  obs_hour timestamptz NOT NULL,
  temperature_c real,
  temperature_qn smallint,
  temperature_file_id integer REFERENCES weather_obs_file (file_id),
  temperature_produced_at timestamptz,
  precipitation_mm real,
  precipitation_qn smallint,
  precipitation_file_id integer REFERENCES weather_obs_file (file_id),
  precipitation_produced_at timestamptz,
  gust_m_s real,
  gust_qn smallint,
  gust_file_id integer REFERENCES weather_obs_file (file_id),
  gust_produced_at timestamptz,
  producer text NOT NULL,
  CONSTRAINT weather_obs_hour_pkey PRIMARY KEY (site_id, obs_hour),
  CONSTRAINT weather_obs_hour_site_range CHECK (site_id BETWEEN 1 AND 99999),
  CONSTRAINT weather_obs_hour_whole_hour CHECK (extract(epoch FROM obs_hour) % 3600 = 0),
  CONSTRAINT weather_obs_hour_from_a_file CHECK (
    num_nonnulls(temperature_file_id, precipitation_file_id, gust_file_id) > 0
  ),
  CONSTRAINT weather_obs_hour_temperature_from_file CHECK (
    (temperature_file_id IS NULL) = (temperature_produced_at IS NULL)
    AND (temperature_file_id IS NOT NULL OR (temperature_c IS NULL AND temperature_qn IS NULL))
  ),
  CONSTRAINT weather_obs_hour_precipitation_from_file CHECK (
    (precipitation_file_id IS NULL) = (precipitation_produced_at IS NULL)
    AND (precipitation_file_id IS NOT NULL OR (precipitation_mm IS NULL AND precipitation_qn IS NULL))
  ),
  CONSTRAINT weather_obs_hour_gust_from_file CHECK (
    (gust_file_id IS NULL) = (gust_produced_at IS NULL)
    AND (gust_file_id IS NOT NULL OR (gust_m_s IS NULL AND gust_qn IS NULL))
  ),
  CONSTRAINT weather_obs_hour_temperature_range CHECK (temperature_c BETWEEN -60 AND 50),
  CONSTRAINT weather_obs_hour_precipitation_range CHECK (precipitation_mm BETWEEN 0 AND 300),
  CONSTRAINT weather_obs_hour_gust_range CHECK (gust_m_s BETWEEN 0 AND 100),
  CONSTRAINT weather_obs_hour_quality_known CHECK (
    temperature_qn BETWEEN 1 AND 10 AND precipitation_qn BETWEEN 1 AND 10 AND gust_qn BETWEEN 1 AND 10
  ),
  CONSTRAINT weather_obs_hour_producer_format CHECK (producer ~ '^[a-z][a-z.-]*@[0-9]+$')
);

SELECT create_hypertable(
  'weather_obs_hour', by_range('obs_hour', INTERVAL '30 days'), create_default_indexes => false
);

ALTER TABLE weather_obs_hour SET (
  timescaledb.enable_columnstore,
  timescaledb.segmentby = 'site_id',
  timescaledb.orderby = 'obs_hour'
);
CALL add_columnstore_policy('weather_obs_hour', after => INTERVAL '45 days');

COMMENT ON TABLE weather_obs_hour IS
  'DWD hourly station observations, one row per site and hour. obs_hour is the end of the hour in UTC as DWD stamps '
  'it (MESS_DATUM): temperature_c is TT_TU, the instant at the end of the hour; precipitation_mm (R1) and gust_m_s '
  '(FX_911) cover the hour ending at the stamp. The _qn columns are the quality level DWD gives (QN_9, QN_8, QN_8). '
  'A value is null where the file marks it missing (-999) or where the loader refused it as outside the range checks '
  '(listed in its report); a product column whose _file_id is null was in no file read for that hour. Each product '
  'has its own file and its own _produced_at, the time its value became known here: a new value moves it, a new '
  'quality level alone does not, and the value it replaces is not kept (docs/signals.md rule 5). producer is the '
  'loader that last changed the row. The _file_id columns are tied to their product and site by the loader only, not '
  'by a key. Retention: the span of the stored train history on the laptop, 400 days on the server (section 13); no '
  'drop policy here.';

CREATE TABLE weather_obs_day (
  site_id integer NOT NULL,
  obs_date date NOT NULL,
  snow_depth_cm real,
  snow_depth_qn smallint,
  snow_depth_file_id integer NOT NULL REFERENCES weather_obs_file (file_id),
  snow_depth_produced_at timestamptz NOT NULL,
  producer text NOT NULL,
  CONSTRAINT weather_obs_day_pkey PRIMARY KEY (site_id, obs_date),
  CONSTRAINT weather_obs_day_site_range CHECK (site_id BETWEEN 1 AND 99999),
  CONSTRAINT weather_obs_day_snow_depth_range CHECK (snow_depth_cm BETWEEN 0 AND 1000),
  CONSTRAINT weather_obs_day_quality_known CHECK (snow_depth_qn BETWEEN 1 AND 10),
  CONSTRAINT weather_obs_day_producer_format CHECK (producer ~ '^[a-z][a-z.-]*@[0-9]+$')
);

COMMENT ON TABLE weather_obs_day IS
  'DWD daily station values, one row per site and date: snow_depth_cm is SH_TAG, the snow depth read once at the '
  '06 UTC term of obs_date (05:50 or 06:00 UTC by the site''s metadata), quality QN_6. It is a daily reading and is '
  'never spread over hours: weather_at_stop_place returns the latest reading at or before the hour asked, with its '
  'reading time.';

CREATE FUNCTION dwd_hour_stamps(p_day date, p_hour integer, p_zone text DEFAULT 'Europe/Berlin')
RETURNS SETOF timestamptz
LANGUAGE sql STABLE
AS $$
  SELECT u + interval '1 hour'
    FROM generate_series(
           ((p_day + make_time(p_hour, 0, 0)) AT TIME ZONE 'UTC') - interval '15 hours',
           ((p_day + make_time(p_hour, 0, 0)) AT TIME ZONE 'UTC') + interval '15 hours',
           interval '1 hour') AS u
   WHERE (u AT TIME ZONE p_zone) = p_day + make_time(p_hour, 0, 0)
   ORDER BY 1
$$;

COMMENT ON FUNCTION dwd_hour_stamps(date, integer, text) IS
  'The DWD hour stamps (the end of the hour in UTC) of the local hour that starts at p_hour:00 on p_day in p_zone: '
  'none when the clock skips that hour (2026-03-29 02 in Europe/Berlin), two when it repeats (2025-10-26 02).';

CREATE FUNCTION weather_at_stop_place(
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

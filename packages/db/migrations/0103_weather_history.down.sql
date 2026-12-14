DROP FUNCTION weather_at_stop_place(integer, uuid, timestamptz, timestamptz);
DROP FUNCTION dwd_hour_stamps(date, integer, text);
DROP TABLE weather_obs_day;
CALL remove_columnstore_policy('weather_obs_hour', if_exists => true);
DROP TABLE weather_obs_hour;
DROP TABLE weather_obs_period;
DROP TABLE weather_obs_file;

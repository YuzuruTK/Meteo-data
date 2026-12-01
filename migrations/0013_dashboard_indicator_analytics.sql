-- 0013_dashboard_indicator_analytics
-- Expand the current-state read model and add compact sufficient statistics
-- for exact Pearson coefficients and local-hour solar/UV profiles.

ALTER TABLE latest_weather_observations ADD COLUMN solar_radiation REAL;
ALTER TABLE latest_weather_observations ADD COLUMN pressure REAL;
ALTER TABLE latest_weather_observations ADD COLUMN wind_speed REAL;
ALTER TABLE latest_weather_observations ADD COLUMN wind_direction REAL;
ALTER TABLE latest_weather_observations ADD COLUMN wind_gust REAL;
ALTER TABLE latest_weather_observations ADD COLUMN precipitation_total REAL;
ALTER TABLE latest_weather_observations ADD COLUMN uv_index REAL;
ALTER TABLE latest_weather_observations ADD COLUMN cloud_cover REAL;
ALTER TABLE latest_weather_observations ADD COLUMN visibility REAL;

UPDATE latest_weather_observations AS l
SET
  solar_radiation = (SELECT o.solar_radiation FROM weather_observations o WHERE o.location_id = l.location_id AND o.observed_at = l.observed_at LIMIT 1),
  pressure = (SELECT o.pressure FROM weather_observations o WHERE o.location_id = l.location_id AND o.observed_at = l.observed_at LIMIT 1),
  wind_speed = (SELECT o.wind_speed FROM weather_observations o WHERE o.location_id = l.location_id AND o.observed_at = l.observed_at LIMIT 1),
  wind_direction = (SELECT o.wind_direction FROM weather_observations o WHERE o.location_id = l.location_id AND o.observed_at = l.observed_at LIMIT 1),
  wind_gust = (SELECT o.wind_gust FROM weather_observations o WHERE o.location_id = l.location_id AND o.observed_at = l.observed_at LIMIT 1),
  precipitation_total = (SELECT o.precipitation_total FROM weather_observations o WHERE o.location_id = l.location_id AND o.observed_at = l.observed_at LIMIT 1),
  uv_index = (SELECT o.uv_index FROM weather_observations o WHERE o.location_id = l.location_id AND o.observed_at = l.observed_at LIMIT 1),
  cloud_cover = (SELECT o.cloud_cover FROM weather_observations o WHERE o.location_id = l.location_id AND o.observed_at = l.observed_at LIMIT 1),
  visibility = (SELECT o.visibility FROM weather_observations o WHERE o.location_id = l.location_id AND o.observed_at = l.observed_at LIMIT 1);

-- Hourly sums/counts for profiles and pairwise sums required to reproduce
-- Pearson over the original paired observations.
ALTER TABLE weather_observations_hourly ADD COLUMN solar_radiation_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_radiation_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN uv_index_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN uv_index_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_uv_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_uv_x_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_uv_y_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_uv_x2_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_uv_y2_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_uv_xy_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_temperature_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_temperature_x_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_temperature_y_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_temperature_x2_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_temperature_y2_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_temperature_xy_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_humidity_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_humidity_x_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_humidity_y_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_humidity_x2_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_humidity_y2_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_hourly ADD COLUMN solar_humidity_xy_sum REAL NOT NULL DEFAULT 0;

ALTER TABLE weather_observations_daily ADD COLUMN solar_radiation_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_radiation_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN uv_index_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN uv_index_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_uv_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_uv_x_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_uv_y_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_uv_x2_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_uv_y2_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_uv_xy_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_temperature_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_temperature_x_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_temperature_y_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_temperature_x2_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_temperature_y2_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_temperature_xy_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_humidity_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_humidity_x_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_humidity_y_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_humidity_x2_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_humidity_y2_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_humidity_xy_sum REAL NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN available_hour_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE weather_observations_daily ADD COLUMN solar_hourly_profile_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE weather_observations_daily ADD COLUMN uv_hourly_profile_json TEXT NOT NULL DEFAULT '[]';

-- Backfill the most recent 35 days only. Starting from the locations table
-- bounds every raw-data access by the (location_id, observed_at) index.
WITH hourly_analytics AS (
  SELECT
    o.location_id,
    strftime('%Y-%m-%d %H:00', o.observed_at) AS hour,
    COUNT(o.solar_radiation) AS solar_radiation_count,
    COALESCE(SUM(o.solar_radiation), 0) AS solar_radiation_sum,
    COUNT(o.uv_index) AS uv_index_count,
    COALESCE(SUM(o.uv_index), 0) AS uv_index_sum,
    COUNT(CASE WHEN o.solar_radiation IS NOT NULL AND o.uv_index IS NOT NULL THEN 1 END) AS solar_uv_count,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.uv_index IS NOT NULL THEN o.solar_radiation ELSE 0 END), 0) AS solar_uv_x_sum,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.uv_index IS NOT NULL THEN o.uv_index ELSE 0 END), 0) AS solar_uv_y_sum,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.uv_index IS NOT NULL THEN o.solar_radiation * o.solar_radiation ELSE 0 END), 0) AS solar_uv_x2_sum,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.uv_index IS NOT NULL THEN o.uv_index * o.uv_index ELSE 0 END), 0) AS solar_uv_y2_sum,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.uv_index IS NOT NULL THEN o.solar_radiation * o.uv_index ELSE 0 END), 0) AS solar_uv_xy_sum,
    COUNT(CASE WHEN o.solar_radiation IS NOT NULL AND o.temperature IS NOT NULL THEN 1 END) AS solar_temperature_count,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.temperature IS NOT NULL THEN o.solar_radiation ELSE 0 END), 0) AS solar_temperature_x_sum,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.temperature IS NOT NULL THEN o.temperature ELSE 0 END), 0) AS solar_temperature_y_sum,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.temperature IS NOT NULL THEN o.solar_radiation * o.solar_radiation ELSE 0 END), 0) AS solar_temperature_x2_sum,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.temperature IS NOT NULL THEN o.temperature * o.temperature ELSE 0 END), 0) AS solar_temperature_y2_sum,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.temperature IS NOT NULL THEN o.solar_radiation * o.temperature ELSE 0 END), 0) AS solar_temperature_xy_sum,
    COUNT(CASE WHEN o.solar_radiation IS NOT NULL AND o.humidity IS NOT NULL THEN 1 END) AS solar_humidity_count,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.humidity IS NOT NULL THEN o.solar_radiation ELSE 0 END), 0) AS solar_humidity_x_sum,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.humidity IS NOT NULL THEN o.humidity ELSE 0 END), 0) AS solar_humidity_y_sum,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.humidity IS NOT NULL THEN o.solar_radiation * o.solar_radiation ELSE 0 END), 0) AS solar_humidity_x2_sum,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.humidity IS NOT NULL THEN o.humidity * o.humidity ELSE 0 END), 0) AS solar_humidity_y2_sum,
    COALESCE(SUM(CASE WHEN o.solar_radiation IS NOT NULL AND o.humidity IS NOT NULL THEN o.solar_radiation * o.humidity ELSE 0 END), 0) AS solar_humidity_xy_sum
  FROM weather_locations wl
  JOIN weather_observations o
    ON o.location_id = wl.id
   AND o.observed_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-35 days')
  GROUP BY o.location_id, hour
)
UPDATE weather_observations_hourly AS h
SET
  solar_radiation_count = a.solar_radiation_count,
  solar_radiation_sum = a.solar_radiation_sum,
  uv_index_count = a.uv_index_count,
  uv_index_sum = a.uv_index_sum,
  solar_uv_count = a.solar_uv_count,
  solar_uv_x_sum = a.solar_uv_x_sum,
  solar_uv_y_sum = a.solar_uv_y_sum,
  solar_uv_x2_sum = a.solar_uv_x2_sum,
  solar_uv_y2_sum = a.solar_uv_y2_sum,
  solar_uv_xy_sum = a.solar_uv_xy_sum,
  solar_temperature_count = a.solar_temperature_count,
  solar_temperature_x_sum = a.solar_temperature_x_sum,
  solar_temperature_y_sum = a.solar_temperature_y_sum,
  solar_temperature_x2_sum = a.solar_temperature_x2_sum,
  solar_temperature_y2_sum = a.solar_temperature_y2_sum,
  solar_temperature_xy_sum = a.solar_temperature_xy_sum,
  solar_humidity_count = a.solar_humidity_count,
  solar_humidity_x_sum = a.solar_humidity_x_sum,
  solar_humidity_y_sum = a.solar_humidity_y_sum,
  solar_humidity_x2_sum = a.solar_humidity_x2_sum,
  solar_humidity_y2_sum = a.solar_humidity_y2_sum,
  solar_humidity_xy_sum = a.solar_humidity_xy_sum
FROM hourly_analytics a
WHERE h.location_id = a.location_id AND h.hour = a.hour;

WITH daily_analytics AS (
  SELECT
    location_id,
    substr(hour, 1, 10) AS day,
    SUM(solar_radiation_count) AS solar_radiation_count,
    SUM(solar_radiation_sum) AS solar_radiation_sum,
    SUM(uv_index_count) AS uv_index_count,
    SUM(uv_index_sum) AS uv_index_sum,
    SUM(solar_uv_count) AS solar_uv_count,
    SUM(solar_uv_x_sum) AS solar_uv_x_sum,
    SUM(solar_uv_y_sum) AS solar_uv_y_sum,
    SUM(solar_uv_x2_sum) AS solar_uv_x2_sum,
    SUM(solar_uv_y2_sum) AS solar_uv_y2_sum,
    SUM(solar_uv_xy_sum) AS solar_uv_xy_sum,
    SUM(solar_temperature_count) AS solar_temperature_count,
    SUM(solar_temperature_x_sum) AS solar_temperature_x_sum,
    SUM(solar_temperature_y_sum) AS solar_temperature_y_sum,
    SUM(solar_temperature_x2_sum) AS solar_temperature_x2_sum,
    SUM(solar_temperature_y2_sum) AS solar_temperature_y2_sum,
    SUM(solar_temperature_xy_sum) AS solar_temperature_xy_sum,
    SUM(solar_humidity_count) AS solar_humidity_count,
    SUM(solar_humidity_x_sum) AS solar_humidity_x_sum,
    SUM(solar_humidity_y_sum) AS solar_humidity_y_sum,
    SUM(solar_humidity_x2_sum) AS solar_humidity_x2_sum,
    SUM(solar_humidity_y2_sum) AS solar_humidity_y2_sum,
    SUM(solar_humidity_xy_sum) AS solar_humidity_xy_sum,
    SUM(CASE WHEN observation_count > 0 THEN 1 ELSE 0 END) AS available_hour_count
  FROM weather_observations_hourly
  WHERE hour >= strftime('%Y-%m-%d %H:00', 'now', '-35 days')
  GROUP BY location_id, day
)
UPDATE weather_observations_daily AS d
SET
  solar_radiation_count = a.solar_radiation_count,
  solar_radiation_sum = a.solar_radiation_sum,
  uv_index_count = a.uv_index_count,
  uv_index_sum = a.uv_index_sum,
  solar_uv_count = a.solar_uv_count,
  solar_uv_x_sum = a.solar_uv_x_sum,
  solar_uv_y_sum = a.solar_uv_y_sum,
  solar_uv_x2_sum = a.solar_uv_x2_sum,
  solar_uv_y2_sum = a.solar_uv_y2_sum,
  solar_uv_xy_sum = a.solar_uv_xy_sum,
  solar_temperature_count = a.solar_temperature_count,
  solar_temperature_x_sum = a.solar_temperature_x_sum,
  solar_temperature_y_sum = a.solar_temperature_y_sum,
  solar_temperature_x2_sum = a.solar_temperature_x2_sum,
  solar_temperature_y2_sum = a.solar_temperature_y2_sum,
  solar_temperature_xy_sum = a.solar_temperature_xy_sum,
  solar_humidity_count = a.solar_humidity_count,
  solar_humidity_x_sum = a.solar_humidity_x_sum,
  solar_humidity_y_sum = a.solar_humidity_y_sum,
  solar_humidity_x2_sum = a.solar_humidity_x2_sum,
  solar_humidity_y2_sum = a.solar_humidity_y2_sum,
  solar_humidity_xy_sum = a.solar_humidity_xy_sum,
  available_hour_count = a.available_hour_count
FROM daily_analytics a
WHERE d.location_id = a.location_id AND d.day = a.day;

UPDATE weather_observations_daily AS d
SET
  solar_hourly_profile_json = (
    SELECT json_group_array(json_object(
      'hour', CAST(strftime('%H', h.hour, '-3 hours') AS INTEGER),
      'sum', h.solar_radiation_sum,
      'count', h.solar_radiation_count
    ))
    FROM weather_observations_hourly h
    WHERE h.location_id = d.location_id
      AND h.hour >= d.day || ' 00:00'
      AND h.hour < date(d.day, '+1 day') || ' 00:00'
  ),
  uv_hourly_profile_json = (
    SELECT json_group_array(json_object(
      'hour', CAST(strftime('%H', h.hour, '-3 hours') AS INTEGER),
      'sum', h.uv_index_sum,
      'count', h.uv_index_count
    ))
    FROM weather_observations_hourly h
    WHERE h.location_id = d.location_id
      AND h.hour >= d.day || ' 00:00'
      AND h.hour < date(d.day, '+1 day') || ' 00:00'
  )
WHERE d.day >= date('now', '-35 days');

CREATE TABLE IF NOT EXISTS dashboard_metrics_cache (
  cache_key TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dashboard_metrics_cache_expiry
ON dashboard_metrics_cache(expires_at);

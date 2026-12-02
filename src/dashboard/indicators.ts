import type { D1Database } from "@cloudflare/workers-types";

export const INDICATOR_WINDOW_DAYS = 30;
export const INDICATOR_CACHE_TTL_SECONDS = 15 * 60;

export interface DailyIndicatorRow {
  station_id: string;
  station_name: string;
  source_id: string;
  day: string;
  observation_count: number;
  available_hour_count: number;
  solar_radiation_max: number | null;
  uv_index_max: number | null;
  solar_radiation_count: number;
  uv_index_count: number;
  solar_uv_count: number;
  solar_uv_x_sum: number;
  solar_uv_y_sum: number;
  solar_uv_x2_sum: number;
  solar_uv_y2_sum: number;
  solar_uv_xy_sum: number;
  solar_temperature_count: number;
  solar_temperature_x_sum: number;
  solar_temperature_y_sum: number;
  solar_temperature_x2_sum: number;
  solar_temperature_y2_sum: number;
  solar_temperature_xy_sum: number;
  solar_humidity_count: number;
  solar_humidity_x_sum: number;
  solar_humidity_y_sum: number;
  solar_humidity_x2_sum: number;
  solar_humidity_y2_sum: number;
  solar_humidity_xy_sum: number;
  solar_hourly_profile_json: string;
  uv_hourly_profile_json: string;
}

export interface StationAvailabilityRow {
  station_id: string;
  created_at: string;
  available_hours: number;
  total_hours: number;
}

export interface DailyIndicatorResponse {
  rows: DailyIndicatorRow[];
  availability: StationAvailabilityRow[];
  generated_at: string;
  range: { days: number; start_day: string; end_day: string };
  cache_ttl_seconds: number;
}

interface CachedPayload {
  payload: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Read the last 30 completed UTC days from the permanent daily read model.
 * The response is bounded to 30 rows per configured station and cached in D1.
 * Pearson pairwise sufficient statistics are combined by the client without
 * loading historical observations.
 */
export async function getDailyIndicators(
  db: D1Database,
  now: Date = new Date(),
): Promise<DailyIndicatorResponse> {
  const nowIso = now.toISOString();
  const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const endDay = utcDay(new Date(todayStart - DAY_MS));
  const startDay = utcDay(new Date(todayStart - INDICATOR_WINDOW_DAYS * DAY_MS));
  const cacheKey = `indicators:v3:${startDay}:${endDay}:America-Sao_Paulo`;

  const cached = await db.prepare(
    `SELECT payload FROM dashboard_metrics_cache
     WHERE cache_key = ? AND expires_at > ?`,
  ).bind(cacheKey, nowIso).first<CachedPayload>();

  if (cached?.payload) {
    try {
      return JSON.parse(cached.payload) as DailyIndicatorResponse;
    } catch {
      // Invalid cache entries are recomputed from the daily read model.
    }
  }

  const result = await db.prepare(
    `SELECT
       d.location_id AS station_id,
       wl.name AS station_name,
       wl.source_id AS source_id,
       d.day,
       d.observation_count,
       d.available_hour_count,
       d.solar_radiation_max,
       d.uv_index_max,
       d.solar_radiation_count,
       d.uv_index_count,
       d.solar_uv_count, d.solar_uv_x_sum, d.solar_uv_y_sum,
       d.solar_uv_x2_sum, d.solar_uv_y2_sum, d.solar_uv_xy_sum,
       d.solar_temperature_count, d.solar_temperature_x_sum, d.solar_temperature_y_sum,
       d.solar_temperature_x2_sum, d.solar_temperature_y2_sum, d.solar_temperature_xy_sum,
       d.solar_humidity_count, d.solar_humidity_x_sum, d.solar_humidity_y_sum,
       d.solar_humidity_x2_sum, d.solar_humidity_y2_sum, d.solar_humidity_xy_sum,
       d.solar_hourly_profile_json, d.uv_hourly_profile_json
     FROM weather_observations_daily d
     JOIN weather_locations wl ON wl.id = d.location_id
     WHERE d.day >= ? AND d.day <= ?
     ORDER BY d.day ASC, wl.name ASC`,
  ).bind(startDay, endDay).all<DailyIndicatorRow>();

  const availabilityResult = await db.prepare(
    `SELECT
       wl.id AS station_id,
       wl.created_at,
       COALESCE(SUM(d.available_hour_count), 0) AS available_hours,
       MAX(0, CAST((julianday(?) - julianday(wl.created_at)) * 24 AS INTEGER)) AS total_hours
     FROM weather_locations wl
     LEFT JOIN weather_observations_daily d
       ON d.location_id = wl.id
      AND d.day >= substr(wl.created_at, 1, 10)
      AND d.day <= ?
     GROUP BY wl.id, wl.created_at`,
  ).bind(new Date(todayStart).toISOString(), endDay).all<StationAvailabilityRow>();

  const payload: DailyIndicatorResponse = {
    rows: result.results ?? [],
    availability: availabilityResult.results ?? [],
    generated_at: nowIso,
    range: { days: INDICATOR_WINDOW_DAYS, start_day: startDay, end_day: endDay },
    cache_ttl_seconds: INDICATOR_CACHE_TTL_SECONDS,
  };
  const expiresAt = new Date(now.getTime() + INDICATOR_CACHE_TTL_SECONDS * 1000).toISOString();

  await db.prepare(
    `INSERT INTO dashboard_metrics_cache (cache_key, payload, generated_at, expires_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(cache_key) DO UPDATE SET
       payload = excluded.payload,
       generated_at = excluded.generated_at,
       expires_at = excluded.expires_at`,
  ).bind(cacheKey, JSON.stringify(payload), nowIso, expiresAt).run();

  await db.prepare(
    "DELETE FROM dashboard_metrics_cache WHERE expires_at <= ?",
  ).bind(nowIso).run();

  return payload;
}

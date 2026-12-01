import type { D1Database } from "@cloudflare/workers-types";

/** Latest persisted observation for one configured station. */
export interface DashboardSummaryRow {
  location_id: string;
  source_id: string;
  station_name: string;
  observed_at: string;
  temperature: number | null;
  solar_radiation: number | null;
  humidity: number | null;
  pressure: number | null;
  wind_speed: number | null;
  wind_direction: number | null;
  wind_gust: number | null;
  precipitation_rate: number | null;
  precipitation_total: number | null;
  uv_index: number | null;
  cloud_cover: number | null;
  visibility: number | null;
  updated_at: string;
}

/**
 * Read the single current-state materialization. The collector updates
 * latest_weather_observations after each successful collection, and the
 * table's timestamp guard prevents older delayed responses replacing newer
 * readings. This query is bounded by configured station count.
 */
export async function getDashboardSummaries(
  db: D1Database,
): Promise<DashboardSummaryRow[]> {
  const result = await db
    .prepare(
      `SELECT
         l.location_id, wl.source_id, wl.name AS station_name, l.observed_at,
         l.temperature, l.solar_radiation, l.humidity, l.pressure,
         l.wind_speed, l.wind_direction, l.wind_gust,
         l.precipitation_rate, l.precipitation_total,
         l.uv_index, l.cloud_cover, l.visibility, l.updated_at
       FROM latest_weather_observations l
       JOIN weather_locations wl ON wl.id = l.location_id
       ORDER BY wl.name ASC`,
    )
    .all<DashboardSummaryRow>();
  return result.results ?? [];
}

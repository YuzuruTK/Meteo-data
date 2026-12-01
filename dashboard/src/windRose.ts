import type { AggregateRow } from "./types";
export const WIND_DIRECTIONS = ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"];
export const WIND_SPEED_BANDS = [
  { name: "0–5 km/h", min: 0, max: 5 },
  { name: "5–20 km/h", min: 5, max: 20 },
  { name: "20–40 km/h", min: 20, max: 40 },
  { name: "40+ km/h", min: 40, max: Infinity },
] as const;
export function buildWindRoseCounts(rows: AggregateRow[], stationIds: string[]): number[][] {
  const selected = new Set(stationIds);
  const counts = WIND_SPEED_BANDS.map(() => WIND_DIRECTIONS.map(() => 0));
  for (const row of rows) {
    if (!selected.has(row.station_id) || row.wind_direction_avg === null || row.wind_speed_avg === null) continue;
    const direction = Math.round((((row.wind_direction_avg % 360) + 360) % 360) / 22.5) % 16;
    const band = WIND_SPEED_BANDS.findIndex((entry) => row.wind_speed_avg! >= entry.min && row.wind_speed_avg! < entry.max);
    if (band >= 0) counts[band]![direction] += 1;
  }
  return counts;
}

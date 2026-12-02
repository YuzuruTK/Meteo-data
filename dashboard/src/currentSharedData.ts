import type { CurrentSummary } from "./types";

export interface SharedMetricStats {
  key: string;
  label: string;
  unit: string;
  decimals: number;
  count: number;
  average: number;
  minimum: number;
  maximum: number;
}

export interface SharedSourceStats {
  sourceId: string;
  stationCount: number;
  metrics: SharedMetricStats[];
}

const METRICS = [
  { key: "temperature", label: "Temperature", unit: "°C", decimals: 1 },
  { key: "humidity", label: "Humidity", unit: "%", decimals: 0 },
  { key: "pressure", label: "Pressure", unit: "hPa", decimals: 1 },
  { key: "solar_radiation", label: "Solar radiation", unit: "W/m²", decimals: 0 },
  { key: "wind_speed", label: "Wind speed", unit: "km/h", decimals: 1 },
  { key: "wind_gust", label: "Wind gust", unit: "km/h", decimals: 1 },
  { key: "precipitation_rate", label: "Precipitation rate", unit: "mm/h", decimals: 1 },
  { key: "uv_index", label: "UV index", unit: "", decimals: 1 },
] as const;

/**
 * Summarize variables shared by at least two visible station readings.
 * Sources are kept separate so unlike measurement systems are never mixed.
 */
export function buildSharedSourceStats(
  summaries: CurrentSummary[],
  visibleSourceIds: ReadonlySet<string>,
  visibleStationIds: ReadonlySet<string>,
): SharedSourceStats[] {
  const groups = new Map<string, CurrentSummary[]>();
  for (const summary of summaries) {
    if (!visibleSourceIds.has(summary.source_id) || !visibleStationIds.has(summary.location_id)) continue;
    const group = groups.get(summary.source_id) ?? [];
    group.push(summary);
    groups.set(summary.source_id, group);
  }

  return Array.from(groups, ([sourceId, rows]) => {
    const metrics: SharedMetricStats[] = [];
    for (const metric of METRICS) {
      const values = rows
        .map((row) => row[metric.key])
        .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
      if (values.length < 2) continue;
      metrics.push({
        ...metric,
        count: values.length,
        average: values.reduce((sum, value) => sum + value, 0) / values.length,
        minimum: Math.min(...values),
        maximum: Math.max(...values),
      });
    }
    return { sourceId, stationCount: rows.length, metrics };
  }).filter((group) => group.metrics.length > 0);
}

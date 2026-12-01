import type { D1Database } from "@cloudflare/workers-types";

/**
 * Aggregation module: computes hourly average observations per station from
 * the D1 database.
 *
 * READ-PATH OPTIMIZATION (perf/read-path-rollup-tables):
 *
 * Both queries previously aggregated the raw `weather_observations` table
 * with a non-sargable `datetime(observed_at)` predicate, forcing a full
 * table scan (~15.4k+ rows) on every request — see
 * docs/performance-rollups-analysis.md §3 (hotspots C2 and H1).
 *
 * They now read from the materialized tables maintained by the collector:
 *   - `getHourlyAverages()`  → `weather_observations_hourly`  (~rows read:
 *     stations × hours instead of the full raw history)
 *   - `getStations()`        → `latest_weather_observations`  (one row per
 *     station instead of a full raw-history scan)
 *
 * Rollup generation (src/db/rollups.ts) and the schema are unchanged.
 */

/** All numeric meteorological columns that can be aggregated. */
export const AGGREGATE_COLUMNS = [
  "temperature",
  "solar_radiation",
  "humidity",
  "pressure",
  "wind_speed",
  "wind_direction",
  "wind_gust",
  "precipitation_rate",
  "precipitation_total",
  "uv_index",
  "cloud_cover",
  "visibility",
] as const;

export type AggregateColumn = (typeof AGGREGATE_COLUMNS)[number];

/** One hourly-average row for a single station. */
export interface HourlyAverageRow {
  station_id: string;
  station_name: string;
  /** Hour bucket label, e.g. "2025-01-01 14:00". */
  hour: string;
  /** Number of raw observations aggregated into this bucket. */
  observation_count: number;
  temperature_avg: number | null;
  temperature_min: number | null;
  temperature_max: number | null;
  solar_radiation_avg: number | null;
  solar_radiation_min: number | null;
  solar_radiation_max: number | null;
  humidity_avg: number | null;
  humidity_min: number | null;
  humidity_max: number | null;
  pressure_avg: number | null;
  wind_speed_avg: number | null;
  wind_direction_avg: number | null;
  wind_gust_avg: number | null;
  precipitation_rate_avg: number | null;
  precipitation_total_avg: number | null;
  uv_index_avg: number | null;
  uv_index_max: number | null;
  cloud_cover_avg: number | null;
  visibility_avg: number | null;
}

export interface AggregationOptions {
  hours?: number;
  start?: string;
  end?: string;
  station?: string;
  stations?: string[];
}

/** One cumulative precipitation reading from the raw observation table. */
export interface PrecipitationSampleRow {
  station_id: string;
  source_id: string;
  observed_at: string;
  precipitation_total: number | null;
}

export interface PrecipitationSamplesOptions {
  hours?: number;
  start?: string;
  end?: string;
  station?: string;
  stations?: string[];
}

/** Clamp the rolling window to the same bounds used by the aggregate route. */
export function clampAggregationHours(hours: number | undefined): number {
  return Math.max(1, Math.min(24 * 30, Math.floor(hours ?? 24)));
}

function stationWhere(
  column: string,
  opts: { station?: string; stations?: string[] },
  bindings: string[],
): string {
  if (opts.stations) {
    if (opts.stations.length === 0) return "0 = 1";
    bindings.push(...opts.stations);
    return `${column} IN (${opts.stations.map(() => "?").join(", ")})`;
  }
  if (opts.station) {
    bindings.push(opts.station);
    return `${column} = ?`;
  }
  return "1 = 1";
}

export interface StationRow {
  id: string;
  source_id: string;
  name: string;
  /** ISO-8601 timestamp of the most recent observation for this station. */
  last_observed_at: string | null;
  /** True when the most recent observation is older than the stale threshold. */
  stale: boolean;
}

/**
 * Compute hourly average per variable, grouped by station and hour.
 *
 * Reads the materialized `weather_observations_hourly` rollup (maintained by
 * the collector after each collection cycle, see src/db/rollups.ts) instead
 * of scanning raw observations. The window filter compares the `hour` column
 * directly against `strftime('%Y-%m-%d %H:00', ...)` output — same text
 * format, sargable on `idx_obs_hourly_hour`.
 *
 * `precipitation_total_avg` is derived as
 * `precipitation_total_sum / observation_count`, matching the raw
 * `AVG(precipitation_total)` semantics when the value is present in every
 * observation of the bucket. If some bucket rows lack `precipitation_total`,
 * this differs slightly from a raw AVG, which ignores NULL rows — a
 * documented, accepted trade-off of the rollup schema (see
 * docs/performance-rollups-analysis.md §4.4).
 */
export async function getHourlyAverages(
  db: D1Database,
  opts: AggregationOptions = {},
): Promise<HourlyAverageRow[]> {
  const hoursClamped = clampAggregationHours(opts.hours);

  const bindings: string[] = [];
  const where: string[] = [];
  if (opts.start && opts.end) {
    const startDate = new Date(opts.start);
    const endDate = new Date(opts.end);
    startDate.setUTCMinutes(0, 0, 0);
    if (endDate.getUTCMinutes() || endDate.getUTCSeconds() || endDate.getUTCMilliseconds()) endDate.setUTCHours(endDate.getUTCHours() + 1);
    endDate.setUTCMinutes(0, 0, 0);
    where.push("h.hour >= ? AND h.hour < ?");
    bindings.push(`${startDate.toISOString().slice(0,13).replace("T"," ")}:00`, `${endDate.toISOString().slice(0,13).replace("T"," ")}:00`);
  } else {
    where.push(`h.hour >= strftime('%Y-%m-%d %H:00', 'now', '-${hoursClamped} hours')`);
  }
  where.push(stationWhere("h.location_id", opts, bindings));

  const sql = `
    SELECT
      h.location_id AS station_id,
      wl.name AS station_name,
      h.hour,
      h.observation_count AS observation_count,
      h.temperature_avg AS temperature_avg,
      h.temperature_min AS temperature_min,
      h.temperature_max AS temperature_max,
      h.solar_radiation_avg AS solar_radiation_avg,
      h.solar_radiation_min AS solar_radiation_min,
      h.solar_radiation_max AS solar_radiation_max,
      h.humidity_avg AS humidity_avg,
      h.humidity_min AS humidity_min,
      h.humidity_max AS humidity_max,
      h.pressure_avg AS pressure_avg,
      h.wind_speed_avg AS wind_speed_avg,
      h.wind_direction_avg AS wind_direction_avg,
      h.wind_gust_avg AS wind_gust_avg,
      h.precipitation_rate_avg AS precipitation_rate_avg,
      CASE WHEN h.observation_count = 0 THEN NULL
           ELSE h.precipitation_total_sum / h.observation_count
      END AS precipitation_total_avg,
      h.uv_index_avg AS uv_index_avg,
      h.uv_index_max AS uv_index_max,
      h.cloud_cover_avg AS cloud_cover_avg,
      h.visibility_avg AS visibility_avg
    FROM weather_observations_hourly h
    JOIN weather_locations wl ON wl.id = h.location_id
    WHERE ${where.join(" AND ")}
    ORDER BY h.hour ASC, station_name ASC
  `;

  const stmt = db.prepare(sql);
  const result = bindings.length > 0 ? stmt.bind(...bindings) : stmt;
  return result.all<HourlyAverageRow>().then((r) => r.results ?? []);
}

/**
 * Read high-resolution observations for short chart windows. The API limits
 * this indexed raw-table path to 48 hours; longer periods use hourly rollups.
 */
export async function getRecentObservations(db: D1Database, opts: AggregationOptions = {}): Promise<HourlyAverageRow[]> {
  if (opts.stations && opts.stations.length === 0) return [];
  let resolved = opts;
  if (!opts.station && !opts.stations) {
    const locations = await db.prepare("SELECT id FROM weather_locations ORDER BY id ASC").all<{id:string}>();
    const ids = (locations.results ?? []).map((row) => row.id);
    if (!ids.length) return [];
    resolved = {...opts,stations:ids};
  }
  const hours = clampAggregationHours(resolved.hours);
  const end = resolved.end ? new Date(resolved.end) : new Date();
  const start = resolved.start ? new Date(resolved.start) : new Date(end.getTime()-hours*3_600_000);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end<=start) return [];
  const bindings:string[]=[];
  const filter=stationWhere("o.location_id",resolved,bindings);
  bindings.push(start.toISOString(),end.toISOString());
  const sql=`
    SELECT o.location_id AS station_id, wl.name AS station_name,
      strftime('%Y-%m-%d %H:%M',o.observed_at) AS hour, 1 AS observation_count,
      o.temperature AS temperature_avg,o.temperature AS temperature_min,o.temperature AS temperature_max,
      o.solar_radiation AS solar_radiation_avg,o.solar_radiation AS solar_radiation_min,o.solar_radiation AS solar_radiation_max,
      o.humidity AS humidity_avg,o.humidity AS humidity_min,o.humidity AS humidity_max,
      o.pressure AS pressure_avg,o.wind_speed AS wind_speed_avg,o.wind_direction AS wind_direction_avg,
      o.wind_gust AS wind_gust_avg,o.precipitation_rate AS precipitation_rate_avg,
      o.precipitation_total AS precipitation_total_avg,o.uv_index AS uv_index_avg,o.uv_index AS uv_index_max,
      o.cloud_cover AS cloud_cover_avg,o.visibility AS visibility_avg
    FROM weather_observations o JOIN weather_locations wl ON wl.id=o.location_id
    WHERE ${filter} AND o.observed_at>=? AND o.observed_at<?
    ORDER BY o.observed_at ASC,o.location_id ASC
  `;
  const stmt=db.prepare(sql);const result=bindings.length?stmt.bind(...bindings):stmt;
  return result.all<HourlyAverageRow>().then(r=>r.results??[]);
}

/**
 * Read the cumulative precipitation readings needed to derive a per-station
 * accumulation for the selected rolling window.
 *
 * Weather.com's `precipTotal` is a cumulative gauge reading, so a period total
 * must be derived from adjacent positive differences rather than by summing
 * the hourly `precipitation_total_avg` values. One sample at or immediately
 * before the window start is retained as the baseline.
 *
 * Both the station filter and the lower time bound are sargable on
 * `idx_weather_observations_location_time`. A one-hour lookback is enough to
 * find the boundary sample at the production 5-minute cadence; if no sample
 * exists within that hour, the data is already too sparse for a trustworthy
 * comparison.
 *
 * The caller compares `now` with the same `hours` value supplied to the
 * aggregate query. Only source-agnostic raw readings are returned; whether
 * they have cumulative semantics is decided by the caller, because Open-Meteo
 * stores a per-interval amount in the same canonical column.
 */
export async function getPrecipitationSamples(
  db: D1Database,
  opts: PrecipitationSamplesOptions = {},
): Promise<PrecipitationSampleRow[]> {
  if (opts.stations && opts.stations.length === 0) return [];

  // The dashboard's "all stations" state sends no station filter. Resolve the
  // configured ids so the raw query still starts with location_id and can use
  // idx_weather_observations_location_time instead of scanning all history.
  let resolved = opts;
  if (!opts.station && !opts.stations) {
    const locations = await db
      .prepare("SELECT id FROM weather_locations ORDER BY id ASC")
      .all<{ id: string }>();
    const ids = (locations.results ?? []).map((row) => row.id);
    if (ids.length === 0) return [];
    resolved = { ...opts, stations: ids };
  }

  const hoursClamped = clampAggregationHours(resolved.hours);
  const now = Date.now();
  const cutoff = resolved.start ? new Date(resolved.start) : new Date(now-hoursClamped*3_600_000);
  if (!resolved.start) cutoff.setUTCMinutes(0,0,0);
  const cutoffIso = cutoff.toISOString();
  const endIso = resolved.end ? new Date(resolved.end).toISOString() : new Date(now).toISOString();
  const lookbackIso = new Date(cutoff.getTime()-3_600_000).toISOString();
  const bindings:string[]=[];
  const where=stationWhere("location_id",resolved,bindings);
  bindings.push(lookbackIso,endIso);

  const sql = `
    SELECT
      location_id AS station_id,
      source_id,
      observed_at,
      precipitation_total
    FROM weather_observations
    WHERE ${where}
      AND observed_at > ?
      AND observed_at <= ?
    ORDER BY location_id ASC, observed_at ASC
  `;

  const stmt = db.prepare(sql);
  const result = bindings.length > 0 ? stmt.bind(...bindings) : stmt;
  const rows = (await result.all<PrecipitationSampleRow>()).results ?? [];

  // Keep the last reading at or before the exact cutoff, then every reading
  // after it. This makes the comparison boundary identical to the aggregate
  // period without returning the long history before the window.
  const byStation = new Map<string, PrecipitationSampleRow[]>();
  for (const row of rows) {
    const group = byStation.get(row.station_id) ?? [];
    group.push(row);
    byStation.set(row.station_id, group);
  }

  const output: PrecipitationSampleRow[] = [];
  for (const group of byStation.values()) {
    group.sort((a, b) => a.observed_at.localeCompare(b.observed_at));
    let boundary = -1;
    for (let i = 0; i < group.length; i += 1) {
      if (group[i]!.observed_at <= cutoffIso) boundary = i;
      else break;
    }
    output.push(...group.slice(boundary >= 0 ? boundary : 0));
  }

  return output.sort((a, b) =>
    a.station_id === b.station_id
      ? a.observed_at.localeCompare(b.observed_at)
      : a.station_id.localeCompare(b.station_id),
  );
}

/** Default stale threshold in minutes. */
export const DEFAULT_STALE_MINUTES = 15;


/**
 * List stations that have observations in the given lookback window, so the
 * dashboard can populate a selector. Falls back to all stations if there are
 * no observations in range.
 *
 * Each station includes `last_observed_at` (the most recent observation
 * timestamp) and a `stale` flag that is true when the latest observation is
 * older than `staleMinutes` (default 15).
 *
 * Reads the materialized `latest_weather_observations` table (one row per
 * station, maintained by the collector after every successful insert — see
 * src/db/latest.ts and migration 0007) instead of computing MAX(observed_at)
 * over the raw history. The table only carries rows for stations that have
 * at least one observation, so "no rows in the window" falls back to the
 * configured location list exactly as before.
 */
export async function getStations(
  db: D1Database,
  opts: { hours?: number; staleMinutes?: number } = {},
): Promise<StationRow[]> {
  const hours = opts.hours ?? 24;
  const hoursClamped = Math.max(1, Math.min(24 * 30, Math.floor(hours)));
  const staleMinutes = opts.staleMinutes ?? DEFAULT_STALE_MINUTES;

  const recent = await db
    .prepare(
      `SELECT
         wl.id AS id,
         wl.source_id AS source_id,
         wl.name AS name,
         l.observed_at AS last_observed_at,
         CASE
           -- datetime() normalizes the stored ISO-8601 UTC string before
           -- comparison; a raw lexicographic ISO-vs-datetime() comparison
           -- would never flag a same-day observation as stale (see
           -- docs/MIGRATIONS.md and tests/timestamp-comparison.test.ts).
           WHEN datetime(l.observed_at) < datetime('now', '-${staleMinutes} minutes') THEN 1
           ELSE 0
         END AS stale
       FROM latest_weather_observations l
       JOIN weather_locations wl ON wl.id = l.location_id
       WHERE datetime(l.observed_at) >= datetime('now', '-${hoursClamped} hours')
       ORDER BY wl.name ASC, wl.id ASC`,
    )
    .all<{ id: string; source_id: string; name: string; last_observed_at: string | null; stale: number }>();

  const results = (recent.results ?? []).map((r) => ({
    id: r.id,
    source_id: r.source_id,
    name: r.name,
    last_observed_at: r.last_observed_at,
    stale: r.stale === 1,
  }));

  if (results.length > 0) {
    return results;
  }

  // Fallback: list every configured location, even if it has no observations yet.
  const all = await db
    .prepare(
      `SELECT id, source_id, name FROM weather_locations
       ORDER BY name ASC, id ASC`,
    )
    .all<{ id: string; source_id: string; name: string }>();

  return (all.results ?? []).map((r) => ({
    id: r.id,
    source_id: r.source_id,
    name: r.name,
    last_observed_at: null,
    stale: false,
  }));
}

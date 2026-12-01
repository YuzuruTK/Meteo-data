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
  source_id?: string;
  /** ISO timestamp for the observation or aligned 5-minute point. */
  hour: string;
  /** True when this point was interpolated between two real observations. */
  is_interpolated?: boolean;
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
      wl.source_id AS source_id,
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
 * this indexed raw-table path for the dashboard's full 30-day chart window.
 */
const FIVE_MINUTES_MS = 5 * 60_000;
const OPEN_METEO_MAX_INTERPOLATION_GAP_MS = 20 * 60_000;
const INTERPOLATED_FIELDS = [
  "temperature_avg", "temperature_min", "temperature_max",
  "solar_radiation_avg", "solar_radiation_min", "solar_radiation_max",
  "humidity_avg", "humidity_min", "humidity_max", "pressure_avg",
  "wind_speed_avg", "uv_index_avg", "uv_index_max", "cloud_cover_avg", "visibility_avg",
] as const;

function interpolateValue(a: number | null, b: number | null, ratio: number): number | null {
  return a === null || b === null ? null : a + (b - a) * ratio;
}

function interpolateDirection(a: number | null, b: number | null, ratio: number): number | null {
  if (a === null || b === null) return null;
  const delta = ((b - a + 540) % 360) - 180;
  return (a + delta * ratio + 360) % 360;
}

/**
 * Align all sources to a shared five-minute axis. Weather.com observations
 * remain real samples (nearest grid point, within 2.5 minutes). Open-Meteo
 * may fill only points bracketed by two actual samples no more than 20 minutes
 * apart. No extrapolation, forecast values, rainfall interpolation or gust
 * interpolation is allowed.
 */
export function resampleObservationsToFiveMinutes(
  rows: HourlyAverageRow[],
  start: Date,
  end: Date,
): HourlyAverageRow[] {
  const startMs = start.getTime();
  const endMs = end.getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];

  const byStation = new Map<string, HourlyAverageRow[]>();
  for (const row of rows) {
    const group = byStation.get(row.station_id) ?? [];
    group.push(row);
    byStation.set(row.station_id, group);
  }

  const firstTick = Math.ceil(startMs / FIVE_MINUTES_MS) * FIVE_MINUTES_MS;
  const lastTick = Math.floor((endMs - 1) / FIVE_MINUTES_MS) * FIVE_MINUTES_MS;
  const output: HourlyAverageRow[] = [];

  for (const samples of byStation.values()) {
    samples.sort((a, b) => Date.parse(a.hour) - Date.parse(b.hour));
    const sourceId = samples[0]?.source_id ?? "";
    const isOpenMeteo = sourceId.startsWith("open-meteo");
    const sampleTimes = samples.map((row) => Date.parse(row.hour));

    let cursor = 0;
    for (let tick = firstTick; tick <= lastTick; tick += FIVE_MINUTES_MS) {
      // Advance once through the sorted observations; this keeps a 30-day,
      // 5-minute chart linear in the number of samples rather than quadratic.
      while (cursor < sampleTimes.length && sampleTimes[cursor]! < tick - 150_000) cursor++;
      let rightIndex = cursor;
      while (rightIndex < sampleTimes.length && sampleTimes[rightIndex]! <= tick) rightIndex++;
      const before = rightIndex - 1;
      const after = rightIndex;
      const candidates = [before, after].filter((index) => index >= 0 && index < samples.length);
      let exactIndex = -1;
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (const index of candidates) {
        const distance = Math.abs(sampleTimes[index]! - tick);
        if (distance < nearestDistance) {
          nearestDistance = distance;
          exactIndex = index;
        }
      }

      if (exactIndex >= 0 && nearestDistance <= 150_000 && sampleTimes[exactIndex]! >= startMs && sampleTimes[exactIndex]! < endMs) {
        const actual = samples[exactIndex]!;
        output.push({ ...actual, hour: new Date(tick).toISOString().slice(0, 16).replace("T", " "), is_interpolated: false });
        continue;
      }

      if (!isOpenMeteo || before < 0 || after >= samples.length) continue;
      const leftTime = sampleTimes[before]!;
      const rightTime = sampleTimes[after]!;
      const gap = rightTime - leftTime;
      if (gap <= 0 || gap > OPEN_METEO_MAX_INTERPOLATION_GAP_MS) continue;

      const left = samples[before]!;
      const right = samples[after]!;
      const ratio = (tick - leftTime) / gap;
      const interpolated: HourlyAverageRow = {
        ...left,
        hour: new Date(tick).toISOString().slice(0, 16).replace("T", " "),
        observation_count: 0,
        is_interpolated: true,
      };
      for (const field of INTERPOLATED_FIELDS) {
        interpolated[field] = interpolateValue(left[field], right[field], ratio);
      }
      interpolated.wind_direction_avg = interpolateDirection(left.wind_direction_avg, right.wind_direction_avg, ratio);
      // Rainfall and gusts are event/peak measurements, not smooth state variables.
      interpolated.precipitation_rate_avg = null;
      interpolated.precipitation_total_avg = null;
      interpolated.wind_gust_avg = null;
      output.push(interpolated);
    }
  }

  return output.sort((a, b) => a.hour.localeCompare(b.hour) || a.station_id.localeCompare(b.station_id));
}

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
  // Fetch boundary samples too: they may bracket an interpolation point inside the selected range.
  bindings.push(new Date(start.getTime() - OPEN_METEO_MAX_INTERPOLATION_GAP_MS).toISOString(),new Date(end.getTime() + OPEN_METEO_MAX_INTERPOLATION_GAP_MS).toISOString());
  const sql=`
    SELECT o.location_id AS station_id, wl.name AS station_name, o.source_id AS source_id,
      o.observed_at AS hour, 1 AS observation_count,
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
  const raw = await result.all<HourlyAverageRow>().then(r=>r.results??[]);
  return resampleObservationsToFiveMinutes(raw, start, end);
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
 * List every configured source/location so a source remains selectable even
 * before its first successful collection or when its latest data is stale.
 *
 * Each station includes its latest observation timestamp and a stale flag.
 * The latest-state table keeps this lookup bounded to one row per location;
 * configured locations without observations are returned with null timestamps.
 */
export async function getStations(
  db: D1Database,
  opts: { hours?: number; staleMinutes?: number } = {},
): Promise<StationRow[]> {
  const staleMinutes = opts.staleMinutes ?? DEFAULT_STALE_MINUTES;

  const [latest, locations] = await Promise.all([
    db.prepare(
      `SELECT
         wl.id AS id,
         wl.source_id AS source_id,
         wl.name AS name,
         l.observed_at AS last_observed_at,
         CASE
           WHEN l.observed_at IS NULL THEN 0
           WHEN datetime(l.observed_at) < datetime('now', '-${staleMinutes} minutes') THEN 1
           ELSE 0
         END AS stale
       FROM latest_weather_observations l
       JOIN weather_locations wl ON wl.id = l.location_id
       ORDER BY wl.name ASC, wl.id ASC`,
    ).all<{ id: string; source_id: string; name: string; last_observed_at: string | null; stale: number }>(),
    db.prepare(
      `SELECT id, source_id, name FROM weather_locations
       ORDER BY name ASC, id ASC`,
    ).all<{ id: string; source_id: string; name: string }>(),
  ]);

  const latestById = new Map((latest.results ?? []).map((row) => [row.id, row]));
  return (locations.results ?? []).map((location) => {
    const row = latestById.get(location.id);
    return {
      id: location.id,
      source_id: location.source_id,
      name: location.name,
      last_observed_at: row?.last_observed_at ?? null,
      stale: row?.stale === 1,
    };
  });
}

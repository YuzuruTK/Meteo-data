import { describe, expect, it } from "vitest";
import { getHourlyAverages, getRecentObservations, getStations, resampleObservationsToFiveMinutes } from "../src/dashboard/aggregate";
import { handleApi } from "../src/dashboard/api";
import type { D1Database } from "@cloudflare/workers-types";
import type { HourlyAverageRow, StationRow } from "../src/dashboard/aggregate";

type Row = Record<string, unknown>;

/**
 * Minimal in-memory D1 mock that supports the aggregation queries used by the
 * dashboard (SELECT ... FROM weather_observations JOIN weather_locations ...).
 * Supports both `prepare().all()` (no bindings) and `prepare().bind(...).all()`.
 * For the aggregate query, if a bucket has exactly two observations it averages
 * them pairwise (temperature, solar_radiation, humidity).
 */
interface Prepared {
  bind: (...args: unknown[]) => { all: () => Promise<{ results: Row[] }> };
  all: () => Promise<{ results: Row[] }>;
}

class FakeD1 {
  observations: Row[] = [];
  hourly: Row[] = [];
  latest: Row[] = [];
  locations: Row[] = [];
  summary: Row[] = [];

  prepare(sql: string): Prepared {
    return {
      bind: (...args: unknown[]) => this.execute(sql, args),
      all: () => this.execute(sql, []).all(),
    };
  }

  private execute(sql: string, bindings: unknown[]): {
    all: () => Promise<{ results: Row[] }>;
  } {
    const self = this;
    return {
      async all(): Promise<{ results: Row[] }> {
        // Aggregate query: reads the materialized hourly rollup
        // (getHourlyAverages reads weather_observations_hourly).
        if (sql.includes("weather_observations_hourly")) {
          const stationFilter = bindings[0] as string | undefined;
          const rows: Row[] = self.hourly
            .filter((h) => !stationFilter || h.location_id === stationFilter)
            .map((h) => {
              const loc = self.locations.find((l) => l.id === h.location_id);
              const count = self.num(h.observation_count) ?? 0;
              const total = self.num(h.precipitation_total_sum);
              return {
                station_id: h.location_id,
                station_name: (loc?.name as string) ?? "",
                hour: h.hour,
                observation_count: count,
                temperature_avg: self.num(h.temperature_avg),
                temperature_min: self.num(h.temperature_min),
                temperature_max: self.num(h.temperature_max),
                solar_radiation_avg: self.num(h.solar_radiation_avg),
                solar_radiation_min: self.num(h.solar_radiation_min),
                solar_radiation_max: self.num(h.solar_radiation_max),
                humidity_avg: self.num(h.humidity_avg),
                humidity_min: self.num(h.humidity_min),
                humidity_max: self.num(h.humidity_max),
                pressure_avg: self.num(h.pressure_avg),
                wind_speed_avg: self.num(h.wind_speed_avg),
                wind_direction_avg: self.num(h.wind_direction_avg),
                wind_gust_avg: self.num(h.wind_gust_avg),
                precipitation_rate_avg: self.num(h.precipitation_rate_avg),
                precipitation_total_avg:
                  count > 0 && total !== null ? total / count : null,
                uv_index_avg: self.num(h.uv_index_avg),
                uv_index_max: self.num(h.uv_index_max),
                cloud_cover_avg: self.num(h.cloud_cover_avg),
                visibility_avg: self.num(h.visibility_avg),
              };
            });
          rows.sort((a, b) => (a.hour as string).localeCompare(b.hour as string));
          return { results: rows };
        }

        // High-resolution chart query: one normalized row per raw observation.
        if (sql.includes("FROM weather_observations o JOIN weather_locations")) {
          const results: Row[] = self.observations.map((o) => {
            const loc = self.locations.find((l) => l.id === o.location_id);
            const value = (key: string) => self.num(o[key]);
            return {
              station_id:o.location_id, station_name:(loc?.name as string) ?? "", source_id:o.source_id,
              hour:String(o.observed_at), observation_count:1,
              temperature_avg:value("temperature"),temperature_min:value("temperature"),temperature_max:value("temperature"),
              solar_radiation_avg:value("solar_radiation"),solar_radiation_min:value("solar_radiation"),solar_radiation_max:value("solar_radiation"),
              humidity_avg:value("humidity"),humidity_min:value("humidity"),humidity_max:value("humidity"),
              pressure_avg:value("pressure"),wind_speed_avg:value("wind_speed"),wind_direction_avg:value("wind_direction"),
              wind_gust_avg:value("wind_gust"),precipitation_rate_avg:value("precipitation_rate"),
              precipitation_total_avg:value("precipitation_total"),uv_index_avg:value("uv_index"),uv_index_max:value("uv_index"),
              cloud_cover_avg:value("cloud_cover"),visibility_avg:value("visibility"),
            };
          });
          return { results };
        }

        // Cumulative precipitation samples: return the raw rows the route
        // needs; the browser derives the accumulation with shared helpers.
        if (sql.includes("FROM weather_observations")) {
          const results: Row[] = self.observations
            .map((o) => ({
              station_id: o.location_id,
              source_id: o.source_id,
              observed_at: o.observed_at,
              precipitation_total: self.num(o.precipitation_total),
            }));
          return { results };
        }

        // Stations query: latest-observation-per-station with a stale flag,
        // read from the materialized latest-state table (getStations reads
        // latest_weather_observations).
        if (sql.includes("l.location_id, wl.source_id, wl.name AS station_name")) {
          const results: Row[] = self.latest.flatMap((l) => {
            const loc = self.locations.find((x) => x.id === l.location_id);
            if (!loc) return [];
            return [{
              location_id: loc.id,
              source_id: loc.source_id,
              station_name: loc.name,
              observed_at: l.observed_at,
              temperature: l.temperature ?? null,
              solar_radiation: l.solar_radiation ?? null,
              humidity: l.humidity ?? null,
              pressure: l.pressure ?? null,
              wind_speed: l.wind_speed ?? null,
              wind_direction: l.wind_direction ?? null,
              wind_gust: l.wind_gust ?? null,
              precipitation_rate: l.precipitation_rate ?? null,
              precipitation_total: l.precipitation_total ?? null,
              uv_index: l.uv_index ?? null,
              cloud_cover: l.cloud_cover ?? null,
              visibility: l.visibility ?? null,
              updated_at: l.updated_at ?? l.observed_at,
            }];
          });
          return { results };
        }

        if (sql.includes("FROM latest_weather_observations l")) {
          const results: Row[] = [];
          for (const l of self.latest) {
            const loc = self.locations.find((x) => x.id === l.location_id);
            if (!loc) continue;
            const lastObservedAt = l.observed_at as string;
            results.push({
              id: loc.id,
              source_id: loc.source_id,
              name: loc.name,
              last_observed_at: lastObservedAt,
              stale: self.isStale(lastObservedAt) ? 1 : 0,
            });
          }
          return { results };
        }

        if (sql.includes("FROM weather_locations")) {
          return { results: self.locations as Row[] };
        }

        if (sql.includes("FROM dashboard_summary")) {
          return { results: self.summary as Row[] };
        }

        return { results: [] };
      },
    };
  }

  private num(value: unknown): number | null {
    if (value === null || value === undefined) return null;
    const n = Number(value);
    return Number.isNaN(n) ? null : n;
  }

  isStale(ts: string): boolean {
    const d = new Date(ts).getTime();
    return new Date().getTime() - d > 15 * 60 * 1000;
  }
}

describe("dashboard aggregation (rollup read path)", () => {
  it("groups observations by station and hour, averaging each variable", async () => {
    const db = new FakeD1();
    db.locations.push({ id: "loc-1", source_id: "src", name: "Ijuí A" });
    // Pre-aggregated hourly rollup rows, exactly what
    // rollupObservations() would persist for these raw observations.
    db.hourly.push(
      {
        location_id: "loc-1", hour: "2025-01-01 10:00",
        temperature_avg: 21, temperature_min: 18, temperature_max: 23,
        solar_radiation_avg: 110, humidity_avg: 57.5,
        pressure_avg: null, wind_speed_avg: null, wind_direction_avg: null,
        wind_gust_avg: null, precipitation_rate_avg: null,
        precipitation_total_sum: 2, observation_count: 2,
        uv_index_avg: null, uv_index_max: 4, cloud_cover_avg: null, visibility_avg: null,
      },
      {
        location_id: "loc-1", hour: "2025-01-01 11:00",
        temperature_avg: 24, solar_radiation_avg: 150, humidity_avg: 50,
        pressure_avg: null, wind_speed_avg: null, wind_direction_avg: null,
        wind_gust_avg: null, precipitation_rate_avg: null,
        precipitation_total_sum: null, observation_count: 1,
        uv_index_avg: null, cloud_cover_avg: null, visibility_avg: null,
      },
    );

    const rows = await getHourlyAverages(db as unknown as D1Database, { hours: 24 });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.station_id).toBe("loc-1");
    expect(rows[0]?.station_name).toBe("Ijuí A");
    expect(rows[0]?.hour).toBe("2025-01-01 10:00");
    expect(rows[0]?.temperature_avg).toBe(21);
    expect(rows[0]?.temperature_min).toBe(18);
    expect(rows[0]?.temperature_max).toBe(23);
    expect(rows[0]?.observation_count).toBe(2);
    expect(rows[0]?.uv_index_max).toBe(4);
    expect(rows[0]?.solar_radiation_avg).toBe(110);
    expect(rows[0]?.humidity_avg).toBe(57.5);
    // precipitation_total_avg derived as sum / count.
    expect(rows[0]?.precipitation_total_avg).toBe(1);
    expect(rows[1]?.temperature_avg).toBe(24);
  });

  it("returns normalized five-minute observations for short chart windows", async () => {
    const db = new FakeD1();
    db.locations.push({ id: "loc-1", source_id: "src", name: "Ijuí A" });
    db.observations.push({
      location_id: "loc-1",
      source_id: "src",
      observed_at: "2025-01-01T10:05:00.000Z",
      temperature: 21.5,
      humidity: 62,
      wind_speed: 8,
      wind_direction: 359,
    });
    const rows = await getRecentObservations(db as unknown as D1Database, { start: "2025-01-01T10:00:00.000Z", end: "2025-01-01T10:10:00.000Z" });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.hour).toBe("2025-01-01 10:05");
    expect(rows[0]?.temperature_avg).toBe(21.5);
    expect(rows[0]?.observation_count).toBe(1);
  });

  it("interpolates Open-Meteo only between real samples on the five-minute grid", () => {
    const sample = (hour: string, temperature: number, precipitation: number): HourlyAverageRow => ({
      station_id: "open-meteo-1", station_name: "Open-Meteo", source_id: "open-meteo-current",
      hour: "2025-01-01T" + hour + ":00.000Z", observation_count: 1,
      temperature_avg: temperature, temperature_min: temperature, temperature_max: temperature,
      solar_radiation_avg: 100, solar_radiation_min: 100, solar_radiation_max: 100,
      humidity_avg: 50, humidity_min: 50, humidity_max: 50, pressure_avg: 1000,
      wind_speed_avg: 10, wind_direction_avg: 359, wind_gust_avg: 20,
      precipitation_rate_avg: precipitation, precipitation_total_avg: precipitation,
      uv_index_avg: 2, uv_index_max: 2, cloud_cover_avg: 30, visibility_avg: 10000,
    });
    const rows = resampleObservationsToFiveMinutes(
      [sample("10:00", 20, 0), sample("10:15", 23, 3)],
      new Date("2025-01-01T10:00:00.000Z"),
      new Date("2025-01-01T10:20:00.000Z"),
    );
    expect(rows.map((row) => row.hour)).toEqual(["2025-01-01 10:00", "2025-01-01 10:05", "2025-01-01 10:10", "2025-01-01 10:15"]);
    expect(rows.map((row) => row.temperature_avg)).toEqual([20, 21, 22, 23]);
    expect(rows[1]?.is_interpolated).toBe(true);
    expect(rows[1]?.observation_count).toBe(0);
    expect(rows[1]?.precipitation_rate_avg).toBeNull();
    expect(rows[1]?.wind_gust_avg).toBeNull();
    expect(rows[1]?.wind_direction_avg).toBeCloseTo(359);
    expect(rows.some((row) => row.hour === "2025-01-01 10:20")).toBe(false);
  });

  it("does not interpolate across a gap longer than twenty minutes", () => {
    const sample = (hour: string, temperature: number): HourlyAverageRow => ({
      station_id: "open-meteo-1", station_name: "Open-Meteo", source_id: "open-meteo-current",
      hour: "2025-01-01T" + hour + ":00.000Z", observation_count: 1, temperature_avg: temperature,
    } as HourlyAverageRow);
    const rows = resampleObservationsToFiveMinutes(
      [sample("10:00", 20), sample("10:25", 25)],
      new Date("2025-01-01T10:00:00.000Z"),
      new Date("2025-01-01T10:30:00.000Z"),
    );
    expect(rows.map((row) => row.hour)).toEqual(["2025-01-01 10:00", "2025-01-01 10:25"]);
  });
  it("filters to a single station when requested", async () => {
    const db = new FakeD1();
    db.locations.push(
      { id: "loc-1", source_id: "src", name: "A" },
      { id: "loc-2", source_id: "src", name: "B" },
    );
    db.hourly.push(
      {
        location_id: "loc-1", hour: "2025-01-01 10:00",
        temperature_avg: 20, observation_count: 1,
      },
      {
        location_id: "loc-2", hour: "2025-01-01 10:00",
        temperature_avg: 30, observation_count: 1,
      },
    );

    const rows = await getHourlyAverages(db as unknown as D1Database, { hours: 24, station: "loc-2" });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.station_id).toBe("loc-2");
  });

  it("lists every configured source, including locations without observations", async () => {
    const db = new FakeD1();
    db.locations.push(
      { id: "loc-1", source_id: "weather-com-pws", name: "A" },
      { id: "loc-2", source_id: "open-meteo-current", name: "B" },
    );
    db.latest.push({ location_id: "loc-1", observed_at: "2025-01-01T10:00:00Z" });

    const stations = await getStations(db as unknown as D1Database, { hours: 24 });
    expect(stations).toHaveLength(2);
    expect(stations.find((station) => station.id === "loc-1")?.last_observed_at).toBe("2025-01-01T10:00:00Z");
    expect(stations.find((station) => station.id === "loc-2")).toMatchObject({
      source_id: "open-meteo-current",
      last_observed_at: null,
      stale: false,
    });
  });

  it("flags stations as stale when their latest observation is old", async () => {
    const db = new FakeD1();
    db.locations.push(
      { id: "loc-1", source_id: "src", name: "Fresh" },
      { id: "loc-2", source_id: "src", name: "Old" },
    );
    // Set stale directly on the mock data so the test does not depend on
    // wall-clock timing.
    db.latest.push(
      { location_id: "loc-1", observed_at: "2025-06-01T12:00:00Z" },
      { location_id: "loc-2", observed_at: "2020-01-01T00:00:00Z" },
    );
    // Override isStale for this test: loc-1 is fresh, loc-2 is stale.
    db.isStale = (ts: string) => ts.startsWith("2020");

    const stations = await getStations(db as unknown as D1Database, { hours: 24 * 365 * 10, staleMinutes: 15 });
    const fresh = stations.find((s) => s.id === "loc-1");
    const stale = stations.find((s) => s.id === "loc-2");
    expect(fresh?.stale).toBe(false);
    expect(fresh?.last_observed_at).toBe("2025-06-01T12:00:00Z");
    expect(stale?.stale).toBe(true);
    expect(stale?.last_observed_at).toBe("2020-01-01T00:00:00Z");
  });
});

describe("dashboard summary API", () => {
  it("returns the precomputed summary for /api/summary", async () => {
    const db = new FakeD1();
    db.locations.push({ id: "loc-1", source_id: "weather-com-pws", name: "Ijuí" });
    db.latest.push({
      location_id: "loc-1",
      observed_at: "2025-01-01T10:00:00Z",
      temperature: 20,
      humidity: 60,
    });

    const req = new Request("https://example.workers.dev/api/summary", {
      method: "GET",
      headers: { origin: "https://example.workers.dev" },
    });
    const res = await handleApi(req, db as unknown as D1Database);
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as { summaries: Row[]; effective_current?: unknown };
    expect(body.summaries).toHaveLength(1);
    expect(body.summaries[0]?.station_name).toBe("Ijuí");
    expect(body).not.toHaveProperty("effective_current");
  });
});

describe("dashboard API", () => {
  it("returns aggregate JSON for /api/observations/aggregate", async () => {
    const db = new FakeD1();
    db.locations.push({ id: "loc-1", source_id: "src", name: "Ijuí A" });
    db.hourly.push({
      location_id: "loc-1", hour: "2025-01-01 10:00",
      temperature_avg: 20, observation_count: 1,
    });

    const req = new Request("https://example.workers.dev/api/observations/aggregate?hours=24", {
      method: "GET",
      headers: { origin: "https://example.workers.dev" },
    });
    const res = await handleApi(req, db as unknown as D1Database);
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as {
      columns: string[];
      rows: HourlyAverageRow[];
      filters: { hours: number };
    };
    expect(body.columns).toContain("temperature");
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]?.temperature_avg).toBe(20);
    expect(body.filters.hours).toBe(24);
  });

  it("returns cumulative precipitation samples for the selected stations", async () => {
    const db = new FakeD1();
    db.observations.push(
      {
        location_id: "loc-1", source_id: "weather-com-pws",
        observed_at: "2025-01-01T10:00:00.000Z", precipitation_total: 4.2,
      },
      {
        location_id: "loc-2", source_id: "weather-com-pws",
        observed_at: "2025-01-01T10:00:00.000Z", precipitation_total: 1.1,
      },
    );

    const req = new Request(
      "https://example.workers.dev/api/observations/precipitation?hours=24&station=loc-1&station=loc-2",
      { method: "GET", headers: { origin: "https://example.workers.dev" } },
    );
    const res = await handleApi(req, db as unknown as D1Database);
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as {
      samples: Array<{ station_id: string; precipitation_total: number | null }>;
      filters: { hours: number; stations: string[] | null };
    };
    expect(body.samples).toHaveLength(2);
    expect(body.samples.map((sample) => sample.station_id)).toEqual(["loc-1", "loc-2"]);
    expect(body.filters.stations).toEqual(["loc-1", "loc-2"]);
  });

  it("returns null for unknown /api paths", async () => {
    const db = new FakeD1();
    const req = new Request("https://example.workers.dev/api/nope", { method: "GET" });
    const res = await handleApi(req, db as unknown as D1Database);
    expect(res).toBeNull();
  });
});
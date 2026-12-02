import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { getDailyIndicators } from "../src/dashboard/indicators";

class IndicatorsD1 {
  statements: string[] = [];
  cache: { cache_key: string; payload: string; generated_at: string; expires_at: string } | null = null;
  availabilityRows = [{ station_id: "station-a", period_start: "2026-11-01", available_hours: 720, total_hours: 720, days_with_data: 30 }];
  dailyRows = [{
    station_id: "station-a",
    station_name: "Station A",
    source_id: "weather-com-pws",
    day: "2026-11-30",
    observation_count: 288,
    available_hour_count: 24,
    solar_radiation_max: 900,
    uv_index_max: 8,
  }];

  prepare(sql: string) {
    this.statements.push(sql);
    let bindings: unknown[] = [];
    const statement = {
      bind: (...values: unknown[]) => {
        bindings = values;
        return statement;
      },
      first: async <T,>() => {
        if (sql.includes("FROM dashboard_metrics_cache")) {
          return (this.cache ? { payload: this.cache.payload } : null) as T | null;
        }
        return null as T | null;
      },
      all: async <T,>() => ({
        results: (sql.includes("SUM(d.available_hour_count)") ? this.availabilityRows : sql.includes("FROM weather_observations_daily") ? this.dailyRows : []) as T[],
      }),
      run: async () => {
        if (sql.includes("INSERT INTO dashboard_metrics_cache")) {
          this.cache = {
            cache_key: String(bindings[0]),
            payload: String(bindings[1]),
            generated_at: String(bindings[2]),
            expires_at: String(bindings[3]),
          };
        }
        return { meta: { changes: 1 } };
      },
    };
    return statement;
  }
}

describe("daily indicators read model", () => {
  it("reads compact daily aggregates and stores a 15-minute cache entry", async () => {
    const db = new IndicatorsD1();
    const now = new Date("2026-12-01T12:00:00.000Z");

    const response = await getDailyIndicators(db as unknown as D1Database, now);

    expect(response.range).toEqual({
      days: 30,
      start_day: "2026-11-01",
      end_day: "2026-11-30",
    });
    expect(response.rows).toHaveLength(1);
    expect(response.rows[0]?.station_id).toBe("station-a");
    expect(response.availability[0]).toMatchObject({ station_id: "station-a", period_start: "2026-11-01", available_hours: 720, total_hours: 720, days_with_data: 30 });
    const availabilitySql = db.statements.find((sql) => sql.includes("SUM(d.available_hour_count)")) ?? "";
    expect(availabilitySql).toContain("julianday(?) - julianday(created_at) < 35");
    expect(availabilitySql).toContain("ELSE ?");
    expect(availabilitySql).toContain("d.day >= p.period_start");
    expect(availabilitySql).toContain("COUNT(d.day) AS days_with_data");
    expect(availabilitySql).not.toContain("FROM weather_observations ");
    expect(db.cache?.cache_key).toContain("indicators:v4:");
    expect(response.cache_ttl_seconds).toBe(900);
    expect(db.statements.some((sql) => sql.includes("FROM weather_observations_daily"))).toBe(true);
    expect(db.statements.some((sql) => sql.includes("FROM weather_observations "))).toBe(false);
    expect(db.cache?.expires_at).toBe("2026-12-01T12:15:00.000Z");
  });

  it("serves the cached payload without querying daily rollups again", async () => {
    const db = new IndicatorsD1();
    const now = new Date("2026-12-01T12:00:00.000Z");
    const first = await getDailyIndicators(db as unknown as D1Database, now);
    const dailyReadCount = db.statements.filter((sql) => sql.includes("FROM weather_observations_daily")).length;

    const second = await getDailyIndicators(db as unknown as D1Database, now);

    expect(second).toEqual(first);
    expect(db.statements.filter((sql) => sql.includes("FROM weather_observations_daily"))).toHaveLength(dailyReadCount);
  });
});

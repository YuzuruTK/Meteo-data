import { describe, expect, it } from "vitest";
import { buildSharedStats } from "./currentSharedData";
import type { CurrentSummary } from "./types";

function summary(
  location_id: string,
  source_id: string,
  temperature: number | null,
  solar_radiation: number | null,
  uv_index: number | null,
): CurrentSummary {
  return {
    location_id, source_id, station_name: location_id, observed_at: "2026-12-02T10:00:00Z",
    temperature, solar_radiation, uv_index,
    humidity: null, pressure: null, wind_speed: null, wind_direction: null, wind_gust: null,
    precipitation_rate: null, precipitation_total: null, cloud_cover: null, visibility: null,
    updated_at: "2026-12-02T10:00:00Z",
  };
}

describe("buildSharedStats", () => {
  const rows = [
    summary("a", "weather-com-pws", 20, 300, 4),
    summary("b", "weather-com-pws", 24, 500, 8),
    summary("c", "open-meteo-current", 10, 100, 2),
    summary("d", "open-meteo-current", 14, 200, 4),
  ];

  it("combines measurements from all visible sources into one shared summary", () => {
    const result = buildSharedStats(
      rows,
      new Set(["weather-com-pws", "open-meteo-current"]),
      new Set(["a", "b", "c", "d"]),
    );
    expect(result.stationCount).toBe(4);
    expect(result.metrics.find((metric) => metric.key === "temperature")).toMatchObject({
      count: 4, average: 17, minimum: 10, maximum: 24,
    });
    expect(result.metrics.find((metric) => metric.key === "solar_radiation")).toMatchObject({
      count: 4, average: 275, minimum: 100, maximum: 500,
    });
    expect(result.metrics.find((metric) => metric.key === "uv_index")).toMatchObject({
      count: 4, average: 4.5, minimum: 2, maximum: 8,
    });
  });

  it("recalculates after source or station filters change", () => {
    const filtered = buildSharedStats(
      rows,
      new Set(["weather-com-pws", "open-meteo-current"]),
      new Set(["a", "b", "c"]),
    );
    expect(filtered.metrics.find((metric) => metric.key === "temperature")).toMatchObject({
      count: 3, average: 18, minimum: 10, maximum: 24,
    });

    const oneSource = buildSharedStats(rows, new Set(["weather-com-pws"]), new Set(["a", "b", "c", "d"]));
    expect(oneSource.metrics.find((metric) => metric.key === "temperature")).toMatchObject({
      count: 2, average: 22, minimum: 20, maximum: 24,
    });
  });

  it("omits variables that are not available in at least two visible readings", () => {
    const sparse = [
      summary("a", "weather-com-pws", 20, 300, null),
      summary("b", "open-meteo-current", null, null, 4),
    ];
    const result = buildSharedStats(sparse, new Set(["weather-com-pws", "open-meteo-current"]), new Set(["a", "b"]));
    expect(result.metrics).toHaveLength(0);
  });
});

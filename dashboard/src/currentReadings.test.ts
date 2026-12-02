import { describe, expect, it } from "vitest";
import { filterVisibleEntries, formatDeviationPercent, formatObservedAt, formatWindDirection, getCurrentInsights, getDeviationFromMeanPercent, getDeviationTone, getMean, getSharedObservedAt } from "./currentReadings";
import type { CurrentSummary } from "./types";

const makeSummary = (overrides: Partial<CurrentSummary> = {}): CurrentSummary => ({
  location_id: "station-1",
  source_id: "weather-com-pws",
  station_name: "Ijuí",
  observed_at: "2026-12-01T20:00:00.000Z",
  temperature: null,
  solar_radiation: null,
  humidity: null,
  pressure: null,
  wind_speed: null,
  wind_direction: null,
  wind_gust: null,
  precipitation_rate: null,
  precipitation_total: null,
  uv_index: null,
  cloud_cover: null,
  visibility: null,
  updated_at: "2026-12-01T20:00:05.000Z",
  ...overrides,
});

describe("current readings helpers", () => {
  it("applies source and individual station selections together", () => {
    const entries = [
      { id: "pws-1", sourceId: "weather-com-pws" },
      { id: "pws-2", sourceId: "weather-com-pws" },
      { id: "om-1", sourceId: "open-meteo-current" },
    ];
    expect(filterVisibleEntries(
      entries,
      new Set(["weather-com-pws", "open-meteo-current"]),
      new Set(["pws-2", "om-1"]),
    )).toEqual([entries[1], entries[2]]);
    expect(filterVisibleEntries(
      entries,
      new Set(["weather-com-pws"]),
      new Set(["om-1"]),
    )).toEqual([]);
  });

  it("calculates a mean from the available finite values", () => {
    expect(getMean([10, 20, 30, 40])).toBe(25);
    expect(getMean([10, Number.NaN, 30])).toBe(20);
    expect(getMean([])).toBeNull();
  });

  it("calculates signed percentage deviation from the source mean", () => {
    expect(getDeviationFromMeanPercent(30, 24)).toBe(25);
    expect(getDeviationFromMeanPercent(18, 24)).toBe(-25);
    expect(getDeviationFromMeanPercent(24, 24)).toBe(0);
    expect(getDeviationFromMeanPercent(10, 0)).toBeNull();
    expect(getDeviationTone(12.3)).toBe("positive");
    expect(getDeviationTone(-12.3)).toBe("negative");
    expect(getDeviationTone(0)).toBe("neutral");
    expect(formatDeviationPercent(12.34, "pt-BR")).toBe("+12,3%");
    expect(formatDeviationPercent(-12.34, "en")).toBe("-12.3%");
  });

  it("shows one shared timestamp only when every available record matches", () => {
    const timestamp = "2026-12-01T20:00:00.000Z";
    expect(getSharedObservedAt([makeSummary(), makeSummary({ location_id: "station-2" })])).toBe(timestamp);
    expect(getSharedObservedAt([makeSummary(), makeSummary({ observed_at: "2026-12-01T19:55:00.000Z" })])).toBeNull();
    expect(getSharedObservedAt([])).toBeNull();
  });

  it("formats observation timestamps in the selected locale and local time zone", () => {
    const timestamp = "2026-12-01T20:00:00.000Z";
    const portuguese = formatObservedAt(timestamp, "pt-BR");
    const english = formatObservedAt(timestamp, "en");
    const spanish = formatObservedAt(timestamp, "es");
    expect(portuguese).not.toBe(english);
    expect(english).not.toBe(spanish);
    expect(portuguese).toContain("01/12/2026");
  });

  it("formats wind direction as a compass bearing", () => {
    expect(formatWindDirection(0)).toBe("N · 0°");
    expect(formatWindDirection(225)).toBe("SW · 225°");
    expect(formatWindDirection(360)).toBe("N · 0°");
  });

  it("builds concise insights only from values present in the latest record", () => {
    expect(getCurrentInsights(makeSummary({
      temperature: 32,
      humidity: 78,
      precipitation_rate: 0.8,
      wind_speed: 42,
      uv_index: 9,
    }))).toEqual([
      "High temperature",
      "High humidity",
      "Precipitation detected",
      "Strong winds",
      "Very high UV",
    ]);
    expect(getCurrentInsights(makeSummary({ pressure: 1013, cloud_cover: 80, visibility: 1000 }))).toEqual([]);
  });
});

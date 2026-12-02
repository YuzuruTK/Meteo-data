import type { CurrentSummary } from "./types";

/** Apply the shared source and station selection to current-reading entries. */
export function filterVisibleEntries<T extends { id: string; sourceId: string }>(
  entries: T[],
  visibleSourceIds: ReadonlySet<string>,
  visibleStationIds: ReadonlySet<string>,
): T[] {
  return entries.filter((entry) =>
    visibleSourceIds.has(entry.sourceId) && visibleStationIds.has(entry.id),
  );
}

/** Arithmetic mean of the finite values actually available for a metric. */
export function getMean(values: number[]): number | null {
  const finiteValues = values.filter(Number.isFinite);
  if (finiteValues.length === 0) return null;
  return finiteValues.reduce((total, value) => total + value, 0) / finiteValues.length;
}

/** Signed percentage difference between one reading and its source/metric mean. */
export function getDeviationFromMeanPercent(value: number, mean: number): number | null {
  if (!Number.isFinite(value) || !Number.isFinite(mean) || mean === 0) return null;
  return ((value - mean) / Math.abs(mean)) * 100;
}

/** Classify a percentage deviation for visual comparison. */
export function getDeviationTone(value: number): "positive" | "negative" | "neutral" {
  if (value > 0) return "positive";
  if (value < 0) return "negative";
  return "neutral";
}

/** Format a signed deviation using the selected dashboard locale. */
export function formatDeviationPercent(value: number, locale: "pt-BR" | "en" | "es"): string {
  const intlLocale = locale === "pt-BR" ? "pt-BR" : locale === "es" ? "es-ES" : "en-US";
  const formatted = new Intl.NumberFormat(intlLocale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: "always",
  }).format(value);
  return `${formatted}%`;
}

export function getSharedObservedAt(summaries: CurrentSummary[]): string | null {
  if (summaries.length === 0) return null;
  const timestamp = summaries[0]!.observed_at;
  return summaries.every((summary) => summary.observed_at === timestamp) ? timestamp : null;
}

export function formatWindDirection(degrees: number): string {
  const directions = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const normalized = ((degrees % 360) + 360) % 360;
  const direction = directions[Math.round(normalized / 22.5) % directions.length]!;
  return `${direction} · ${Math.round(normalized)}°`;
}

/** Small, descriptive cues derived only from the station's own latest record. */
export function getCurrentInsights(summary: CurrentSummary): string[] {
  const insights: string[] = [];

  if (typeof summary.temperature === "number" && Number.isFinite(summary.temperature)) {
    if (summary.temperature <= 12) insights.push("Low temperature");
    else if (summary.temperature >= 30) insights.push("High temperature");
    else insights.push("Mild temperature");
  }

  if (typeof summary.humidity === "number" && Number.isFinite(summary.humidity)) {
    if (summary.humidity <= 30) insights.push("Dry air");
    else if (summary.humidity >= 70) insights.push("High humidity");
    else insights.push("Moderate humidity");
  }

  if (typeof summary.precipitation_rate === "number" && Number.isFinite(summary.precipitation_rate)) {
    insights.push(summary.precipitation_rate > 0.1 ? "Precipitation detected" : "No precipitation detected");
  }

  if (typeof summary.wind_speed === "number" && Number.isFinite(summary.wind_speed)) {
    if (summary.wind_speed >= 40) insights.push("Strong winds");
    else if (summary.wind_speed >= 20) insights.push("Moderate winds");
    else insights.push("Light winds");
  }

  if (typeof summary.uv_index === "number" && Number.isFinite(summary.uv_index)) {
    if (summary.uv_index <= 2) insights.push("Low UV");
    else if (summary.uv_index <= 5) insights.push("Moderate UV");
    else if (summary.uv_index <= 7) insights.push("High UV");
    else if (summary.uv_index <= 10) insights.push("Very high UV");
    else insights.push("Extreme UV");
  }

  return insights;
}

/** Format observation timestamps using the currently selected UI language. */
export function formatObservedAt(value: string, locale: "pt-BR" | "en" | "es"): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const intlLocale = locale === "pt-BR" ? "pt-BR" : locale === "es" ? "es-ES" : "en-US";
  return date.toLocaleString(intlLocale, {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

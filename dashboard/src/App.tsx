import { useEffect, useMemo, useState } from "react";
import WeatherCharts from "./WeatherCharts";
import { fetchAggregates, fetchCurrentReadings, fetchPrecipitationSamples, fetchStations } from "./api";
import { fetchForecast } from "./forecast";
import PeriodComparison from "./PeriodComparison";
import { sourceLabel } from "./source";
import type { AggregateResponse, CurrentSummary, EffectiveCurrentLocation, ForecastResponse, PrecipitationSample, Station } from "./types";

const HOUR_OPTIONS = [
  { value: "24", label: "Last 24 hours" },
  { value: "48", label: "Last 48 hours" },
  { value: "168", label: "Last 7 days" },
  { value: "720", label: "Last 30 days" },
  { value: "custom", label: "Custom range" },
];

interface VarDef { key: string; label: string; unit: string; }

const CHART_VARIABLES: VarDef[] = [
  { key: "solar_radiation_avg", label: "Solar radiation", unit: "W/m²" },
  { key: "temperature_avg", label: "Temperature", unit: "°C" },
  { key: "uv_index_avg", label: "UV index", unit: "" },
  { key: "humidity_avg", label: "Humidity", unit: "%" },
  { key: "cloud_cover_avg", label: "Cloud cover", unit: "%" },
  { key: "wind_speed_avg", label: "Wind speed", unit: "km/h" },
];

const SECONDARY_CHART_VARIABLES: VarDef[] = [
  { key: "precipitation_rate_avg", label: "Precip. rate", unit: "mm/h" },
  { key: "precipitation_total_avg", label: "Precip. total", unit: "mm" },
];

const SUMMARY_VARIABLES: VarDef[] = [
  ...CHART_VARIABLES,
  ...SECONDARY_CHART_VARIABLES,
  { key: "pressure_avg", label: "Pressure", unit: "hPa" },
  { key: "wind_gust_avg", label: "Wind gust", unit: "km/h" },
  { key: "wind_direction_avg", label: "Wind direction", unit: "°" },
];

 
const EFFECTIVE_METRICS = [
  { key: "temperature", label: "Temperature", decimals: 1 },
  { key: "solar_radiation", label: "Solar radiation", decimals: 0 },
  { key: "humidity", label: "Humidity", decimals: 0 },
  { key: "pressure", label: "Pressure", decimals: 1 },
  { key: "wind_speed", label: "Wind speed", decimals: 1 },
  { key: "wind_gust", label: "Wind gust", decimals: 1 },
  { key: "wind_direction", label: "Wind direction", decimals: 0 },
  { key: "uv_index", label: "UV index", decimals: 1 },
  { key: "cloud_cover", label: "Cloud cover", decimals: 0 },
  { key: "visibility", label: "Visibility", decimals: 0 },
] as const;

const LATEST_METRICS = [
  { key: "temperature", label: "Temperature", unit: "°C", decimals: 1 },
  { key: "solar_radiation", label: "Solar radiation", unit: "W/m²", decimals: 0 },
  { key: "uv_index", label: "UV index", unit: "", decimals: 1 },
  { key: "humidity", label: "Humidity", unit: "%", decimals: 0 },
  { key: "precipitation_rate", label: "Precipitation rate", unit: "mm/h", decimals: 1 },
  { key: "precipitation_total", label: "Precipitation total", unit: "mm", decimals: 1 },
  { key: "pressure", label: "Pressure", unit: "hPa", decimals: 1 },
  { key: "wind_speed", label: "Wind speed", unit: "km/h", decimals: 1 },
  { key: "wind_direction", label: "Wind direction", unit: "°", decimals: 0 },
] as const;

function localDateValue(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}
function dateRangeToUtc(startDate: string, endDate: string): { start: string; end: string } {
  const start = new Date(`${startDate}T00:00:00-03:00`);
  const end = new Date(`${endDate}T00:00:00-03:00`);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

function formatHour(hour: string): string {
  const normalized = hour.includes("T") ? hour : hour.replace(" ", "T");
  const d = new Date(normalized.length === 16 ? `${normalized}:00Z` : normalized);
  if (Number.isNaN(d.getTime())) return hour;
  return d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatObservedAt(observedAt: string): string {
  const date = new Date(observedAt);
  if (Number.isNaN(date.getTime())) return observedAt;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

interface Category { label: string; color: string; }
const UV_TIERS: { max: number; label: string; color: string }[] = [
  { max: 2, label: "Low", color: "#4caf50" }, { max: 5, label: "Moderate", color: "#ffb300" },
  { max: 7, label: "High", color: "#fb8c00" }, { max: 10, label: "Very High", color: "#e53935" },
  { max: Infinity, label: "Extreme", color: "#7e57c2" },
];
function uvInfo(v: number): { label: string; color: string; index: number } {
  let idx = 0;
  for (let i = 0; i < UV_TIERS.length; i++) if (v <= UV_TIERS[i]!.max) { idx = i; break; }
  const t = UV_TIERS[idx] ?? UV_TIERS[UV_TIERS.length - 1]!;
  return { label: t.label, color: t.color, index: idx };
}
function solarCategory(v: number): Category {
  if (v <= 100) return { label: "Very Low", color: "#90a4ae" };
  if (v <= 300) return { label: "Low", color: "#42a5f5" };
  if (v <= 600) return { label: "Moderate", color: "#ffb300" };
  if (v <= 900) return { label: "High", color: "#fb8c00" };
  return { label: "Very High", color: "#e53935" };
}
function tempColor(v: number): string {
  if (v <= 0) return "#2196f3";
  if (v < 15) return "#4caf50";
  if (v < 25) return "#ffb300";
  return "#e53935";
}
export default function App() {
  const [stations, setStations] = useState<Station[]>([]);
  const [selectedStationIds, setSelectedStationIds] = useState<string[] | null>(null);
  const [enabledSourceIds, setEnabledSourceIds] = useState<string[] | null>(null);
  const [rangePreset, setRangePreset] = useState("24");
  const [customStartDate, setCustomStartDate] = useState(() => {
    const date = new Date(); date.setDate(date.getDate() - 6); return localDateValue(date);
  });
  const [customEndDate, setCustomEndDate] = useState(() => localDateValue(new Date()));
  const [appliedRange, setAppliedRange] = useState<{ start: string; end: string } | null>(null);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const hours = appliedRange
    ? Math.max(1, Math.ceil((Date.parse(appliedRange.end) - Date.parse(appliedRange.start)) / 3_600_000))
    : rangePreset === "custom" ? 24 : Number(rangePreset);
  const granularity = hours <= 48 ? "5m" : "1h";
  const [data, setData] = useState<AggregateResponse | null>(null);
  const [aggregateLoading, setAggregateLoading] = useState(true);
  const [currentSummaries, setCurrentSummaries] = useState<CurrentSummary[]>([]);
  const [effectiveCurrent, setEffectiveCurrent] = useState<EffectiveCurrentLocation[]>([]);
  const [currentLoading, setCurrentLoading] = useState(true);
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [precipitationSamples, setPrecipitationSamples] = useState<PrecipitationSample[]>([]);
  const [precipitationLoading, setPrecipitationLoading] = useState(false);
  const [precipitationError, setPrecipitationError] = useState<string | null>(null);
  const [forecast, setForecast] = useState<ForecastResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeStationIds = useMemo(() => stations
    .filter((station) =>
      (selectedStationIds === null || selectedStationIds.includes(station.id)) &&
      (enabledSourceIds === null || enabledSourceIds.includes(station.source_id)),
    )
    .map((station) => station.id), [stations, selectedStationIds, enabledSourceIds]);
  useEffect(() => {
    let cancelled = false;
    fetchStations(24)
      .then((next) => { if (!cancelled) setStations(next); })
      .catch((e) => { if (!cancelled) setError(String(e)); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchCurrentReadings()
      .then((next) => {
        if (!cancelled) {
          setCurrentSummaries(next.summaries);
          setEffectiveCurrent(next.effectiveCurrent);
        }
      })
      .catch((e) => { if (!cancelled) setCurrentError(String(e)); })
      .finally(() => { if (!cancelled) setCurrentLoading(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    // Fetch once per mount (first load / browser refresh) and whenever the
    // user changes a filter. No polling: an idle tab generates zero queries
    // (D1 read conservation, see docs/emergency-d1-mode.md).
    const refresh = async () => {
      setError(null);
      setAggregateLoading(true);
      try {
        if (activeStationIds.length === 0) {
          setData((previous) => ({
            columns: previous?.columns ?? [],
            rows: [],
            filters: { hours, station: null, stations: [] },
          }));
          return;
        }
        const next = await fetchAggregates({
          hours, stations: activeStationIds,
          start: appliedRange?.start, end: appliedRange?.end, granularity,
          signal: controller.signal,
        });
        if (!cancelled) setData(next);
      } catch (e) {
        if (!cancelled && !(e instanceof DOMException && e.name === "AbortError")) setError(String(e));
      } finally {
        if (!cancelled) setAggregateLoading(false);
      }
    };
    void refresh();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [hours, activeStationIds, appliedRange, granularity]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    if (hours > 48 || (selectedStationIds !== null && selectedStationIds.length === 0)) {
      setPrecipitationSamples([]);
      setPrecipitationLoading(false);
      setPrecipitationError(null);
      return () => controller.abort();
    }
    setPrecipitationLoading(true);
    setPrecipitationError(null);
    // Clear the previous selection immediately so a comparison never pairs
    // new station choices with old samples.
    setPrecipitationSamples([]);
    fetchPrecipitationSamples({
      hours,
      stations: activeStationIds,
      start: appliedRange?.start, end: appliedRange?.end,
      signal: controller.signal,
    })
      .then((next) => { if (!cancelled) setPrecipitationSamples(next.samples); })
      .catch((error) => {
        if (!cancelled && !(error instanceof DOMException && error.name === "AbortError")) {
          setPrecipitationError(String(error));
        }
      })
      .finally(() => { if (!cancelled) setPrecipitationLoading(false); });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [hours, activeStationIds, appliedRange]);

  useEffect(() => {
    let cancelled = false;
    // Same policy as aggregates: fetch once per mount, no polling.
    const refresh = async () => {
      try {
        const next = await fetchForecast();
        if (!cancelled && next) setForecast(next);
      } catch (e) { if (!cancelled) setError(String(e)); }
    };
    void refresh();
    return () => {
      cancelled = true;
    };
  }, []);

  const stationNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of stations) map.set(s.id, s.name);
    return map;
  }, [stations]);
  const stationLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const station of stations) {
      map.set(station.id, `${station.name} — ${sourceLabel(station.source_id)}`);
    }
    return map;
  }, [stations]);
  const stationsBySource = useMemo(() => {
    const groups = new Map<string, Station[]>();
    for (const station of stations) {
      const group = groups.get(station.source_id) ?? [];
      group.push(station);
      groups.set(station.source_id, group);
    }
    return groups;
  }, [stations]);
  const selectedStationIdSet = useMemo(
    () => new Set(selectedStationIds ?? stations.map((station) => station.id)),
    [selectedStationIds, stations],
  );
  const enabledSourceIdSet = useMemo(
    () => new Set(enabledSourceIds ?? Array.from(stationsBySource.keys())),
    [enabledSourceIds, stationsBySource],
  );
  const selectedStations = useMemo(() => stations.filter((station) =>
    selectedStationIdSet.has(station.id) && enabledSourceIdSet.has(station.source_id),
  ), [stations, selectedStationIdSet, enabledSourceIdSet]);
  const currentSummariesByStation = useMemo(() => {
    const map = new Map<string, CurrentSummary>();
    for (const summary of currentSummaries) map.set(summary.location_id, summary);
    return map;
  }, [currentSummaries]);
  const openMeteoSummaries = useMemo(
    () => currentSummaries.filter((summary) => summary.source_id === "open-meteo-current"),
    [currentSummaries],
  );
  const openMeteoIsFresh = openMeteoSummaries.some((summary) => {
    const age = Date.now() - Date.parse(summary.observed_at);
    return Number.isFinite(age) && age >= 0 && age <= 30 * 60_000;
  });
  const forecastSummary = useMemo(() => {
    const hourly = forecast?.hourly ?? [];
    if (hourly.length === 0) return null;
    const next6 = hourly.slice(0, 6);
    const next24 = hourly.slice(0, 24);
    const rainProb = Math.max(0, ...next6.map((hour) => hour.precipitationProbability));
    const temperatures = next24.map((hour) => hour.temperature);
    return {
      currentTemp: hourly[0]!.temperature,
      rainProb,
      maxTemp: Math.max(...temperatures),
      minTemp: Math.min(...temperatures),
    };
  }, [forecast]);
  const visibleStationIds = useMemo(() => {
    const ids = new Set((data?.rows ?? []).map((r) => r.station_id));
    return Array.from(ids);
  }, [data]);
  const toggleCurrentStation = (stationId: string, checked: boolean) => {
    const selectedIds = new Set(selectedStationIds ?? stations.map((station) => station.id));
    if (checked) selectedIds.add(stationId);
    else selectedIds.delete(stationId);
    setSelectedStationIds(Array.from(selectedIds));
  };
  const toggleCurrentSource = (sourceId: string, checked: boolean) => {
    const enabledIds = new Set(enabledSourceIds ?? Array.from(stationsBySource.keys()));
    if (checked) enabledIds.add(sourceId);
    else enabledIds.delete(sourceId);
    setEnabledSourceIds(Array.from(enabledIds));
  };
  const selectAllCurrentSources = (checked: boolean) => setEnabledSourceIds(checked ? null : []);
  const selectAllCurrentStations = (checked: boolean) => setSelectedStationIds(checked ? null : []);
  return (
    <div className="app">
      <header className="header"><h1>Meteo Data Dashboard</h1><div className="controls">
        <label>Time period<select value={rangePreset} onChange={(event) => { setRangePreset(event.target.value); setAppliedRange(null); setRangeError(null); }}>{HOUR_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
      </div></header>
      {rangePreset === "custom" && <div className="custom-range-controls">
        <label>Start date<input type="date" value={customStartDate} max={customEndDate} onChange={(event) => setCustomStartDate(event.target.value)} /></label>
        <label>End date<input type="date" value={customEndDate} min={customStartDate} max={localDateValue(new Date())} onChange={(event) => setCustomEndDate(event.target.value)} /></label>
        <button type="button" onClick={() => {
          if (!customStartDate || !customEndDate || customEndDate < customStartDate) { setRangeError("Choose a valid start and end date."); return; }
          const next = dateRangeToUtc(customStartDate, customEndDate);
          if (Date.parse(next.end) - Date.parse(next.start) > 30 * 24 * 60 * 60 * 1000) { setRangeError("The maximum selectable range is 30 days."); return; }
          setRangeError(null); setAppliedRange(next);
        }}>Apply range</button>
        <span className="custom-range-hint">Dates use America/Sao_Paulo time · maximum range: 30 days.</span>
      </div>}
      {rangeError && <div className="error">{rangeError}</div>}
      {error && <div className="error">{error}</div>}
      {!data && !error && <div className="loading">Loading…</div>}
      {(data || currentSummaries.length > 0 || stations.length > 0) && <main>
        <section className="summary current-section" aria-label="Latest readings">
          <div className="section-heading">
            <h2>Latest readings</h2>
            <span className="section-updated">
              {currentSummaries.length > 0 && <>Updated {formatObservedAt(currentSummaries.reduce((latest, summary) => summary.observed_at > latest ? summary.observed_at : latest, currentSummaries[0]!.observed_at))}</>}
            </span>
          </div>
          <section className="source-selector source-selector-compact" aria-label="Sources and stations">
            <div className="source-selector-title">
              <div><h3>Sources and stations</h3><span>Choose which station series appear in the charts</span></div>
              <div className="source-actions">
                <button type="button" onClick={() => selectAllCurrentSources(true)}>All sources</button>
                <button type="button" onClick={() => selectAllCurrentSources(false)}>No sources</button>
                <button type="button" onClick={() => selectAllCurrentStations(true)}>All stations</button>
                <button type="button" onClick={() => selectAllCurrentStations(false)}>No stations</button>
              </div>
            </div>
            <div className="source-groups source-groups-compact">
              {Array.from(stationsBySource, ([sourceId, sourceStations]) => {
                const sourceEnabled = enabledSourceIdSet.has(sourceId);
                const selectedCount = sourceStations.filter((station) => selectedStationIdSet.has(station.id)).length;
                return <article className={`source-group source-group-compact${sourceEnabled ? " is-enabled" : " is-disabled"}`} key={sourceId}>
                  <button className={`source-title-toggle${sourceEnabled ? " is-active" : ""}`} type="button"
                    aria-pressed={sourceEnabled} onClick={() => toggleCurrentSource(sourceId, !sourceEnabled)}>
                    <span className="source-status-dot" />
                    <strong>{sourceLabel(sourceId)}</strong>
                    <small>{sourceEnabled ? "Active" : "Disabled"}</small>
                  </button>
                  <div className="source-station-chips">
                    {sourceStations.map((station) => {
                      const selected = selectedStationIdSet.has(station.id);
                      return <button className={`station-chip${selected ? " is-selected" : ""}`} type="button" key={station.id}
                        aria-pressed={selected} disabled={!sourceEnabled}
                        onClick={() => toggleCurrentStation(station.id, !selected)}>{station.name}</button>;
                    })}
                  </div>
                  <span className="source-selection-count">{selectedCount} / {sourceStations.length} stations selected</span>
                </article>;
              })}
              <article className="source-group source-group-compact source-monitor-card">
                <div className="source-monitor-heading">
                  <span className={`source-status-dot ${openMeteoIsFresh ? "is-online" : "is-offline"}`} />
                  <strong>Open-Meteo</strong>
                  <small>{openMeteoIsFresh ? "Receiving data" : "No fresh data"}</small>
                </div>
                <div className="open-meteo-status">
                  {(() => {
                    const openMeteoRows = openMeteoSummaries;
                    if (openMeteoRows.length === 0) return <span>No recent observations received</span>;
                    return openMeteoRows.map((summary) => {
                      const available = EFFECTIVE_METRICS.filter((metric) => {
                        const value = summary[metric.key as keyof CurrentSummary];
                        return typeof value === "number" && Number.isFinite(value);
                      }).length;
                      return <div className="open-meteo-location" key={summary.location_id}>
                        <strong>{summary.station_name}</strong>
                        <span>{available}/10 fields received</span>
                        <small>Observed: {formatObservedAt(summary.observed_at)}</small>
                      </div>;
                    });
                  })()}
                </div>
                <span className="source-selection-count">Used as fallback when Weather.com data is missing or invalid · forecast shown separately</span>
              </article>
            </div>
          </section>
          {effectiveCurrent.length > 0 && (
            <section className="effective-current-section" aria-label="Consolidated current readings">
              <div className="section-heading">
                <h2>Consolidated current conditions</h2>
                <span className="section-updated">Best valid value per variable</span>
              </div>
              <div className="effective-current-grid">
                {effectiveCurrent.map((entry) => (
                  <article className="latest-station-card effective-current-card" key={entry.location.id}>
                    <header className="latest-station-header">
                      <div>
                        <h3>{entry.location.name}</h3>
                        <span className="latest-source">Weather.com priority · Open-Meteo fallback</span>
                      </div>
                    </header>
                    <dl className="latest-metric-grid">
                      {EFFECTIVE_METRICS.map((metric) => {
                        const reading = entry.values[metric.key];
                        const numericValue = reading?.value ?? null;
                        const uv = metric.key === "uv_index" && numericValue !== null ? uvInfo(numericValue) : null;
                        const solar = metric.key === "solar_radiation" && numericValue !== null ? solarCategory(numericValue) : null;
                        const color = solar?.color ?? uv?.color ?? (metric.key === "temperature" && numericValue !== null ? tempColor(numericValue) : undefined);
                        return (
                          <div className="latest-metric effective-current-metric" key={metric.key}>
                            <dt>{metric.label}</dt>
                            <dd style={{ color }}>
                              {reading ? <>
                                {numericValue!.toFixed(metric.decimals)}{reading.unit ? ` ${reading.unit}` : ""}
                                {uv && <small> · {uv.label}</small>}
                              </> : "–"}
                            </dd>
                            {reading && (
                              <small className="effective-current-source">
                                {sourceLabel(reading.source_id)}
                                {reading.fallback && <span className="effective-fallback"> · fallback</span>}
                                {" · "}{formatObservedAt(reading.observed_at)}
                              </small>
                            )}
                          </div>
                        );
                      })}
                    </dl>
                  </article>
                ))}
              </div>
            </section>
          )}
          <PeriodComparison
            stations={stations}
            selectedStations={selectedStations}
            hours={hours}
            rows={data && data.filters.hours === hours ? data.rows : []}
            loading={aggregateLoading}
            precipitationSamples={precipitationSamples}
            precipitationLoading={precipitationLoading}
            precipitationError={precipitationError}
          />
          {selectedStations.length > 0 && (
            <div className="latest-observation-grid">
              {selectedStations.map((station) => {
                const summary = currentSummariesByStation.get(station.id);
                return <article className="latest-station-card" key={station.id}>
                  <header className="latest-station-header">
                    <div>
                      <h3>{station.name}</h3>
                      <span className="latest-source">{sourceLabel(station.source_id)}</span>
                    </div>
                    {summary && <time className="current-observed" dateTime={summary.observed_at}>{formatObservedAt(summary.observed_at)}</time>}
                  </header>
                  <dl className="latest-metric-grid">
                    {LATEST_METRICS.map((metric) => {
                      const value = summary?.[metric.key as keyof CurrentSummary];
                      const numericValue = typeof value === "number" ? value : null;
                      const solar = metric.key === "solar_radiation" && numericValue !== null ? solarCategory(numericValue) : null;
                      const uv = metric.key === "uv_index" && numericValue !== null ? uvInfo(numericValue) : null;
                      const color = solar?.color ?? uv?.color ?? (metric.key === "temperature" && numericValue !== null ? tempColor(numericValue) : undefined);
                      return <div className="latest-metric" key={metric.key}>
                        <dt>{metric.label}</dt>
                        <dd style={{ color }}>
                          {numericValue === null ? "–" : <>
                            {numericValue.toFixed(metric.decimals)}{metric.unit ? ` ${metric.unit}` : ""}
                            {uv && <small> · {uv.label}</small>}
                            {metric.key === "wind_direction" && <span className="latest-wind-arrow" style={{ transform: `rotate(${(numericValue % 360) + 180}deg)` }}>↑</span>}
                          </>}
                        </dd>
                      </div>;
                    })}
                  </dl>
                </article>;
              })}
            </div>
          )}
          {currentError && <p className="current-error">{currentError}</p>}
          {currentLoading && <p className="empty-current">Loading…</p>}
          {!currentLoading && !currentError && currentSummaries.length === 0 && <p className="empty-current">No current readings available</p>}
        </section>
        <section className="graphic-section" aria-label="Graphic Data">
          <h2 className="major-section-title">Graphic Data</h2>
        {forecastSummary && <section className="chart-card forecast-card">
          <span className="summary-label">📡 Forecast</span>
          <div className="forecast-temp">{forecastSummary.currentTemp.toFixed(1)}°C</div>
          <div className="forecast-detail">Rain next 6h: {forecastSummary.rainProb.toFixed(0)}%</div>
          <div className="forecast-detail">Today: {forecastSummary.minTemp.toFixed(0)}° / {forecastSummary.maxTemp.toFixed(0)}°</div>
          <div className="forecast-attribution">Forecast provided by Open-Meteo</div>
        </section>}
        <WeatherCharts rows={data?.rows ?? []} stations={selectedStations} forecast={forecast} granularity={data?.filters.granularity ?? "1h"} loading={aggregateLoading} />
        </section>
        <section className="table-section" aria-label="Table with data">
          <h2 className="major-section-title">Table with data</h2>
          <section className="chart-card secondary-data"><h2>{data?.filters.granularity === "5m" ? "Recent observations" : "Latest hourly averages"}</h2><div className="table-wrap"><table><thead><tr><th>Station</th><th>Hour</th>{SUMMARY_VARIABLES.map((v) => <th key={v.key}>{v.label}</th>)}</tr></thead><tbody>{data?.rows.slice().sort((a, b) => b.hour.localeCompare(a.hour)).slice(0, visibleStationIds.length * 2).map((row, i) => <tr key={i}><td>{stationLabels.get(row.station_id) ?? stationNames.get(row.station_id) ?? row.station_id}</td><td>{formatHour(row.hour)}</td>{SUMMARY_VARIABLES.map((v) => <td key={v.key}>{row[v.key as keyof AggregateResponse["rows"][number]] !== null ? Number(row[v.key as keyof AggregateResponse["rows"][number]]).toFixed(1) : "–"}</td>)}</tr>)}</tbody></table></div></section>
        </section>
      </main>}
    </div>
  );
}

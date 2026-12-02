import { useEffect, useMemo, useState } from "react";
import WeatherCharts from "./WeatherCharts";
import Indicators from "./Indicators";
import DataExport from "./DataExport";
import NotificationSettings from "./NotificationSettings";
import CurrentReadings from "./CurrentReadings";
import CurrentSharedData from "./CurrentSharedData";
import SourceStationSelector from "./SourceStationSelector";
import { fetchAggregates, fetchCurrentReadings, fetchStations } from "./api";
import { fetchForecast } from "./forecast";
import type { AggregateResponse, CurrentSummary, ForecastResponse, Station } from "./types";

const HOUR_OPTIONS = [
  { value: "24", label: "Last 24 hours" },
  { value: "48", label: "Last 48 hours" },
  { value: "168", label: "Last 7 days" },
  { value: "720", label: "Last 30 days" },
  { value: "custom", label: "Custom range" },
];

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

export default function App() {
  const [activeTab, setActiveTab] = useState<"indicators" | "current" | "visualizations">("current");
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
  const granularity: "5m" = "5m";
  const [data, setData] = useState<AggregateResponse | null>(null);
  const [aggregateLoading, setAggregateLoading] = useState(true);
  const [currentSummaries, setCurrentSummaries] = useState<CurrentSummary[]>([]);
  const [currentLoading, setCurrentLoading] = useState(true);
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [forecast, setForecast] = useState<ForecastResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Keep the selected station ID array stable when only last-observation
  // timestamps change during the five-minute status refresh. Otherwise the
  // chart request would run again even though the station inventory is unchanged.
  const stationSelectionKey = stations.map((station) => `${station.id}:${station.source_id}`).join("|");
  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    const refreshCurrentData = async () => {
      if (cancelled || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      const [stationResult, summaryResult] = await Promise.allSettled([
        fetchStations(24),
        fetchCurrentReadings(),
      ]);
      if (!cancelled) {
        if (stationResult.status === "fulfilled") {
          setStations(stationResult.value);
          setError(null);
        } else {
          setError("Could not load the station list. Please try again.");
        }
        if (summaryResult.status === "fulfilled") {
          setCurrentSummaries(summaryResult.value);
          setCurrentError(null);
        } else {
          setCurrentError("Could not load the latest readings. Please try again.");
        }
        setCurrentLoading(false);
      }
      inFlight = false;
    };
    void refreshCurrentData();
    const interval = window.setInterval(() => void refreshCurrentData(), 5 * 60_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refreshCurrentData();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    // Load the full station dataset for the selected period once. Source and
    // station selectors filter these rows locally, without issuing new queries.
    const refresh = async () => {
      setError(null);
      setAggregateLoading(true);
      try {
        if (!stationSelectionKey) {
          setData((previous) => ({
            columns: previous?.columns ?? [],
            rows: [],
            filters: { hours, station: null, stations: [] },
          }));
          return;
        }
        const next = await fetchAggregates({
          hours,
          start: appliedRange?.start,
          end: appliedRange?.end,
          granularity,
          signal: controller.signal,
        });
        if (!cancelled) setData(next);
      } catch (e) {
        if (!cancelled && !(e instanceof DOMException && e.name === "AbortError")) {
          setError("Could not load historical chart data. Please try again.");
        }
      } finally {
        if (!cancelled) setAggregateLoading(false);
      }
    };
    void refresh();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [hours, stationSelectionKey, appliedRange, granularity]);

  useEffect(() => {
    let cancelled = false;
    // Same policy as aggregates: fetch once per mount, no polling.
    const refresh = async () => {
      try {
        const next = await fetchForecast();
        if (!cancelled && next) setForecast(next);
      } catch (e) { if (!cancelled) setError("Could not load the forecast. Please try again."); }
    };
    void refresh();
    return () => {
      cancelled = true;
    };
  }, []);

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
  const visibleStationIdSet = useMemo(
    () => new Set(selectedStations.map((station) => station.id)),
    [selectedStations],
  );
  const selectedAggregateRows = useMemo(
    () => (data?.rows ?? []).filter((row) => visibleStationIdSet.has(row.station_id)),
    [data, visibleStationIdSet],
  );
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
    <div className="app dashboard-shell">
      <aside className="sidebar" aria-label="Main navigation">
        <div className="sidebar-brand"><span className="sidebar-brand-mark">M</span><span>Meteo Data</span></div>
        <nav className="sidebar-nav">
          <button type="button" className={activeTab === "indicators" ? "sidebar-tab is-active" : "sidebar-tab"} aria-current={activeTab === "indicators" ? "page" : undefined} onClick={() => setActiveTab("indicators")}>
            <span className="sidebar-tab-icon">◫</span><span>Indicators</span>
          </button>
          <button type="button" className={activeTab === "current" ? "sidebar-tab is-active" : "sidebar-tab"} aria-current={activeTab === "current" ? "page" : undefined} onClick={() => setActiveTab("current")}>
            <span className="sidebar-tab-icon">◷</span><span>Current readings</span>
          </button>
          <button type="button" className={activeTab === "visualizations" ? "sidebar-tab is-active" : "sidebar-tab"} aria-current={activeTab === "visualizations" ? "page" : undefined} onClick={() => setActiveTab("visualizations")}>
            <span className="sidebar-tab-icon">▥</span><span>Visualizations</span>
          </button>
        </nav>
        <div className="sidebar-footer">Weather monitoring</div>
      </aside>
      <div className="dashboard-main">
        <header className="header">
          <div><h1>Meteo Data Dashboard</h1><p className="page-subtitle">{activeTab === "indicators" ? "Indicators" : activeTab === "current" ? "Current readings" : "Visualizations"}</p></div>
        </header>
        {error && <div className="error">{error}</div>}
        {!data && !error && <div className="loading">Loading…</div>}
        {(data || currentSummaries.length > 0 || stations.length > 0) && (
          <main className="dashboard-page-content">
            {activeTab === "indicators" && <Indicators stations={stations} summaries={currentSummaries} />}
            {activeTab === "current" && (
        <section className="summary current-section" aria-label="Latest readings">
          <NotificationSettings onError={setError} />
          <SourceStationSelector
            stationsBySource={stationsBySource}
            enabledSourceIds={enabledSourceIdSet}
            selectedStationIds={selectedStationIdSet}
            onToggleSource={toggleCurrentSource}
            onToggleStation={toggleCurrentStation}
            onSelectAllSources={selectAllCurrentSources}
            onSelectAllStations={selectAllCurrentStations}
          />
          <CurrentSharedData
            summaries={currentSummaries}
            visibleSourceIds={Array.from(enabledSourceIdSet)}
            visibleStationIds={Array.from(selectedStationIdSet)}
          />
          <CurrentReadings
            stations={stations}
            summaries={currentSummaries}
            loading={currentLoading}
            error={currentError}
            visibleSourceIds={Array.from(enabledSourceIdSet)}
            visibleStationIds={Array.from(selectedStationIdSet)}
          />
        </section>
            )}
            {activeTab === "visualizations" && (
              <>
                <section className="visualization-period" aria-labelledby="visualization-period-title">
                  <div className="visualization-period-heading">
                    <div>
                      <h2 id="visualization-period-title">Analysis period</h2>
                      <p>All charts below use the selected interval.</p>
                    </div>
                    <div className="visualization-period-active" aria-live="polite">
                      <span>Currently applied</span>
                      <strong>
                        {appliedRange
                          ? `${customStartDate} – ${customEndDate}`
                          : rangePreset === "custom"
                            ? "Last 24 hours"
                            : HOUR_OPTIONS.find((option) => option.value === rangePreset)?.label ?? "Last 24 hours"}
                      </strong>
                    </div>
                  </div>
                  <div className="visualization-period-controls">
                    <label>
                      Time period
                      <select value={rangePreset} onChange={(event) => { setRangePreset(event.target.value); setAppliedRange(null); setRangeError(null); }}>
                        {HOUR_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      </select>
                    </label>
                    {rangePreset === "custom" && (
                      <>
                        <label>Start date<input type="date" value={customStartDate} max={customEndDate} onChange={(event) => setCustomStartDate(event.target.value)} /></label>
                        <label>End date<input type="date" value={customEndDate} min={customStartDate} max={localDateValue(new Date())} onChange={(event) => setCustomEndDate(event.target.value)} /></label>
                        <button type="button" onClick={() => {
                          if (!customStartDate || !customEndDate || customEndDate < customStartDate) { setRangeError("Choose a valid start and end date."); return; }
                          const next = dateRangeToUtc(customStartDate, customEndDate);
                          if (Date.parse(next.end) - Date.parse(next.start) > 30 * 24 * 60 * 60 * 1000) { setRangeError("The maximum selectable range is 30 days."); return; }
                          setRangeError(null); setAppliedRange(next);
                        }}>Apply range</button>
                      </>
                    )}
                  </div>
                  <p className="visualization-period-hint">Dates use America/Sao_Paulo time · maximum range: 30 days.</p>
                  {rangeError && <p className="visualization-period-error" role="alert">{rangeError}</p>}
                </section>
                <SourceStationSelector
                  stationsBySource={stationsBySource}
                  enabledSourceIds={enabledSourceIdSet}
                  selectedStationIds={selectedStationIdSet}
                  onToggleSource={toggleCurrentSource}
                  onToggleStation={toggleCurrentStation}
                  onSelectAllSources={selectAllCurrentSources}
                  onSelectAllStations={selectAllCurrentStations}
                />
                <section className="graphic-section" aria-label="Visualizations">
                  <h2 className="major-section-title">Visualizations</h2>
                  <WeatherCharts rows={selectedAggregateRows} stations={selectedStations} forecast={forecast} granularity={data?.filters.granularity ?? "5m"} loading={aggregateLoading} />
                </section>
                <DataExport stations={stations} />
              </>
            )}
          </main>
        )}
      </div>
    </div>
  );
}

import { useMemo, useState } from "react";
import { fetchAggregates } from "./api";
import { sourceLabel } from "./source";
import type { AggregateRow, Station } from "./types";

interface DataExportProps { stations: Station[]; }

const FIELDS: { key: keyof AggregateRow; label: string; group: string }[] = [
  { key: "temperature_avg", label: "Temperature average (°C)", group: "Temperature" },
  { key: "temperature_min", label: "Temperature minimum (°C)", group: "Temperature" },
  { key: "temperature_max", label: "Temperature maximum (°C)", group: "Temperature" },
  { key: "solar_radiation_avg", label: "Solar radiation average (W/m²)", group: "Solar radiation" },
  { key: "solar_radiation_min", label: "Solar radiation minimum (W/m²)", group: "Solar radiation" },
  { key: "solar_radiation_max", label: "Solar radiation maximum (W/m²)", group: "Solar radiation" },
  { key: "humidity_avg", label: "Humidity average (%)", group: "Humidity" },
  { key: "humidity_min", label: "Humidity minimum (%)", group: "Humidity" },
  { key: "humidity_max", label: "Humidity maximum (%)", group: "Humidity" },
  { key: "pressure_avg", label: "Pressure average (hPa)", group: "Pressure" },
  { key: "wind_speed_avg", label: "Wind speed average (km/h)", group: "Wind" },
  { key: "wind_direction_avg", label: "Wind direction average (°)", group: "Wind" },
  { key: "wind_gust_avg", label: "Wind gust average (km/h)", group: "Wind" },
  { key: "precipitation_rate_avg", label: "Precipitation rate average (mm/h)", group: "Precipitation" },
  { key: "precipitation_total_avg", label: "Precipitation total (mm)", group: "Precipitation" },
  { key: "uv_index_avg", label: "UV index average", group: "UV" },
  { key: "uv_index_max", label: "UV index maximum", group: "UV" },
  { key: "cloud_cover_avg", label: "Cloud cover average (%)", group: "Cloud cover" },
  { key: "visibility_avg", label: "Visibility average (m)", group: "Visibility" },
];

function localDateValue(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\\r\\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toUtcRange(startDate: string, endDate: string) {
  const start = new Date(`${startDate}T00:00:00-03:00`);
  const end = new Date(`${endDate}T00:00:00-03:00`);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

export default function DataExport({ stations }: DataExportProps) {
  const [startDate, setStartDate] = useState(() => {
    const date = new Date(); date.setDate(date.getDate() - 6); return localDateValue(date);
  });
  const [endDate, setEndDate] = useState(() => localDateValue(new Date()));
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const [stationIds, setStationIds] = useState<string[]>([]);
  const [fieldKeys, setFieldKeys] = useState<string[]>(FIELDS.map((field) => String(field.key)));
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultCount, setResultCount] = useState<number | null>(null);

  const sources = useMemo(() => Array.from(new Set(stations.map((station) => station.source_id))), [stations]);
  const activeSourceIds = sourceIds.length > 0 ? sourceIds : sources;
  const availableStations = useMemo(
    () => stations.filter((station) => activeSourceIds.includes(station.source_id)),
    [stations, activeSourceIds],
  );
  const selectedStationIds = stationIds.length > 0
    ? stationIds.filter((id) => availableStations.some((station) => station.id === id))
    : availableStations.map((station) => station.id);

  const toggleSource = (id: string) => {
    setSourceIds((current) => {
      const selected = new Set(current.length > 0 ? current : sources);
      if (selected.has(id)) selected.delete(id); else selected.add(id);
      return selected.size === sources.length ? [] : Array.from(selected);
    });
    setStationIds([]);
  };
  const toggleStation = (id: string) => {
    setStationIds((current) => {
      const selected = new Set(current.length > 0 ? current : availableStations.map((station) => station.id));
      if (selected.has(id)) selected.delete(id); else selected.add(id);
      return selected.size === availableStations.length ? [] : Array.from(selected);
    });
  };
  const toggleField = (key: string) => setFieldKeys((current) =>
    current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
  );

  const exportCsv = async () => {
    setError(null);
    setResultCount(null);
    if (!startDate || !endDate || endDate < startDate) {
      setError("Choose a valid date range.");
      return;
    }
    if (Date.parse(`${endDate}T00:00:00-03:00`) - Date.parse(`${startDate}T00:00:00-03:00`) >= 30 * 24 * 60 * 60 * 1000) {
      setError("The maximum selectable range is 30 days.");
      return;
    }
    if (selectedStationIds.length === 0) {
      setError("Select at least one station.");
      return;
    }
    if (fieldKeys.length === 0) {
      setError("Select at least one data field.");
      return;
    }
    setExporting(true);
    try {
      const range = toUtcRange(startDate, endDate);
      const response = await fetchAggregates({
        stations: selectedStationIds,
        start: range.start,
        end: range.end,
        granularity: "5m",
      });
      const fields = FIELDS.filter((field) => fieldKeys.includes(String(field.key)));
      const headers = ["Source", "Station", "Timestamp (UTC)", "Observation count", "Interpolated", ...fields.map((field) => field.label)];
      const lines = response.rows
        .slice()
        .sort((a, b) => a.hour.localeCompare(b.hour) || a.station_name.localeCompare(b.station_name))
        .map((row) => [
          sourceLabel(row.source_id ?? stations.find((station) => station.id === row.station_id)?.source_id ?? ""),
          row.station_name,
          row.hour,
          row.observation_count,
          row.is_interpolated ? "true" : "false",
          ...fields.map((field) => row[field.key] ?? ""),
        ]);
      const csv = "\\uFEFF" + [headers, ...lines].map((line) => line.map(csvCell).join(";")).join("\\r\\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `meteo-data-${startDate}-to-${endDate}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setResultCount(lines.length);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setExporting(false);
    }
  };

  const allFieldsSelected = fieldKeys.length === FIELDS.length;
  return (
    <section className="data-export-section" aria-label="Data export">
      <div className="data-export-heading">
        <div><h2 className="major-section-title">Data export</h2><p>Choose the sources, stations, period and variables to download a CSV file.</p></div>
        <span className="data-export-format">CSV · 5-minute intervals</span>
      </div>
      <div className="data-export-card">
        <div className="export-filter-block">
          <div className="export-block-heading"><h3>Sources</h3><div><button type="button" onClick={() => { setSourceIds([]); setStationIds([]); }}>All</button><button type="button" onClick={() => { setSourceIds([]); setStationIds([]); }}>Reset</button></div></div>
          <div className="export-chip-list">
            {sources.map((id) => <button type="button" key={id} className={activeSourceIds.includes(id) ? "export-chip selected" : "export-chip"} aria-pressed={activeSourceIds.includes(id)} onClick={() => toggleSource(id)}>{sourceLabel(id)}</button>)}
          </div>
        </div>
        <div className="export-filter-block">
          <div className="export-block-heading"><h3>Stations</h3><div><button type="button" onClick={() => setStationIds([])}>All</button><button type="button" onClick={() => setStationIds(availableStations.map((station) => station.id).slice(0, 0))}>None</button></div></div>
          <div className="export-chip-list">
            {availableStations.map((station) => <button type="button" key={station.id} className={selectedStationIds.includes(station.id) ? "export-chip selected" : "export-chip"} aria-pressed={selectedStationIds.includes(station.id)} onClick={() => toggleStation(station.id)}>{station.name}</button>)}
            {availableStations.length === 0 && <span className="export-muted">Select a source to see its stations.</span>}
          </div>
        </div>
        <div className="export-filter-block">
          <h3>Period</h3>
          <div className="export-date-fields">
            <label>Start date<input type="date" value={startDate} max={endDate} onChange={(event) => setStartDate(event.target.value)} /></label>
            <label>End date<input type="date" value={endDate} min={startDate} max={localDateValue(new Date())} onChange={(event) => setEndDate(event.target.value)} /></label>
          </div>
          <small className="export-muted">Dates use America/Sao_Paulo time. Maximum range: 30 days.</small>
        </div>
        <div className="export-filter-block">
          <div className="export-block-heading"><h3>Data fields</h3><div><button type="button" onClick={() => setFieldKeys(FIELDS.map((field) => String(field.key)))}>All</button><button type="button" onClick={() => setFieldKeys([])}>None</button></div></div>
          <div className="export-fields-grid">
            {Array.from(new Set(FIELDS.map((field) => field.group))).map((group) => <fieldset key={group}><legend>{group}</legend>
              {FIELDS.filter((field) => field.group === group).map((field) => <label key={String(field.key)}><input type="checkbox" checked={fieldKeys.includes(String(field.key))} onChange={() => toggleField(String(field.key))} />{field.label}</label>)}
            </fieldset>)}
          </div>
        </div>
        <div className="export-actions">
          <span>{selectedStationIds.length} stations · {fieldKeys.length} fields selected{resultCount !== null ? ` · ${resultCount.toLocaleString()} rows exported` : ""}</span>
          <button type="button" onClick={() => void exportCsv()} disabled={exporting}>{exporting ? "Preparing CSV…" : "Export CSV"}</button>
        </div>
        {error && <p className="export-error" role="alert">{error}</p>}
      </div>
    </section>
  );
}

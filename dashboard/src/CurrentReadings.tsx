import type { CurrentSummary, Station } from "./types";
import {
  formatDeviationPercent,
  getDeviationTone,
  formatObservedAt,
  formatWindDirection,
  getDeviationFromMeanPercent,
  getMean,
  getSharedObservedAt,
  filterVisibleEntries,
} from "./currentReadings";
import { sourceLabel } from "./source";
import { useI18n } from "./i18n";

interface CurrentReadingsProps {
  stations: Station[];
  summaries: CurrentSummary[];
  loading: boolean;
  error: string | null;
  visibleSourceIds: string[];
  visibleStationIds: string[];
}

const METRICS = [
  { key: "temperature", label: "Temperature", unit: "°C", decimals: 1 },
  { key: "humidity", label: "Humidity", unit: "%", decimals: 0 },
  { key: "pressure", label: "Pressure", unit: "hPa", decimals: 1 },
  { key: "solar_radiation", label: "Solar radiation", unit: "W/m²", decimals: 0 },
  { key: "wind_speed", label: "Wind speed", unit: "km/h", decimals: 1 },
  { key: "wind_gust", label: "Wind gust", unit: "km/h", decimals: 1 },
  { key: "wind_direction", label: "Wind direction", unit: "", decimals: 0 },
  { key: "precipitation_rate", label: "Precipitation rate", unit: "mm/h", decimals: 1 },
  { key: "precipitation_total", label: "Precipitation", unit: "mm", decimals: 1 },
  { key: "uv_index", label: "UV index", unit: "", decimals: 1 },
] as const;

type MetricKey = typeof METRICS[number]["key"];

function formatMetric(key: MetricKey, value: number, decimals: number, unit: string): string {
  if (key === "wind_direction") return formatWindDirection(value);
  return `${value.toFixed(decimals)}${unit ? ` ${unit}` : ""}`;
}

export default function CurrentReadings({ stations, summaries, loading, error, visibleSourceIds, visibleStationIds }: CurrentReadingsProps) {
  const { locale } = useI18n();
  const summaryByStation = new Map(summaries.map((summary) => [summary.location_id, summary]));
  const entries = stations.map((station) => ({
    id: station.id,
    name: station.name,
    sourceId: station.source_id,
    stale: station.stale === true,
    lastObservedAt: station.last_observed_at ?? null,
    summary: summaryByStation.get(station.id) ?? null,
  }));

  // Keep any summary whose station is not present in the station-status response.
  for (const summary of summaries) {
    if (!entries.some((entry) => entry.id === summary.location_id)) {
      entries.push({
        id: summary.location_id,
        name: summary.station_name,
        sourceId: summary.source_id,
        stale: false,
        lastObservedAt: summary.observed_at,
        summary,
      });
    }
  }

  // Apply exactly the same source and station selections as the historical charts.
  const visibleEntries = filterVisibleEntries(
    entries,
    new Set(visibleSourceIds),
    new Set(visibleStationIds),
  );
  const visibleSummaries = visibleEntries.flatMap((entry) => entry.summary ? [entry.summary] : []);

  const groups = new Map<string, typeof entries>();
  for (const entry of visibleEntries) {
    const group = groups.get(entry.sourceId) ?? [];
    group.push(entry);
    groups.set(entry.sourceId, group);
  }

  const sharedTimestamp = getSharedObservedAt(visibleSummaries);

  return (
    <section className="current-readings-section" aria-label="Latest readings">
      <div className="section-heading current-readings-heading">
        <div>
          <h2>Latest readings</h2>
          <p className="current-readings-description">
            Percentages show each value's deviation from the average of the same metric among stations from that source.
          </p>
        </div>
        {sharedTimestamp ? (
          <span className="section-updated">All observations: {formatObservedAt(sharedTimestamp, locale)}</span>
        ) : summaries.length > 0 ? (
          <span className="section-updated">Observation time is shown on each station</span>
        ) : null}
      </div>

      {error && <p className="current-error">{error}</p>}
      {loading && <p className="empty-current">Loading latest observations…</p>}
      {!loading && !error && summaries.length === 0 && (
        <p className="empty-current">No observations have been received yet.</p>
      )}

      <div className="current-reading-groups">
        {Array.from(groups, ([sourceId, sourceEntries]) => {
          // Build the comparison set from the exact latest values displayed in this source group.
          // Missing metrics are excluded and wind direction is not averaged because it is circular.
          const metricValues = new Map<MetricKey, number[]>();
          for (const station of sourceEntries) {
            if (!station.summary) continue;
            for (const metric of METRICS) {
              if (metric.key === "wind_direction") continue;
              const raw = station.summary[metric.key];
              if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
              const values = metricValues.get(metric.key) ?? [];
              values.push(raw);
              metricValues.set(metric.key, values);
            }
          }

          // Calculate each metric's source mean once, from the values above.
          const metricMeans = new Map<MetricKey, number>();
          for (const [key, values] of metricValues) {
            if (values.length < 2) continue;
            const mean = getMean(values);
            if (mean !== null) metricMeans.set(key, mean);
          }

          return (
            <section className="current-source-group" key={sourceId} aria-label={sourceLabel(sourceId)}>
              <header className="current-source-heading">
                <h3>{sourceLabel(sourceId)}</h3>
                <span>{sourceEntries.length} {sourceEntries.length === 1 ? "station" : "stations"}</span>
              </header>
              <div className="current-station-grid">
                {sourceEntries.map((station) => {
                  const summary = station.summary;
                  const metrics = summary
                    ? METRICS.flatMap((metric) => {
                        const raw = summary[metric.key];
                        return typeof raw === "number" && Number.isFinite(raw)
                          ? [{ ...metric, value: raw }]
                          : [];
                      })
                    : [];

                  return (
                    <article className={`current-reading-card${station.stale ? " is-stale" : ""}`} key={station.id}>
                      <header className="current-reading-card-header">
                        <div>
                          <h4>{station.name}</h4>
                          <span className="current-reading-source">{sourceLabel(station.sourceId)}</span>
                        </div>
                        {station.stale ? (
                          <span className="current-reading-status is-stale">Offline</span>
                        ) : !summary ? (
                          <span className="current-reading-status is-empty">No data</span>
                        ) : null}
                      </header>

                      {summary ? (
                        <>
                          {!sharedTimestamp && (
                            <p className="current-reading-time">
                              Observed: {formatObservedAt(summary.observed_at, locale)}
                            </p>
                          )}
                          {metrics.length > 0 ? (
                            <dl className="current-reading-metrics">
                              {metrics.map((metric) => {
                                const mean = metric.key === "wind_direction" ? undefined : metricMeans.get(metric.key);
                                const deviation = mean === undefined
                                  ? null
                                  : getDeviationFromMeanPercent(metric.value, mean);

                                return (
                                  <div className="current-reading-metric" key={metric.key}>
                                    <dt>{metric.label}</dt>
                                    <dd>
                                      <span>{formatMetric(metric.key, metric.value, metric.decimals, metric.unit)}</span>
                                      {deviation !== null && (
                                        <small
                                          className={`current-reading-deviation is-${getDeviationTone(deviation)}`}
                                          title="Deviation from the same source average"
                                        >
                                          {formatDeviationPercent(deviation, locale)}
                                        </small>
                                      )}
                                    </dd>
                                  </div>
                                );
                              })}
                            </dl>
                          ) : (
                            <p className="current-reading-empty">The latest record contains no supported variables.</p>
                          )}
                        </>
                      ) : (
                        <p className="current-reading-empty">
                          {station.lastObservedAt
                            ? `Latest record: ${formatObservedAt(station.lastObservedAt, locale)} · values unavailable`
                            : "No observation has been received for this station."}
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </section>
  );
}

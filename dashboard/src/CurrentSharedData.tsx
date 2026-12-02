import type { CurrentSummary } from "./types";
import { buildSharedStats } from "./currentSharedData";
import { useI18n } from "./i18n";

interface CurrentSharedDataProps {
  summaries: CurrentSummary[];
  visibleSourceIds: string[];
  visibleStationIds: string[];
}

export default function CurrentSharedData({
  summaries,
  visibleSourceIds,
  visibleStationIds,
}: CurrentSharedDataProps) {
  const { locale, t } = useI18n();
  const stats = buildSharedStats(
    summaries,
    new Set(visibleSourceIds),
    new Set(visibleStationIds),
  );
  const format = (value: number, decimals: number) => new Intl.NumberFormat(
    locale === "pt-BR" ? "pt-BR" : locale === "es" ? "es-ES" : "en-US",
    { minimumFractionDigits: decimals, maximumFractionDigits: decimals },
  ).format(value);

  return (
    <section className="current-shared-section" aria-label={t("Shared data")}>
      <div className="current-shared-heading">
        <div>
          <h2>{t("Shared data")}</h2>
          <p>{t("Summary of variables shared by the visible stations, regardless of source. Filters recalculate these values.")}</p>
        </div>
      </div>
      {stats.metrics.length === 0 ? (
        <p className="current-shared-empty">{t("Select at least two visible measurements for a variable to see this summary.")}</p>
      ) : (
        <>
          <p className="current-shared-count">{stats.stationCount} {t("visible stations")}</p>
          <div className="current-shared-grid">
            {stats.metrics.map((metric) => (
              <article className="current-shared-card" key={metric.key}>
                <div className="current-shared-card-heading">
                  <h4>{t(metric.label)}</h4>
                  <span>{metric.count} {t("measurements")}</span>
                </div>
                <div className="current-shared-stat current-shared-average">
                  <span>{t("Average")}</span>
                  <strong>{format(metric.average, metric.decimals)}{metric.unit ? ` ${metric.unit}` : ""}</strong>
                </div>
                <div className="current-shared-extremes">
                  <div><span>{t("Minimum")}</span><strong>{format(metric.minimum, metric.decimals)}{metric.unit ? ` ${metric.unit}` : ""}</strong></div>
                  <div><span>{t("Maximum")}</span><strong>{format(metric.maximum, metric.decimals)}{metric.unit ? ` ${metric.unit}` : ""}</strong></div>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

import type { CurrentSummary } from "./types";
import { buildSharedSourceStats } from "./currentSharedData";
import { sourceLabel } from "./source";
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
  const groups = buildSharedSourceStats(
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
          <p>{t("Summary of variables available in at least two visible station readings, grouped by source.")}</p>
        </div>
      </div>
      {groups.length === 0 ? (
        <p className="current-shared-empty">{t("Select at least two stations with shared measurements to see this summary.")}</p>
      ) : (
        <div className="current-shared-groups">
          {groups.map((group) => (
            <section className="current-shared-source" key={group.sourceId} aria-label={sourceLabel(group.sourceId)}>
              <header>
                <h3>{sourceLabel(group.sourceId)}</h3>
                <span>{group.stationCount} {t("visible stations")}</span>
              </header>
              <div className="current-shared-grid">
                {group.metrics.map((metric) => (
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
            </section>
          ))}
        </div>
      )}
    </section>
  );
}

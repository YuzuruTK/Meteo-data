import { useEffect, useMemo, useState } from "react";
import EChart from "./EChart";
import { fetchIndicators } from "./api";
import { sourceLabel } from "./source";
import type { CurrentSummary, DailyIndicatorResponse, DailyIndicatorRow, Station } from "./types";

const FRESH_MINUTES = 15;
const DELAYED_MINUTES = 60;
const PERIODS = [
  { label: "Madrugada", start: 0, end: 6 },
  { label: "Manhã", start: 6, end: 12 },
  { label: "Tarde", start: 12, end: 18 },
  { label: "Noite", start: 18, end: 24 },
] as const;

type Health = "online" | "delayed" | "offline";
interface ProfileValue { hour: number; sum: number; count: number; }

function timestamp(value: string): number {
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}:00Z`;
  return Date.parse(normalized);
}
function healthFor(observedAt?: string | null): Health {
  if (!observedAt) return "offline";
  const age = (Date.now() - timestamp(observedAt)) / 60_000;
  if (!Number.isFinite(age) || age < -5) return "offline";
  if (age <= FRESH_MINUTES) return "online";
  if (age <= DELAYED_MINUTES) return "delayed";
  return "offline";
}
function pearson(rows: DailyIndicatorRow[], prefix: "solar_uv" | "solar_temperature" | "solar_humidity"): number | null {
  const count = rows.reduce((sum, row) => sum + Number(row[`${prefix}_count`] ?? 0), 0);
  if (count < 3) return null;
  const x = rows.reduce((sum, row) => sum + Number(row[`${prefix}_x_sum`] ?? 0), 0);
  const y = rows.reduce((sum, row) => sum + Number(row[`${prefix}_y_sum`] ?? 0), 0);
  const x2 = rows.reduce((sum, row) => sum + Number(row[`${prefix}_x2_sum`] ?? 0), 0);
  const y2 = rows.reduce((sum, row) => sum + Number(row[`${prefix}_y2_sum`] ?? 0), 0);
  const xy = rows.reduce((sum, row) => sum + Number(row[`${prefix}_xy_sum`] ?? 0), 0);
  const covariance = xy - (x * y) / count;
  const varianceX = x2 - (x * x) / count;
  const varianceY = y2 - (y * y) / count;
  const denominator = Math.sqrt(Math.max(0, varianceX) * Math.max(0, varianceY));
  return denominator > 0 ? Math.max(-1, Math.min(1, covariance / denominator)) : null;
}
function parseProfile(value: string): ProfileValue[] {
  try {
    const parsed = JSON.parse(value) as ProfileValue[];
    return Array.isArray(parsed) ? parsed.filter((item) =>
      Number.isInteger(item.hour) && item.hour >= 0 && item.hour < 24 &&
      Number.isFinite(item.sum) && Number.isFinite(item.count) && item.count >= 0
    ) : [];
  } catch {
    return [];
  }
}
function fmt(value: number | null, digits = 1): string {
  return value === null || !Number.isFinite(value) ? "—" : value.toFixed(digits);
}
function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <article className="indicator-metric"><span>{label}</span><strong>{value}</strong><small>{detail}</small></article>;
}

interface Props { stations: Station[]; summaries: CurrentSummary[]; }
export default function Indicators({ stations, summaries }: Props) {
  const [data, setData] = useState<DailyIndicatorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    const refresh = async () => {
      if (cancelled || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const result = await fetchIndicators();
        if (!cancelled) {
          setData(result);
          setError(null);
        }
      } catch (reason) {
        if (!cancelled) setError(String(reason));
      } finally {
        inFlight = false;
        if (!cancelled) setLoading(false);
      }
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), 15 * 60_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const rows = data?.rows ?? [];
  const availabilityByStation = useMemo(() => new Map((data?.availability ?? []).map((item) => [item.station_id, item])), [data]);
  const summaryByStation = useMemo(() => new Map(summaries.map((item) => [item.location_id, item])), [summaries]);

  const health = useMemo(() => {
    const stationStats = stations.map((station) => {
      const availabilityData = availabilityByStation.get(station.id);
      const availableHours = Number(availabilityData?.available_hours ?? 0);
      const totalHours = Number(availabilityData?.total_hours ?? 0);
      const hasHistory = totalHours > 0 && Number(availabilityData?.days_with_data ?? 0) > 0;
      const availability = hasHistory ? Math.min(100, availableHours / totalHours * 100) : null;
      const latest = station.last_observed_at ?? summaryByStation.get(station.id)?.observed_at ?? null;
      return { station, availability, health: healthFor(latest), latest, availableHours, totalHours, hasHistory, periodStart: availabilityData?.period_start ?? null };
    });
    const sources = Array.from(new Set(stations.map((station) => station.source_id))).map((sourceId) => {
      const items = stationStats.filter((item) => item.station.source_id === sourceId);
      const online = items.filter((item) => item.health === "online").length;
      const delayed = items.filter((item) => item.health === "delayed").length;
      const measuredItems = items.filter((item) => item.availability !== null);
      const availability = measuredItems.length
        ? measuredItems.reduce((sum, item) => sum + (item.availability ?? 0), 0) / measuredItems.length
        : null;
      const state: Health = online === items.length && items.length > 0 ? "online" : online + delayed > 0 ? "delayed" : "offline";
      return { sourceId, items, online, delayed, availability, state };
    });
    return { stationStats, sources };
  }, [stations, availabilityByStation, summaryByStation]);

  const metrics = useMemo(() => {
    const maxSolar = rows.reduce<number | null>((max, row) =>
      row.solar_radiation_max === null ? max : Math.max(max ?? -Infinity, row.solar_radiation_max), null);
    const maxUv = rows.reduce<number | null>((max, row) =>
      row.uv_index_max === null ? max : Math.max(max ?? -Infinity, row.uv_index_max), null);
    const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, solarSum: 0, solarCount: 0, uvSum: 0, uvCount: 0 }));
    for (const row of rows) {
      for (const item of parseProfile(row.solar_hourly_profile_json)) {
        hourly[item.hour]!.solarSum += item.sum;
        hourly[item.hour]!.solarCount += item.count;
      }
      for (const item of parseProfile(row.uv_hourly_profile_json)) {
        hourly[item.hour]!.uvSum += item.sum;
        hourly[item.hour]!.uvCount += item.count;
      }
    }
    const byHour = hourly.map((item) => ({
      hour: item.hour,
      solar: item.solarCount ? item.solarSum / item.solarCount : null,
      uv: item.uvCount ? item.uvSum / item.uvCount : null,
      samples: item.solarCount,
    }));
    const periods = PERIODS.map((period) => {
      const group = hourly.filter((item) => item.hour >= period.start && item.hour < period.end);
      const solarCount = group.reduce((sum, item) => sum + item.solarCount, 0);
      const solarSum = group.reduce((sum, item) => sum + item.solarSum, 0);
      const uvCount = group.reduce((sum, item) => sum + item.uvCount, 0);
      const uvSum = group.reduce((sum, item) => sum + item.uvSum, 0);
      return { ...period, solar: solarCount ? solarSum / solarCount : null, uv: uvCount ? uvSum / uvCount : null, samples: solarCount };
    });
    const peakSolarHour = byHour.reduce((best, item) =>
      item.solar !== null && (best.solar === null || item.solar > best.solar) ? item : best, byHour[0]!);
    const peakUvHour = byHour.reduce((best, item) =>
      item.uv !== null && (best.uv === null || item.uv > best.uv) ? item : best, byHour[0]!);
    return {
      sourceCount: new Set(rows.map((row) => row.source_id)).size,
      maxSolar, maxUv,
      solarUvCorrelation: pearson(rows, "solar_uv"),
      solarHumidityCorrelation: pearson(rows, "solar_humidity"),
      solarTempCorrelation: pearson(rows, "solar_temperature"),
      byHour, periods, peakSolarHour, peakUvHour,
      solarSamples: rows.reduce((sum, row) => sum + Number(row.solar_radiation_count ?? 0), 0),
    };
  }, [rows]);

  const statusLabel = (value: Health) => value === "online" ? "Online" : value === "delayed" ? "Atrasada" : "Offline";
  const statusClass = (value: Health) => `indicator-status is-${value}`;

  if (loading) return <section className="indicators-page"><p className="indicator-muted">Carregando indicadores históricos…</p></section>;
  if (error) return <section className="indicators-page"><p className="error">{error}</p></section>;

  return <section className="indicators-page">
    <div className="indicator-intro"><div><h2>Saúde operacional</h2><p>Disponibilidade calculada nos últimos 30 dias; estações cadastradas há menos de 35 dias consideram somente o período desde sua inclusão.</p></div><span>Métricas ambientais: {data?.range.start_day} a {data?.range.end_day}</span></div>
    <div className="indicator-overview">
      <Metric label="Fontes monitoradas" value={String(health.sources.length)} detail={`${health.sources.filter(s => s.state === "online").length} funcionando agora`} />
      <Metric label="Estações monitoradas" value={String(stations.length)} detail={`${health.stationStats.filter(s => s.health === "online").length} recebendo dados`} />
      <Metric label="Disponibilidade média" value={`${fmt(health.stationStats.filter((x) => x.availability !== null).length ? health.stationStats.reduce((s, x) => s + (x.availability ?? 0), 0) / health.stationStats.filter((x) => x.availability !== null).length : null)}%`} detail="Média das estações com histórico no período considerado" />
    </div>
    <div className="indicator-section-heading"><h3>Fontes</h3><span>Estado atual e disponibilidade histórica</span></div>
    <div className="indicator-source-grid">
      {health.sources.map((source) => <article className="indicator-panel" key={source.sourceId}>
        <header><strong>{sourceLabel(source.sourceId)}</strong><span className={statusClass(source.state)}>{statusLabel(source.state)}</span></header>
        <div className="indicator-source-availability"><strong>{source.availability === null ? "—" : `${fmt(source.availability)}%`}</strong><small>disponibilidade média</small></div>
        <div className="indicator-progress"><span style={{ width: `${source.availability ?? 0}%` }} /></div>
        <small>{source.online} online · {source.delayed} atrasada(s) · {source.items.length - source.online - source.delayed} offline</small>
      </article>)}
    </div>
    <div className="indicator-section-heading"><h3>Estações</h3><span>Online ≤ 15 min · atrasada entre 15 e 60 min · offline acima de 60 min</span></div>
    <div className="indicator-table-wrap"><table className="indicator-table"><thead><tr><th>Estação</th><th>Fonte</th><th>Estado</th><th>Disponibilidade</th><th>Período</th><th>Último dado</th></tr></thead><tbody>
      {health.stationStats.map((item) => <tr key={item.station.id}><td>{item.station.name}</td><td>{sourceLabel(item.station.source_id)}</td><td><span className={statusClass(item.health)}>{statusLabel(item.health)}</span></td><td>{item.availability !== null ? `${fmt(item.availability)}%` : "Sem histórico"}</td><td>{item.hasHistory && item.periodStart ? `${new Date(`${item.periodStart}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })} – ${data?.range.end_day ? new Date(`${data.range.end_day}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "—"}` : "—"}</td><td>{item.latest ? new Date(timestamp(item.latest)).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : "Sem registros"}</td></tr>)}
    </tbody></table></div>

    <div className="indicator-intro indicator-environment-intro"><div><h2>Métricas ambientais</h2><p>Análise exploratória das observações históricas; não representa previsão nem causalidade.</p></div><span>Dados observados</span></div>
    <div className="indicator-overview indicator-environment-overview">
      <Metric label="Pico de radiação solar" value={metrics.maxSolar === null ? "—" : `${fmt(metrics.maxSolar, 0)} W/m²`} detail="Máximo diário registrado no período" />
      <Metric label="Pico de índice UV" value={fmt(metrics.maxUv)} detail="Máximo diário registrado no período" />
      <Metric label="Correlação radiação × UV" value={fmt(metrics.solarUvCorrelation, 2)} detail={metrics.solarUvCorrelation === null ? "Amostra insuficiente" : "Pearson sobre observações pareadas"} />
    </div>
    <div className="indicator-analysis-grid">
      <article className="indicator-panel indicator-profile-panel"><header><strong>Cadência solar e UV por horário</strong><small>Hora local · média ponderada pelas observações</small></header>
        <EChart label="Perfil horário de radiação solar e índice UV" height={290} option={{
          animation: false, tooltip: { trigger: "axis" }, legend: { top: 28 },
          grid: { left: 54, right: 48, top: 65, bottom: 36 },
          xAxis: { type: "category", data: metrics.byHour.map(x => `${String(x.hour).padStart(2, "0")}h`), axisLabel: { interval: 2 } },
          yAxis: [{ type: "value", name: "W/m²" }, { type: "value", name: "UV", min: 0 }],
          series: [
            { name: "Radiação solar", type: "line", smooth: true, connectNulls: false, yAxisIndex: 0, data: metrics.byHour.map(x => x.solar === null ? null : Number(x.solar.toFixed(1))) },
            { name: "Índice UV", type: "line", smooth: true, connectNulls: false, yAxisIndex: 1, data: metrics.byHour.map(x => x.uv === null ? null : Number(x.uv.toFixed(2))) },
          ],
        }} />
        <small className="indicator-muted">Maior média de radiação: {metrics.peakSolarHour.solar === null ? "—" : `${String(metrics.peakSolarHour.hour).padStart(2, "0")}h (${fmt(metrics.peakSolarHour.solar, 0)} W/m²)`} · maior média UV: {metrics.peakUvHour.uv === null ? "—" : `${String(metrics.peakUvHour.hour).padStart(2, "0")}h (UV ${fmt(metrics.peakUvHour.uv)})`}</small>
      </article>
      <article className="indicator-panel"><header><strong>Radiação por período do dia</strong></header>
        <div className="indicator-period-list">{metrics.periods.map((period) => <div className="indicator-period" key={period.label}><span>{period.label}</span><div className="indicator-progress"><span style={{ width: `${Math.max(0, Math.min(100, (period.solar ?? 0) / Math.max(metrics.maxSolar ?? 1, 1) * 100))}%` }} /></div><strong>{period.solar === null ? "—" : `${fmt(period.solar, 0)} W/m²`}</strong></div>)}</div>
        <small className="indicator-muted">Médias ponderadas por observação nos períodos madrugada, manhã, tarde e noite.</small>
      </article>
    </div>
    <div className="indicator-section-heading"><h3>Relação com temperatura e umidade</h3><span>Correlação com a radiação solar usando todas as observações pareadas</span></div>
    <div className="indicator-overview indicator-correlations">
      <Metric label="Radiação × temperatura" value={fmt(metrics.solarTempCorrelation, 2)} detail="Correlação de Pearson (r)" />
      <Metric label="Radiação × umidade" value={fmt(metrics.solarHumidityCorrelation, 2)} detail="Correlação de Pearson (r)" />
      <Metric label="Amostras com radiação" value={String(metrics.solarSamples)} detail="Observações válidas no período" />
      <Metric label="Fontes consideradas" value={String(metrics.sourceCount)} detail="Fontes com dados no período" />
    </div>
    <p className="indicator-disclaimer">Correlação varia de −1 a +1 e indica associação linear, não causa e efeito. As estatísticas são recompostas a partir de somas, quadrados e produtos dos pares válidos armazenados nas agregações diárias.</p>
    {data && <p className="indicator-muted">Atualizado em {new Date(data.generated_at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })} · cache de {data.cache_ttl_seconds / 60} min.</p>}
  </section>;
}

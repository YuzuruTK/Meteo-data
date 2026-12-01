import { useEffect, useMemo, useState } from "react";
import EChart from "./EChart";
import { fetchAggregates } from "./api";
import { sourceLabel } from "./source";
import type { AggregateRow, CurrentSummary, Station } from "./types";

const WINDOW_HOURS = 30 * 24;
const FRESH_MINUTES = 15;
const DELAYED_MINUTES = 60;
const PERIODS = [
  { label: "Madrugada", start: 0, end: 6 },
  { label: "Manhã", start: 6, end: 12 },
  { label: "Tarde", start: 12, end: 18 },
  { label: "Noite", start: 18, end: 24 },
] as const;

type Health = "online" | "delayed" | "offline";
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
function correlation(pairs: Array<[number, number]>): number | null {
  if (pairs.length < 3) return null;
  const meanX = pairs.reduce((s, p) => s + p[0], 0) / pairs.length;
  const meanY = pairs.reduce((s, p) => s + p[1], 0) / pairs.length;
  const covariance = pairs.reduce((s, p) => s + (p[0] - meanX) * (p[1] - meanY), 0);
  const varianceX = pairs.reduce((s, p) => s + (p[0] - meanX) ** 2, 0);
  const varianceY = pairs.reduce((s, p) => s + (p[1] - meanY) ** 2, 0);
  const denominator = Math.sqrt(varianceX * varianceY);
  return denominator > 0 ? covariance / denominator : null;
}
function hourOfDay(value: string): number {
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const date = new Date(iso.length === 16 ? `${iso}:00Z` : iso);
  return Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo", hour: "2-digit", hourCycle: "h23",
  }).format(date));
}
function fmt(value: number | null, digits = 1): string {
  return value === null || !Number.isFinite(value) ? "—" : value.toFixed(digits);
}
function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <article className="indicator-metric"><span>{label}</span><strong>{value}</strong><small>{detail}</small></article>;
}

interface Props { stations: Station[]; summaries: CurrentSummary[]; }
export default function Indicators({ stations, summaries }: Props) {
  const [rows, setRows] = useState<AggregateRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    const refresh = async () => {
      if (cancelled || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const result = await fetchAggregates({ hours: WINDOW_HOURS, granularity: "1h" });
        if (!cancelled) {
          setRows(result.rows.filter((row) => !row.is_interpolated));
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

  const summaryByStation = useMemo(() => new Map(summaries.map((item) => [item.location_id, item])), [summaries]);
  const rowsByStation = useMemo(() => {
    const grouped = new Map<string, AggregateRow[]>();
    for (const row of rows) {
      const list = grouped.get(row.station_id) ?? [];
      list.push(row);
      grouped.set(row.station_id, list);
    }
    return grouped;
  }, [rows]);

  const health = useMemo(() => {
    const stationStats = stations.map((station) => {
      const stationRows = rowsByStation.get(station.id) ?? [];
      const onlineHours = new Set(stationRows.filter((row) => row.observation_count > 0).map((row) => row.hour.slice(0, 13))).size;
      const availability = Math.min(100, onlineHours / WINDOW_HOURS * 100);
      const latest = station.last_observed_at ?? summaryByStation.get(station.id)?.observed_at ?? stationRows[stationRows.length - 1]?.hour ?? null;
      return { station, availability, health: healthFor(latest), latest, onlineHours };
    });
    const sources = Array.from(new Set(stations.map((station) => station.source_id))).map((sourceId) => {
      const items = stationStats.filter((item) => item.station.source_id === sourceId);
      const online = items.filter((item) => item.health === "online").length;
      const delayed = items.filter((item) => item.health === "delayed").length;
      const availability = items.length ? items.reduce((sum, item) => sum + item.availability, 0) / items.length : 0;
      const state: Health = online === items.length && items.length > 0 ? "online" : online + delayed > 0 ? "delayed" : "offline";
      return { sourceId, items, online, delayed, availability, state };
    });
    return { stationStats, sources };
  }, [stations, rowsByStation, summaryByStation]);

  const metrics = useMemo(() => {
    const valid = rows.filter((row) => row.observation_count > 0);
    const solar = valid.filter((row) => row.solar_radiation_avg !== null && row.solar_radiation_avg > 0);
    const maxSolar = valid.reduce<number | null>((max, row) => row.solar_radiation_max === null ? max : Math.max(max ?? -Infinity, row.solar_radiation_max), null);
    const maxUv = valid.reduce<number | null>((max, row) => row.uv_index_max === null ? max : Math.max(max ?? -Infinity, row.uv_index_max), null);
    const solarUvPairs = valid.filter((r) => r.solar_radiation_avg !== null && r.uv_index_avg !== null)
      .map((r) => [r.solar_radiation_avg!, r.uv_index_avg!] as [number, number]);
    const solarHumidityPairs = solar.filter((r) => r.humidity_avg !== null).map((r) => [r.solar_radiation_avg!, r.humidity_avg!] as [number, number]);
    const solarTempPairs = solar.filter((r) => r.temperature_avg !== null).map((r) => [r.solar_radiation_avg!, r.temperature_avg!] as [number, number]);
    const byHour = Array.from({ length: 24 }, (_, hour) => {
      const group = valid.filter((row) => hourOfDay(row.hour) === hour);
      const average = (values: Array<number | null>) => {
        const numbers = values.filter((v): v is number => v !== null && Number.isFinite(v));
        return numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null;
      };
      return { hour, solar: average(group.map((r) => r.solar_radiation_avg)), uv: average(group.map((r) => r.uv_index_avg)), samples: group.length };
    });
    const periods = PERIODS.map((period) => {
      const group = valid.filter((row) => {
        const hour = hourOfDay(row.hour);
        return hour >= period.start && hour < period.end;
      });
      const mean = (values: Array<number | null>) => {
        const numbers = values.filter((v): v is number => v !== null && Number.isFinite(v));
        return numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null;
      };
      return { ...period, solar: mean(group.map((r) => r.solar_radiation_avg)), uv: mean(group.map((r) => r.uv_index_avg)), samples: group.length };
    });
    const peakSolarHour = byHour.reduce((best, item) => item.solar !== null && (best.solar === null || item.solar > best.solar) ? item : best, byHour[0]!);
    const peakUvHour = byHour.reduce((best, item) => item.uv !== null && (best.uv === null || item.uv > best.uv) ? item : best, byHour[0]!);
    return {
      sourceCount: new Set(valid.map((row) => row.source_id).filter((value): value is string => Boolean(value))).size,
      maxSolar, maxUv, solarUvCorrelation: correlation(solarUvPairs),
      solarHumidityCorrelation: correlation(solarHumidityPairs), solarTempCorrelation: correlation(solarTempPairs),
      byHour, periods, peakSolarHour, peakUvHour, solarSamples: solar.length,
    };
  }, [rows]);

  const statusLabel = (value: Health) => value === "online" ? "Online" : value === "delayed" ? "Atrasada" : "Offline";
  const statusClass = (value: Health) => `indicator-status is-${value}`;

  if (loading) return <section className="indicators-page"><p className="indicator-muted">Carregando métricas históricas (30 dias)…</p></section>;
  if (error) return <section className="indicators-page"><p className="error">{error}</p></section>;

  return <section className="indicators-page">
    <div className="indicator-intro"><div><h2>Saúde operacional</h2><p>Disponibilidade calculada a partir das observações armazenadas nos últimos 30 dias.</p></div><span>Janela: 30 dias</span></div>
    <div className="indicator-overview">
      <Metric label="Fontes monitoradas" value={String(health.sources.length)} detail={`${health.sources.filter(s => s.state === "online").length} funcionando agora`} />
      <Metric label="Estações monitoradas" value={String(stations.length)} detail={`${health.stationStats.filter(s => s.health === "online").length} recebendo dados`} />
      <Metric label="Disponibilidade média" value={`${fmt(health.stationStats.length ? health.stationStats.reduce((s, x) => s + x.availability, 0) / health.stationStats.length : null)}%`} detail="Horas com ao menos uma observação" />
    </div>
    <div className="indicator-section-heading"><h3>Fontes</h3><span>Estado atual e disponibilidade histórica</span></div>
    <div className="indicator-source-grid">
      {health.sources.map((source) => <article className="indicator-panel" key={source.sourceId}>
        <header><strong>{sourceLabel(source.sourceId)}</strong><span className={statusClass(source.state)}>{statusLabel(source.state)}</span></header>
        <div className="indicator-source-availability"><strong>{fmt(source.availability)}%</strong><small>disponibilidade média</small></div>
        <div className="indicator-progress"><span style={{ width: `${source.availability}%` }} /></div>
        <small>{source.online} online · {source.delayed} atrasada(s) · {source.items.length - source.online - source.delayed} offline</small>
      </article>)}
    </div>
    <div className="indicator-section-heading"><h3>Estações</h3><span>Online ≤ 15 min · atrasada entre 15 e 60 min · offline acima de 60 min</span></div>
    <div className="indicator-table-wrap"><table className="indicator-table"><thead><tr><th>Estação</th><th>Fonte</th><th>Estado</th><th>Disponibilidade</th><th>Último dado</th></tr></thead><tbody>
      {health.stationStats.map((item) => <tr key={item.station.id}><td>{item.station.name}</td><td>{sourceLabel(item.station.source_id)}</td><td><span className={statusClass(item.health)}>{statusLabel(item.health)}</span></td><td>{fmt(item.availability)}%</td><td>{item.latest ? new Date(timestamp(item.latest)).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : "Sem registros"}</td></tr>)}
    </tbody></table></div>

    <div className="indicator-intro indicator-environment-intro"><div><h2>Métricas ambientais</h2><p>Análise exploratória das observações históricas; não representa previsão nem causalidade.</p></div><span>Somente dados observados</span></div>
    <div className="indicator-overview indicator-environment-overview">
      <Metric label="Pico de radiação solar" value={metrics.maxSolar === null ? "—" : `${fmt(metrics.maxSolar, 0)} W/m²`} detail="Máximo horário registrado" />
      <Metric label="Pico de índice UV" value={fmt(metrics.maxUv)} detail="Máximo horário registrado" />
      <Metric label="Correlação radiação × UV" value={fmt(metrics.solarUvCorrelation, 2)} detail={metrics.solarUvCorrelation === null ? "Amostra insuficiente" : "Correlação de Pearson (r)"} />
    </div>
    <div className="indicator-analysis-grid">
      <article className="indicator-panel indicator-profile-panel"><header><strong>Cadência solar e UV por horário</strong><small>Hora local · média das médias horárias</small></header>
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
        <small className="indicator-muted">Valores médios por período; madrugada (00–06), manhã (06–12), tarde (12–18) e noite (18–24).</small>
      </article>
    </div>
    <div className="indicator-section-heading"><h3>Relação com temperatura e umidade</h3><span>Correlação com a radiação solar, usando pares horários disponíveis</span></div>
    <div className="indicator-overview indicator-correlations">
      <Metric label="Radiação × temperatura" value={fmt(metrics.solarTempCorrelation, 2)} detail="Correlação de Pearson (r)" />
      <Metric label="Radiação × umidade" value={fmt(metrics.solarHumidityCorrelation, 2)} detail="Correlação de Pearson (r)" />
      <Metric label="Amostras com radiação" value={String(metrics.solarSamples)} detail="Registros horários válidos" /><Metric label="Fontes consideradas" value={String(metrics.sourceCount)} detail="Fontes com dados no período" />
    </div>
    <p className="indicator-disclaimer">Correlação varia de −1 a +1 e indica associação linear, não causa e efeito. Resultados dependem da cobertura, localização e período disponível de cada estação.</p>
  </section>;
}

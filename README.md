# meteo-data

A scalable, configuration-driven meteorological data collector for **Cloudflare Workers + Cron Triggers + D1**.

It runs automatically **every 5 minutes**, reads a JSON configuration of one or more weather APIs, calls every enabled API/location combination, normalizes each response into a common canonical meteorological model, and stores the observations in D1 — including full history, run tracking, and per-request failure logging.

**Adding another API or another location normally requires only editing the JSON configuration — not the Worker source code.**

## How it works

```text
JSON configuration
        |
        v
Load enabled API sources
        |
        v
For each configured location (with bounded concurrency)
        |
        v
Build API request  (secret interpolation, location params)
        |
        v
Fetch API  (with timeout, AbortController)
        |
        v
Validate response / HTTP errors
        |
        v
Select relevant response object  (JSON path)
        |
        v
Normalize fields  (JSON path extraction)
        |
        v
Normalize units  (e.g. F -> C, kW/m2 -> W/m2)
        |
        v
Validate normalized observation (required fields)
        |
        v
Store in D1  (duplicate-safe on source+location+observed_at)
```

The pipeline is fully generic — there is **no** provider-specific branching like `if API === "weather-com"`. Everything the collector needs to know about a source is described in `config/weather-sources.json`.

## Features

- **Every-5-minute Cron trigger** (`*/5 * * * *`).
- **Manual fetch trigger** protected by a secret header (see below).
- **Configuration-driven** — multiple APIs, multiple locations per API.
- **Secret interpolation** — `${WEATHER_COM_API_KEY}` etc. resolved from Worker bindings; never committed.
- **Generic JSON path extraction** (no heavy dependency).
- **Unit normalization** — temperature (C/F/K → °C), solar radiation (W/m² / kW/m² → W/m²), and more.
- **Canonical observation model** with nullable secondary fields.
- **Historical storage** — every successful collection inserts a row.
- **Duplicate protection** — `UNIQUE(source_id, location_id, observed_at)` + `INSERT OR IGNORE`.
- **Failure isolation** — a failed API/location does not abort the rest.
- **Controlled concurrency** (default 3).
- **Run tracking** (`collector_runs`) and **per-request logging** (`collector_requests`), with no secrets logged.
- **Anonymous weather push notifications** — browser Web Push for significant forecast conditions and source/station outages, with deduplication, recovery messages and stale-subscription cleanup (see [docs/PUSH-NOTIFICATIONS.md](docs/PUSH-NOTIFICATIONS.md)).

## Project layout

```text
migrations/0001_initial_schema.sql   D1 schema
src/
  worker.ts                          scheduled + protected fetch handlers
  config/config.ts                   config loading/validation
  config/weather-sources.json        weather source definitions
  collector/
    types.ts                         TS types
    json-path.ts                     tiny JSONPath evaluator
    units.ts                         unit conversion
    request.ts                       generic request builder
    normalize.ts                     response -> canonical observation
    validate.ts                      config validation
    collector.ts                     orchestration (concurrency, isolation, persistence)
  db/
    types.ts                         Env bindings
    locations.ts                     weather_locations persistence
    observations.ts                  weather_observations persistence
    latest.ts                        latest_weather_observations persistence
    runs.ts                          collector_runs / collector_requests persistence
  push/
    api.ts                           subscribe/unsubscribe/public-key handlers
    subscriptions.ts                 push_subscriptions persistence
    send.ts                          web-push delivery + 404/410 cleanup
    rain.ts                          legacy rain-transition detection
    alerts.ts                        VAPID configuration helper
    forecast.ts                      Open-Meteo forecast alert rules and deduplication
    operational.ts                   source/station availability monitoring
    vapid.ts                         key helpers
tests/                               vitest test suite (41 tests)
docs/                                how-to guides
```

## Getting started

See:

- [docs/SECRETS.md](docs/SECRETS.md) — configure Cloudflare secrets.
- [docs/MIGRATIONS.md](docs/MIGRATIONS.md) — apply the D1 migration.
- [docs/RUNNING-LOCALLY.md](docs/RUNNING-LOCALLY.md) — run the Worker locally.
- [docs/ADDING-AN-API.md](docs/ADDING-AN-API.md) — add a new weather source.
- [docs/ADDING-A-LOCATION.md](docs/ADDING-A-LOCATION.md) — add a location to an existing source.
- [docs/PUSH-NOTIFICATIONS.md](docs/PUSH-NOTIFICATIONS.md) — configure anonymous weather push notifications.

## Weather notifications and alerts

The dashboard supports anonymous browser Web Push subscriptions (no account required). Users enable or disable notifications from the **Weather Alerts** card in **Dados Atuais**.

The Worker evaluates alerts after every five-minute collection cycle:

- **Forecast conditions (Open-Meteo):** low temperature (≤ 5°C), large temperature range (≥ 10°C), rapid hourly temperature change (≥ 5°C), rain probability, strong wind (≥ 50 km/h), wind gusts (≥ 70 km/h), high UV index (≥ 8), and heavy hourly precipitation (≥ 10 mm).
- **Source availability:** if every configured location for a source fails to provide a fresh observation for three consecutive collection cycles, a source outage alert is sent.
- **Station availability:** if an individual station fails to provide a fresh observation for three consecutive cycles while other locations in its source remain healthy, a station outage alert is sent.
- **Recovery:** one recovery notification is sent when a source or station resumes providing fresh observations.
- **Deduplication:** persistent D1 state prevents repeated alerts for the same forecast event or continuous outage. Expired Web Push subscriptions (HTTP 404/410) are automatically removed.

Forecast thresholds are configurable through the `FORECAST_*` variables in `wrangler.jsonc`. The default forecast horizon is 24 hours. Operational alerts require three consecutive five-minute cycles (approximately 15 minutes).

Apply the D1 migrations before enabling the Worker changes. Migration `0012_operational_alert_state.sql` stores operational alert transitions; migration `0013_dashboard_indicator_analytics.sql` adds the expanded latest-state fields, compact indicator statistics and cache. Apply migration 0013 before deploying the Worker code that uses those fields. Configure `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and optionally `VAPID_SUBJECT` as Worker secrets; see [docs/SECRETS.md](docs/SECRETS.md) and [docs/PUSH-NOTIFICATIONS.md](docs/PUSH-NOTIFICATIONS.md).

## Dashboard

The dashboard is served from the Worker's root route (`/`) and is built with **React, TypeScript, Vite and Apache ECharts**. It is organized into three sections in the left navigation:

- **Indicadores** — operational health and environmental metrics for configured sources and stations, including recent-data status, 30-day availability, solar radiation and UV peaks, time-of-day profiles, and exploratory temperature/humidity correlations. The Worker serves compact daily aggregates through a dedicated cached endpoint.
- **Dados Atuais** — current readings and source/station status.
- **Visualizações** — historical charts, time-range controls and CSV export.

### Read models and indicator performance

- `latest_weather_observations` is the single current-state read model. It stores every dashboard weather field in one row per station and serves current readings, station freshness and effective values. The collector maintains it with an out-of-order timestamp guard.
- `weather_observations_hourly` is the bounded 180-day rollup. It stores hourly averages/extremes and pairwise sums, squared sums and cross-products required to reproduce Pearson coefficients.
- `weather_observations_daily` is the permanent historical rollup. It stores daily metrics, populated-hour counts, summed Pearson sufficient statistics and compact solar/UV profiles by local hour.
- `dashboard_metrics_cache` stores the serialized `/api/indicators` response with a 15-minute TTL. Its cache key includes the metric version and date window.
- A weekly table is intentionally not included: the 30-day indicators query reads at most 30 rows per configured station. Add a weekly layer only if measurements show that the daily query is still costly.

### Dados Atuais

- Lists the configured weather sources and their stations, including each station's latest observation time and stale-data status.
- Allows selecting and combining sources and stations; the selection is also used by the historical charts.
- Shows the latest readings and the consolidated effective value for supported variables, using the backend's source-priority, freshness and physical-range rules.
- Includes current precipitation information/comparisons where samples are available.
- Open-Meteo current-model observations are treated as an independent observation source, not as a forecast fallback.

### Visualizações

- Supports rolling periods of **24 hours, 48 hours, 7 days and 30 days**, plus a custom start/end date range.
- Uses a shared **5-minute time axis** for the historical charts, with a maximum query window of 30 days.
- Source and station selections determine which series are displayed.
- Charts currently cover temperature (including minimum/maximum range), solar radiation, humidity, atmospheric pressure, precipitation rate, UV index, wind speed and gusts, plus a wind-rose visualization.
- Open-Meteo forecast values are shown as a separate dashed series where supported; forecast data is not mixed with historical observations.
- Missing intervals remain gaps in the series instead of being connected across outages. Series use consistent colors across charts and their station identification.
- Open-Meteo observations may be linearly interpolated onto the 5-minute axis only when bracketed by real observations no more than 20 minutes apart. There is no extrapolation; precipitation and wind gust values are not interpolated. Tooltips identify interpolated points.
- The wind rose uses real observations only.


### Indicadores: operational health and environmental metrics

The **Indicadores** section consumes `GET /api/indicators`, backed by `weather_observations_daily`. The endpoint reads 30 completed UTC days (at most 30 rows per configured station) and caches its serialized response in `dashboard_metrics_cache` for 15 minutes. The browser no longer downloads historical hourly observations to calculate indicators.

**Source and station health**

- Current state is based on the latest observed timestamp: **Online** up to 15 minutes old, **Delayed** from more than 15 through 60 minutes, and **Offline** when older than 60 minutes or absent.
- Station availability is the percentage of the 720 hourly buckets in the last 30 completed UTC days that contain at least one recorded observation. The daily rollup stores the count of populated hourly buckets, so the indicator sums 30 daily counts: `available hours / 720 × 100`.
- Source availability is the unweighted arithmetic mean of the availability percentages of its configured stations. Source state is Online when all its stations are Online, Delayed when at least one station is Online or Delayed but not all are Online, and Offline when none are Online or Delayed.
- This is an hourly coverage indicator, not a measurement of exact minute-by-minute uptime. A bucket with one observation counts the same as a bucket with a complete set of observations. The calculation uses 30 completed UTC calendar days, avoiding partial-day denominator ambiguity.

**Solar radiation, UV and daily cadence**

- Solar radiation peak is the maximum available `solar_radiation_max` in the daily aggregates (W/m²); UV peak is the maximum `uv_index_max`.
- Daily rollups store solar and UV sums/counts grouped by local hour in `America/Sao_Paulo`. The endpoint combines those compact profiles across stations and days and calculates sample-weighted hourly means.
- The day-part profile groups the same observations into night (00:00–06:00), morning (06:00–12:00), afternoon (12:00–18:00) and evening (18:00–24:00), and reports the mean solar radiation for each group.
- The displayed peak hour is the hour with the highest mean hourly solar radiation or UV, not necessarily the timestamp of the single maximum reading.

**Temperature, humidity and relationships**

- Pearson's correlation coefficient (`r`, range −1 to +1) uses pairwise sufficient statistics (count, sums, squared sums and product sum) maintained in hourly rollups and recombined into daily rows. It therefore represents the original paired observations, rather than a Pearson calculation over daily means. A pair is included only when both values are present; at least three pairs are required.
- Correlation describes linear association only. It does not establish causation and can be affected by season, cloud cover, station placement, sample coverage and the selected 30-day window.

All these values are exploratory summaries of observations, not forecasts or photovoltaic production estimates. The UI displays missing/insufficient values as unavailable rather than treating them as zero.

### CSV export

The export panel allows choosing:

- Sources and stations.
- Start and end dates (up to 30 days).
- Individual variables and available statistics.

The generated CSV uses 5-minute rows and includes source/station identifiers, UTC timestamp, observation count and an interpolation flag. Cloud cover and visibility are not currently exposed in the dashboard charts or export options because they are not available consistently enough for the current interface.

### Dashboard API

The dashboard currently consumes these Worker endpoints:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/stations` | Configured stations, latest observation timestamp and stale status. |
| `GET /api/summary` | Current summaries and effective current values with the policy metadata used to select them. |
| `GET /api/observations/aggregate` | Historical observations, with station filters, date range and granularity. Used by Visualizações; Indicadores use the dedicated daily endpoint. |
| `GET /api/indicators` | Cached 30-day daily rollups, Pearson sufficient statistics and solar/UV profiles by local hour. |
| `GET /api/observations/precipitation` | Raw precipitation samples used for period accumulation/comparison. |
| `GET /api/quality/comparisons` | Cross-source observation comparisons for data-quality analysis. |
| `GET /api/forecast` | Open-Meteo forecast data, kept separate from observed data. |

Date-range queries are limited to 30 days. Current station status and readings refresh every 5 minutes while the dashboard tab is visible, and refresh immediately when the user returns to it. The Indicators section refreshes its daily payload every 15 minutes while visible; the Worker caches the same response for 15 minutes. Historical visualization queries still load on entry and when relevant filters change; they are not continuously polled.

### Dashboard development

- Install dependencies with `npm --prefix dashboard ci`.
- Run the dashboard development server with `npm --prefix dashboard run dev`.
- Build and type-check it with `npm --prefix dashboard run build`.
- Run dashboard tests with `npm --prefix dashboard test`.

The dashboard source is in `dashboard/src/`; the Worker-side aggregation, current-value selection and API handlers are in `src/dashboard/` and `src/db/`. The production build is served through the Worker's static assets binding.

### Current scope and next steps

Implemented today: source/station selection, current readings, effective current values, operational health and 30-day availability indicators, solar/UV cadence and environmental correlations, historical visualizations, custom date ranges, 5-minute alignment, forecast display, CSV export and the three-section navigation.

Future scope: deeper data-quality auditing (missing intervals, anomalous values and cross-source consistency), plus evaluation of additional observation providers. The [REDEMET portal (DECEA)](https://redemet.decea.mil.br/) is recorded as a **possible future source**; availability of a suitable public data interface, access conditions, coverage and normalization requirements must be evaluated before integration. A UI for configuring sources may be considered later, but source configuration remains outside the current dashboard scope.
## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Run locally with `wrangler dev` |
| `npm run deploy` | Deploy to Cloudflare |
| `npm run build` | Dry-run build (bundle check) |
| `npm run typecheck` | TypeScript type check |
| `npm test` | Run the test suite |
| `npm run migrate:local` | Apply migrations to the local D1 DB |
| `npm run migrate:remote` | Apply migrations to the remote D1 DB |

## Manual trigger

The Worker also exposes a `POST` endpoint to trigger a collection on demand:

```bash
curl -X POST https://YOUR_WORKER.workers.dev/ \
  -H "x-collector-trigger: YOUR_TRIGGER_SECRET"
```

If `COLLECTOR_TRIGGER_SECRET` is not set, the endpoint returns `403 Forbidden` and is effectively disabled.
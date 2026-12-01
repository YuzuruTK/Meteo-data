# Applying the D1 migration

The D1 schema lives in `migrations/` and is managed via Wrangler's migration tracking. The initial migration is `0001_initial_schema.sql`, which creates four tables plus indexes:

- `weather_locations`
- `weather_observations`
- `collector_runs`
- `collector_requests`

Migration `0002_push_subscriptions.sql` adds two tables for anonymous rain-alert push notifications:

- `push_subscriptions` — stores each browser's push endpoint + keys.
- `weather_alert_state` — tracks the last rain state per station to dedupe alerts.

Migration `0007_latest_weather_observations.sql` adds `latest_weather_observations`, a materialized latest-state table (exactly one row per station) maintained by the collector after each successful observation insert. The rain alert pipeline reads from this table instead of scanning the historical `weather_observations` table, which previously caused a full-table scan (~15k+ rows read) on every 5-minute alert evaluation.

Migration `0008_hourly_wind_gust_min.sql` adds the missing `wind_gust_min` column to `weather_observations_hourly`. The rollup query has always inserted this column, but it was never part of the table definition in `0005_observation_rollups.sql`, so every rollup execution failed silently (best-effort catch in the collector) and no hourly/daily rollups were ever persisted. This was discovered by the real-SQLite integration tests in `tests/timestamp-comparison.test.ts`.

Migration `0009_backfill_rollups.sql` performs a one-time idempotent backfill of the historical hourly/daily rollup aggregates. Because migration 0008-era failures meant no rollups were ever persisted, the backfill recomputes the full raw history into `weather_observations_hourly` and `weather_observations_daily` via idempotent upserts (no schema change, no `ALTER TABLE`). It also applies the 180-day hourly retention clamp. See `docs/incremental-rollups.md` for context on the incremental rollup architecture.

Migration `0012_operational_alert_state.sql` adds `operational_alert_state`, which stores source/station failure streaks and recovery state for operational push notifications. It is numbered 0012 because the parallel push-delivery PR uses migrations 0010 and 0011; this avoids duplicate migration identifiers when both PRs are merged.

Migration `0013_dashboard_indicator_analytics.sql` completes the current-state read model and adds indicator-specific rollup data:

- Adds the remaining canonical weather fields to `latest_weather_observations` and backfills them from each station's latest stored observation. This makes the table the single read model for current readings and effective values.
- Adds hourly/daily sums and counts for solar radiation and UV, plus pairwise sufficient statistics (count, X/Y sums, squared sums and cross-products) for solar radiation × UV, temperature and humidity. This preserves Pearson correlation over the original paired samples without loading the raw history.
- Adds daily populated-hour counts and compact 24-hour solar/UV profiles in `America/Sao_Paulo`.
- Creates `dashboard_metrics_cache` for the 15-minute cached `GET /api/indicators` response.
- Backfills analytics for the most recent 35 days only. Older daily metric summaries remain available, but the new pairwise/profile indicators are populated prospectively and for that recent backfill window.

**Deployment order:** apply migration 0013 to the target D1 database before deploying Worker code that reads/writes the new columns. The migration is additive and does not delete raw observations or existing rollups.

## Before you begin

1. Create the D1 database (once) if it doesn't already exist:

   ```bash
   npx wrangler d1 create meteo-data
   ```

   Copy the returned `database_id` (UUID) into `wrangler.jsonc` under `d1_databases[0].database_id`.

## Apply locally

```bash
npm run migrate:local
```

This applies the migration to the local D1 instance used by `wrangler dev` (`--persist-to=.wrangler/state`).

## Apply to production

```bash
npm run migrate:remote
```

This applies the migration to the remote D1 database.

## Verify

List applied migrations:

```bash
npx wrangler d1 migrations list meteo-data --remote
```

Inspect data locally:

```bash
sqlite3 .wrangler/state/v3/d1/<database-id>.sqlite "SELECT * FROM weather_observations LIMIT 5;"
```

## Adding a future migration

Wrangler tracks applied migrations, so do not modify `0001` after it has been applied. Create a new numbered file instead:

```bash
npx wrangler d1 migrations create meteo-data describe_change
# creates migrations/0003_describe_change.sql
```

## Notes

- Migrations are idempotent-safe because they use `CREATE TABLE IF NOT EXISTS`.
- Do not destroy existing data — only add new tables/columns.
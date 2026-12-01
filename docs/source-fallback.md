# Current readings and source separation

The dashboard's **Dados Atuais** screen reads `GET /api/summary`, which returns the source-specific rows from `latest_weather_observations`.

The table stores one newest observation per configured station/location. The collector updates it only when an incoming `observed_at` timestamp is at least as recent as the stored record. The endpoint therefore returns the latest saved observation for every station that has data, without calculating historical averages or scanning the historical observations table.

## Display rules

- Weather.com PWS and Open-Meteo are displayed as independent sources.
- Values are taken only from that station's own latest row. Null values are left blank; they are never filled from another source or an older observation.
- The dashboard shows the observation timestamp once when every returned record has exactly the same timestamp. Otherwise, it shows the timestamp on each station card.
- Stations without a saved observation remain visible through `/api/stations` with an explicit no-data state.
- Cloud cover and visibility are intentionally omitted from the current-readings screen.
- The short condition cues are descriptive labels derived from the same latest station record. They do not use historical averages or trends.

## Legacy resolver

`src/db/effective-current.ts` contains the earlier per-variable cross-source resolver. It is retained in the repository for reference, but `/api/summary` no longer calls it and the dashboard's current-readings screen does not consume its output. Do not use that resolver to populate source-specific latest readings.

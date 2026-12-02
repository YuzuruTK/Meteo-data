export interface Station {
  id: string;
  source_id: string;
  name: string;
  last_observed_at?: string | null;
  stale?: boolean;
}

/** Latest collected observation for a station, returned by /api/summary. */
export interface CurrentSummary {
  location_id: string;
  source_id: string;
  station_name: string;
  observed_at: string;
  temperature: number | null;
  solar_radiation: number | null;
  humidity: number | null;
  pressure: number | null;
  wind_speed: number | null;
  wind_direction: number | null;
  wind_gust: number | null;
  precipitation_rate: number | null;
  precipitation_total: number | null;
  uv_index: number | null;
  cloud_cover: number | null;
  visibility: number | null;
  updated_at: string;
}

export interface AggregateRow {
  station_id: string;
  station_name: string;
  source_id?: string;
  is_interpolated?: boolean;
  hour: string;
  observation_count: number;
  temperature_avg: number | null;
  temperature_min: number | null;
  temperature_max: number | null;
  solar_radiation_avg: number | null;
  solar_radiation_min: number | null;
  solar_radiation_max: number | null;
  humidity_avg: number | null;
  humidity_min: number | null;
  humidity_max: number | null;
  pressure_avg: number | null;
  wind_speed_avg: number | null;
  wind_direction_avg: number | null;
  wind_gust_avg: number | null;
  precipitation_rate_avg: number | null;
  precipitation_total_avg: number | null;
  uv_index_avg: number | null;
  uv_index_max: number | null;
  cloud_cover_avg: number | null;
  visibility_avg: number | null;
}

export interface DailyIndicatorRow {
  station_id: string;
  station_name: string;
  source_id: string;
  day: string;
  observation_count: number;
  available_hour_count: number;
  solar_radiation_max: number | null;
  uv_index_max: number | null;
  solar_radiation_count: number;
  uv_index_count: number;
  solar_uv_count: number;
  solar_uv_x_sum: number;
  solar_uv_y_sum: number;
  solar_uv_x2_sum: number;
  solar_uv_y2_sum: number;
  solar_uv_xy_sum: number;
  solar_temperature_count: number;
  solar_temperature_x_sum: number;
  solar_temperature_y_sum: number;
  solar_temperature_x2_sum: number;
  solar_temperature_y2_sum: number;
  solar_temperature_xy_sum: number;
  solar_humidity_count: number;
  solar_humidity_x_sum: number;
  solar_humidity_y_sum: number;
  solar_humidity_x2_sum: number;
  solar_humidity_y2_sum: number;
  solar_humidity_xy_sum: number;
  solar_hourly_profile_json: string;
  uv_hourly_profile_json: string;
}

export interface StationAvailabilityRow {
  station_id: string;
  period_start: string;
  available_hours: number;
  total_hours: number;
  days_with_data: number;
}

export interface DailyIndicatorResponse {
  rows: DailyIndicatorRow[];
  availability: StationAvailabilityRow[];
  generated_at: string;
  range: { days: number; start_day: string; end_day: string };
  cache_ttl_seconds: number;
}

export interface AggregateResponse {
  columns: string[];
  rows: AggregateRow[];
  filters: {
    hours: number; station: string | null; stations: string[] | null;
    start?: string | null; end?: string | null; granularity?: "5m" | "1h";
  };
}

/** One raw cumulative precipitation reading used to derive a period total. */
export interface PrecipitationSample {
  station_id: string;
  source_id: string;
  observed_at: string;
  precipitation_total: number | null;
}

export interface PrecipitationResponse {
  samples: PrecipitationSample[];
  filters: {
    hours: number; station: string | null; stations: string[] | null;
    start?: string | null; end?: string | null;
  };
}

/** A single hourly forecast data point returned by /api/forecast. */
export interface ForecastHourly {
  time: string;
  temperature: number;
  humidity: number;
  precipitationProbability: number;
  precipitation: number;
  cloudCover: number;
  /** Optional extra variables for future verification / alerts / ML. */
  dewPoint?: number;
  surfacePressure?: number;
  windSpeed?: number;
  windDirection?: number;
}

/** Top-level response from /api/forecast. */
export interface ForecastResponse {
  generatedAt: string;
  hourly: ForecastHourly[];
}


export type EffectiveWeatherVariable =
  | "temperature"
  | "solar_radiation"
  | "humidity"
  | "pressure"
  | "wind_speed"
  | "wind_direction"
  | "wind_gust"
  | "uv_index"
  | "cloud_cover"
  | "visibility";

export interface EffectiveWeatherValue {
  value: number;
  unit: string;
  source_id: "weather-com-pws" | "open-meteo-current";
  location_id: string;
  observed_at: string;
  age_minutes: number;
  fallback: boolean;
}

export interface EffectiveCurrentLocation {
  location: { id: string; name: string; latitude: number; longitude: number };
  values: Record<EffectiveWeatherVariable, EffectiveWeatherValue | null>;
}

-- 0010_operational_alert_state
-- Persist collection health transitions to avoid repeated push notifications.
CREATE TABLE IF NOT EXISTS operational_alert_state (
  entity_key TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_name TEXT NOT NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  is_offline INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

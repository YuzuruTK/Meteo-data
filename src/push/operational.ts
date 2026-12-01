import type { D1Database } from "@cloudflare/workers-types";
import type { RequestAttempt, WeatherSourcesConfig } from "../collector/types";
import { sendPushNotifications, type PushSendOptions } from "./send";

const FAILURE_THRESHOLD = 3;

function isUnhealthy(request: RequestAttempt): boolean {
  return request.status === "failed" || request.stored === false;
}

interface OperationalState {
  entity_key: string;
  consecutive_failures: number;
  is_offline: number;
}

export interface OperationalAlertResult {
  evaluated: number;
  alertsFired: number;
  notificationsSent: number;
  notificationsRemoved: number;
  errors: Array<{ endpoint: string; statusCode: number | undefined; error: string }>;
}

async function updateEntityState(
  db: D1Database,
  entityKey: string,
  entityType: "source" | "station",
  entityName: string,
  failed: boolean,
  now: string,
): Promise<{ transitionedOffline: boolean; transitionedOnline: boolean }> {
  const previous = await db.prepare(
    "SELECT entity_key, consecutive_failures, is_offline FROM operational_alert_state WHERE entity_key = ?",
  ).bind(entityKey).first<OperationalState>();

  const failures = failed ? (previous?.consecutive_failures ?? 0) + 1 : 0;
  const offline = failures >= FAILURE_THRESHOLD;
  const wasOffline = previous?.is_offline === 1;

  await db.prepare(
    `INSERT INTO operational_alert_state
      (entity_key, entity_type, entity_name, consecutive_failures, is_offline, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(entity_key) DO UPDATE SET
       entity_type = excluded.entity_type,
       entity_name = excluded.entity_name,
       consecutive_failures = excluded.consecutive_failures,
       is_offline = excluded.is_offline,
       updated_at = excluded.updated_at`,
  ).bind(entityKey, entityType, entityName, failures, offline ? 1 : 0, now).run();

  return {
    transitionedOffline: offline && !wasOffline,
    transitionedOnline: !offline && wasOffline,
  };
}

/**
 * Detect sustained collection failures. Three consecutive five-minute cycles
 * are required before raising an outage alert; recovery is announced once.
 * A complete source outage is reported once at source level instead of
 * generating one duplicate notification for every station behind it.
 */
export async function runOperationalAlerts(
  db: D1Database,
  vapid: PushSendOptions,
  sources: WeatherSourcesConfig,
  requests: RequestAttempt[],
  now = new Date(),
): Promise<OperationalAlertResult> {
  const result: OperationalAlertResult = {
    evaluated: requests.length,
    alertsFired: 0,
    notificationsSent: 0,
    notificationsRemoved: 0,
    errors: [],
  };
  const nowIso = now.toISOString();

  const send = async (title: string, body: string, key: string) => {
    const delivery = await sendPushNotifications(db, vapid, {
      title,
      body,
      data: { alertType: "operational", entity: key, url: "/" },
    });
    result.alertsFired++;
    result.notificationsSent += delivery.sent;
    result.notificationsRemoved += delivery.removed;
    result.errors.push(...delivery.errors);
  };

  for (const source of sources.filter((item) => item.enabled)) {
    const sourceRequests = requests.filter((request) => request.source_id === source.id);
    if (sourceRequests.length === 0) continue;

    const allFailed = sourceRequests.every(isUnhealthy);
    const sourceName = source.id.replace(/[-_]/g, " ");
    const sourceTransition = await updateEntityState(
      db, `source:${source.id}`, "source", sourceName, allFailed, nowIso,
    );

    if (sourceTransition.transitionedOffline) {
      await send("⚠️ Weather source offline", `${sourceName} has not produced fresh data for ${FAILURE_THRESHOLD} consecutive collection cycles.`, `source:${source.id}`);
    } else if (sourceTransition.transitionedOnline) {
      await send("✅ Weather source recovered", `${sourceName} is responding to collection requests again.`, `source:${source.id}`);
    }

    for (const location of source.locations) {
      const attempt = sourceRequests.find((request) => request.location_id === location.id);
      if (!attempt) continue;
      const transition = await updateEntityState(
        db,
        `station:${source.id}:${location.id}`,
        "station",
        location.name,
        isUnhealthy(attempt),
        nowIso,
      );

      // If every location failed, the source-level notification already
      // describes the outage. Station states are still updated silently so
      // recovery does not fan out into duplicate notifications.
      if (allFailed || sourceTransition.transitionedOnline) continue;
      if (transition.transitionedOffline) {
        await send("📡 Weather station offline", `${location.name} has failed for ${FAILURE_THRESHOLD} consecutive collection cycles.`, `station:${source.id}:${location.id}`);
      } else if (transition.transitionedOnline) {
        await send("✅ Weather station recovered", `${location.name} is sending data again.`, `station:${source.id}:${location.id}`);
      }
    }
  }

  return result;
}

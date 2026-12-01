import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { WeatherSourcesConfig, RequestAttempt } from "../src/collector/types";
import { runOperationalAlerts } from "../src/push/operational";
import { sendNotification } from "web-push-neo";

vi.mock("web-push-neo", () => ({ sendNotification: vi.fn().mockResolvedValue(undefined) }));

beforeEach(() => vi.clearAllMocks());

class FakeD1 {
  states = new Map<string, { entity_key: string; consecutive_failures: number; is_offline: number }>();
  subscriptions = [{ endpoint: "https://push.example/1", p256dh: "A", auth: "B", created_at: "2026-01-01" }];

  prepare(sql: string) {
    let args: unknown[] = [];
    const statement = {
      bind: (...values: unknown[]) => { args = values; return statement; },
      first: async <T,>() => {
        if (sql.includes("operational_alert_state")) return (this.states.get(String(args[0])) as T) ?? null;
        return null as T;
      },
      run: async () => {
        if (sql.includes("INSERT INTO operational_alert_state")) {
          const [key, _type, _name, failures, offline] = args as [string, string, string, number, number, string];
          this.states.set(key, { entity_key: key, consecutive_failures: failures, is_offline: offline });
        }
        return { meta: { changes: 1 } };
      },
      all: async <T,>() => ({ results: (sql.includes("push_subscriptions") ? this.subscriptions : []) as T[] }),
    };
    return statement;
  }
}

const sources: WeatherSourcesConfig = [{
  id: "weather-api",
  enabled: true,
  request: { method: "GET", url: "https://example.test" },
  normalization: { observation_selector: "$", fields: { observed_at: { path: "$.time", format: "iso8601" } } },
  locations: [
    { id: "station-a", name: "Station A" },
    { id: "station-b", name: "Station B" },
  ],
}];

const vapid = { subject: "mailto:test@example.com", publicKey: "pk", privateKey: "sk" };
const failed: RequestAttempt[] = [
  { source_id: "weather-api", location_id: "station-a", status: "failed", response_time_ms: 1 },
  { source_id: "weather-api", location_id: "station-b", status: "failed", response_time_ms: 1 },
];
const success: RequestAttempt[] = [
  { source_id: "weather-api", location_id: "station-a", status: "success", response_time_ms: 1 },
  { source_id: "weather-api", location_id: "station-b", status: "success", response_time_ms: 1 },
];

describe("operational weather alerts", () => {
  it("alerts once after three consecutive full-source failures and once on recovery", async () => {
    const db = new FakeD1();
    for (let i = 0; i < 3; i++) {
      await runOperationalAlerts(db as unknown as D1Database, vapid, sources, failed, new Date(2026, 0, 1, 0, i * 5));
    }
    expect(sendNotification).toHaveBeenCalledTimes(1);
    await runOperationalAlerts(db as unknown as D1Database, vapid, sources, success, new Date(2026, 0, 1, 0, 20));
    expect(sendNotification).toHaveBeenCalledTimes(2);
  });

  it("reports a single station outage when another station in the source remains online", async () => {
    const db = new FakeD1();
    const partial = [failed[0]!, success[1]!];
    for (let i = 0; i < 3; i++) {
      await runOperationalAlerts(db as unknown as D1Database, vapid, sources, partial, new Date(2026, 0, 1, 0, i * 5));
    }
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it("does not alert before the failure threshold", async () => {
    const db = new FakeD1();
    await runOperationalAlerts(db as unknown as D1Database, vapid, sources, failed, new Date(2026, 0, 1));
    await runOperationalAlerts(db as unknown as D1Database, vapid, sources, failed, new Date(2026, 0, 1, 0, 5));
    expect(sendNotification).not.toHaveBeenCalled();
  });
});

import { useEffect, useState } from "react";
import {
  isPushSupported,
  subscribeToPush,
  unsubscribeFromPush,
  getExistingSubscription,
} from "./push";

type NotificationState = "unsupported" | "checking" | "subscribed" | "not-subscribed";

interface NotificationSettingsProps {
  onError?: (message: string) => void;
}

export default function NotificationSettings({ onError }: NotificationSettingsProps) {
  const [supported] = useState(() => isPushSupported());
  const [permission, setPermission] = useState<NotificationPermission | "unavailable">(
    typeof Notification !== "undefined" ? Notification.permission : "unavailable",
  );
  const [state, setState] = useState<NotificationState>("checking");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!supported) {
        setState("unsupported");
        return;
      }
      try {
        const subscription = await getExistingSubscription();
        if (!cancelled) setState(subscription ? "subscribed" : "not-subscribed");
      } catch {
        if (!cancelled) setState("not-subscribed");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supported]);

  const handleSubscribe = async () => {
    setBusy(true);
    try {
      await subscribeToPush();
      setPermission(typeof Notification !== "undefined" ? Notification.permission : "unavailable");
      setState("subscribed");
    } catch (err) {
      onError?.("Could not enable notifications. Check browser permissions and try again.");
      setState("not-subscribed");
    } finally {
      setBusy(false);
    }
  };

  const handleUnsubscribe = async () => {
    setBusy(true);
    try {
      await unsubscribeFromPush();
      setState("not-subscribed");
    } catch (err) {
      onError?.("Could not disable notifications. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const permissionLabel =
    permission === "granted" ? "Allowed" :
    permission === "denied" ? "Blocked" :
    permission === "default" ? "Not requested" : "Unavailable";
  const stateLabel =
    state === "checking" ? "Checking" :
    state === "subscribed" ? "Enabled" :
    state === "unsupported" ? "Unavailable" : "Disabled";

  return (
    <section className="notification-card" aria-labelledby="notification-title">
      <header className="notification-header">
        <div className="notification-heading">
          <span className="notification-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></svg></span>
          <div>
            <h2 id="notification-title">Weather alerts</h2>
            <p>Browser notifications for important forecast changes and source availability.</p>
          </div>
        </div>
        <span className={`notification-state-pill is-${state}`}>{stateLabel}</span>
      </header>

      {!supported ? (
        <div className="notification-notice" role="status">
          Push notifications are not supported in this browser.
        </div>
      ) : (
        <>
          <div className="notification-details">
            <div className="notification-detail">
              <span>Browser permission</span>
              <strong className={`notification-permission is-${permission}`}>{permissionLabel}</strong>
            </div>
            <div className="notification-detail">
              <span>Subscription</span>
              <strong>{state === "checking" ? "Checking this browser…" : state === "subscribed" ? "Receiving alerts on this browser" : "Not subscribed"}</strong>
            </div>
          </div>
          <div className="notification-footer">
            <p className="notification-hint">No account is required. You can disable alerts at any time.</p>
            {state === "subscribed" ? (
              <button className="notification-btn unsubscribe" type="button" onClick={handleUnsubscribe} disabled={busy}>
                {busy ? "Disabling…" : "Disable alerts"}
              </button>
            ) : (
              <button className="notification-btn subscribe" type="button" onClick={handleSubscribe} disabled={busy || state === "checking" || permission === "denied"}>
                {busy ? "Enabling…" : state === "checking" ? "Checking…" : "Enable alerts"}
              </button>
            )}
          </div>
          {permission === "denied" && (
            <p className="notification-blocked-hint">Notifications are blocked by the browser. Change the site permission in your browser settings to enable them.</p>
          )}
        </>
      )}
    </section>
  );
}

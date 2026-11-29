import { useEffect, useState } from "react";

import { api } from "../api";
import { DeviceLogs } from "../components/DeviceLogs";
import { NetworkHistory } from "../components/NetworkHistory";
import { ScopePicker, deviceLabel, type Fleet } from "../fleet";
import { ALERT_LABEL, type AlertRow } from "../types";

/**
 * היסטוריה והתראות.
 *
 * כל מה שעונה על "מה קרה": ההתראות הפתוחות של כל החשבון למעלה,
 * ומתחתן ההיסטוריה של מחשב אחד שבוחרים. המסך הזה הוא קריאה בלבד,
 * ואין בו הגדרה שאפשר לשנות.
 *
 * ציר הדיווחים של המחשב ("מה קרה במחשב") אינו כאן. הוא רשימה של
 * דיווחים, ציונים ופקודות, והיא כלי אבחון: ללקוח היא לא אמרה דבר.
 * היא נמצאת בכרטיס הלקוח שבממשק הניהול.
 */

export function History({
  fleet,
  deviceId,
  onDevice,
}: {
  fleet: Fleet;
  deviceId: string | null;
  onDevice: (id: string) => void;
}): JSX.Element {
  const devices = fleet.devices ?? [];
  const current = devices.find((d) => d.id === deviceId) ?? devices[0] ?? null;

  const [alerts, setAlerts] = useState<AlertRow[] | null>(null);

  useEffect(() => {
    api.get<{ alerts: AlertRow[] }>("/api/portal/v1/alerts")
      .then((r) => setAlerts(r.alerts))
      .catch(() => setAlerts([]));
  }, []);

  return (
    <>
      <div className="page-head">
        <h1>היסטוריה והתראות</h1>
      </div>

      {/* ─────────────────────────────── התראות פתוחות */}

      <div className="panel" style={{ marginBottom: 18 }}>
        <div className="panel-head">
          <h2>התראות פתוחות</h2>
          <div className="spacer" />
          <span className="device-sub">בכל המחשבים</span>
        </div>

        {alerts === null ? (
          <p className="panel-body muted">טוען…</p>
        ) : alerts.length === 0 ? (
          <p className="panel-body muted">אין התראות פתוחות. כל המחשבים תקינים.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>מחשב</th>
                <th>מה קרה</th>
                <th>מאז</th>
                <th><span className="sr-only">פתיחה</span></th>
              </tr>
            </thead>
            <tbody>
              {alerts.map((a) => {
                const info = ALERT_LABEL[a.kind] ?? { label: a.kind, bad: true };

                return (
                  <tr
                    key={a.id}
                    onClick={a.device_id ? () => onDevice(a.device_id!) : undefined}
                    style={a.device_id ? undefined : { cursor: "default" }}
                  >
                    <td>
                      <div className="device-name">
                        {a.display_name?.trim() || a.machine_name?.trim() || "מחשב ללא כינוי"}
                      </div>
                    </td>
                    <td>
                      <span className={info.bad ? "tag warn" : "tag"}>{info.label}</span>
                    </td>
                    <td style={{ color: "var(--muted)", fontSize: 13 }}>
                      {new Date(a.first_seen_at).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" })}
                    </td>
                    <td style={{ textAlign: "left" }}>
                      {a.device_id && <span className="muted small">להיסטוריה של המחשב ↓</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        <p className="panel-body muted small" style={{ paddingTop: 0 }}>
          התראה נסגרת מעצמה כשהמצב חוזר לתקין. לאן ומתי ההתראות נשלחות בדוא"ל
          קובעים בלשונית הגדרות, תחת התראות.
        </p>
      </div>

      {/* ─────────────────────────────── היסטוריה של מחשב אחד */}

      {fleet.devices === null ? (
        <p className="muted">טוען…</p>
      ) : current === null ? (
        <div className="panel">
          <p className="panel-body muted">עוד אין מחשבים בחשבון.</p>
        </div>
      ) : (
        <>
          <div className="scope-row">
            <ScopePicker
              fleet={fleet}
              kinds={["device"]}
              value={{ kind: "device", id: current.id }}
              onChange={(next) => { if (next.kind === "device") onDevice(next.id); }}
              label="ההיסטוריה של"
            />
          </div>

          <div className="panel" style={{ marginBottom: 18 }}>
            <div className="panel-head">
              <h2>היסטוריית חיבורים</h2>
              <div className="spacer" />
              <span className="device-sub">לאילו רשתות {deviceLabel(current)} התחבר, ומתי</span>
            </div>

            <div className="panel-body no-pad-scroll">
              <NetworkHistory key={`n-${current.id}`} deviceId={current.id} />
            </div>
          </div>

          <DeviceLogs key={`l-${current.id}`} deviceId={current.id} />
        </>
      )}
    </>
  );
}

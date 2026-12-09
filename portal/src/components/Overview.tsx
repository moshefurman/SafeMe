import { useEffect, useState } from "react";

import { api } from "../api";
import {
  ALERT_LABEL,
  relativeTime,
  type AlertRow,
  type Summary,
  type TrialInfo,
} from "../types";

/**
 * לוח הבקרה שבראש המסך הראשי.
 *
 * שלוש תשובות לשלוש השאלות של מי שנכנס: כמה מחשבים יש ומה מצבם,
 * האם משהו דורש טיפול, ומה מצב המנוי. כל כרטיס מוביל למקום שבו
 * מטפלים בנושא שלו, והפירוט המלא נמצא בהמשך המסך.
 *
 * ההתראות והמנוי נטענים כאן ולא במסך שמעל: כישלון של אחד מהם
 * משאיר את הכרטיס שלו בלי נתון, ואינו מעלים את רשימת המחשבים.
 */

interface SubscriptionInfo {
  planName: string;
  status: string;
  deviceLimit: number;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
}

type Tone = "ok" | "warn" | "bad" | "plain";

const SUB_STATUS: Record<string, { label: string; tone: Tone }> = {
  trialing: { label: "תקופת ניסיון", tone: "plain" },
  active: { label: "מנוי פעיל", tone: "ok" },
  past_due: { label: "החיוב לא עבר", tone: "bad" },
  unpaid: { label: "המנוי אינו בתוקף", tone: "bad" },
};

const day = (iso: string): string => new Date(iso).toLocaleDateString("he-IL");

/** כמה התראות מוצגות בכרטיס. השאר במסך ההיסטוריה. */
const SHOWN_ALERTS = 4;

export function Overview({
  summary,
  trial,
  showBilling,
  onComputers,
  onOpenDevice,
  onAlerts,
  onBilling,
}: {
  summary: Summary | null;
  trial: TrialInfo | null;
  /** משתמש בלי חשבון לקוח אינו רואה מנוי. */
  showBilling: boolean;
  onComputers: () => void;
  onOpenDevice: (id: string) => void;
  onAlerts: () => void;
  onBilling: () => void;
}): JSX.Element {
  const [alerts, setAlerts] = useState<AlertRow[] | null>(null);
  const [alertsFailed, setAlertsFailed] = useState(false);
  const [sub, setSub] = useState<{ subscription: SubscriptionInfo | null; used: number } | null>(null);

  useEffect(() => {
    const load = () => {
      api.get<{ alerts: AlertRow[] }>("/api/portal/v1/alerts")
        .then((r) => { setAlerts(r.alerts); setAlertsFailed(false); })
        .catch(() => setAlertsFailed(true));
    };

    load();

    // באותו קצב שבו רשימת המחשבים מתרעננת
    const timer = setInterval(load, 30_000);

    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!showBilling) return;

    api.get<{ subscription: SubscriptionInfo | null; used: number }>("/api/portal/v1/subscription")
      .then(setSub)
      .catch(() => setSub(null));
  }, [showBilling]);

  const breakdown: Array<{ n: number; label: string; tone: string }> = summary === null ? [] : [
    { n: summary.safe, label: "מוגנים", tone: "safe" },
    { n: summary.whitelist ?? 0, label: "רשימה לבנה", tone: "whitelist" },
    { n: summary.lowFilter, label: "סינון חלקי", tone: "low" },
    { n: summary.unfiltered, label: "אינם מסוננים", tone: "bad" },
    { n: summary.blocked, label: "חסומים", tone: "blocked" },
    { n: summary.offline, label: "מנותקים", tone: "offline" },
  ].filter((x) => x.n > 0);

  const alertTone: Tone =
    alerts === null ? "plain"
      : alerts.length === 0 ? "ok"
        : alerts.some((a) => (ALERT_LABEL[a.kind] ?? { bad: true }).bad) ? "bad" : "warn";

  const billing = describeBilling(sub?.subscription ?? null, sub?.used ?? null, trial);

  return (
    <section className="overview" aria-label="לוח בקרה">
      {/* ─────────────────────────────── מחשבים */}
      <div className="ov-card">
        <div className="ov-label">מחשבים</div>

        <div className="ov-figure">{summary === null ? "—" : summary.total}</div>

        {summary !== null && summary.total === 0 && (
          <p className="ov-note">עוד לא נוסף מחשב לחשבון.</p>
        )}

        {breakdown.length > 0 && (
          <ul className="ov-breakdown">
            {breakdown.map((x) => (
              <li key={x.label} className={x.tone}>
                <b>{x.n}</b> {x.label}
              </li>
            ))}
          </ul>
        )}

        <button className="link ov-more" onClick={onComputers}>לרשימת המחשבים ↓</button>
      </div>

      {/* ─────────────────────────────── התראות */}
      <div className={`ov-card ${alertTone}`}>
        <div className="ov-label">התראות חשובות</div>

        {alerts === null ? (
          <p className="ov-note">{alertsFailed ? "טעינת ההתראות נכשלה." : "טוען…"}</p>
        ) : alerts.length === 0 ? (
          <>
            <div className="ov-figure">0</div>
            <p className="ov-note">אין התראות פתוחות. כל המחשבים תקינים.</p>
          </>
        ) : (
          <>
            <div className="ov-figure">{alerts.length}</div>

            <ul className="ov-alerts">
              {alerts.slice(0, SHOWN_ALERTS).map((a) => {
                const info = ALERT_LABEL[a.kind] ?? { label: a.kind, bad: true };
                const name = a.display_name?.trim() || a.machine_name?.trim() || "מחשב ללא כינוי";

                return (
                  <li key={a.id}>
                    {/* מחשב שהוסר אינו ברשימה, ואין מסך לפתוח לו. */}
                    {a.device_id && a.kind !== "device.uninstalled" ? (
                      <button className="link" onClick={() => onOpenDevice(a.device_id!)}>{name}</button>
                    ) : (
                      <span>{name}</span>
                    )}
                    <span className={info.bad ? "tag warn" : "tag"}>{info.label}</span>
                    <span className="ov-when">{relativeTime(a.first_seen_at)}</span>
                  </li>
                );
              })}
            </ul>

            {alerts.length > SHOWN_ALERTS && (
              <p className="ov-note">ועוד {alerts.length - SHOWN_ALERTS}.</p>
            )}
          </>
        )}

        <button className="link ov-more" onClick={onAlerts}>להיסטוריה ולהתראות</button>
      </div>

      {/* ─────────────────────────────── מנוי */}
      {showBilling && (
        <div className={`ov-card ${billing.tone}`}>
          <div className="ov-label">מנוי</div>

          <div className="ov-title">{billing.title}</div>

          {billing.lines.map((line) => (
            <p className="ov-note" key={line}>{line}</p>
          ))}

          <button className="link ov-more" onClick={onBilling}>למנוי ולתשלומים</button>
        </div>
      )}
    </section>
  );
}

/**
 * מה לומר על המנוי.
 *
 * מנוי קיים הוא מקור האמת. בלעדיו נשאר מצב הניסיון, שמגיע עם
 * פרטי המשתמש ולכן קיים גם כשטעינת המנוי נכשלה.
 */
function describeBilling(
  sub: SubscriptionInfo | null,
  used: number | null,
  trial: TrialInfo | null,
): { title: string; tone: Tone; lines: string[] } {
  if (sub !== null) {
    const status = SUB_STATUS[sub.status] ?? { label: sub.status, tone: "plain" as Tone };
    const lines = [`${sub.planName} · ${used ?? 0} מתוך ${sub.deviceLimit} מחשבים`];

    if (sub.currentPeriodEnd !== null) {
      lines.push(sub.cancelAtPeriodEnd
        ? `המנוי בוטל ויסתיים ב-${day(sub.currentPeriodEnd)}`
        : sub.status === "trialing"
          ? `הניסיון מסתיים ב-${day(sub.currentPeriodEnd)}`
          : `מתחדש ב-${day(sub.currentPeriodEnd)}`);
    }

    return {
      title: status.label,
      tone: sub.cancelAtPeriodEnd && status.tone === "ok" ? "warn" : status.tone,
      lines,
    };
  }

  if (trial !== null) {
    const tone: Tone =
      trial.phase === "trial_expired" || trial.phase === "canceled" ? "bad"
        : trial.phase === "trial_ending" || trial.phase === "grace" ? "warn"
          : trial.phase === "paid" ? "ok" : "plain";

    return {
      title: trial.headline,
      tone,
      lines: trial.endsAt !== null && trial.phase !== "trial_expired" ? [`עד ${day(trial.endsAt)}`] : [],
    };
  }

  return { title: "אין מנוי פעיל", tone: "plain", lines: [] };
}

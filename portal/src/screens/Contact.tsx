import { useState } from "react";

import { api, ApiError } from "../api";
import { SupportLink } from "../components/SupportLink";
import { deviceLabel, type Fleet } from "../fleet";

/**
 * יצירת קשר מתוך החשבון.
 *
 * הטופס שבאתר שואל שם, דוא"ל וטלפון, כי אינו יודע מי כותב. כאן
 * הכותב מחובר: הפנייה יוצאת עם פרטי החשבון והמשתמש, ונשאר לבחור
 * נושא ולכתוב. בתמיכה טכנית אפשר לבחור מחשב, ואז הפנייה מגיעה עם
 * פרטיו ועם יומן טכני ממנו.
 */

type Topic = "support" | "billing" | "uninstall" | "general" | "suggestion" | "other";

const TOPICS: ReadonlyArray<{ key: Topic; label: string }> = [
  { key: "support", label: "תמיכה טכנית" },
  { key: "billing", label: "מנוי ותשלומים" },
  { key: "uninstall", label: "הסרת התוכנה" },
  { key: "general", label: "שאלה כללית" },
  { key: "suggestion", label: "הצעת ייעול" },
  { key: "other", label: "אחר" },
];

export function Contact(
  { fleet, deviceId }: { fleet: Fleet; deviceId: string | null },
): JSX.Element {
  const [topic, setTopic] = useState<Topic>("support");
  const [device, setDevice] = useState<string>(deviceId ?? "");
  const [withLog, setWithLog] = useState(true);
  const [message, setMessage] = useState("");

  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const devices = fleet.devices ?? [];

  // מחשב ויומן שייכים לתקלה טכנית. בנושא אחר הם אינם נשלחים.
  const technical = topic === "support";

  async function send() {
    setBusy(true);
    setError(null);
    setSent(null);

    try {
      const r = await api.post<{ note: string }>("/api/portal/v1/contact", {
        topic,
        message: message.trim(),
        deviceId: technical && device !== "" ? device : null,
        withLog: technical && device !== "" && withLog,
      });

      setSent(r.note);
      setMessage("");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "השליחה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel contact">
      <div className="panel-head">
        <h2>יצירת קשר</h2>
      </div>

      <div className="panel-body">
        <p className="muted small">
          הפנייה נשלחת עם פרטי החשבון שלכם, ואין צורך לכתוב אותם. נחזור אליכם בדוא"ל.
        </p>

        <div className="field">
          <label htmlFor="contact-topic">נושא</label>

          <select
            id="contact-topic"
            value={topic}
            onChange={(e) => setTopic(e.target.value as Topic)}
          >
            {TOPICS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
        </div>

        {technical && devices.length > 0 && (
          <div className="field">
            <label htmlFor="contact-device">מחשב</label>

            <select
              id="contact-device"
              value={device}
              onChange={(e) => setDevice(e.target.value)}
            >
              <option value="">כללי</option>
              {devices.map((d) => <option key={d.id} value={d.id}>{deviceLabel(d)}</option>)}
            </select>

            {device !== "" && (
              <label className="contact-check">
                <input
                  type="checkbox"
                  checked={withLog}
                  onChange={(e) => setWithLog(e.target.checked)}
                />
                לשלוח גם יומן טכני מהמחשב הזה
              </label>
            )}

            {device !== "" && withLog && (
              <p className="muted small">
                היומן מתבקש מהמחשב ומגיע אלינו בדרך כלל תוך שלוש דקות. מחשב כבוי ישלח
                כשיחזור. אין בו תוכן של דפים או היסטוריית גלישה.
              </p>
            )}
          </div>
        )}

        <div className="field">
          <label htmlFor="contact-message">הודעה</label>

          <textarea
            id="contact-message"
            rows={6}
            maxLength={4000}
            value={message}
            placeholder={technical ? "מה קרה, מתי, ובאיזה אתר או תוכנה" : ""}
            onChange={(e) => setMessage(e.target.value)}
          />
        </div>

        <div>
          <button
            className="primary"
            disabled={busy || message.trim().length < 5}
            onClick={() => void send()}
          >
            {busy ? "שולח…" : "שלח"}
          </button>
        </div>

        {sent  !== null && <p className="muted" role="status">{sent}</p>}
        {error !== null && <p className="error" role="alert">{error}</p>}

        <SupportLink prefix="אפשר גם לכתוב ישירות:" />

        <p className="muted small">
          טלפון: <a className="link" href="tel:0795555550" dir="ltr">079-5555550</a>
        </p>
      </div>
    </div>
  );
}

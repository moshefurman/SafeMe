import { useCallback, useEffect, useState } from "react";

import { api, ApiError } from "../api";

/**
 * יומני אבחון מהמחשב.
 *
 * כשמשהו נשבר אצל לקוח אין דרך לדעת מה קרה: יומן האירועים יושב על
 * המחשב שלו, הוא לא יידע לפתוח אותו, ואיש מאיתנו לא יהיה שם. כל
 * אבחון עד היום דרש גישה למכונה, ובשדה לא תהיה כזו.
 *
 * שני דברים שהמסך אומר במפורש, כי הם לא מובנים מאליהם:
 *
 *   שהיומן מגיע בפעימה ולא מיד — מחשב כבוי פשוט יענה כשיחזור,
 *   ובלי המשפט הזה מי שלוחץ ולא רואה כלום יחשוב שזה שבור.
 *
 *   מה נאסף. יומן מהמחשב של מישהו אחר אינו דבר שמבקשים בשקט.
 */

interface LogEntry {
  id: string;
  agent_version: string | null;
  byte_length: number;
  collected_at: string;
  received_at: string;
  expires_at: string;
}

export function DeviceLogs(
  { deviceId, support = false }: {
    deviceId: string;
    /** טופס פנייה לתמיכה. מוצג לבעל החשבון, ולא בממשק הצוות. */
    support?: boolean;
  },
): JSX.Element {
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);

  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ logs: LogEntry[] }>(
        `/api/portal/v1/devices/${deviceId}/logs`);

      setLogs(r.logs);
    } catch (e) {
      /*
       * כשל בטעינה נאמר, ולא נבלע.
       *
       * הגרסה הראשונה החזירה רשימה ריקה בשקט, ואז "טרם התקבלו
       * יומנים" נראה זהה ל"אין הרשאה לקרוא את הטבלה" — וזה בדיוק
       * ההבדל שחיפשנו כשהשליחה נכשלה ואיש לא ידע למה.
       */
      setLogs([]);
      setError(e instanceof ApiError ? e.message : "טעינת רשימת היומנים נכשלה");
    }
  }, [deviceId]);

  useEffect(() => { void load(); }, [load]);

  async function request() {
    setBusy(true);
    setError(null);
    setNote(null);

    try {
      const r = await api.post<{ note: string }>(
        `/api/portal/v1/devices/${deviceId}/logs/request`);

      setNote(r.note);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "הבקשה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    setSending(true);
    setSendError(null);
    setSent(null);

    try {
      const r = await api.post<{ note: string }>(
        "/api/portal/v1/contact",
        { topic: "support", message: message.trim(), deviceId, withLog: true });

      setSent(r.note);
      setMessage("");
    } catch (e) {
      setSendError(e instanceof ApiError ? e.message : "השליחה נכשלה");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="panel" style={{ marginBottom: 16 }}>
      <div className="panel-head">
        <h2>יומן טכני לתמיכה</h2>
        <div className="spacer" />

        <button className="ghost" disabled={busy} onClick={() => void request()}>
          {busy ? "מבקש…" : "בקש יומן מהמחשב"}
        </button>
      </div>

      <div className="panel-body">
        <p className="muted small">
          קובץ טכני שהמחשב שולח לפי בקשה, כדי שהתמיכה תוכל לאבחן תקלה בלי גישה
          למחשב. אין בו צורך בשימוש רגיל. אחרי שהיומן התקבל, התמיכה רואה אותו
          בחשבון שלכם, ואין צורך לשלוח את הקובץ בנפרד.
        </p>

        <p className="muted small">
          הבקשה מגיעה למחשב בפעימה הבאה, בדרך כלל תוך שלוש דקות. מחשב כבוי או מנותק
          ישלח כשיחזור.
        </p>

        {/*
          מה נאסף ומה לא.

          יומן מהמחשב של מישהו אחר אינו דבר שמבקשים בשקט. המסך
          עבר לממשק הניהול, והרשימה נשארת מול מי שמבקש.
        */}
        <p className="muted small">
          נאספים: יומן האירועים של הסוכן ביממה האחרונה, מצב השירותים והגרסה, ויומני
          התקנה. ביומן עשויים להופיע שם רשת ה-Wi-Fi, שמות של אתרים שהפנייה אליהם
          הייתה איטית בזמן רשימה לבנה, ונתיבי קבצים של תוכנות שנחסמו. לא נאספים
          תוכן של דפים, היסטוריית גלישה או קבצים. היומן נמחק אוטומטית אחרי שבועיים.
        </p>

        {support && (
          <div className="log-send">
            <label htmlFor={`log-send-${deviceId}`}><b>שליחה לתמיכה</b></label>

            <p className="muted small">
              כתבו מה קרה, ונקבל את הפנייה יחד עם יומן טכני מהמחשב ועם פרטי החשבון
              והמחשב. אין צורך לצרף דבר.
            </p>

            <textarea
              id={`log-send-${deviceId}`}
              rows={4}
              maxLength={4000}
              value={message}
              placeholder="מה קרה, מתי, ובאיזה אתר או תוכנה"
              onChange={(e) => setMessage(e.target.value)}
            />

            <div>
              <button
                className="primary"
                disabled={sending || message.trim().length < 5}
                onClick={() => void send()}
              >
                {sending ? "שולח…" : "שלח לתמיכה עם יומן טכני"}
              </button>
            </div>

            {sent      !== null && <p className="muted" role="status">{sent}</p>}
            {sendError !== null && <p className="error" role="alert">{sendError}</p>}
          </div>
        )}

        {note  !== null && <p className="muted">{note}</p>}
        {error !== null && <p className="error">{error}</p>}

        {logs.length === 0 ? (
          <p className="muted small">טרם התקבלו יומנים מהמחשב הזה.</p>
        ) : (
          <table className="rows">
            <thead>
              <tr>
                <th>נאסף</th>
                <th>גרסה</th>
                <th>גודל</th>
                <th>נמחק ב</th>
                <th />
              </tr>
            </thead>

            <tbody>
              {logs.map((l) => (
                <tr key={l.id}>
                  <td>{new Date(l.collected_at).toLocaleString("he-IL")}</td>
                  <td dir="ltr">{l.agent_version ?? "—"}</td>
                  <td style={{ fontVariantNumeric: "tabular-nums" }}>
                    {(l.byte_length / 1024).toFixed(0)} ק״ב
                  </td>
                  <td className="muted small">
                    {new Date(l.expires_at).toLocaleDateString("he-IL")}
                  </td>
                  <td>
                    {/*
                      קישור ולא קריאת fetch: הקובץ דחוס ונשלח עם
                      Content-Disposition, והדפדפן יודע לשמור אותו
                      בעצמו. משיכה לזיכרון רק כדי לשמור היא עבודה
                      מיותרת על קובץ שעלול להיות גדול.
                    */}
                    <a
                      className="link"
                      href={`/api/portal/v1/devices/${deviceId}/logs/${l.id}`}
                    >
                      הורדה
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

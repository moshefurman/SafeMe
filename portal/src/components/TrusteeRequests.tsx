import { useCallback, useEffect, useState } from "react";

import { ApiError, api } from "../api";

/**
 * הבקשות שנשלחו לנאמן: מה מחכה לו עכשיו, ומה כבר הוכרע.
 *
 * יושב בלשונית "היסטוריה והתראות" ולא בהגדרות. בקשה שמחכה לנאמן
 * אינה הגדרה של החשבון אלא משהו שקורה בו עכשיו, כמו התראה פתוחה,
 * ומי שמחפש "מה עם הבקשה ששלחתי" לא חיפש אותה תחת הגדרות.
 *
 * מי הנאמן ומה התפקיד שלו נשארים בהגדרות, תחת "נאמן".
 *
 * בחשבון שמעולם לא נשלחה בו בקשה הרכיב אינו מציג דבר: לוח ריק על
 * נאמן, בחשבון שאין בו נאמן, רק היה מעלה שאלה.
 */

interface TrusteeRequest {
  id: string;
  summary: string;
  method: string;
  path: string;
  body: unknown;
  status: "pending" | "approved" | "denied" | "cancelled" | "executed" | "expired";
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
}

interface View {
  available: boolean;
  requests: TrusteeRequest[];
}

const STATUS: Record<TrusteeRequest["status"], { label: string; tone: string }> = {
  pending: { label: "ממתינה לנאמן", tone: "tag warn" },
  // השרת מבצע בעצמו, ומנסה שוב אם נכשל. אין כאן מה ללחוץ.
  approved: { label: "אושרה, מתבצעת בדקות הקרובות", tone: "tag ok" },
  denied: { label: "נדחתה", tone: "tag" },
  cancelled: { label: "בוטלה", tone: "tag" },
  executed: { label: "בוצעה", tone: "tag" },
  expired: { label: "נסגרה בלי תשובה", tone: "tag" },
};

/**
 * הנפקת קוד הסרה היא הפעולה היחידה שמחכה ללחיצה אחרי האישור: התוצאה
 * שלה היא קוד, והוא מוצג כאן. כל השאר השרת מבצע בעצמו.
 */
const showsCode = (r: TrusteeRequest): boolean =>
  r.method.toUpperCase() === "POST" && r.path === "/api/portal/v1/uninstall/self";

const when = (iso: string): string =>
  new Date(iso).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" });

export function TrusteeRequests(): JSX.Element | null {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setView(await api.get<View>("/api/portal/v1/trustees"));
    } catch {
      // מנהל מערכת, או חשבון שהנאמן אינו זמין בו: אין מה להציג
      setView({ available: false, requests: [] });
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  /** פעולה אחת, עם אותו טיפול בהודעה ובשגיאה. */
  async function run(action: () => Promise<{ note?: string; code?: string } | undefined>) {
    setBusy(true);
    setError(null);
    setNote(null);

    try {
      const r = await action();

      // קוד הסרה שהונפק אחרי אישור מוצג כאן, כי זה המקום שבו בוצע
      setNote(r?.code ? `קוד ההסרה: ${r.code}` : r?.note ?? "בוצע.");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "הפעולה נכשלה");
    } finally {
      setBusy(false);
      await load();
    }
  }

  if (view === null || !view.available || view.requests.length === 0) return null;

  const open = view.requests.filter((r) => r.status === "pending" || r.status === "approved");
  const past = view.requests.filter((r) => r.status !== "pending" && r.status !== "approved");

  return (
    <div className="panel" style={{ marginBottom: 18 }}>
      <div className="panel-head">
        <h2>בקשות לנאמן</h2>
        <div className="spacer" />
        <span className="device-sub">
          {open.length === 0
            ? "אין בקשות פתוחות"
            : open.length === 1 ? "בקשה אחת פתוחה" : `${open.length} בקשות פתוחות`}
        </span>
      </div>

      {error !== null && <p className="panel-body error">{error}</p>}
      {note !== null && <p className="panel-body ok-note">{note}</p>}

      {open.length > 0 && (
        <>
          <ul className="settings-list">
            {open.map((r) => (
              <li key={r.id}>
                <div>
                  <b>{r.summary}</b>
                  <span>
                    <span className={STATUS[r.status].tone}>
                      {r.status === "approved" && showsCode(r) ? "אושרה, הקוד מוכן" : STATUS[r.status].label}
                    </span>
                    {" "}נשלחה {when(r.createdAt)}
                    {r.status === "approved" && r.decidedBy ? ` · אישר: ${r.decidedBy}` : ""}
                  </span>
                </div>

                {r.status === "approved" && showsCode(r) && (
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => void run(() =>
                      api.post<{ note?: string; code?: string }>(r.path, r.body))}
                  >
                    הצג קוד הסרה
                  </button>
                )}

                {r.status === "pending" && (
                  <button
                    disabled={busy}
                    onClick={() => void run(() =>
                      api.post<{ note: string }>(`/api/portal/v1/trustees/requests/${r.id}/remind`))}
                  >
                    שלח תזכורת
                  </button>
                )}

                <button
                  className="ghost"
                  disabled={busy}
                  onClick={() => void run(() =>
                    api.post<{ note: string }>(`/api/portal/v1/trustees/requests/${r.id}/cancel`))}
                >
                  בטל
                </button>
              </li>
            ))}
          </ul>

          <p className="panel-body muted small" style={{ paddingTop: 0 }}>
            כשהנאמן מאשר, הפעולה מתבצעת מעצמה ואין צורך לחזור עליה. בקשה שלא נענתה
            תוך 3 ימים נסגרת מעצמה, והנאמן מקבל על כך הודעה. אפשר לבקש אותה שוב.
          </p>
        </>
      )}

      {past.length > 0 && (
        <details className="dl-more panel-body" style={{ marginTop: 0 }} open={open.length === 0}>
          <summary>בקשות קודמות ({past.length})</summary>

          <table>
            <tbody>
              {past.map((r) => (
                <tr key={r.id} style={{ cursor: "default" }}>
                  <td>{r.summary}</td>
                  <td><span className={STATUS[r.status].tone}>{STATUS[r.status].label}</span></td>
                  <td style={{ color: "var(--muted)", fontSize: 13 }}>
                    {when(r.decidedAt ?? r.createdAt)}
                    {r.decidedBy ? ` · ${r.decidedBy}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}

      <p className="panel-body muted small" style={{ paddingTop: 0 }}>
        מי הנאמן ומה התפקיד שלו קובעים בלשונית הגדרות, תחת נאמן.
      </p>
    </div>
  );
}

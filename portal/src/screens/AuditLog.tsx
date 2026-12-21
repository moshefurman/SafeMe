import { useCallback, useEffect, useState } from "react";

import { ApiError, api } from "../api";

/**
 * יומן הפעולות של כל המערכת.
 *
 * כל פעולה רגישה נרשמת במסד מאז ומתמיד, ואיש לא יכול היה לקרוא
 * אותה בלי שאילתה. המסך מציג את 300 הפעולות האחרונות, עם חיפוש
 * לפי לקוח, איש צוות או סוג פעולה.
 *
 * פעולה שאין לה שם בעברית מוצגת בשמה הגולמי, ולא מוסתרת: פעולה
 * חדשה שנוספה לשרת היא בדיוק זו שעוד לא ראו.
 */

interface Entry {
  at: string;
  actor_type: string;
  action: string;
  payload: Record<string, unknown>;
  actor_email: string | null;
  tenant_name: string | null;
}

const ACTOR: Record<string, string> = {
  platform_user: "צוות", tenant_user: "לקוח", system: "המערכת", device: "מחשב",
};

export const ACTION_LABEL: Record<string, string> = {
  "auth.login": "כניסה לחשבון",
  "auth.password.changed": "החלפת סיסמה",
  "auth.password.resetRequested": "בקשת איפוס סיסמה",
  "auth.google.signup": "הרשמה דרך Google",
  "account.type_changed": "שינוי סוג החשבון",
  "trustee.invited": "הזמנת נאמן",
  "trustee.accepted": "נאמן קיבל את התפקיד",
  "trustee.declined": "נאמן סירב לתפקיד",
  "trustee.mode_changed": "שינוי תפקיד הנאמן",
  "trustee.removal_requested": "בקשה להסיר נאמן",
  "trustee.removal_approved": "נאמן אישר את הסרתו",
  "trustee.removal_stopped": "נאמן עצר את הסרתו",
  "trustee.request.created": "בקשה לנאמן",
  "trustee.request.approved": "נאמן אישר בקשה",
  "trustee.request.denied": "נאמן דחה בקשה",
  "trustee.request.expired": "בקשה לנאמן נסגרה בלי תשובה",
  "support.password_reset_sent": "המוקד שלח קישור איפוס",
  "support.mfa_reset": "המוקד ביטל אימות דו-שלבי",
  "support.trustee_request_released": "המוקד אישר בקשה במקום נאמן",
  "support.trustee_removed": "המוקד הסיר נאמן",
  "staff.created": "נוצר איש צוות",
  "staff.permissions_changed": "שינוי הרשאות לאיש צוות",
  "staff.disabled": "איש צוות הושבת",
  "staff.enabled": "איש צוות הופעל",
  "staff.password_link_sent": "קישור סיסמה לאיש צוות",
  "staff.mfa_reset": "איפוס אימות דו-שלבי לאיש צוות",
  "device.settings_reset": "איפוס הגדרות מחשב",
  "device.unfiltered.block": "הופעלה חסימת חיבור לא מסונן במחשב",
  "device.unfiltered.report": "חיבור לא מסונן במחשב חזר לדיווח בלבד",
  "group.unfiltered.block": "הופעלה חסימת חיבור לא מסונן בקבוצה",
  "group.unfiltered.report": "חיבור לא מסונן בקבוצה חזר לדיווח בלבד",
  "settings.egress.enabled": "שמירת הגדרות סינון",
  "settings.egress.disabled": "כיבוי חסימת VPN ותוכנות עקיפה",
  "account.vpn.saved": "שינוי בחיבורים המרוחקים המאושרים",
};

const FIELD: Record<string, string> = {
  reason: "סיבה", summary: "בקשה", user: "משתמש", email: "דוא\"ל", trustee: "נאמן",
  mode: "מצב", accountType: "סוג", sent: "נשלח", version: "גרסה", permissions: "הרשאות",
};

export function describePayload(payload: Record<string, unknown>): string {
  return Object.entries(payload ?? {})
    .filter(([, v]) => v !== null && v !== "")
    .map(([k, v]) => `${FIELD[k] ?? k}: ${Array.isArray(v) ? v.join(", ") : typeof v === "object" ? "…" : String(v)}`)
    .join(" · ");
}

export function AuditLog(): JSX.Element {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (q: string) => {
    setBusy(true);

    try {
      const r = await api.get<{ entries: Entry[] }>(
        `/api/portal/v1/platform/audit${q ? `?q=${encodeURIComponent(q)}` : ""}`);

      setEntries(r.entries);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "טעינת היומן נכשלה");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void load(""); }, [load]);

  return (
    <>
      <div className="page-head">
        <h1>יומן פעולות</h1>
        <div className="spacer" />

        <form
          className="audit-search"
          role="search"
          onSubmit={(e) => { e.preventDefault(); void load(query.trim()); }}
        >
          <input
            type="search"
            value={query}
            placeholder="לקוח, דוא&quot;ל או פעולה"
            aria-label="חיפוש ביומן"
            onChange={(e) => setQuery(e.target.value)}
          />
          <button disabled={busy}>{busy ? "מחפש…" : "חפש"}</button>
        </form>
      </div>

      {error !== null && <p className="error">{error}</p>}

      <div className="panel">
        {entries === null ? (
          <p className="panel-body muted">טוען…</p>
        ) : entries.length === 0 ? (
          <p className="panel-body muted">לא נמצאו פעולות.</p>
        ) : (
          <div className="scroller">
            <table>
              <thead>
                <tr>
                  <th>מתי</th>
                  <th>מי</th>
                  <th>לקוח</th>
                  <th>מה</th>
                  <th>פרטים</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((a, i) => (
                  <tr key={i} style={{ cursor: "default" }}>
                    <td style={{ whiteSpace: "nowrap", color: "var(--muted)", fontSize: 13 }}>
                      {new Date(a.at).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" })}
                    </td>
                    <td style={{ fontSize: 13 }}>
                      {ACTOR[a.actor_type] ?? a.actor_type}
                      {a.actor_email && <div className="device-sub" dir="ltr">{a.actor_email}</div>}
                    </td>
                    <td>{a.tenant_name ?? <span className="muted">—</span>}</td>
                    <td>{ACTION_LABEL[a.action] ?? <code dir="ltr">{a.action}</code>}</td>
                    <td className="muted small">{describePayload(a.payload)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <p className="muted small" style={{ marginTop: 10 }}>
        מוצגות עד 300 הפעולות האחרונות. היומן נכתב פעם אחת ואינו ניתן לעריכה או למחיקה.
      </p>
    </>
  );
}

import { useCallback, useEffect, useState } from "react";

import { ApiError, api } from "../api";
import { relativeTime } from "../types";

/**
 * צוות והרשאות.
 *
 * המסך הזה של מנהל המערכת בלבד. מכאן נוצרים אנשי צוות, ולכל אחד
 * מסמנים את התחומים שמותרים לו. מנהל מערכת נוסף אינו נוצר כאן: זה
 * נעשה בפקודה מול המסד, בידי הבעלים.
 *
 * איש צוות חדש אינו מקבל סיסמה מאיש. נשלח אליו קישור, הוא קובע
 * סיסמה בעצמו, ובכניסה הראשונה רושם אימות דו-שלבי.
 */

interface Area {
  key: string;
  label: string;
  detail: string;
}

interface Member {
  id: string;
  email: string;
  name: string | null;
  admin: boolean;
  status: string;
  mfa: boolean;
  /** איך הוא מאמת: באפליקציה, או בקוד שנשלח בדואר. */
  mfaMethod?: "app" | "email";
  lastLoginAt: string | null;
  permissions: string[];
}

interface View {
  available: boolean;
  /** האם אפשר להעביר איש צוות לאימות בדואר (מיגרציה 0057). */
  emailMfaAvailable?: boolean;
  areas: Area[];
  me: string;
  staff: Member[];
}

const STATUS: Record<string, string> = {
  active: "פעיל",
  invited: "הוזמן, ועוד לא רשם אימות דו-שלבי",
  disabled: "מושבת",
};

export function Staff(): JSX.Element {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [picked, setPicked] = useState<string[]>([]);

  // איש הצוות שההרשאות שלו בעריכה, והטיוטה
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      setView(await api.get<View>("/api/portal/v1/platform/staff"));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "טעינת הצוות נכשלה");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function run(action: () => Promise<{ note?: string } | undefined>): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNote(null);

    try {
      const r = await action();

      setNote(r?.note ?? "בוצע.");

      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "הפעולה נכשלה");

      return false;
    } finally {
      setBusy(false);
      await load();
    }
  }

  if (view === null) {
    return error !== null ? <p className="error">{error}</p> : <p className="muted">טוען…</p>;
  }


  return (
    <>
      <div className="page-head"><h1>צוות והרשאות</h1></div>

      {error !== null && <p className="error">{error}</p>}
      {note !== null && <p className="ok-note">{note}</p>}

      {!view.available && (
        <p className="warn-note">
          טבלת ההרשאות עוד לא קיימת במסד (מיגרציה 0045). עד שהיא תרוץ אפשר לראות את
          הצוות, אבל אי אפשר להוסיף אנשי צוות או לקבוע הרשאות.
        </p>
      )}

      {/* ─────────────────────────────── אנשי הצוות */}

      <div className="panel" style={{ marginBottom: 18 }}>
        <div className="panel-head">
          <h2>אנשי הצוות</h2>
          <div className="spacer" />
          <span className="device-sub">{view.staff.length} חשבונות</span>
        </div>

        <ul className="settings-list">
          {view.staff.map((m) => (
            <li key={m.id} className="staff-row">
              <div>
                <b>
                  {m.name ?? m.email}
                  {m.id === view.me && <span className="tag" style={{ marginInlineStart: 8 }}>אתה</span>}
                </b>
                <span>
                  <bdi dir="ltr">{m.email}</bdi>
                  {" · "}{STATUS[m.status] ?? m.status}
                  {" · "}כניסה אחרונה: {m.lastLoginAt !== null ? relativeTime(m.lastLoginAt) : "מעולם לא"}
                </span>

                {m.admin ? (
                  <span><b>מנהל מערכת:</b> כל ההרשאות, כולל ניהול הצוות.</span>
                ) : editing === m.id ? (
                  <AreaPicker areas={view.areas} value={draft} disabled={busy} onChange={setDraft} id={`edit-${m.id}`} />
                ) : (
                  <span>
                    {m.permissions.length === 0
                      ? "אין הרשאות. החשבון נכנס, ואינו רואה דבר."
                      : view.areas.filter((a) => m.permissions.includes(a.key)).map((a) => a.label).join(" · ")}
                  </span>
                )}
              </div>

              {!m.admin && m.id !== view.me && (
                <div className="staff-actions">
                  {editing === m.id ? (
                    <>
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() => void run(() =>
                          api.put<{ note: string }>(
                            `/api/portal/v1/platform/staff/${m.id}/permissions`, { permissions: draft }),
                        ).then((ok) => { if (ok) setEditing(null); })}
                      >
                        שמור הרשאות
                      </button>
                      <button className="ghost" disabled={busy} onClick={() => setEditing(null)}>ביטול</button>
                    </>
                  ) : (
                    <>
                      <button
                        disabled={busy || !view.available}
                        onClick={() => { setDraft(m.permissions); setEditing(m.id); }}
                      >
                        הרשאות
                      </button>

                      <button
                        disabled={busy || m.status === "disabled"}
                        onClick={() => void run(() =>
                          api.post<{ note: string }>(`/api/portal/v1/platform/staff/${m.id}/send-reset`))}
                      >
                        שלח קישור סיסמה
                      </button>

                      {/*
                        אימות בדואר במקום באפליקציה. רק לאיש צוות, ורק
                        בהחלטה של מנהל מערכת: קוד בדואר חלש מאפליקציה.
                      */}
                      {!m.admin && view.emailMfaAvailable !== false && (
                        <button
                          disabled={busy || m.status === "disabled"}
                          onClick={() => {
                            const toEmail = m.mfaMethod !== "email";

                            const question = toEmail
                              ? `להעביר את ${m.email} לאימות בקוד שנשלח בדואר?\n\nבכל כניסה הוא יקבל קוד בדואר במקום להשתמש באפליקציה. זה נוח יותר ומאובטח פחות: מי שמשתלט על תיבת הדואר שלו יוכל להיכנס.`
                              : `להחזיר את ${m.email} לאימות באפליקציה?`;

                            if (!window.confirm(question)) return;

                            void run(() =>
                              api.post<{ note: string }>(
                                `/api/portal/v1/platform/staff/${m.id}/mfa-method`,
                                { method: toEmail ? "email" : "app" }));
                          }}
                        >
                          {m.mfaMethod === "email" ? "אימות: בדואר" : "אימות: באפליקציה"}
                        </button>
                      )}

                      {m.mfa && (
                        <button
                          disabled={busy}
                          onClick={() => {
                            const reason = window.prompt(
                              `לאפס את האימות הדו-שלבי של ${m.email}? הוא ירשום אותו מחדש בכניסה הבאה.\n\nסיבה (תירשם ביומן):`);

                            if (reason === null) return;

                            void run(() =>
                              api.post<{ note: string }>(
                                `/api/portal/v1/platform/staff/${m.id}/reset-mfa`, { reason }));
                          }}
                        >
                          אפס אימות דו-שלבי
                        </button>
                      )}

                      <button
                        className={m.status === "disabled" ? undefined : "danger"}
                        disabled={busy}
                        onClick={() => {
                          const enable = m.status === "disabled";

                          if (!enable && !window.confirm(
                            `להשבית את ${m.email}? הוא ינותק מיד ולא יוכל להיכנס.`)) return;

                          void run(() =>
                            api.post<{ note: string }>(
                              `/api/portal/v1/platform/staff/${m.id}/status`, { enabled: enable }));
                        }}
                      >
                        {m.status === "disabled" ? "הפעל" : "השבת"}
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      {/* ─────────────────────────────── איש צוות חדש */}

      <div className="panel">
        <div className="panel-head"><h2>הוספת איש צוות</h2></div>

        <div className="panel-body">
          <p className="muted small">
            איש הצוות יקבל בדוא"ל קישור לקביעת סיסמה, ובכניסה הראשונה ירשום אימות
            דו-שלבי. הוא יראה בפורטל הניהול רק את התחומים שסימנת. מנהל מערכת נוסף,
            עם כל ההרשאות, נוצר רק בפקודה מול המסד.
          </p>

          <div className="trustee-add">
            <label>
              <span className="muted small">שם</span>
              <input type="text" value={name} maxLength={80} disabled={busy}
                     onChange={(e) => setName(e.target.value)} />
            </label>

            <label>
              <span className="muted small">דוא"ל</span>
              <input type="email" dir="ltr" value={email} maxLength={200} disabled={busy}
                     onChange={(e) => setEmail(e.target.value)} />
            </label>
          </div>

          <b>הרשאות</b>
          <AreaPicker areas={view.areas} value={picked} disabled={busy} onChange={setPicked} id="new" />

          <div>
            <button
              className="primary"
              disabled={busy || !view.available || !name.trim() || !email.trim()}
              onClick={() => void run(() =>
                api.post<{ note: string }>("/api/portal/v1/platform/staff", {
                  name: name.trim(), email: email.trim(), permissions: picked,
                }),
              ).then((ok) => {
                if (ok) { setName(""); setEmail(""); setPicked([]); }
              })}
            >
              צור ושלח הזמנה
            </button>
          </div>
        </div>
      </div>
    </>
  );

}

/** סימון תחומים. מחוץ לרכיב הראשי, כדי שלא ייבנה מחדש בכל רינדור. */
function AreaPicker({
  areas, value, onChange, disabled, id,
}: {
  areas: Area[];
  value: string[];
  onChange: (next: string[]) => void;
  disabled: boolean;
  id: string;
}): JSX.Element {
  return (
    <div className="area-pick" role="group" aria-label="הרשאות">
      {areas.map((a) => (
        <label key={a.key} className={value.includes(a.key) ? "on" : undefined}>
          <input
            type="checkbox"
            name={`${id}-${a.key}`}
            checked={value.includes(a.key)}
            disabled={disabled}
            onChange={() => onChange(value.includes(a.key) ? value.filter((k) => k !== a.key) : [...value, a.key])}
          />
          <span>
            <b>{a.label}</b>
            <span>{a.detail}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

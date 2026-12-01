import { useEffect, useState } from "react";

import { api, ApiError } from "../api";

/**
 * רצפת המדיניות של המחשב, והורדתה.
 *
 * הרצפה נקבעת בהתקנה ונחתמת, והסוכן דוחה כל מדיניות שמקלה ממנה.
 * זו ההגנה החזקה במוצר: גם שרת שנפרץ אינו יכול לכבות אכיפה. ולכן
 * הורדתה היא ההקלה המשמעותית ביותר שיש — היא מרשה למחשב לרדת
 * מתחת למה שנקבע כשהותקן.
 *
 * המסך למוקד בלבד. הורה רואה את הרצפה במסך המחשב אבל אינו מוריד
 * אותה בעצמו — זה עובר דרך פנייה, ועולה קרדיט.
 *
 * מה שהמסך חייב לומר במפורש: שההיתר אינו מוחל ברגע הלחיצה. הוא
 * נמסר בפעימה הבאה, והסוכן מאמת אותו בעצמו ורשאי לדחות. הרצפה
 * שמוצגת כאן מתעדכנת רק אחרי שהמחשב דיווח שהחיל — ומי שלא יידע
 * את זה יחשוב שהפעולה נכשלה.
 */

export interface FloorSpec {
  mode: "monitor" | "warn" | "enforce";
  onRedAction: "none" | "warn" | "lockout";
  minScoreForGreen: number;
  minScoreForYellow: number;
  requireProvider: string[];
}

const MODE: Record<FloorSpec["mode"], string> = {
  monitor: "מעקב בלבד",
  warn: "התראה",
  enforce: "אכיפה",
};

const ACTION: Record<FloorSpec["onRedAction"], string> = {
  none: "ללא פעולה",
  warn: "התראה",
  lockout: "חסימת גלישה",
};

/**
 * מה קורה במחשב כשהחיבור אינו מסונן, במשפט אחד.
 *
 * שני השדות (מצב האכיפה, והפעולה במצב אדום) הוצגו כשתי שורות
 * בטבלה: "אכיפה" ו"חסימת גלישה". מי שאינו מכיר את המונחים לא הבין
 * מאף אחת מהן מה יקרה למחשב. כאן הם מתורגמים לתוצאה.
 */
function whenUnfiltered(floor: FloorSpec): string {
  if (floor.mode === "enforce" && floor.onRedAction === "lockout") {
    return "חסימה. במקרה של חיבור לא מסונן, הגלישה נחסמת עד לחזרה לחיבור מסונן.";
  }

  if (floor.mode === "monitor" || floor.onRedAction === "none") {
    return "ללא חסימה. במקרה של חיבור לא מסונן, הגלישה נמשכת ונשלח דיווח לחשבון.";
  }

  return "התראה בלבד. במקרה של חיבור לא מסונן, מוצגת התראה במחשב, הגלישה נמשכת ונשלח דיווח לחשבון.";
}

/** רצפה מהמסד, שעשויה להיות חלקית. שדה חסר מוצג כברירת המחדל שהסוכן מניח. */
function normalize(raw: Partial<FloorSpec> | null | undefined): FloorSpec {
  return {
    mode: raw?.mode ?? "enforce",
    onRedAction: raw?.onRedAction ?? "lockout",
    minScoreForGreen: raw?.minScoreForGreen ?? 85,
    minScoreForYellow: raw?.minScoreForYellow ?? 60,
    requireProvider: raw?.requireProvider ?? [],
  };
}

export function DeviceFloor({
  deviceId,
  floor,
  onIssued,
}: {
  deviceId: string;
  floor: Partial<FloorSpec> | null | undefined;
  onIssued: () => void;
}): JSX.Element | null {
  const [platform, setPlatform] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<FloorSpec>(() => normalize(floor));
  const [providers, setProviders] = useState("");
  const [reason, setReason] = useState("");
  const [waive, setWaive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const current = normalize(floor);

  /*
   * הרשאה דרך השרת, לא דרך ניחוש.
   *
   * הכפתור מופיע רק למי שיכול ללחוץ עליו. הורה שרואה "הורד רצפה"
   * ומקבל 403 חושב שמשהו שבור — בעוד זה מצב תקין.
   */
  useEffect(() => {
    api.get<{ role: string }>("/api/portal/v1/auth/me")
      .then((me) => setPlatform(me.role === "platform_admin"))
      .catch(() => setPlatform(false));
  }, []);

  function begin() {
    setDraft(current);
    setProviders(current.requireProvider.join(", "));
    setReason("");
    setWaive(false);
    setNote(null);
    setError(null);
    setEditing(true);
  }

  async function submit() {
    setBusy(true);
    setError(null);
    setNote(null);

    const target: FloorSpec = {
      ...draft,
      requireProvider: providers.split(",").map((p) => p.trim()).filter((p) => p.length > 0),
    };

    try {
      const r = await api.post<{ note: string; reasons: string[] }>(
        `/api/portal/v1/devices/${deviceId}/lower-floor`,
        { floor: target, reason: reason.trim() || undefined, waiveCredit: waive });

      setNote(`${r.note} (${r.reasons.join("; ")})`);
      setEditing(false);
      onIssued();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "ההנפקה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel" style={{ marginBottom: 18 }}>
      <div className="panel-head">
        <h2>דרישות מינימום</h2>

        {platform && !editing
          ? <button className="ghost" onClick={begin}>הקלת הדרישות</button>
          : !platform && <span className="tag">תצוגה בלבד</span>}
      </div>

      <div className="panel-body wl">
        <p className="muted small">
          תנאי הסף שנקבעו בהתקנה. בהגדרות ניתן להחמיר אותם, אך לא להקל בהם.
        </p>

        {/*
          שלוש עובדות, כל אחת במשפט שלם. המסך להצגה בלבד, ולכן אין
          בו שדות ואין בו טבלה שנראית כמו טופס: רק מה שנקבע, בשפה
          של מי שקורא.
        */}
        <ul className="info-list">
          <li>
            <b>חיבור מסונן</b>
            <span>{whenUnfiltered(current)}</span>
          </li>

          <li>
            <b>ציון סינון</b>
            <span>
              {current.minScoreForGreen} ומעלה – מסונן
              {" | "}{current.minScoreForYellow}–{current.minScoreForGreen - 1} – חלקי
              {" | "}מתחת ל-{current.minScoreForYellow} – לא מסונן.
              {" "}הציון (מתוך 100) נקבע אוטומטית לפי בדיקות התוכנה.
            </span>
          </li>

          <li>
            <b>ספק סינון</b>
            <span>
              {current.requireProvider.length === 0
                ? "כל ספק סינון המוכר במערכת מתקבל."
                : <>נדרש חיבור דרך: <span dir="ltr">{current.requireProvider.join(", ")}</span>.</>}
            </span>
          </li>
        </ul>

        <p className="wl-hint small">
          {platform
            ? "הקלה נמסרת למחשב בדיווח הבא שלו, והוא מאמת אותה בעצמו לפני שהיא נכנסת לתוקף."
            : "להקלה בדרישות יש לפנות לתמיכה. השינוי ייכנס לתוקף רק לאחר אישור מתוך המחשב עצמו."}
        </p>

        {note  !== null && <p className="muted">{note}</p>}
        {error !== null && <p className="error">{error}</p>}

        {editing && (
          <>
            <p className="muted small" style={{ marginTop: 12 }}>
              ההיתר עולה קרדיט אחד ונמסר למחשב בפעימה הבאה. המחשב מאמת אותו
              בעצמו, והדרישות שלמעלה יתעדכנו רק אחרי שהוא דיווח שהחיל.
            </p>

            <label className="field">
              מצב אכיפה
              <select
                value={draft.mode}
                onChange={(e) => setDraft({ ...draft, mode: e.target.value as FloorSpec["mode"] })}
              >
                {(Object.keys(MODE) as FloorSpec["mode"][]).map((m) => (
                  <option key={m} value={m}>{MODE[m]}</option>
                ))}
              </select>
            </label>

            <label className="field">
              כשהחיבור אינו מסונן
              <select
                value={draft.onRedAction}
                onChange={(e) => setDraft({
                  ...draft, onRedAction: e.target.value as FloorSpec["onRedAction"],
                })}
              >
                {(Object.keys(ACTION) as FloorSpec["onRedAction"][]).map((a) => (
                  <option key={a} value={a}>{ACTION[a]}</option>
                ))}
              </select>
            </label>

            <label className="field">
              ציון מינימלי לחיבור מסונן
              <input
                type="number" min={0} max={100} dir="ltr"
                value={draft.minScoreForGreen}
                onChange={(e) => setDraft({ ...draft, minScoreForGreen: Number(e.target.value) })}
              />
            </label>

            <label className="field">
              ציון מינימלי לסינון חלקי
              <input
                type="number" min={0} max={100} dir="ltr"
                value={draft.minScoreForYellow}
                onChange={(e) => setDraft({ ...draft, minScoreForYellow: Number(e.target.value) })}
              />
            </label>

            <label className="field">
              ספקים נדרשים, מופרדים בפסיק. ריק פירושו ללא דרישה.
              <input
                dir="ltr"
                value={providers}
                onChange={(e) => setProviders(e.target.value)}
                placeholder="netfree, rimon"
              />
            </label>

            <label className="field">
              סיבה, לתיעוד
              <input
                value={reason}
                maxLength={200}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>

            <label className="field" style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={waive} onChange={(e) => setWaive(e.target.checked)} />
              בלי לגבות קרדיט
            </label>

            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button className="danger" disabled={busy} onClick={() => void submit()}>
                {busy ? "מנפיק…" : "הנפק היתר"}
              </button>

              <button className="ghost" disabled={busy} onClick={() => setEditing(false)}>
                ביטול
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

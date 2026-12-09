import { useCallback, useEffect, useRef, useState } from "react";

import { api, ApiError, setPasswordHandler } from "../api";
import type { Me } from "../types";

/**
 * בקשת סיסמת החשבון באמצע העבודה.
 *
 * פעולה שמקלה על ההגנה (כיבוי רשימה לבנה, אישור רשת, מחיקת כתובת
 * התראה) דורשת את סיסמת החשבון, גם ממי שכבר מחובר. מי שמחובר נשאר
 * מחובר ימים, וכל מי שמתיישב מול המחשב שלו רואה את אותו מסך. הסיסמה
 * היא מה שאין לו.
 *
 * הרכיב יושב במעטפת ונרשם כמטפל אצל לקוח ה-API. כשהשרת מבקש
 * סיסמה, הוא שואל, ואחרי אישור הבקשה המקורית נשלחת שוב מעצמה.
 * אותו מבנה כמו StepUpMfa, לאותה סיבה: מסך בלי המטפל הזה היה מציג
 * שגיאה שאי אפשר לספק את מה שהיא מבקשת.
 */
export function StepUpPassword(): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const resolver = useRef<((ok: boolean) => void) | null>(null);

  useEffect(() => {
    setPasswordHandler(() => new Promise<boolean>((resolve) => {
      resolver.current = resolve;

      setPassword("");
      setError(null);
      setSentTo(null);
      setOpen(true);
    }));

    return () => setPasswordHandler(null);
  }, []);

  const finish = useCallback((ok: boolean) => {
    setOpen(false);
    setPassword("");

    resolver.current?.(ok);
    resolver.current = null;
  }, []);

  async function submit() {
    setBusy(true);
    setError(null);

    try {
      await api.post("/api/portal/v1/auth/unlock", { password });

      finish(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "הבדיקה נכשלה. נסה שוב.");
      setPassword("");
    } finally {
      setBusy(false);
    }
  }

  /*
   * איפוס מתוך החלון.
   *
   * מי שנכנס דרך Google מקליד את הסיסמה רק כאן, ולכן כאן הוא מגלה
   * ששכח אותה. בלי הקישור הדרך היחידה הייתה להתנתק ולחפש את האיפוס
   * במסך הכניסה, ומי שלא ידע על כך נשאר בלי יכולת להקל על דבר.
   *
   * זה אותו מסלול בדיוק כמו במסך הכניסה, ואינו פותח דבר שלא היה
   * פתוח: הקישור נשלח לכתובת החשבון, והאיפוס מנתק את כל ההפעלות.
   */
  async function forgot() {
    setBusy(true);
    setError(null);

    try {
      const me = await api.get<Me>("/api/portal/v1/auth/me");

      await api.post("/api/portal/v1/auth/password/forgot", { email: me.email });

      setSentTo(me.email);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "שליחת הקישור נכשלה. נסה שוב.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  if (sentTo !== null) {
    return (
      <div className="modal-back">
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="unlock-title">
          <h3 id="unlock-title">נשלח קישור לאיפוס הסיסמה</h3>

          <p className="muted small">
            הקישור נשלח אל <bdi dir="ltr">{sentTo}</bdi> ותקף לשעה. אחרי קביעת
            סיסמה חדשה תתבקש להתחבר מחדש, ואז אפשר לחזור על הפעולה.
          </p>

          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button className="primary" onClick={() => finish(false)}>סגור</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-back">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="unlock-title">
        <h3 id="unlock-title">נדרשת סיסמת החשבון</h3>

        <p className="muted small">
          הפעולה שביקשת מקלה על ההגנה, ולכן צריך לאשר אותה בסיסמה. אחרי האישור
          היא תימשך מעצמה, ובמשך רבע שעה לא תתבקש שוב.
        </p>

        {/* הסיסמה קודמת לנאמן, ומי שמצפה שהבקשה תישלח אליו צריך לדעת שזה השלב הבא */}
        <p className="muted small">
          אם בחשבון מוגדר נאמן שמאשר, הבקשה תישלח אליו אחרי אישור הסיסמה.
        </p>

        <label className="field">
          סיסמת החשבון
          <input
            id="unlock-password"
            type="password"
            autoFocus
            value={password}
            autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && password.length > 0) void submit(); }}
          />
        </label>

        {error !== null && <p className="error">{error}</p>}

        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          <button
            className="primary"
            disabled={busy || password.length === 0}
            onClick={() => void submit()}
          >
            {busy ? "בודק…" : "אשר"}
          </button>

          {/* ביטול מחזיר false, והפעולה המקורית נכשלת כרגיל. מסך שאי אפשר לצאת ממנו הוא מלכודת. */}
          <button className="ghost" disabled={busy} onClick={() => finish(false)}>
            ביטול
          </button>
        </div>

        <button className="link" style={{ marginTop: 12 }} disabled={busy} onClick={() => void forgot()}>
          שכחת את הסיסמה?
        </button>
      </div>
    </div>
  );
}

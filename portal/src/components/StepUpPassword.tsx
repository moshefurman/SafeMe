import { useCallback, useEffect, useRef, useState } from "react";

import { api, ApiError, setPasswordHandler } from "../api";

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

  const resolver = useRef<((ok: boolean) => void) | null>(null);

  useEffect(() => {
    setPasswordHandler(() => new Promise<boolean>((resolve) => {
      resolver.current = resolve;

      setPassword("");
      setError(null);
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

  if (!open) return null;

  return (
    <div className="modal-back">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="unlock-title">
        <h3 id="unlock-title">נדרשת סיסמת החשבון</h3>

        <p className="muted small">
          הפעולה שביקשת מקלה על ההגנה, ולכן צריך לאשר אותה בסיסמה. אחרי האישור
          היא תימשך מעצמה, ובמשך רבע שעה לא תתבקש שוב.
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
      </div>
    </div>
  );
}

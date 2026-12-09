import { useCallback, useEffect, useState } from "react";

import { api, ApiError } from "../api";

/**
 * מסך המוקד להנפקת קודי הסרה.
 *
 * זו הפעולה הרגישה ביותר במוצר, ולכן המסך בנוי בשני שלבים ולא
 * באחד: קודם מברר של מי המחשב, ורק אחרי שהנציג אישר שאימת זהות
 * מונפק הקוד.
 *
 * ההפרדה אינה בירוקרטיה. נציג שרואה את הקוד באותו מסך שבו מופיעים
 * פרטי החשבון עלול למסור אותו לפני שאימת — ושני מסכים הופכים את
 * האימות לצעד שקורה, ולא לצעד שמניחים שקרה.
 */

interface Device {
  name: string;
  tenantName: string;
  ownerEmail: string | null;
  status: string;
  lastSeenAt: string | null;
}

interface Lookup {
  issuedUtc: string;
  ageMinutes: number;
  offlineEmergency: boolean;
  device: Device | null;
}

/** קוד זיהוי שנשלח מהמחשב, בכפתור "שלח לתמיכה" במסך ההסרה. */
interface Pending {
  deviceId: string;
  challenge: string;
  requestedAt: string;
  ageMinutes: number;
  deviceName: string;
  tenantName: string;
  ownerEmail: string | null;
  contactPhone: string | null;
}

export function UninstallDesk(): JSX.Element {
  const [challenge, setChallenge] = useState("");
  const [pending, setPending] = useState<Pending[]>([]);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [alternative, setAlternative] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState(false);
  const [reason, setReason] = useState("");

  const reset = useCallback(() => {
    setLookup(null);
    setCode(null);
    setAlternative(null);
    setNote(null);
    setVerified(false);
    setReason("");
  }, []);

  /*
   * הבקשות שנשלחו מהמחשבים.
   *
   * כישלון בטעינה אינו מוצג כשגיאה: הרשימה היא קיצור דרך, והמסך
   * עובד בלעדיה בדיוק כמו קודם, בהקלדה.
   */
  const loadPending = useCallback(async () => {
    try {
      const r = await api.get<{ requests: Pending[] }>("/api/portal/v1/uninstall/requests");

      setPending(r.requests);
    } catch {
      setPending([]);
    }
  }, []);

  useEffect(() => {
    void loadPending();

    // בקשה מגיעה בזמן שהנציג כבר על הקו, והוא לא אמור לרענן את הדף.
    const timer = window.setInterval(() => void loadPending(), 20_000);

    return () => window.clearInterval(timer);
  }, [loadPending]);

  const find = useCallback(async (text: string) => {
    setBusy(true);
    setError(null);
    reset();

    try {
      setLookup(await api.post<Lookup>("/api/portal/v1/uninstall/lookup", {
        challenge: text.trim(),
      }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "פענוח קוד הזיהוי נכשל");
    } finally {
      setBusy(false);
    }
  }, [reset]);

  /*
   * בחירה בבקשה ממלאת את קוד הזיהוי וממשיכה לשלב האימות.
   *
   * היא אינה מדלגת עליו: אותו lookup, אותו אישור זהות ואותה סיבה,
   * כאילו הנציג הקליד את הקוד בעצמו.
   */
  const open = useCallback((request: Pending) => {
    setChallenge(request.challenge);
    void find(request.challenge);
  }, [find]);

  const issue = useCallback(async () => {
    setBusy(true);
    setError(null);

    try {
      const r = await api.post<{ code: string; alternativeCode?: string | null; note: string }>(
        "/api/portal/v1/uninstall/issue",
        { challenge: challenge.trim(), identityVerified: true, reason: reason.trim() },
      );

      setCode(r.code);
      setAlternative(r.alternativeCode ?? null);
      setNote(r.note);

      // הבקשה טופלה, ויורדת מהרשימה.
      void loadPending();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "הנפקת הקוד נכשלה");
    } finally {
      setBusy(false);
    }
  }, [challenge, reason, loadPending]);

  // הקוד תקף שלושים דקות. אחריהן ההנפקה תיכשל אצל הלקוח.
  const stale = lookup !== null && lookup.ageMinutes > 30;

  return (
    <>
      <h1>הנפקת קוד הסרה</h1>

      {error !== null && <p className="error">{error}</p>}

      {pending.length > 0 && (
        <section className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head">
            <h2>נשלחו מהמחשבים</h2>
            <span className="pill">{pending.length}</span>
          </div>

          <div className="panel-body">
            <p className="muted small">
              קודי זיהוי שנשלחו ממסך ההסרה. בחירה ממלאת את הקוד, והאימות נשאר כרגיל.
            </p>

            <table className="rows">
              <tbody>
                {pending.map((p) => (
                  <tr key={p.deviceId}>
                    <td>
                      <b>{p.deviceName}</b>
                      <div className="muted small">{p.tenantName}</div>
                    </td>
                    <td>
                      <span dir="ltr">{p.ownerEmail ?? "—"}</span>
                      {p.contactPhone !== null && (
                        <div className="muted small" dir="ltr">{p.contactPhone}</div>
                      )}
                    </td>
                    <td>
                      {p.ageMinutes > 30
                        ? <span className="pill warn">פג, לפני {formatAge(p.ageMinutes)}</span>
                        : `לפני ${formatAge(p.ageMinutes)}`}
                    </td>
                    <td>
                      <button disabled={busy} onClick={() => open(p)}>פתח</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <h2>1 · קוד הזיהוי מהלקוח</h2>
        </div>

        <div className="panel-body">
          <p className="muted small">
            הלקוח שולח את הקוד ממסך ההסרה בכפתור "שלח לתמיכה", או מקריא 36 תווים.
            אפשר להקליד עם או בלי מקפים.
          </p>

          <input
            className="mono"
            style={{ width: "100%" }}
            placeholder="040YCS-NN2A5K-FP0J82-0VM081-081G81-863PBG"
            value={challenge}
            disabled={busy}
            onChange={(e) => setChallenge(e.target.value)}
          />

          <button disabled={busy || challenge.trim().length < 20} onClick={() => void find(challenge)}>
            מי זה?
          </button>
        </div>
      </section>

      {lookup !== null && (
        <section className="panel" style={{ marginTop: 16 }}>
          <div className="panel-head">
            <h2>2 · אימות זהות</h2>
            {stale && <span className="pill warn">הקוד פג</span>}
          </div>

          <div className="panel-body">
            {stale && (
              <p className="warn-text">
                הקוד הופק לפני {lookup.ageMinutes} דקות והוא תקף ל-30 בלבד.
                בקשו מהלקוח להפיק קוד חדש — הנפקה עכשיו לא תתקבל אצלו.
              </p>
            )}

            {lookup.device === null ? (
              <p className="warn-text">
                המחשב אינו מוכר במערכת. ייתכן שהוא נרשם לחשבון אחר, או שההתקנה
                בוצעה ללא חשבון. אפשר להנפיק, וההנפקה תתועד — אך אין מול מה
                לאמת כאן.
              </p>
            ) : (
              <table className="rows">
                <tbody>
                  <tr><td>מחשב</td><td><b>{lookup.device.name}</b></td></tr>
                  <tr><td>חשבון</td><td>{lookup.device.tenantName}</td></tr>
                  <tr><td>בעל החשבון</td><td>{lookup.device.ownerEmail ?? "—"}</td></tr>
                  <tr><td>מצב</td><td>{lookup.device.status}</td></tr>
                  <tr>
                    <td>דיווח אחרון</td>
                    <td>
                      {lookup.device.lastSeenAt === null
                        ? "מעולם"
                        : new Date(lookup.device.lastSeenAt).toLocaleString("he-IL")}
                    </td>
                  </tr>
                </tbody>
              </table>
            )}

            <p className="muted small">
              אמתו מול הפרטים שנרשמו בפתיחת החשבון לפני שממשיכים.
            </p>

            <label style={{ width: "100%" }}>
              סיבת ההסרה
              <input
                placeholder="לדוגמה: המחשב נמכר"
                value={reason}
                disabled={busy}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>

            <label className="check">
              <input
                type="checkbox"
                checked={verified}
                disabled={busy}
                onChange={(e) => setVerified(e.target.checked)}
              />
              אימתי את זהות הפונה מול פרטי החשבון
            </label>

            <button
              className="danger"
              disabled={busy || !verified || reason.trim().length < 3}
              onClick={() => void issue()}
            >
              הנפק קוד הסרה
            </button>
          </div>
        </section>
      )}

      {code !== null && (
        <section className="panel" style={{ marginTop: 16 }}>
          <div className="panel-head">
            <h2>3 · הקוד ללקוח</h2>
          </div>

          <div className="panel-body">
            {note !== null && <p className="muted small">{note}</p>}

            <textarea className="mono" readOnly rows={5} value={code}
                      style={{ width: "100%" }} />

            <button
              onClick={() => {
                void navigator.clipboard.writeText(code).catch(() => undefined);
              }}
            >
              העתק
            </button>

            {code.length > 40 && (
              <p className="muted small">
                הקוד ארוך מדי להקראה בטלפון. שלחו אותו לכתובת שרשומה בחשבון.
              </p>
            )}

            {/*
              קוד חלופי, למחשב שנרשם לפני שינוי השם או אחריו.

              השרת אינו יודע באיזו תקופה נגזר הסוד שהמחשב מחזיק, ולכן
              הוא מנפיק את שתי האפשרויות. המסך במחשב נותן שלושה
              ניסיונות, ושני קודים נכנסים בהם.
            */}
            {alternative !== null && (
              <>
                <p className="muted small">
                  קוד חלופי. מוסרים אותו רק אם המחשב דחה את הקוד הראשון:
                </p>

                <textarea className="mono" readOnly rows={2} value={alternative}
                          style={{ width: "100%" }} />

                <button
                  onClick={() => {
                    void navigator.clipboard.writeText(alternative).catch(() => undefined);
                  }}
                >
                  העתק את הקוד החלופי
                </button>
              </>
            )}
          </div>
        </section>
      )}
    </>
  );
}

function formatAge(minutes: number): string {
  if (minutes < 1) return "פחות מדקה";
  if (minutes < 60) return `${minutes} דקות`;

  const hours = Math.round(minutes / 60);

  return hours === 1 ? "שעה" : `${hours} שעות`;
}

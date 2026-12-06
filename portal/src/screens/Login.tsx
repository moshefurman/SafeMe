import { useState } from "react";
import { ApiError, UnauthorizedError, api, setCsrfToken } from "../api";
import { Logo } from "../components/Logo";
import { SupportLink } from "../components/SupportLink";
import { GoogleButton } from "../components/GoogleButton";

/**
 * מסך הכניסה, כולל שני שלבי האימות הדו-שלבי.
 *
 * שלושה מצבים: סיסמה, רישום ראשוני של אפליקציית האימות, והקלדת קוד.
 * משתמש פלטפורמה עובר את כולם בהכרח; בעל חשבון רגיל נכנס בשלב אחד.
 */

type Stage = "password" | "enroll" | "code";

interface LoginResult {
  csrfToken: string;
  role: string;
  mfaRequired: boolean;
  mfaEnrolled: boolean;
}

export function Login({
  onSignedIn,
  onSignup,
  onBackToSite,
  onForgot,
  staff = false,
  notice = null,
}: {
  /** הודעה מעל הטופס, למשל אחרי ניתוק בגלל חוסר פעילות. */
  notice?: string | null;
  onSignedIn: () => void;
  onSignup: () => void;
  onBackToSite: () => void;
  onForgot: () => void;
  /** כניסת צוות, בכתובת הניהול: בלי הרשמה, בלי Google ובלי דף בית לחזור אליו. */
  staff?: boolean;
}) {
  const [stage, setStage] = useState<Stage>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [secret, setSecret] = useState("");

  /** כתובת הדואר (מוסתרת) שאליה נשלח הקוד. null פירושו שהקוד מהאפליקציה. */
  const [mailedTo, setMailedTo] = useState<string | null>(null);
  const [resent, setResent] = useState(false);

  /**
   * מבקש מהשרת לשלוח קוד בדואר, אם זו השיטה של המשתמש.
   *
   * המסך אינו יודע מראש באיזו שיטה המשתמש עובד; התשובה אומרת לו.
   */
  async function requestMailCode(): Promise<void> {
    try {
      const r = await api.post<{ method: "app" | "email"; to?: string }>(
        "/api/portal/v1/auth/mfa/email/send");

      setMailedTo(r.method === "email" ? r.to ?? "" : null);
    } catch (caught) {
      setMailedTo("");
      setError(caught instanceof ApiError ? caught.message : "הקוד לא נשלח");
    }
  }
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submitPassword(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      const result = await api.post<LoginResult>("/api/portal/v1/auth/login", {
        email,
        password,
      });

      setCsrfToken(result.csrfToken);

      if (!result.mfaRequired) {
        onSignedIn();
        return;
      }

      if (result.mfaEnrolled) {
        await requestMailCode();
        setStage("code");
        return;
      }

      // משתמש פלטפורמה חדש חייב לרשום אפליקציית אימות לפני כל פעולה
      const enrolled = await api.post<{ secret: string }>("/api/portal/v1/auth/mfa/enroll");

      setSecret(enrolled.secret);
      setStage("enroll");
    } catch (caught) {
      /*
       * 401 הוא המקרה הרגיל כאן, ולא חריג.
       *
       * הוא נזרק כ-UnauthorizedError ולא כ-ApiError, ולכן התנאי
       * הישן פספס אותו והציג "ההתחברות נכשלה" על כל כשל — כולל
       * חשבון מושעה, שההודעה שלו אומרת בדיוק מה לעשות.
       */
      setError(
        caught instanceof ApiError || caught instanceof UnauthorizedError
          ? caught.message
          : "ההתחברות נכשלה");
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    const path = stage === "enroll"
      ? "/api/portal/v1/auth/mfa/confirm"
      : "/api/portal/v1/auth/mfa/verify";

    try {
      await api.post(path, { code });
      onSignedIn();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "הקוד שגוי");
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={staff ? "auth-wrap staff-login" : "auth-wrap auth-light"} id="main" role="main" tabIndex={-1}>
      {/*
        כניסת הצוות נראית אחרת מכניסת הלקוחות, ובכוונה.

        שני המסכים מבקשים אותם שני שדות, ומי שהגיע לכתובת הלא
        נכונה לא היה יודע זאת עד שהסיסמה נדחתה. כאן יש לוח צד
        שאומר באיזה משני המקומות נמצאים, לפני שמקלידים דבר.
      */}
      {staff && (
        <aside className="staff-side">
          <Logo size={56} />
          <div className="staff-side-name">Filter+‎</div>
          <div className="staff-side-mark">פורטל הניהול</div>

          {/*
            לקוח שהגיע לכאן בטעות צריך דרך החוצה, ולא רק הסבר.
            הקישור נגזר מהכתובת הנוכחית, כדי שיעבוד גם בסביבה שאינה הייצור.
          */}
          <p className="staff-side-note">
            כניסה לממשק ניהול.
            <br />
            לכניסה רגילה לחץ{" "}
            <a href={`https://${window.location.hostname.replace(/^admin\./, "www.")}/login`}>כאן</a>.
          </p>
        </aside>
      )}

      <div className={staff ? "auth-card staff-card" : "auth-card"}>
        {/*
          יציאה בראש הכרטיס, ולא רק בתחתיתו.
          הטופס ארוך, והקישור התחתון נמצא מתחת לקו הקיפול — כלומר
          מי שרוצה לצאת אינו רואה שאפשר.
        */}
        {!staff && (
          <button className="auth-back" onClick={onBackToSite}>
            ← חזרה לאתר
          </button>
        )}

        {!staff && <Logo size={40} />}

        {/*
          הסלוגן, זהה לזה שבדף הנחיתה.
          מי שהגיע לכאן מהאתר צריך לזהות שהוא באותו מקום.
        */}
        {!staff && (
          <p className="auth-slogan">
            סינון אינטרנט למשרד, <em>מבלי לפגוע באבטחת המידע.</em>
          </p>
        )}

        {stage === "password" && (
          <>
            <h1>{staff ? "כניסת צוות" : "אזור אישי"}</h1>
            <p className="sub">
              {staff ? "פורטל הניהול של Filter+‎. לאנשי הצוות בלבד." : "כניסה לחשבון קיים ב-Filter+‎"}
            </p>

            {notice !== null && !error && <div className="notice">{notice}</div>}
            {error && <div className="error">{error}</div>}

            {!staff && <GoogleButton label="התחברות עם Google" />}

            <form onSubmit={submitPassword}>
              <div className="field">
                <label htmlFor="email">כתובת אימייל</label>
                <input
                  id="email"
                  type="email"
                  dir="ltr"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="username"
                  required
                />
              </div>

              <div className="field">
                <label htmlFor="password">סיסמה</label>
                <input
                  id="password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
              </div>

              <button className="primary" type="submit" disabled={busy} style={{ width: "100%" }}>
                {busy ? "מתחבר..." : "התחברות"}
              </button>
            </form>

            <div className="auth-foot">
              {/*
                איפוס סיסמה ראשון ברשימה, ומעל ההרשמה.

                מי שמגיע לכאן ואינו מצליח להיכנס מחפש בדיוק את זה,
                והקישור שהיה חסר שלח אותו למוקד. פתיחת חשבון חדש
                אינה מה שהוא צריך.
              */}
              <button className="link" onClick={onForgot}>
                שכחת סיסמה?
              </button>

{!staff && (
                <>
                <button className="link" onClick={onSignup}>
                  אין לך חשבון? פתיחת חשבון חדש
                </button>

                <button className="link muted-link" onClick={onBackToSite}>
                  ← חזרה לאתר
                </button>
                </>
              )}

              {/*
                כאן היא נדרשת דווקא למי שאינו מחובר: חשבון מושעה,
                סיסמה שלא עובדת, או אימות דו-שלבי שאבד.
              */}
              <SupportLink />
            </div>
          </>
        )}

        {stage === "enroll" && (
          <>
            <h1>הגדרת אימות דו-שלבי</h1>
            <p className="sub">
              הוסף את המפתח באפליקציית אימות, והקלד את הקוד שהיא מציגה.
            </p>

            <div className="secret">{secret}</div>

            {error && <div className="error">{error}</div>}

            <form onSubmit={submitCode}>
              <div className="field">
                <input
                  className="code-input"
                  inputMode="numeric"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  placeholder="000000"
                  autoFocus
                  required
                />
              </div>

              <button
                className="primary"
                type="submit"
                disabled={busy || code.length !== 6}
                style={{ width: "100%" }}
              >
                אישור והשלמת הגדרה
              </button>
            </form>
          </>
        )}

        {stage === "code" && (
          <>
            <h1>אימות דו-שלבי</h1>
            <p className="sub">
              {mailedTo === null
                ? "הקלד את הקוד מאפליקציית האימות שלך."
                : <>שלחנו קוד בן שש ספרות לכתובת <span dir="ltr">{mailedTo}</span>. הוא תקף עשר דקות.</>}
            </p>

            {error && <div className="error">{error}</div>}

            <form onSubmit={submitCode}>
              <div className="field">
                <input
                  className="code-input"
                  inputMode="numeric"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  placeholder="000000"
                  autoFocus
                  required
                />
              </div>

              <button
                className="primary"
                type="submit"
                disabled={busy || code.length !== 6}
                style={{ width: "100%" }}
              >
                {busy ? "בודק..." : "אישור"}
              </button>
            </form>

            {mailedTo !== null && (
              <p className="sub" style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  onClick={() => { setResent(true); void requestMailCode(); }}
                >
                  לא הגיע? שלח קוד חדש
                </button>
                {resent && " · אם עברה חצי דקה, נשלח קוד חדש."}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

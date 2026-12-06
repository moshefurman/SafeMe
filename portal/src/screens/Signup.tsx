import { useState } from "react";
import { ApiError, api, setCsrfToken } from "../api";
import { PASSWORD_MIN, PASSWORD_RULE, passwordProblem } from "../passwordPolicy";
import {
  CustomerFields,
  EMPTY_CUSTOMER,
  customerReady,
  type CustomerDetails,
} from "../components/CustomerFields";
import { Logo } from "../components/Logo";
import { Shield } from "../components/Shield";
import { GoogleButton } from "../components/GoogleButton";

/**
 * פתיחת חשבון חדש.
 *
 * 30 יום ניסיון, בלי אשראי ובלי שיחה עם מוקד. בסיום ההרשמה המשתמש
 * כבר מחובר ומחזיק אסימון התקנה — כדי שהמסלול מהרשמה עד מחשב מוגן
 * יהיה רצוף ולא ייעצר בהמתנה למייל.
 */

type Stage = "form" | "done";

interface SignupResult {
  csrfToken: string;
  trial: { daysLeft: number; endsAt: string };
  enrollToken: string;
  /** שם הקובץ שנושא את האסימון. הקישור נבנה ממנו יחסית למקור. */
  installerFileName: string;
}


export function Signup({
  onSignedIn,
  onBackToLogin,
  onBackToSite,
}: {
  onSignedIn: () => void;
  onBackToLogin: () => void;
  onBackToSite: () => void;
}) {
  const [stage, setStage] = useState<Stage>("form");
  const [displayName, setDisplayName] = useState("");
  const [customer, setCustomer] = useState<CustomerDetails>(EMPTY_CUSTOMER);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [result, setResult] = useState<SignupResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      const created = await api.post<SignupResult>("/api/portal/v1/signup", {
        email,
        password,
        displayName,
        // באדם פרטי אין שם עסק, ושם החשבון הוא שמו
        accountName: customer.legalKind === "person" ? displayName : customer.accountName,
        legalKind: customer.legalKind,
        idNumber: customer.idNumber,
        phone: customer.phone,
      });

      setCsrfToken(created.csrfToken);
      setResult(created);
      setStage("done");
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "פתיחת החשבון נכשלה");
    } finally {
      setBusy(false);
    }
  }

  if (stage === "done" && result) {
    return (
      <div className="auth-wrap auth-light" id="main" role="main" tabIndex={-1}>
        <div className="auth-card" style={{ maxWidth: 440 }}>
          <Shield status="safe" size={40} />

          <h1>החשבון נפתח</h1>
          <p className="sub">
            {result.trial.daysLeft} ימי ניסיון, בלי אשראי ובלי התחייבות.
          </p>

          {/*
            ההורדה עברה לסוף אשף ההגדרה. מי שמוריד ומתקין לפני שקבע מי
            מחזיק את המפתח ומה מותר לגלוש מקבל מחשב מותקן וחשבון ריק.
          */}
          <div className="notice">
            עכשיו מגדירים את החשבון: שבעה שלבים קצרים, ובסופם ההתקנה. אפשר
            לעצור באמצע ולהמשיך אחר כך, והמערכת תזכור איפה עצרת.
          </div>

          <button className="primary" onClick={onSignedIn} style={{ width: "100%" }}>
            להגדרת החשבון
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-wrap auth-light" id="main" role="main" tabIndex={-1}>
      <div className="auth-card" style={{ maxWidth: 440 }}>
        {/*
          יציאה בראש הכרטיס, ולא רק בתחתיתו.
          הטופס ארוך, והקישור התחתון נמצא מתחת לקו הקיפול — כלומר
          מי שרוצה לצאת אינו רואה שאפשר.
        */}
        <button className="auth-back" onClick={onBackToSite}>
          ← חזרה לאתר
        </button>

        <Logo size={40} />

        {/*
          הסלוגן, זהה לזה שבדף הנחיתה.
          מי שהגיע לכאן מהאתר צריך לזהות שהוא באותו מקום.
        */}
        <p className="auth-slogan">
          סינון אינטרנט למשרד, <em>מבלי לפגוע באבטחת המידע.</em>
        </p>

        <h1>פתיחת חשבון</h1>
        <p className="sub">30 יום ניסיון חינם. אין צורך בכרטיס אשראי.</p>

        {error && <div className="error">{error}</div>}

        <GoogleButton label="הרשמה עם Google" />

        <form onSubmit={submit}>
          <div className="auth-section">פרטי הלקוח</div>

          <div className="field">
            <label htmlFor="displayName">שם מלא</label>
            <input
              id="displayName"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              required
            />
          </div>

          <CustomerFields value={customer} onChange={setCustomer} disabled={busy} />

          <div className="auth-section">פרטי כניסה</div>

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
              autoComplete="new-password"
              minLength={PASSWORD_MIN}
              required
            />
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 5 }}>
              {PASSWORD_RULE}
            </div>
            {password.length > 0 && passwordProblem(password, [email]) !== null && (
              <div className="field-note bad">{passwordProblem(password, [email])}</div>
            )}
          </div>

          <button
            className="primary"
            type="submit"
            disabled={busy || !customerReady(customer)}
            style={{ width: "100%" }}
          >
            {busy ? "פותח חשבון..." : "התחל 30 יום ניסיון"}
          </button>

          <p className="auth-consent">
            בפתיחת החשבון אתם מצהירים שאתם בני 18 ומעלה, ומאשרים את{" "}
            <a href="/terms.html" target="_blank" rel="noopener">תנאי השימוש</a> ואת{" "}
            <a href="/privacy.html" target="_blank" rel="noopener">מדיניות הפרטיות</a>.
          </p>
        </form>

        <div className="auth-foot">
          <button className="link" onClick={onBackToLogin}>
            כבר יש לך חשבון? לאזור האישי
          </button>

          {/*
            יציאה מהטופס בלי הדפדפן.

            מי שנכנס לטופס וגילה שהוא רוצה לקרוא עוד נשאר תקוע:
            כפתור "אחורה" של הדפדפן אינו עובד כאן, כי הניווט הוא
            במצב מקומי ולא בכתובת.
          */}
          <button className="link muted-link" onClick={onBackToSite}>
            ← חזרה לאתר
          </button>
        </div>
      </div>
    </div>
  );
}

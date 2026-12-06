import { useCallback, useEffect, useState } from "react";
import { api, ApiError, setCsrfToken } from "../api";
import {
  CustomerFields,
  EMPTY_CUSTOMER,
  customerReady,
  type CustomerDetails,
} from "../components/CustomerFields";
import { Logo } from "../components/Logo";

/**
 * השלמת הרשמה שהתחילה ב-Google.
 *
 * Google מאמת מי המשתמש, ולא יותר מזה. פרטי הלקוח הם דברים שהוא
 * אינו יודע: על שם מי החשבון, המספר המזהה והטלפון. המספר נחוץ
 * לאימות בקשת הסרה, ובעסק גם לחשבונית.
 *
 * לכן זה מסך ולא שאלה שאפשר לדלג עליה. מה שכן נחסך מהמשתמש הוא
 * הסיסמה, אימות המייל, והקלדת הכתובת.
 */
export function GoogleComplete({
  onDone,
  onCancel,
}: {
  onDone: () => void;
  onCancel: () => void;
}): JSX.Element {
  const [pending, setPending] = useState<{ email: string; name: string | null } | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [customer, setCustomer] = useState<CustomerDetails>(EMPTY_CUSTOMER);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    void api
      .get<{ email: string; name: string | null }>("/api/portal/v1/auth/google/pending")
      .then((p) => {
        setPending(p);

        // השם מ-Google מוצע, וניתן לתיקון
        if (p.name !== null) setDisplayName(p.name);
      })
      .catch(() => setExpired(true));
  }, []);

  const submit = useCallback(async () => {
    setBusy(true);
    setError(null);

    try {
      const result = await api.post<{ csrfToken: string }>(
        "/api/portal/v1/auth/google/complete",
        {
          displayName,
          accountName: customer.legalKind === "person" ? displayName : customer.accountName,
          legalKind: customer.legalKind,
          idNumber: customer.idNumber,
          phone: customer.phone,
        },
      );

      setCsrfToken(result.csrfToken);
      onDone();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "פתיחת החשבון נכשלה");

      if (e instanceof ApiError && e.status === 410) setExpired(true);
    } finally {
      setBusy(false);
    }
  }, [displayName, customer, onDone]);

  if (expired) {
    return (
      <div className="auth-wrap auth-light" id="main" role="main" tabIndex={-1}>
        <div className="auth-card" style={{ maxWidth: 440 }}>
          <Logo size={40} />

          <h1>ההרשמה פגה</h1>

          <p className="sub">
            עברו יותר מרבע שעה מאז הכניסה דרך Google. יש להתחיל מחדש — שום דבר
            לא נשמר.
          </p>

          <div className="auth-foot">
            <button className="link" onClick={onCancel}>
              ← חזרה לאתר
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (pending === null) return <p className="muted">טוען…</p>;

  const ready = displayName.trim().length >= 2 && customerReady(customer);

  return (
    <div className="auth-wrap auth-light" id="main" role="main" tabIndex={-1}>
      <div className="auth-card" style={{ maxWidth: 440 }}>
        <Logo size={40} />

        <h1>פרטי הלקוח</h1>

        <p className="sub">
          נכנסת כ-<b dir="ltr">{pending.email}</b>. אין צורך בסיסמה ואין צורך
          לאמת את הכתובת.
        </p>

        {error !== null && <div className="error">{error}</div>}

        <div className="field">
          <label htmlFor="displayName">שם מלא</label>
          <input
            id="displayName"
            value={displayName}
            disabled={busy}
            maxLength={80}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </div>

        <CustomerFields value={customer} onChange={setCustomer} disabled={busy} />

        <button
          className="primary"
          disabled={!ready || busy}
          onClick={() => void submit()}
        >
          {busy ? "פותח חשבון..." : "התחל 30 יום ניסיון"}
        </button>

        <div className="auth-foot">
          <button className="link muted-link" onClick={onCancel}>
            ← ביטול
          </button>
        </div>
      </div>
    </div>
  );
}

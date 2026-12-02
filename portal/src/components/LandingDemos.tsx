import { useState } from "react";
import { Logo } from "./Logo";

/**
 * ההדמיות של דף הנחיתה: מרכז הניהול וחלונית המצב במסך הפותח, שיחה עם
 * כלי AI בלוח "הפתרון", ובקשה לאישור נאמן בלוח "איך זה עובד".
 *
 * אלה ציורים של הממשק ולא הממשק עצמו: אין כאן קריאה לשרת, והנתונים
 * בדויים. מה שמוצג בהן הוא רק מה שהמוצר עושה בפועל, באותן מילים
 * שבפורטל ובסוכן.
 */

function Check({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

/** שורות הטבלה שבהדמיה. המצב השלישי הוא זה שמדגים רשת שממתינה. */
const MOCK_ROWS = [
  { name: "קבלה", network: "רשת המשרד", state: "ok", label: "הסינון פעיל" },
  { name: "הנהלת חשבונות", network: "רשת המשרד", state: "ok", label: "הסינון פעיל" },
  { name: "מחשב נייד 3", network: "נקודה חמה מטלפון", state: "wait", label: "ממתינה לאישור" },
  { name: "פיתוח 2", network: "רשת המשרד", state: "ok", label: "הסינון פעיל" },
] as const;

const MOCK_TABS = ["ראשי", "הגדרות גלישה", "היסטוריה והתראות", "הגדרות"];

/**
 * מרכז הניהול בחלון דפדפן, ולצידו חלונית המצב שליד השעון ב-Windows.
 *
 * כל התוכן מוסתר מקורא מסך ומוחלף בתיאור אחד: שורות של טבלה בדויה
 * אינן מידע, והקראה שלהן הייתה מטעה.
 */
export function HeroMock() {
  return (
    <div
      className="lp-mock"
      role="img"
      aria-label="הדמיה: מרכז הניהול של Filter+‎ עם רשימת מחשבים, וחלונית מצב במחשב שבה כתוב שהסינון פעיל והרשת מאושרת"
    >
      <div className="lp-win" aria-hidden="true">
        <div className="lp-win-bar">
          <i />
          <i />
          <i />
          <span dir="ltr">www.filterplus.co.il</span>
        </div>

        <div className="lp-win-top">
          <span className="lp-win-brand">
            <Logo size={16} />
            Filter+‎
          </span>

          {MOCK_TABS.map((tab, index) => (
            <span key={tab} className={index === 0 ? "lp-win-tab on" : "lp-win-tab"}>
              {tab}
            </span>
          ))}
        </div>

        <div className="lp-win-sum">
          <div>
            <b>4</b>
            מחשבים
          </div>
          <div>
            <b>3</b>
            הסינון פעיל
          </div>
          <div className="wait">
            <b>1</b>
            רשת אחת ממתינה לאישורך
          </div>
        </div>

        <div className="lp-win-rows">
          {MOCK_ROWS.map((row) => (
            <div className="lp-win-row" key={row.name}>
              <span className="lp-win-name">{row.name}</span>
              <span className="lp-win-net">{row.network}</span>
              <span className={`lp-win-state ${row.state}`}>
                <i />
                {row.label}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="lp-tray" aria-hidden="true">
        <div className="lp-tray-pop">
          <span className="lp-v">
            <Check size={18} />
          </span>

          <div>
            <strong>Filter+‎</strong>
            <span>הסינון פעיל · רשת מאושרת</span>
          </div>
        </div>

        <div className="lp-tray-bar" dir="ltr">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 15l6-6 6 6" />
          </svg>

          <span className="lp-v mini">
            <Check size={8} />
          </span>

          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2.5 9a14 14 0 0 1 19 0" />
            <path d="M6 12.8a9 9 0 0 1 12 0" />
            <path d="M9.4 16.4a4 4 0 0 1 5.2 0" />
            <path d="M12 19.6v.1" />
          </svg>

          <span className="lp-tray-time">14:32</span>
        </div>
      </div>
    </div>
  );
}

/**
 * שיחה עם כלי AI, עם מתג שמראה את אותה תשובה עם הסינון ובלעדיו.
 *
 * התמונה היא ציור ב-CSS ולא קובץ: היא צריכה רק להיראות כמו תמונה
 * שהכלי החזיר, ולהיטשטש.
 */
export function AiDemo() {
  const [on, setOn] = useState(true);

  return (
    <div className={on ? "lp-chat on" : "lp-chat"}>
      <div className="lp-chat-bar">
        <span className="lp-chat-title">שיחה עם כלי AI</span>

        <button
          type="button"
          className="lp-switch"
          role="switch"
          aria-checked={on}
          onClick={() => setOn(!on)}
        >
          <span className="lp-switch-track" aria-hidden="true">
            <i />
          </span>
          {on ? "סינון פעיל" : "ללא סינון"}
        </button>
      </div>

      <div className="lp-chat-body">
        <p className="lp-msg user">ציירו לי חוף ים בשקיעה</p>

        <div className="lp-msg bot">
          <p>הנה התמונה שביקשתם:</p>

          <div className="lp-shot">
            <div className="lp-shot-img" aria-hidden="true" />

            <span className="lp-shot-badge" aria-live="polite">
              {on ? "הוסתר ע״י Filter+‎" : ""}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

type Decision = "pending" | "approved" | "denied";

/**
 * בקשה שממתינה לנאמן, כפי שהיא נראית אצלו. הכפתורים פועלים, אבל רק
 * בתוך ההדמיה: הם מראים מה קורה אחרי כל תשובה.
 */
export function TrusteeDemo() {
  const [decision, setDecision] = useState<Decision>("pending");

  return (
    <div className={`lp-req ${decision}`} role="group" aria-label="הדמיה: בקשה שממתינה לאישור נאמן">
      <div className="lp-req-head">
        <i aria-hidden="true" />
        בקשת הקלת הגדרות ממתינה לאישור נאמן
      </div>

      <dl className="lp-req-list">
        <div>
          <dt>מחשב</dt>
          <dd>קבלה</dd>
        </div>
        <div>
          <dt>השינוי</dt>
          <dd>הוספת אתר לרשימה הלבנה</dd>
        </div>
        <div>
          <dt>ביקש</dt>
          <dd>בעל החשבון</dd>
        </div>
      </dl>

      <div className="lp-req-foot" role="status">
        {decision === "pending" ? (
          <>
            <button type="button" className="lp-btn primary" onClick={() => setDecision("approved")}>
              אישור
            </button>
            <button type="button" className="lp-btn" onClick={() => setDecision("denied")}>
              דחייה
            </button>
          </>
        ) : (
          <>
            <span className="lp-req-result">
              {decision === "approved"
                ? "הבקשה אושרה, והשינוי נכנס לתוקף."
                : "הבקשה נדחתה, וההגדרות נשארו כפי שהיו."}
            </span>
            <button type="button" className="lp-req-again" onClick={() => setDecision("pending")}>
              להציג שוב
            </button>
          </>
        )}
      </div>
    </div>
  );
}

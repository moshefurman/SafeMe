import { Fragment, useEffect, useState } from "react";
import type { MouseEvent } from "react";
import { api, ApiError } from "../api";
import { FaqList } from "../components/FaqList";
import { HOME_FAQ } from "../data/faq";
import { motionReduced } from "../components/A11yMenu";
import { Logo } from "../components/Logo";
import "../landing.css";

/**
 * דף הבית.
 *
 * דף אחד שנגלל כלפי מטה, בצבעי הלוגו: לבן, כחול כהה וטורקיז. בראשו
 * כותרת ו"קיר מילים" שמראה מה נפתח במחשב מסונן ומה לא; אחריו שני
 * הקהלים (משרד ובית), הבעיה והפתרון, היכולות, העיקרון והשלבים,
 * מחירון, שאלות ויצירת קשר.
 *
 * כל משפט כאן הוא הבטחה, ולכן הוא מנוסח לפי מה שהמוצר עושה בפועל.
 */

/** המקטעים שבסרגל העליון, לפי הסדר שבדף. */
const SECTIONS = [
  { id: "lp-compare", label: "הבעיה והפתרון" },
  { id: "lp-features", label: "מה זה עושה" },
  { id: "lp-how", label: "איך זה עובד" },
  { id: "lp-pricing", label: "מחירון" },
  { id: "lp-faq", label: "שאלות ותשובות" },
  { id: "lp-contact", label: "יצירת קשר" },
] as const;

interface PublicPlan {
  deviceLimit: number;
  monthly: number;
  yearly: number;
}

const shekel = (n: number): string =>
  n.toLocaleString("he-IL", {
    style: "currency",
    currency: "ILS",
    // מחיר עגול מוצג בלי אגורות
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  });

/*
 * "הבעיה והפתרון": שני קהלים, ולכל אחד לשונית משלו. בכל לשונית חמש
 * שורות, ובכל שורה בעיה נפוצה ומה ש-Filter+ עושה במקומה.
 */
const GAPS = [
  {
    tab: "לעבודה ולארגון",
    tagline: "סינון רגיל לא נכנס לכל משרד",
    rows: [
      ["מתקין תעודת אבטחה ומפענח תעבורה מוצפנת", "פועל על המחשב עצמו, בלי תעודה ובלי יירוט"],
      ["הגלישה עוברת דרך שרת של הספק", "הגלישה נשארת ישירה, במהירות מלאה"],
      ["לרוב תלוי ברשת: רשת אחרת, ואין סינון", "ההגנה הולכת עם המחשב לכל רשת"],
      ["נשבר בשדרוג תשתית, בלי שאיש יודע", "מדווח כשמשהו משתנה או כשמנסים לעקוף"],
      ["כלי AI ויוטיוב: הכול פתוח, או הכול חסום", "כלי AI בלי תמונות, ויוטיוב לשמיעה בלבד"],
    ],
  },
  {
    tab: "לבית ולמשפחה",
    tagline: "גם סינון טוב אפשר לעקוף",
    rows: [
      ["אפשר להתחבר לרשת אחרת, שאינה מסוננת", "הסינון על המחשב עצמו, בלי תלות ברשת"],
      ["נקודה חמה מהטלפון או סטיק סלולרי, וגולשים חופשי", "רשת חדשה ממתינה לאישור שלכם"],
      ["גלישה בלי הגבלת שעות", "שעות גלישה מוגדרות לכל מחשב"],
      ["עקיפה דרך VPN ותוכנות עקיפה", "אפשר לחסום VPN ותוכנות עקיפה"],
      ["יוטיוב וכלי AI: הכול פתוח, או הכול חסום", "יוטיוב לשמיעה בלבד, וכלי AI בלי תמונות"],
    ],
  },
] as const;

/** צבע סרגל הדפדפן בנייד: לבן בדף הבית, כהה בשאר האתר. */
const THEME_LIGHT = "#ffffff";

/**
 * "קיר המילים" שבראש הדף: מה שיש באינטרנט, ומה מתוכו נפתח במחשב
 * שמותקן בו Filter+.
 *
 * open נפתח כרגיל, כי הוא ברשימה שאושרה. part נפתח בצורה מוגבלת,
 * וההערה אומרת איך: אלה שתי היכולות של יוטיוב ושל כלי ה-AI. כל
 * השאר אינו ברשימה, ולכן אינו נפתח.
 */
const WALL: { text: string; kind: "open" | "part" | "shut"; note?: string }[] = [
  { text: "הבנק", kind: "open" },
  { text: "סרטונים מומלצים", kind: "shut" },
  { text: "תיבת הדוא\"ל", kind: "open" },
  { text: "רשתות חברתיות", kind: "shut" },
  { text: "יוטיוב", kind: "part", note: "לשמיעה בלבד" },
  { text: "הימורים", kind: "shut" },
  { text: "הנהלת החשבונות", kind: "open" },
  { text: "חלונות קופצים", kind: "shut" },
  { text: "ChatGPT", kind: "part", note: "בלי תמונות" },
  { text: "הורדות", kind: "shut" },
  { text: "אתרי הרשויות", kind: "open" },
  { text: "צ'אט עם זרים", kind: "shut" },
  { text: "ספק התוכנה", kind: "open" },
  { text: "משחקים", kind: "shut" },
];

/** היכולות, כרשימה: שם ותיאור. כל שורה קיימת בסוכן או בתוסף היום. */
const FEATURES: [string, string][] = [
  [
    "רשימה לבנה",
    "המחשב פותח רק אתרים שאישרתם. מצב למידה אוסף את האתרים שהעבודה צריכה, ואתם בוחרים מתוכם.",
  ],
  [
    "כלי בינה מלאכותית",
    "ב-ChatGPT, Copilot, Claude, Gemini ודומיהם: תמונות מוסתרות, ותשובה שמכילה מילה שחסמתם מטושטשת.",
  ],
  [
    "יוטיוב לשמיעה בלבד",
    "שמע בלי וידאו ובלי תמונות ממוזערות, ורשימת ערוצים שמוצגים במלואם.",
  ],
  [
    "שעות ורשתות",
    "שעות גלישה מוגדרות, ואישור לכל רשת חדשה. נקודה חמה ו-Wi-Fi ציבורי ממתינים לאישור שלכם.",
  ],
  [
    "ניהול מרוכז",
    "כל המחשבים במסך אחד, קבוצות עם מדיניות משותפת, והתראה בדוא\"ל כשמשהו משתנה.",
  ],
  [
    "עמיד לעקיפה",
    "אפשר לחסום VPN ותוכנות עקיפה, וכשסינון יוטיוב או AI פעיל גם דפדפנים אחרים וחלון פרטי. הסרה רק עם קוד חד-פעמי.",
  ],
];

export function Landing({
  onStart,
  onLogin,
}: {
  onStart: () => void;
  onLogin: () => void;
}) {
  const [active, setActive] = useState<string | null>(null);

  // המחירון נטען מהשרת. עד שהגיע, או אם לא הגיע, המחירים פשוט אינם מוצגים
  const [plans, setPlans] = useState<PublicPlan[]>([]);

  useEffect(() => {
    api.get<{ plans: PublicPlan[] }>("/api/public/v1/plans")
      .then((r) => setPlans(r.plans ?? []))
      .catch(() => undefined);
  }, []);

  /* סרגל הדפדפן בנייד מקבל את צבע הדף, וחוזר לקדמותו כשיוצאים ממנו */
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) return;

    const before = meta.content;
    meta.content = THEME_LIGHT;

    return () => {
      meta.content = before;
    };
  }, []);

  /**
   * קישור בסרגל גולל אל המקטע שלו. הקישורים הם קישורי עוגן אמיתיים,
   * כך שהם פועלים גם בלי JavaScript; כאן רק מוחלפת הקפיצה בגלילה
   * רכה, והכתובת נשארת נקייה.
   */
  function jump(event: MouseEvent, id: string) {
    const target = document.getElementById(id);
    if (!target) return;

    event.preventDefault();
    target.scrollIntoView({ behavior: motionReduced() ? "auto" : "smooth", block: "start" });
  }

  /* הקישור הפעיל בסרגל: המקטע שחוצה את הקו שבשליש העליון של המסך */
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(entry.target.id);
        }
      },
      { rootMargin: "-30% 0px -60% 0px" },
    );

    for (const section of SECTIONS) {
      const el = document.getElementById(section.id);
      if (el) observer.observe(el);
    }

    return () => observer.disconnect();
  }, []);

  return (
    <div className="lp">
      {/* ─────────────────────────────────────────── סרגל עליון */}

      <header className="lp-nav">
        <div className="lp-wrap lp-nav-row">
          <a className="lp-brand" href="#lp-hero" onClick={(e) => jump(e, "lp-hero")} aria-label="Filter+ — לראש הדף">
            <Logo size={26} />
            Filter+‎
          </a>

          <nav className="lp-links" aria-label="מקטעי הדף">
            {SECTIONS.map((section) => (
              <a
                key={section.id}
                href={`#${section.id}`}
                className={active === section.id ? "lp-link on" : "lp-link"}
                aria-current={active === section.id ? "true" : undefined}
                onClick={(e) => jump(e, section.id)}
              >
                {section.label}
              </a>
            ))}
          </nav>

          {/*
            שני כפתורים ולא אחד. "כניסה" לבדה לא אמרה למי שעוד אין לו
            חשבון לאן ללכת, ומי שיש לו חשבון חיפש אותה בין כפתורי הניסיון.
          */}
          <div className="lp-nav-actions">
            <button className="lp-btn plain" onClick={onLogin}>
              אזור אישי
            </button>

            <button className="lp-btn" onClick={onStart}>
              פתיחת חשבון
            </button>
          </div>
        </div>
      </header>

      <main id="main" tabIndex={-1}>
        {/* ─────────────────────────────────────────── גיבור */}

        <section className="lp-hero" id="lp-hero">
          <div className="lp-wrap">
            {/*
              שתי שורות נפרדות ולא <br> בתוך כותרת אחת: שבירה ידנית
              בעברית מייצרת שורה יתומה ברוחבי מסך מסוימים.
            */}
            <h1 className="lp-h1">
              <span className="lp-line">סינון שיושב על המחשב עצמו,</span>
              <span className="lp-line">והולך איתו לכל רשת</span>
            </h1>

            <div className="lp-hero-grid">
              <div className="lp-hero-copy">
                <p className="lp-lead">
                  Filter+‎ מסנן את המחשב עצמו: בלי תעודת אבטחה, בלי לפענח תעבורה
                  מוצפנת ובלי להעביר את הגלישה דרך שרת חיצוני. הגלישה נשארת ישירה
                  ומהירה.
                </p>

                <button className="lp-btn big" onClick={onStart}>
                  להתחיל 30 יום בחינם
                </button>

                <p className="lp-fine">
                  בלי כרטיס אשראי ובלי התחייבות. למחשבי Windows 10 ו-11.
                </p>
              </div>

              <Wall />
            </div>
          </div>
        </section>

        {/* ───────────────────────────────── שני הקהלים: משרד ובית */}

        <section className="lp-who" aria-label="למי זה מתאים">
          <div className="lp-wrap lp-who-grid">
            <article>
              <h2 className="lp-h3">
                <span className="lp-line">סינון אינטרנט למשרד,</span>
                <span className="lp-line">מבלי לפגוע באבטחת המידע</span>
              </h2>

              <p>
                Filter+‎ מסנן מחשבים שאי אפשר להתקין בהם סינון רגיל. הוא פועל על
                המחשב עצמו: בלי תעודת אבטחה, בלי לפענח תעבורה מוצפנת ובלי
                להעביר את הגלישה דרך שרת חיצוני — בדיוק הדברים שבגללם ארגונים
                דוחים סינון רגיל.
              </p>
            </article>

            <article>
              <h2 className="lp-h3">
                <span className="lp-line">סינון אינטרנט לבית,</span>
                <span className="lp-line">בלי להשאיר פתח לעקיפה</span>
              </h2>

              <p>
                Filter+‎ שומר שהסינון במחשב יישאר פעיל בכל רשת: בבית, בנקודה
                חמה מהטלפון או ברשת ציבורית. הוא יושב על המחשב עצמו, בודק
                שהגלישה עוברת דרך ספק הסינון שלכם, ומתריע או חוסם כשמנסים
                לעקוף אותו.
              </p>
            </article>
          </div>
        </section>

        {/* ──────────────────────────────── הבעיה והפתרון */}

        <section className="lp-section" id="lp-compare">
          <div className="lp-wrap">
            <h2 className="lp-h2">הבעיה והפתרון</h2>

            {/* שתי לשוניות, בהמשך לחלוקה שמעל: עבודה ובית */}
            <GapTabs />
          </div>
        </section>

        {/* ───────────────────────────────────── יכולות */}

        <section className="lp-section" id="lp-features">
          <div className="lp-wrap lp-split">
            <h2 className="lp-h2">מה Filter+‎ עושה</h2>

            {/*
              כל שורה כאן היא יכולת שקיימת בסוכן או בתוסף היום. מה שעוד
              לא נבנה — חסימת תמונות בכל האתרים, מסרונים, macOS — אינו
              מופיע, גם אם הוא בתוכנית.
            */}
            <dl className="lp-features">
              {FEATURES.map(([name, text]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        {/* ───────────────────────────── איך זה עובד: העיקרון והשלבים */}

        <section className="lp-principle" id="lp-how">
          <div className="lp-wrap">
            <h2 className="lp-principle-label">העיקרון</h2>

            <div className="lp-rule">
              <div>
                <p className="lp-rule-big">להחמיר — כן</p>

                <p>
                  אפשר מיד: להוסיף חסימות, לצמצם את הרשימה, לנעול מחשב מרחוק,
                  לחסום גלישה בחיבור לא מסונן.
                </p>
              </div>

              <div>
                <p className="lp-rule-big">להקל — לא לבד</p>

                <p>
                  דורש אישור או ידיעה של הנאמן: להקל את ההגדרות, לאשר רשת, לבטל
                  חסימה ולהסיר את התוכנה. בחשבון בלי נאמן, בעל החשבון מאשר
                  בסיסמה שלו.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section className="lp-section">
          <div className="lp-wrap">
            <h2 className="lp-h2">3 שלבים, וזה פשוט רץ</h2>

            <ol className="lp-steps">
              <li>
                <h3>פותחים חשבון</h3>
                <p>
                  הרשמה קצרה, ומקבלים קובץ התקנה שמשויך לחשבון. אין צורך בכרטיס
                  אשראי במשך כל תקופת הניסיון.
                </p>
              </li>

              <li>
                <h3>מתקינים על המחשב</h3>
                <p>
                  המתקין יודע לבד לאיזה חשבון להתחבר. תוך דקות המחשב מופיע במרכז
                  הניהול.
                </p>
              </li>

              <li>
                <h3>בונים את הרשימה</h3>
                <p>
                  מפעילים מצב למידה ליום עבודה, מאשרים את האתרים שנאספו, ומפעילים
                  את הסינון.
                </p>
              </li>
            </ol>
          </div>
        </section>

        {/* ─────────────────────────────────────────── מחירון */}

        <section className="lp-pricing" id="lp-pricing">
          <div className="lp-wrap lp-price">
            <div className="lp-price-trial">
              <h2 className="lp-price-amount">30 יום חינם</h2>

              <p>
                מנוי ניסיון: כל האפשרויות פתוחות, בלי כרטיס אשראי ובלי התחייבות
              </p>

              <button className="lp-btn big dark" onClick={onStart}>
                פתיחת חשבון
              </button>
            </div>

            {/* המחיר שאחרי חודש הניסיון, מהמחירון שבשרת */}
            {plans.length > 0 && (
              <div className="lp-price-after">
                <h3>אחרי 30 הימים, לפי מספר המחשבים</h3>

                <ul>
                  {plans.map((plan) => (
                    <li key={plan.deviceLimit}>
                      <span>{plan.deviceLimit === 1 ? "מחשב אחד" : `עד ${plan.deviceLimit} מחשבים`}</span>
                      <b>{shekel(plan.monthly)} לחודש</b>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>

        {/* ──────────────────────────────────────────── שאלות */}

        <section className="lp-section" id="lp-faq">
          <div className="lp-wrap lp-split">
            <h2 className="lp-h2">שאלות ותשובות</h2>

            {/* רק השאלות החשובות, בטור אחד. הרשימה המלאה באזור האישי */}
            <div className="lp-faq-home">
              <FaqList items={HOME_FAQ} idPrefix="faq-home" />
            </div>
          </div>
        </section>

        {/* ──────────────────────────────────────── יצירת קשר */}

        <section className="lp-section" id="lp-contact">
          <div className="lp-wrap lp-split">
            <div>
              <h2 className="lp-h2">יצירת קשר</h2>

              <p className="lp-contact-lead">יש לכם שאלות או רעיונות לשיפור? כתבו לנו</p>

              <div className="lp-contact-info">
                <div>
                  <div className="lp-contact-label">דוא"ל</div>
                  <a href="mailto:support@filterplus.co.il">support@filterplus.co.il</a>
                </div>

                <div>
                  <div className="lp-contact-label">טלפון</div>
                  <a href="tel:0795555550" dir="ltr">079-5555550</a>
                </div>

                <div>
                  <div className="lp-contact-label">כתובת</div>
                  <span>שטנר 3, ירושלים</span>
                </div>
              </div>
            </div>

            <ContactForm />
          </div>
        </section>
      </main>

      {/* ─────────────────────────────────────────── תחתית */}

      <footer className="lp-footer">
        <div className="lp-wrap lp-footer-row">
          <div className="lp-brand">
            <Logo size={22} />
            Filter+‎
          </div>

          <nav className="lp-legal" aria-label="מסמכים">
            <a href="/accessibility.html">נגישות</a>
            <a href="/privacy.html">פרטיות</a>
            <a href="/terms.html">תנאים</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}

/**
 * קיר המילים, והמתג שמעליו.
 *
 * במצב "סביבה נקייה ובטוחה" מה שאינו ברשימה מחוק ודהוי, מה שאושר
 * נשאר, ויוטיוב וכלי ה-AI מסומנים עם ההגבלה שלהם. במצב "אינטרנט
 * רועש ומסוכן" הכול נראה אותו דבר: כך נראה מחשב בלי סינון.
 *
 * המתג מחליף תצוגה ולא מכבה סינון: זו השוואה. המילים עצמן תמיד
 * ב-DOM, כך שהן ב-HTML שנבנה מראש, ולקורא מסך כל מילה נושאת את
 * המצב שלה בטקסט מוסתר.
 */
function Wall() {
  const [clean, setClean] = useState(true);

  return (
    <div className="lp-wall-block">
      <div className="lp-switch" role="group" aria-label="מה נפתח במחשב">
        <button className={clean ? "on" : ""} aria-pressed={clean} onClick={() => setClean(true)}>
          סביבה נקייה ובטוחה
        </button>

        <button className={clean ? "" : "on"} aria-pressed={!clean} onClick={() => setClean(false)}>
          אינטרנט רועש ומסוכן
        </button>
      </div>

      <p className={clean ? "lp-wall clean" : "lp-wall"}>
        {WALL.map((word) => (
          // הרווח מחוץ למילה: כך קו המחיקה והסימון נעצרים בסוף המילה,
          // והשורה נשברת רק בין מילים שלמות
          <Fragment key={word.text}>
            <span className={`lp-word ${word.kind}`}>
              <span className="lp-mark">{word.text}</span>
              {word.note !== undefined && <small> {word.note}</small>}
              {word.kind === "shut" && <span className="lp-sr"> (לא נפתח)</span>}
            </span>{" "}
          </Fragment>
        ))}
      </p>

      <p className="lp-wall-caption" aria-live="polite">
        {clean
          ? "עם Filter+‎: נפתח רק מה שאישרתם. יוטיוב מושמע בלי וידאו, וכלי AI מוצגים בלי תמונות"
          : "בלי סינון: הכול נפתח, באותה קלות"}
      </p>
    </div>
  );
}

/**
 * טופס הפנייה. נשלח לשרת, שמעביר אותו בדוא"ל לתמיכה.
 *
 * השדה website הוא מלכודת לבוטים: אדם אינו רואה אותו, ופנייה שהוא
 * מלא בה נזרקת בשרת.
 */
function ContactForm() {
  const [form, setForm] = useState({ name: "", email: "", phone: "", message: "", website: "" });
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (field: keyof typeof form) =>
    (e: { target: { value: string } }) => setForm((f) => ({ ...f, [field]: e.target.value }));

  async function submit(event: { preventDefault: () => void }) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      await api.post("/api/public/v1/contact", form);
      setSent(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "השליחה נכשלה. נסו שוב, או כתבו לנו במייל.");
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div className="lp-form lp-form-done" role="status">
        <h4>הפנייה נשלחה</h4>
        <p>נחזור אליכם בדוא"ל בהקדם</p>
      </div>
    );
  }

  return (
    <form className="lp-form" onSubmit={(e) => void submit(e)}>
      <label>
        שם
        <input type="text" required minLength={2} maxLength={80} autoComplete="name"
          value={form.name} onChange={set("name")} disabled={busy} />
      </label>

      <label>
        דוא"ל
        <input type="email" required maxLength={254} dir="ltr" autoComplete="email"
          value={form.email} onChange={set("email")} disabled={busy} />
      </label>

      <label>
        טלפון (לא חובה)
        <input type="tel" maxLength={30} dir="ltr" autoComplete="tel"
          value={form.phone} onChange={set("phone")} disabled={busy} />
      </label>

      <label className="lp-form-wide">
        הודעה
        <textarea required minLength={5} maxLength={4000} rows={4}
          value={form.message} onChange={set("message")} disabled={busy} />
      </label>

      <input className="lp-form-trap" type="text" name="website" tabIndex={-1} autoComplete="off"
        aria-hidden="true" value={form.website} onChange={set("website")} />

      {error !== null && <p className="lp-form-error" role="alert">{error}</p>}

      <button className="lp-btn primary" type="submit" disabled={busy}>
        {busy ? "שולח…" : "שליחה"}
      </button>
    </form>
  );
}

/**
 * "הבעיה והפתרון": לשונית לעבודה ולשונית לבית.
 *
 * בכל רגע מוצג קהל אחד, כדי שיהיה פחות על המסך. השורות פתוחות ואין
 * מה ללחוץ בהן: בעיה מימין והפתרון שלה משמאל, כל אחד בשורה אחת.
 * שתי הלשוניות נמצאות ב-DOM תמיד, כדי ששתיהן יהיו ב-HTML שנבנה מראש.
 */
function GapTabs() {
  const [who, setWho] = useState(0);

  return (
    <div className="lp-gaps">
      <div className="lp-gap-tabs" role="tablist" aria-label="למי הסינון">
        {GAPS.map((gap, i) => (
          <button
            key={gap.tab}
            role="tab"
            id={`gap-tab-${i}`}
            aria-selected={who === i}
            aria-controls={`gap-pane-${i}`}
            className={who === i ? "lp-gap-tab on" : "lp-gap-tab"}
            onClick={() => setWho(i)}
          >
            {gap.tab}
          </button>
        ))}
      </div>

      {GAPS.map((gap, i) => (
        <div
          key={gap.tab}
          className="lp-gap-pane"
          role="tabpanel"
          id={`gap-pane-${i}`}
          aria-labelledby={`gap-tab-${i}`}
          hidden={who !== i}
        >
          <h3 className="lp-gap-title">{gap.tagline}</h3>

          <div className="lp-gap-rows">
            <div className="lp-gap-row head" aria-hidden="true">
              <span>הבעיה</span>
              <span>הפתרון של Filter+‎</span>
            </div>

            {gap.rows.map(([problem, answer]) => (
              <div className="lp-gap-row" key={problem}>
                <span className="lp-gap-problem">{problem}</span>
                <span className="lp-gap-answer">{answer}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

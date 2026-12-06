import { useEffect, useRef, useState } from "react";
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
 * כותרת, כפתור וצילום מסך של מרכז הניהול; אחריו שני הקהלים (משרד
 * ובית), הבעיה והפתרון, היכולות, איך זה עובד, מחירון, שאלות ויצירת
 * קשר. כל המקטעים באותה פריסה: כותרת ממורכזת ומתחתיה התוכן.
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

/** כמה זמן אחרי לחיצה בסרגל הסימון אינו זז: משך הגלילה הרכה. */
const CLICK_HOLD_MS = 900;

/** צבע סרגל הדפדפן בנייד: לבן בדף הבית, כהה בשאר האתר. */
const THEME_LIGHT = "#ffffff";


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
  const clickedAt = useRef(0);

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

    // הקישור שנלחץ מסומן מיד, ולא רק כשהגלילה מגיעה אליו
    setActive(id === "lp-hero" ? null : id);
    clickedAt.current = Date.now();

    target.scrollIntoView({ behavior: motionReduced() ? "auto" : "smooth", block: "start" });
  }

  /*
   * הקישור הפעיל בסרגל: המקטע האחרון שראשו כבר עבר את תחתית הסרגל.
   *
   * המדידה היא מול הסרגל עצמו ולא מול גובה החלון, כדי שהסימון יהיה
   * נכון גם כשהדף מוצג בתוך מסגרת שגבוהה מהמסך. אחרי לחיצה הסימון
   * נשאר על מה שנלחץ עד שהגלילה נרגעת: המקטע האחרון קצר, ואינו מגיע
   * עד ראש המסך.
   */
  useEffect(() => {
    const nav = document.querySelector(".lp-nav");
    if (!nav) return;

    let frame = 0;

    const measure = () => {
      frame = 0;
      if (Date.now() < clickedAt.current + CLICK_HOLD_MS) return;

      const line = nav.getBoundingClientRect().bottom + 120;
      let current: string | null = null;

      for (const section of SECTIONS) {
        const el = document.getElementById(section.id);
        if (el && el.getBoundingClientRect().top <= line) current = section.id;
      }

      // בתחתית הדף המקטע האחרון קצר מכדי להגיע לקו, והוא המסומן
      const root = document.documentElement;
      if (current !== null && window.innerHeight + window.scrollY >= root.scrollHeight - 4) {
        current = "lp-contact";
      }

      setActive(current);
    };

    const onScroll = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };

    // capture: גם כשמה שנגלל הוא גוש פנימי ולא החלון
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("resize", onScroll);
    measure();

    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("resize", onScroll);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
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
        {/* ─────────────────────────────────────────── ראש הדף */}

        <section className="lp-hero" id="lp-hero">
          <div className="lp-wrap lp-hero-grid">
            <div className="lp-hero-copy">
            <h1 className="lp-h1">סינון אינטרנט שיושב על המחשב עצמו, והולך איתו לכל רשת</h1>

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

            {/*
              צילום מסך של מרכז הניהול עצמו, עם נתוני דוגמה. הוא נחתך
              מלמטה ב-CSS, כך שרואים את לוח הבקרה ואת ראש רשימת המחשבים.
              הוא לצד הטקסט ולא מתחתיו, כדי שכל ראש הדף ייכנס במסך אחד
              בלי גלילה.
            */}
            <figure className="lp-shot">
              <div className="lp-shot-frame">
                <img
                  src="/shots/dashboard.png"
                  width={2480}
                  height={1600}
                  alt="מרכז הניהול של Filter+‎: לוח בקרה עם מספר המחשבים, ההתראות ומצב המנוי, ומתחתיו רשימת המחשבים והמצב של כל אחד"
                />
              </div>

              <figcaption>מרכז הניהול: כל המחשבים, המצב של כל אחד וההתראות, במסך אחד</figcaption>
            </figure>
          </div>
        </section>

        {/* ───────────────────────────────── שני הקהלים: משרד ובית */}

        <section className="lp-section tint" aria-label="למי זה מתאים">
          <div className="lp-wrap lp-who-grid">
            <article>
              <h2 className="lp-h3">סינון אינטרנט למשרד, מבלי לפגוע באבטחת המידע</h2>

              <p>
                Filter+‎ מסנן מחשבים שאי אפשר להתקין בהם סינון רגיל. הוא פועל על
                המחשב עצמו: בלי תעודת אבטחה, בלי לפענח תעבורה מוצפנת ובלי
                להעביר את הגלישה דרך שרת חיצוני. אלה בדיוק הדברים שבגללם
                ארגונים דוחים סינון רגיל.
              </p>
            </article>

            <article>
              <h2 className="lp-h3">סינון אינטרנט לבית, בלי להשאיר פתח לעקיפה</h2>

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

        <section className="lp-section tint" id="lp-features">
          <div className="lp-wrap">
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

        {/* ───────────────────────────── איך זה עובד: השלבים והעיקרון */}

        <section className="lp-section" id="lp-how">
          <div className="lp-wrap">
            <h2 className="lp-h2">איך זה עובד</h2>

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

            <div className="lp-rule">
              <div>
                <h3>להחמיר אפשר מיד</h3>

                <p>
                  להוסיף חסימות, לצמצם את הרשימה, לנעול מחשב מרחוק, לחסום גלישה
                  בחיבור לא מסונן.
                </p>
              </div>

              <div>
                <h3>להקל אי אפשר לבד</h3>

                <p>
                  דורש אישור או ידיעה של הנאמן: להקל את ההגדרות, לאשר רשת, לבטל
                  חסימה ולהסיר את התוכנה. בחשבון בלי נאמן, בעל החשבון מאשר
                  בסיסמה שלו.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ─────────────────────────────────────────── מחירון */}

        <section className="lp-section tint" id="lp-pricing">
          <div className="lp-wrap">
            <h2 className="lp-h2">מחירון</h2>

            <div className="lp-price">
              <h3>30 יום חינם</h3>

              <p>
                מנוי ניסיון: כל האפשרויות פתוחות, בלי כרטיס אשראי ובלי התחייבות
              </p>

              <button className="lp-btn big" onClick={onStart}>
                פתיחת חשבון
              </button>

              {/* המחיר שאחרי חודש הניסיון, מהמחירון שבשרת */}
              {plans.length > 0 && (
                <div className="lp-price-after">
                  <h4>אחרי 30 הימים, לפי מספר המחשבים</h4>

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
          </div>
        </section>

        {/* ──────────────────────────────────────────── שאלות */}

        <section className="lp-section" id="lp-faq">
          <div className="lp-wrap">
            <h2 className="lp-h2">שאלות ותשובות</h2>

            {/* רק השאלות החשובות, בטור אחד. הרשימה המלאה באזור האישי */}
            <div className="lp-faq-home">
              <FaqList items={HOME_FAQ} idPrefix="faq-home" />
            </div>
          </div>
        </section>

        {/* ──────────────────────────────────────── יצירת קשר */}

        <section className="lp-section tint" id="lp-contact">
          <div className="lp-wrap">
            <h2 className="lp-h2">יצירת קשר</h2>

            <div className="lp-contact-grid">
              <div className="lp-contact-info">
                <p className="lp-contact-lead">יש לכם שאלות או רעיונות לשיפור? כתבו לנו</p>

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

              <ContactForm />
            </div>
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

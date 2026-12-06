import { useEffect, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { api, ApiError } from "../api";
import { FaqList } from "../components/FaqList";
import { HOME_FAQ } from "../data/faq";
import { motionReduced } from "../components/A11yMenu";
import { Logo } from "../components/Logo";
import "../landing.css";

/**
 * דף הבית.
 *
 * דף אחד שנגלל כלפי מטה, על רקע בהיר: גיבור עם הדמיה של מרכז הניהול,
 * שני הקהלים (משרד ובית), מתג "לפני ואחרי", רשת של יכולות, העיקרון
 * והשלבים, מחירון, שאלות ויצירת קשר.
 *
 * כל משפט כאן הוא הבטחה, ולכן הוא מנוסח לפי מה שהמוצר עושה בפועל.
 * ההדמיות (בגיבור ובמתג) ממחישות יכולות קיימות בלבד: רשימה לבנה,
 * יוטיוב לשמיעה, כלי AI בלי תמונות, אישור רשתות, והכלל שהקלה דורשת
 * אישור.
 */

/** המקטעים שבסרגל העליון, לפי הסדר שבדף. */
const SECTIONS = [
  { id: "lp-compare", label: "ההבדל" },
  { id: "lp-features", label: "יכולות" },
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

/** צבע סרגל הדפדפן בנייד: בהיר בדף הבית, כהה בשאר האתר. */
const THEME_LIGHT = "#F9F8F6";

/**
 * אייקונים. מסלולי SVG בתוך הדף ולא קבצים חיצוניים: אין מה שיישבר
 * בטעינה, והם מקבלים את צבע הטקסט שסביבם.
 */
const ICONS = {
  check: "M5 12.5l4.5 4.5L19 7.5",
  shield: "M12 3l7 3v5.5c0 4.4-2.9 8-7 9.5-4.1-1.5-7-5.1-7-9.5V6l7-3z",
  lock: "M7 11V8a5 5 0 0110 0v3M6 11h12v9H6z",
  clock: "M12 7v5l3 2M12 21a9 9 0 100-18 9 9 0 000 18z",
  wifi: "M4 10a12 12 0 0116 0M7 13.5a7.5 7.5 0 0110 0M10 17a3 3 0 014 0",
  list: "M9 7h10M9 12h10M9 17h10M5 7h.01M5 12h.01M5 17h.01",
  spark: "M12 4l1.8 5.2L19 11l-5.2 1.8L12 18l-1.8-5.2L5 11l5.2-1.8L12 4z",
  audio: "M5 14v-2a7 7 0 0114 0v2M5 14h3v5H5zM16 14h3v5h-3z",
  grid: "M4 5h7v6H4zM13 5h7v6h-7zM4 13h7v6H4zM13 13h7v6h-7z",
  play: "M9 7l8 5-8 5V7z",
} as const;

function Icon({ name, size = 18 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg
      className="lp-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

export function Landing({
  onStart,
  onLogin,
}: {
  onStart: () => void;
  onLogin: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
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

  /**
   * גילוי בגלילה.
   *
   * רק מה שנמצא מתחת לקצה המסך ברגע הטעינה מוסתר, ומתגלה כשמגיעים
   * אליו. מה שכבר נראה אינו זז, וה-HTML שנבנה מראש נשאר גלוי כולו:
   * בלי JavaScript, או כשהתנועה כבויה, שום דבר אינו מוסתר.
   */
  useEffect(() => {
    const root = rootRef.current;
    if (!root || motionReduced() || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;

          entry.target.classList.remove("lp-pre");
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px" },
    );

    const fold = window.innerHeight * 0.92;

    root.querySelectorAll<HTMLElement>("[data-reveal]").forEach((el) => {
      if (el.getBoundingClientRect().top < fold) return;

      el.classList.add("lp-pre");
      observer.observe(el);
    });

    return () => {
      observer.disconnect();
      root.querySelectorAll(".lp-pre").forEach((el) => el.classList.remove("lp-pre"));
    };
  }, []);

  return (
    <div className="lp" ref={rootRef}>
      {/* ─────────────────────────────────────────── סרגל עליון */}

      <header className="lp-nav">
        <div className="lp-wrap lp-nav-row">
          <a className="lp-brand" href="#lp-hero" onClick={(e) => jump(e, "lp-hero")} aria-label="Filter+ — לראש הדף">
            <Logo size={24} />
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
            <button className="lp-btn ghost small" onClick={onLogin}>
              אזור אישי
            </button>

            <button className="lp-btn primary small" onClick={onStart}>
              פתיחת חשבון
            </button>
          </div>
        </div>
      </header>

      <main id="main" tabIndex={-1}>
        {/* ─────────────────────────────────────────── גיבור */}

        <section className="lp-hero" id="lp-hero">
          <div className="lp-wrap lp-hero-grid">
            <div className="lp-hero-copy">
              <p className="lp-eyebrow">
                <span className="lp-eyebrow-dot" aria-hidden="true" />
                30 יום ניסיון, ללא כרטיס אשראי
              </p>

              {/*
                שתי שורות נפרדות ולא <br> בתוך כותרת אחת: שבירה ידנית
                בעברית מייצרת שורה יתומה ברוחבי מסך מסוימים.
              */}
              <h1 className="lp-h1">
                <span className="lp-line">ראש שקט בגלישה,</span>
                <span className="lp-line"><em>במשרד, בבית ובכל רשת</em></span>
              </h1>

              <p className="lp-lead">
                Filter+‎ מסנן את המחשב עצמו: בלי תעודת אבטחה, בלי לפענח תעבורה
                מוצפנת ובלי להעביר את הגלישה דרך שרת חיצוני. הגלישה נשארת ישירה
                ומהירה, והסינון הולך עם המחשב לכל מקום.
              </p>

              <div className="lp-cta-row">
                <button className="lp-btn primary" onClick={onStart}>
                  להתחיל 30 יום בחינם
                </button>

                <a className="lp-btn ghost" href="#lp-compare" onClick={(e) => jump(e, "lp-compare")}>
                  לראות את ההבדל
                </a>
              </div>

              <ul className="lp-trust">
                <li><Icon name="check" size={16} /> בלי תעודת אבטחה</li>
                <li><Icon name="check" size={16} /> בלי יירוט תעבורה</li>
                <li><Icon name="check" size={16} /> Windows 10 ו-11</li>
              </ul>
            </div>

            <HeroMock />
          </div>
        </section>

        {/* ───────────────────────────────── שני הקהלים: משרד ובית */}

        <section className="lp-who" aria-label="למי זה מתאים">
          <div className="lp-wrap lp-who-grid">
            <article className="lp-who-card" data-reveal>
              <div className="lp-who-tag">למשרד ולארגון</div>

              <h2 className="lp-who-title">
                <span className="lp-line">סינון אינטרנט למשרד,</span>
                <span className="lp-line"><em>מבלי לפגוע באבטחת המידע</em></span>
              </h2>

              <p>
                Filter+‎ מסנן מחשבים שאי אפשר להתקין בהם סינון רגיל. הוא פועל על
                המחשב עצמו: בלי תעודת אבטחה, בלי לפענח תעבורה מוצפנת ובלי
                להעביר את הגלישה דרך שרת חיצוני — בדיוק הדברים שבגללם ארגונים
                דוחים סינון רגיל.
              </p>
            </article>

            <article className="lp-who-card sand" data-reveal>
              <div className="lp-who-tag">לבית ולמשפחה</div>

              <h2 className="lp-who-title">
                <span className="lp-line">סינון אינטרנט לבית,</span>
                <span className="lp-line"><em>בלי להשאיר פתח לעקיפה</em></span>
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

        {/* ──────────────────────────────── ההבדל: לפני ואחרי */}

        <section className="lp-section" id="lp-compare">
          <div className="lp-wrap">
            <SectionHead kicker="ההבדל" title="אותו אינטרנט, סביבה אחרת">
              לחצו על המתג ותראו מה משתנה במחשב שמותקן בו Filter+‎
            </SectionHead>

            <Simulator />

            {/* שתי לשוניות, בהמשך לחלוקה שבראש הדף: עבודה ובית */}
            <div className="lp-gap-block" data-reveal>
              <h3 className="lp-h3">הבעיה והפתרון</h3>
              <GapTabs />
            </div>
          </div>
        </section>

        {/* ───────────────────────────────────── יכולות */}

        <section className="lp-section tint" id="lp-features">
          <div className="lp-wrap">
            <SectionHead kicker="יכולות" title="כל מה שצריך כדי שהסינון יחזיק">
              שש יכולות שפועלות היום, על המחשב עצמו
            </SectionHead>

            {/*
              כל אריח כאן הוא יכולת שקיימת בסוכן או בתוסף היום. מה שעוד
              לא נבנה — חסימת תמונות בכל האתרים, מסרונים, macOS — אינו
              מופיע, גם אם הוא בתוכנית.
            */}
            <div className="lp-bento">
              <article className="lp-tile big" data-reveal>
                <div className="lp-tile-icon"><Icon name="list" /></div>
                <h3>רשימה לבנה</h3>
                <p>
                  המחשב פותח רק אתרים שאישרתם. מצב למידה אוסף את האתרים שהעבודה
                  צריכה, ואתם בוחרים מתוכם.
                </p>

                <div className="lp-art-list" aria-hidden="true">
                  <div><span dir="ltr">bank.example</span><i className="ok"><Icon name="check" size={13} /></i></div>
                  <div><span dir="ltr">mail.example</span><i className="ok"><Icon name="check" size={13} /></i></div>
                  <div><span dir="ltr">docs.example</span><i className="ok"><Icon name="check" size={13} /></i></div>
                  <div className="wait"><span dir="ltr">news.example</span><i>ממתין לבחירה</i></div>
                </div>
              </article>

              <article className="lp-tile wide" data-reveal>
                <div className="lp-tile-icon"><Icon name="spark" /></div>
                <h3>כלי בינה מלאכותית</h3>
                <p>
                  ב-ChatGPT, Copilot, Claude, Gemini ודומיהם: תמונות מוסתרות,
                  ותשובה שמכילה מילה שחסמתם מטושטשת.
                </p>
              </article>

              <article className="lp-tile" data-reveal>
                <div className="lp-tile-icon"><Icon name="audio" /></div>
                <h3>יוטיוב לשמיעה בלבד</h3>
                <p>
                  שמע בלי וידאו ובלי תמונות ממוזערות, ורשימת ערוצים שמוצגים
                  במלואם.
                </p>
              </article>

              <article className="lp-tile" data-reveal>
                <div className="lp-tile-icon"><Icon name="clock" /></div>
                <h3>שעות ורשתות</h3>
                <p>
                  שעות גלישה מוגדרות, ואישור לכל רשת חדשה. נקודה חמה ו-Wi-Fi
                  ציבורי ממתינים לאישור שלכם.
                </p>
              </article>

              <article className="lp-tile wide" data-reveal>
                <div className="lp-tile-icon"><Icon name="grid" /></div>
                <h3>ניהול מרוכז</h3>
                <p>
                  כל המחשבים במסך אחד, קבוצות עם מדיניות משותפת, והתראה בדוא"ל
                  כשמשהו משתנה.
                </p>
              </article>

              <article className="lp-tile wide dark" data-reveal>
                <div className="lp-tile-icon"><Icon name="lock" /></div>
                <h3>עמיד לעקיפה</h3>
                <p>
                  אפשר לחסום VPN ותוכנות עקיפה, וכשסינון יוטיוב או AI פעיל גם
                  דפדפנים אחרים וחלון פרטי. הסרה רק עם קוד חד-פעמי.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* ───────────────────────────── איך זה עובד: העיקרון והשלבים */}

        <section className="lp-section lp-how" id="lp-how">
          <div className="lp-wrap">
            <div className="lp-principle" data-reveal>
              <div className="lp-kicker">איך זה עובד</div>

              <h2 className="lp-h2">העיקרון: להחמיר — כן. להקל — לא לבד</h2>

              <div className="lp-rule">
                <div className="lp-rule-side">
                  <div className="lp-rule-label">אפשר מיד</div>

                  <p>
                    להוסיף חסימות, לצמצם את הרשימה, לנעול מחשב מרחוק, לחסום
                    גלישה בחיבור לא מסונן.
                  </p>
                </div>

                <div className="lp-rule-side">
                  <div className="lp-rule-label sand">דורש אישור או ידיעה של הנאמן</div>

                  <p>
                    להקל את ההגדרות, לאשר רשת, לבטל חסימה ולהסיר את התוכנה.
                    בחשבון בלי נאמן, בעל החשבון מאשר בסיסמה שלו.
                  </p>
                </div>
              </div>
            </div>

            <h3 className="lp-h3 lp-steps-head">3 שלבים, וזה פשוט רץ</h3>

            <ol className="lp-steps">
              <li data-reveal>
                <div className="lp-step-num" aria-hidden="true">1</div>
                <h4>פותחים חשבון</h4>
                <p>
                  הרשמה קצרה, ומקבלים קובץ התקנה שמשויך לחשבון. אין צורך בכרטיס
                  אשראי במשך כל תקופת הניסיון.
                </p>
              </li>

              <li data-reveal>
                <div className="lp-step-num" aria-hidden="true">2</div>
                <h4>מתקינים על המחשב</h4>
                <p>
                  המתקין יודע לבד לאיזה חשבון להתחבר. תוך דקות המחשב מופיע במרכז
                  הניהול.
                </p>
              </li>

              <li data-reveal>
                <div className="lp-step-num" aria-hidden="true">3</div>
                <h4>בונים את הרשימה</h4>
                <p>
                  מפעילים מצב למידה ליום עבודה, מאשרים את האתרים שנאספו, ומפעילים
                  את הסינון.
                </p>
              </li>
            </ol>
          </div>
        </section>

        {/* ─────────────────────────────────────────── מחירון */}

        <section className="lp-section tint" id="lp-pricing">
          <div className="lp-wrap">
            <SectionHead kicker="מחירון" title="מתחילים בחינם" center />

            <div className={plans.length > 0 ? "lp-price-card with-plans" : "lp-price-card"} data-reveal>
              <div className="lp-price-trial">
                <div className="lp-price-name">מנוי ניסיון</div>
                <div className="lp-price-amount">30 יום חינם</div>

                <p>
                  כל האפשרויות פתוחות, בלי כרטיס אשראי ובלי התחייבות
                </p>

                <button className="lp-btn primary" onClick={onStart}>
                  פתיחת חשבון
                </button>
              </div>

              {/* המחיר שאחרי חודש הניסיון, מהמחירון שבשרת */}
              {plans.length > 0 && (
                <div className="lp-price-after">
                  <div className="lp-price-after-head">אחרי 30 הימים, לפי מספר המחשבים</div>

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
          <div className="lp-wrap lp-faq-grid">
            <SectionHead kicker="שאלות ותשובות" title="מה ששואלים אותנו לפני שמתחילים" />

            {/* רק השאלות החשובות, בטור אחד. הרשימה המלאה באזור האישי */}
            <div className="lp-faq-home">
              <FaqList items={HOME_FAQ} idPrefix="faq-home" />
            </div>
          </div>
        </section>

        {/* ──────────────────────────────────────── יצירת קשר */}

        <section className="lp-section tint" id="lp-contact">
          <div className="lp-wrap">
            <SectionHead kicker="יצירת קשר" title="נשמח לשמוע מכם">
              יש לכם שאלות או רעיונות לשיפור? כתבו לנו
            </SectionHead>

            <div className="lp-contact">
              <ContactForm />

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

/** כותרת מקטע: שם המקטע, הכותרת, ושורת הסבר אם יש. */
function SectionHead({
  kicker,
  title,
  center = false,
  children,
}: {
  kicker: string;
  title: string;
  center?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={center ? "lp-head center" : "lp-head"} data-reveal>
      <div className="lp-kicker">{kicker}</div>
      <h2 className="lp-h2">{title}</h2>
      {children !== undefined && <p className="lp-sub">{children}</p>}
    </div>
  );
}

/**
 * ההדמיה שבגיבור: כרטיס מחשב כפי שהוא נראה במרכז הניהול.
 *
 * שני דברים בה חיים. המתג "מצב מוגן פעיל" אינו נכבה: ניסיון לכבות
 * אותו מחזיר אותו למקומו ומסביר למה, וזה בדיוק העיקרון של המוצר
 * (להחמיר אפשר מיד, להקל לא לבד). ורשת חדשה שממתינה אפשר לאשר.
 *
 * זו המחשה ולא נתונים: השמות והמספרים בדויים.
 */
function HeroMock() {
  const [tries, setTries] = useState(0);
  const [approved, setApproved] = useState(false);

  return (
    <div className="lp-mock-stage">
      <div className="lp-mock" role="group" aria-label="הדמיה של מרכז הניהול">
        <div className="lp-mock-head">
          <span className="lp-mock-shield"><Icon name="shield" size={20} /></span>

          <div>
            <div className="lp-mock-name">המחשב בקבלה</div>
            <div className="lp-mock-meta">מחובר · רשת המשרד</div>
          </div>

          <span className="lp-chip ok">מוגן</span>
        </div>

        <div className="lp-mock-switch-row">
          <div>
            <div className="lp-mock-switch-title">מצב מוגן פעיל</div>
            <div className="lp-mock-meta">הסינון פועל על המחשב עצמו</div>
          </div>

          <button
            // המפתח משתנה בכל ניסיון, כדי שהנפשת הרתיעה תרוץ מחדש
            key={tries}
            className={tries > 0 ? "lp-switch nudge" : "lp-switch"}
            role="switch"
            aria-checked="true"
            aria-label="מצב מוגן"
            onClick={() => setTries((n) => n + 1)}
          >
            <span className="lp-switch-thumb" />
          </button>
        </div>

        <p className={tries > 0 ? "lp-mock-note show" : "lp-mock-note"} role="status">
          {tries > 0 && (
            <>
              <Icon name="lock" size={14} /> כדי לכבות צריך אישור של הנאמן. להחמיר אפשר מיד
            </>
          )}
        </p>

        <ul className="lp-mock-rows">
          <li>
            <Icon name="list" size={16} />
            <span>רשימה לבנה</span>
            <b>רק אתרים שאושרו</b>
          </li>

          <li>
            <Icon name="audio" size={16} />
            <span>יוטיוב</span>
            <b>שמיעה בלבד</b>
          </li>

          <li>
            <Icon name="spark" size={16} />
            <span>כלי AI</span>
            <b>בלי תמונות</b>
          </li>
        </ul>

        <div className={approved ? "lp-mock-net done" : "lp-mock-net"}>
          <Icon name="wifi" size={16} />

          <div>
            <div className="lp-mock-net-title">רשת חדשה: <span dir="ltr">Lobby-WiFi</span></div>
            <div className="lp-mock-meta" role="status">
              {approved ? "המחשב רשאי לגלוש בה" : "ממתינה לאישור שלכם"}
            </div>
          </div>

          {approved ? (
            <span className="lp-chip ok"><Icon name="check" size={13} /> אושרה</span>
          ) : (
            <button className="lp-mock-approve" onClick={() => setApproved(true)}>
              אישור
            </button>
          )}
        </div>
      </div>

      <div className="lp-mock-float" aria-hidden="true">
        <Icon name="clock" size={16} />
        <span>שעות גלישה</span>
        <b dir="ltr">08:00–17:00</b>
      </div>
    </div>
  );
}

/**
 * מתג "לפני ואחרי": אותו דפדפן, בלי Filter+ ואיתו.
 *
 * שלושה חלונות, ולכל אחד יכולת אמיתית: אתר סרטונים שהופך לשמע
 * בלבד, כלי AI שהתמונה בו מוסתרת, ואתר שאינו ברשימה ואינו נפתח.
 * שני המצבים נמצאים ב-DOM תמיד, אחד מעל השני, והמתג רק מחליף מי
 * נראה. לקורא מסך ההדמיה היא תמונה אחת עם תיאור, והשורה שמתחתיה
 * מודיעה על השינוי.
 */
function Simulator() {
  const [clean, setClean] = useState(false);

  return (
    <div className="lp-sim-block" data-reveal>
      <div className="lp-seg" role="group" aria-label="מצב ההדמיה">
        <button className={clean ? "" : "on noisy"} aria-pressed={!clean} onClick={() => setClean(false)}>
          אינטרנט רועש ומסוכן
        </button>

        <button className={clean ? "on" : ""} aria-pressed={clean} onClick={() => setClean(true)}>
          סביבה נקייה ובטוחה
        </button>
      </div>

      <div
        className={clean ? "lp-sim clean" : "lp-sim"}
        role="img"
        aria-label={
          clean
            ? "דפדפן עם Filter+: אתר הסרטונים מושמע בלי וידאו, התמונה בכלי ה-AI מוסתרת, ואתר שאינו ברשימה אינו נפתח"
            : "דפדפן בלי סינון: סרטונים מומלצים, תמונות בכלי AI, ואתר לא מוכר עם חלונות קופצים"
        }
      >
        <div className="lp-sim-bar" aria-hidden="true">
          <span className="lp-sim-dots"><i /><i /><i /></span>

          <span className="lp-sim-url">
            <Icon name={clean ? "shield" : "wifi"} size={14} />
            <span className="lp-sim-a">חיבור פתוח, בלי סינון</span>
            <span className="lp-sim-b">מוגן על ידי Filter+‎</span>
          </span>
        </div>

        <div className="lp-sim-grid" aria-hidden="true">
          {/* אתר סרטונים */}
          <div className="lp-pane">
            <div className="lp-pane-head">אתר סרטונים</div>

            <div className="lp-pane-body">
              <div className="lp-sim-a lp-thumbs">
                <i className="t1"><Icon name="play" size={16} /></i>
                <i className="t2"><Icon name="play" size={16} /></i>
                <i className="t3"><Icon name="play" size={16} /></i>
                <i className="t4"><Icon name="play" size={16} /></i>
                <span className="lp-noise-tag">מומלץ בשבילך</span>
              </div>

              <div className="lp-sim-b lp-tracks">
                <div><Icon name="audio" size={15} /><span className="bar w70" /></div>
                <div><Icon name="audio" size={15} /><span className="bar w50" /></div>
                <div><Icon name="audio" size={15} /><span className="bar w60" /></div>
                <span className="lp-calm-tag">שמע בלבד</span>
              </div>
            </div>
          </div>

          {/* כלי AI */}
          <div className="lp-pane">
            <div className="lp-pane-head">כלי AI</div>

            <div className="lp-pane-body">
              <div className="lp-sim-a lp-chat">
                <span className="bubble me"><span className="bar w60" /></span>
                <span className="bubble">
                  <i className="pic" />
                  <span className="bar w70" />
                  <span className="bar w50" />
                </span>
              </div>

              <div className="lp-sim-b lp-chat">
                <span className="bubble me"><span className="bar w60" /></span>
                <span className="bubble">
                  <i className="pic hidden">התמונה הוסתרה</i>
                  <span className="bar w70" />
                  <span className="bar w50 blur" />
                </span>
              </div>
            </div>
          </div>

          {/* אתר שאינו ברשימה */}
          <div className="lp-pane">
            <div className="lp-pane-head">אתר לא מוכר</div>

            <div className="lp-pane-body">
              <div className="lp-sim-a lp-popups">
                <span className="bar w70" />
                <span className="bar w50" />
                <span className="bar w60" />
                <b className="pop p1">זכית בפרס!</b>
                <b className="pop p2">הורדה חינם</b>
              </div>

              <div className="lp-sim-b lp-held">
                <span className="lp-held-mark"><Icon name="shield" size={22} /></span>
                <span>האתר אינו ברשימה שאישרתם</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <p className="lp-sim-caption" aria-live="polite">
        {clean
          ? "אותם כלים, בלי הרעש: יוטיוב לשמיעה בלבד, כלי AI בלי תמונות, ורק אתרים שאישרתם"
          : "הכול פתוח: סרטונים מומלצים, תמונות בכלי AI, ואתרים לא מוכרים עם חלונות קופצים"}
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
          <h2 className="lp-gap-title">{gap.tagline}</h2>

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

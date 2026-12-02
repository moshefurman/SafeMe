import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { FAQ } from "../data/faq";
import { motionReduced } from "../components/A11yMenu";
import { Logo } from "../components/Logo";
import { AiDemo, HeroMock, TrusteeDemo } from "../components/LandingDemos";
import "../landing.css";

/**
 * דף הנחיתה.
 *
 * הלוח הפותח מציג כותרת אחת לשני השימושים מול הדמיה של המוצר,
 * ומתחתיהן שני טורים: משרד ובית. מי שנכנס צריך לראות מיד שהמוצר
 * מיועד גם לו.
 *
 * הלוחות מתחלפים בין רקע כהה לבהיר (lp-dark, lp-light, lp-white),
 * והצבעים של כל לוח מגיעים מהטוקנים שהמחלקה הזו קובעת.
 *
 * הדף אינו נגלל למטה אלא הצידה: כל מקטע הוא לוח בגובה המסך המלא,
 * והמעבר ביניהם הוא גלילה אופקית שנעצרת על כל לוח. שורת התוויות
 * שמעל היא גם הניווט וגם מד המיקום.
 */

/*
 * רק ספקים שהזיהוי שלהם נמדד מול מחשב מסונן אמיתי.
 *
 * אתרוג נוספה אחרי שכללי הזיהוי שלה נמדדו על קו של אתרוג
 * (29.11.2026). לנתיב עדיין אין כללים: מחשב שמחובר דרכה היה מדווח
 * "אינו מסונן". שם ברשימה הזו הוא הבטחה.
 */
const WORKPLACES = ["משרדים", "ארגונים", "בתי תוכנה", "סביבות מאובטחות"];

/** הלוחות לפי הסדר, והתווית של כל אחד בסרגל. */
const PANELS = [
  // המסך הפותח: לוח בלי לשונית בסרגל, מגיעים אליו מהלוגו
  { id: "lp-hero", label: "Filter+‎" },
  { id: "lp-gap", label: "הבעיה" },
  { id: "lp-what", label: "הפתרון" },
  { id: "lp-how", label: "איך זה עובד" },
  { id: "lp-faq", label: "שאלות ותשובות" },
  { id: "lp-pricing", label: "מחירון" },
  { id: "lp-contact", label: "יצירת קשר" },
] as const;

/**
 * לוח "הבעיה": שני קהלים, ולכל אחד טור של בעיות נפוצות מול טור של
 * מה ש-Filter+ עושה במקומן. כל שורה היא זוג, בעיה והמענה שלה.
 *
 * כמו בשאלות ותשובות, כל מענה כאן הוא הבטחה: הוא מנוסח לפי מה
 * שהמוצר עושה בפועל, ובאותן מילים שבלוח "הפתרון".
 */
const GAPS = [
  {
    icon: "office",
    title: "סינון לעבודה ולארגון",
    tagline: "סינון רגיל לא נכנס לכל משרד.",
    rows: [
      ["מתקין תעודת אבטחה ומפענח תעבורה מוצפנת", "פועל על המחשב עצמו, בלי תעודה ובלי יירוט"],
      ["הגלישה עוברת דרך שרת של הספק", "הגלישה נשארת ישירה, במהירות מלאה"],
      ["לרוב תלוי ברשת: רשת אחרת, ואין סינון", "ההגנה הולכת עם המחשב לכל רשת"],
      ["נשבר בשדרוג תשתית, בלי שאיש יודע", "מדווח כשמשהו משתנה או כשמנסים לעקוף"],
      ["כלי AI ויוטיוב: הכול פתוח, או הכול חסום", "כלי AI בלי תמונות, ויוטיוב לשמיעה בלבד"],
    ],
  },
  {
    icon: "home",
    title: "סינון לבית ולמשפחה",
    tagline: "גם סינון טוב אפשר לעקוף.",
    rows: [
      ["אפשר להתחבר לרשת אחרת, שאינה מסוננת", "הסינון על המחשב עצמו, בלי תלות ברשת"],
      ["נקודה חמה מהטלפון או סטיק סלולרי, וגולשים חופשי", "רשת חדשה ממתינה לאישור שלכם"],
      ["גלישה בלי הגבלת שעות", "שעות גלישה מוגדרות לכל מחשב"],
      ["עקיפה דרך VPN ותוכנות עקיפה", "אפשר לחסום VPN ותוכנות עקיפה"],
      ["יוטיוב וכלי AI: הכול פתוח, או הכול חסום", "יוטיוב לשמיעה בלבד, וכלי AI בלי תמונות"],
    ],
  },
] as const;

/** סימן קטן לראש טור: משולש אזהרה לבעיות, עיגול עם וי לפתרון. */
function Mark({ kind }: { kind: "bad" | "good" }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === "bad" ? (
        <>
          <path d="M12 4 21 19.5H3Z" />
          <path d="M12 10v4.5" />
          <path d="M12 17.2v.1" />
        </>
      ) : (
        <>
          <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z" />
          <path d="M8 12.4l2.7 2.7L16 9.6" />
        </>
      )}
    </svg>
  );
}

/**
 * אייקוני קו, בסגנון הלוגו: קו אחיד, קצוות מעוגלים, בלי מילוי.
 *
 * מסלולים מוטמעים ולא ספריית אייקונים: יש כאן פחות מתריסר, וספרייה
 * שלמה בשבילם הייתה תלות בלי תמורה. הצבע מגיע מ-currentColor,
 * כך שהמסגרת שסביבם קובעת אותו.
 */
const ICONS = {
  // רשימה עם סימוני וי
  list: ["M4 6.5l1.6 1.6L8.4 5", "M4 12.5l1.6 1.6 2.8-3.1", "M4 18.5l1.6 1.6 2.8-3.1", "M12 7h8", "M12 13h8", "M12 19h5"],
  // בועת שיחה עם ניצוץ
  ai: ["M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12Z", "M12 8.2l.9 2.4 2.4.9-2.4.9-.9 2.4-.9-2.4-2.4-.9 2.4-.9Z"],
  // אוזניות
  audio: ["M4 14v-2a8 8 0 0 1 16 0v2", "M4 14h3v5H5.5A1.5 1.5 0 0 1 4 17.5Z", "M20 14h-3v5h1.5a1.5 1.5 0 0 0 1.5-1.5Z"],
  // שעון
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M12 7v5l3.2 2"],
  // מסך עם שורות
  manage: ["M3 5h18v11H3Z", "M9 20h6", "M12 16v4", "M7 9h5", "M7 12h8"],
  // מנעול
  lock: ["M6 11h12v9H6Z", "M8.5 11V8a3.5 3.5 0 0 1 7 0v3", "M12 14.5v2"],
  // בניין
  office: ["M5 21V4h10v17", "M15 9h4v12", "M3 21h18", "M8.5 8h3", "M8.5 12h3", "M8.5 16h3"],
  // סוגריים של קוד
  code: ["M8 7l-5 5 5 5", "M16 7l5 5-5 5", "M13.5 5l-3 14"],
  // בית
  home: ["M3 11.5 12 4l9 7.5", "M5.5 10v10h13V10", "M10 20v-5.5h4V20"],
} as const;

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <span className="lp-icon" aria-hidden="true">
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {ICONS[name].map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    </span>
  );
}

/** העדפת המערכת, או "עצירת תנועה" בתפריט הנגישות. */
/** משך המעבר בין לוחות, באלפיות שנייה */
const SCROLL_MS = 320;

function prefersReducedMotion() {
  return motionReduced();
}

/**
 * חץ הניווט.
 *
 * מסלול SVG ולא התו ‹ או ›.
 *
 * לתווים האלה יש תכונת Bidi_Mirrored, כלומר הדפדפן הופך אותם
 * בהקשר ימין-לשמאל. החץ שנכתב "אחורה" הוצג בפועל כשהוא מצביע
 * קדימה, ושני הכפתורים נראו זהים ומצביעים לאותו כיוון. ל-SVG
 * אין את ההתנהגות הזו.
 */
function Chevron({ back }: { back: boolean }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={back ? "M5 15 L12 8 L19 15" : "M5 9 L12 16 L19 9"} />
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
  const [active, setActive] = useState(0);

  const deckRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const scrollAnim = useRef(0);
  const jumping = useRef(false);

  const goTo = useCallback((index: number) => {
    const deck = deckRef.current;
    if (!deck) return;

    const target = Math.max(0, Math.min(PANELS.length - 1, index));
    const panel = deck.children[target] as HTMLElement | undefined;
    if (!panel) return;

    setActive(target);

    /*
     * קפיצה למקטע: מלשונית, מחץ או ממקש. הנפשה משלנו ולא
     * behavior: "smooth", כי משך הגלילה החלקה של הדפדפן אינו ניתן
     * לקביעה, ועל מרחק של כמה מסכים הוא הרגיש איטי.
     */
    window.cancelAnimationFrame(scrollAnim.current);

    const from = deck.scrollTop;
    const to = Math.min(
      deck.scrollHeight - deck.clientHeight,
      from + panel.getBoundingClientRect().top - deck.getBoundingClientRect().top,
    );

    if (prefersReducedMotion() || Math.abs(to - from) < 2) {
      jumping.current = false;
      deck.scrollTop = to;
      return;
    }

    jumping.current = true;

    /*
     * נקודת ההתחלה נלקחת מהפריים הראשון ולא מ-performance.now(). חותמת
     * הזמן של פריים היא תחילת הפריים, והיא יכולה להיות מוקדמת מרגע
     * הקריאה. הזמן יצא אז שלילי, והדף קפץ כמה פיקסלים אחורה לפני שזז.
     */
    let started = -1;

    function step(now: number) {
      if (started < 0) started = now;

      const t = Math.min(1, (now - started) / SCROLL_MS);
      const eased = 1 - Math.pow(1 - t, 3);

      deck!.scrollTop = from + (to - from) * eased;

      if (t < 1) {
        scrollAnim.current = window.requestAnimationFrame(step);
      } else {
        jumping.current = false;
      }
    }

    scrollAnim.current = window.requestAnimationFrame(step);
  }, []);

  useEffect(() => () => window.cancelAnimationFrame(scrollAnim.current), []);

  /**
   * סנכרון הלשונית הפעילה עם המקטע שנמצא מול העיניים.
   *
   * הגלגלת קופצת מקטע מקטע (ראה למטה), אבל מגע ופס הגלילה גוללים
   * ברצף, ולכן הלשונית מתעדכנת גם תוך כדי תנועה: פעיל הוא המקטע
   * שמכסה את הקו שבשליש העליון של המסך. בזמן קפיצה העדכון מושהה,
   * אחרת הלשונית הייתה מהבהבת על כל מקטע שחולפים על פניו.
   *
   * מגע באמצע קפיצה מבטל אותה: המשתמש לקח את ההגה.
   */
  useEffect(() => {
    const deck = deckRef.current;
    if (!deck) return;

    let frame = 0;

    function sync() {
      frame = 0;

      const deck = deckRef.current;
      if (!deck || jumping.current) return;

      const box = deck.getBoundingClientRect();

      const line = box.top + box.height / 3;
      let current = 0;

      for (let i = 0; i < deck.children.length; i += 1) {
        if (deck.children[i]!.getBoundingClientRect().top <= line) current = i;
      }

      // בתחתית הדף המקטע האחרון פעיל גם אם הוא קצר מכדי להגיע לקו
      if (deck.scrollHeight - deck.clientHeight - deck.scrollTop < 2) {
        current = deck.children.length - 1;
      }

      setActive(current);
    }

    function onScroll() {
      if (!frame) frame = window.requestAnimationFrame(sync);
    }

    function takeOver() {
      if (!jumping.current) return;

      window.cancelAnimationFrame(scrollAnim.current);
      jumping.current = false;
    }

    deck.addEventListener("scroll", onScroll, { passive: true });
    deck.addEventListener("touchstart", takeOver, { passive: true });

    return () => {
      deck.removeEventListener("scroll", onScroll);
      deck.removeEventListener("touchstart", takeOver);
      window.cancelAnimationFrame(frame);
    };
  }, []);

  /*
   * מקלדת. חץ למטה ו-PageDown עוברים למקטע הבא, חץ למעלה ו-PageUp
   * לקודם. חץ שמאלה וימינה הולכים עם סרגל הלשוניות: ב-RTL הבאה משמאל.
   */
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;

      const key = event.key;

      if (key === "ArrowDown" || key === "PageDown" || key === "ArrowLeft") goTo(active + 1);
      else if (key === "ArrowUp" || key === "PageUp" || key === "ArrowRight") goTo(active - 1);
      else if (key === "Home") goTo(0);
      else if (key === "End") goTo(PANELS.length - 1);
      else return;

      event.preventDefault();
    }

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, goTo]);

  /**
   * גלגלת העכבר קופצת מקטע מקטע: למטה לבא, למעלה לקודם.
   *
   * מקטע שגבוה מהמסך (שאלות ותשובות) נגלל קודם בתוך עצמו, ורק כשהגיעו
   * לקצה שלו בכיוון הגלילה הגלגלת מעבירה מקטע. הצעד האחרון לפני
   * הקצה נעצר בדיוק עליו, כדי שהמקטע השכן לא יציץ.
   *
   * אחרי קפיצה יש נעילה קצרה באורך ההנפשה. משטח מגע ממשיך לשלוח
   * אירועים קטנים של התנופה גם אחרי שהאצבע עזבה, ואלה מאריכים את
   * הנעילה כדי שתנועה אחת לא תדלג שני מקטעים. צעדי גלגלת של עכבר
   * גדולים ואינם מאריכים אותה: גלגול רצוף מדפדף מקטע אחרי מקטע בלי
   * להיתקע. הנעילה והמקטע הפעיל יושבים ב-ref, כי אפקט שרץ מחדש בכל
   * מעבר היה מאפס את הנעילה.
   */
  const activeRef = useRef(active);
  activeRef.current = active;

  const wheelLock = useRef(0);

  useEffect(() => {
    const deck = deckRef.current;
    if (!deck) return;

    function onWheel(event: WheelEvent) {
      // זום בדפדפן, או החלקה אופקית במשטח מגע, שאינה מעבירה מקטע
      if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;

      const deck = deckRef.current;
      const panel = deck?.children[activeRef.current] as HTMLElement | undefined;
      if (!deck || !panel) return;

      const down = event.deltaY > 0;
      const now = Date.now();

      if (!jumping.current) {
        const box = deck.getBoundingClientRect();
        const rect = panel.getBoundingClientRect();
        const room = down ? rect.bottom - box.bottom : box.top - rect.top;

        if (room > 1) {
          const delta = Math.abs(event.deltaY) * (event.deltaMode === 1 ? 40 : 1);

          // יש עוד לאן לגלול בתוך המקטע: הדפדפן גולל כרגיל
          if (room > delta) return;

          event.preventDefault();
          deck.scrollTop += down ? room : -room;
          wheelLock.current = now + 250;
          return;
        }
      }

      event.preventDefault();

      if (now < wheelLock.current) {
        if (Math.abs(event.deltaY) < 50) {
          wheelLock.current = Math.max(wheelLock.current, now + 120);
        }

        return;
      }

      if (Math.abs(event.deltaY) < 8) return;

      wheelLock.current = now + SCROLL_MS + 60;
      goTo(activeRef.current + (down ? 1 : -1));
    }

    deck.addEventListener("wheel", onWheel, { passive: false });
    return () => deck.removeEventListener("wheel", onWheel);
  }, [goTo]);

  /* תווית שיצאה מגבולות הסרגל נגררת בחזרה אל תוך התצוגה */
  useEffect(() => {
    const tab = tabsRef.current?.querySelector<HTMLElement>(`[data-tab="${active}"]`);

    tab?.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      inline: "center",
      block: "nearest",
    });
  }, [active]);

  return (
    <div className="lp">
      {/* ─────────────────────────────────────────── סרגל עליון */}

      <nav className="lp-nav">
        <button className="lp-brand" onClick={() => goTo(0)} aria-label="Filter+ — לראש הדף">
          <Logo size={22} />
          Filter+‎
        </button>

        <div className="lp-tabs" role="tablist" aria-label="מקטעי הדף" ref={tabsRef}>
          {/*
            למסך הפותח אין לשונית: הלוגו שלצד הסרגל מחזיר אליו, כמו בכל
            אתר. המספור נשאר לפי הלוחות, ולכן מדלגים ולא חותכים את המערך.
          */}
          {PANELS.map((panel, index) => index === 0 ? null : (
            <button
              key={panel.id}
              className="lp-tab"
              role="tab"
              data-tab={index}
              aria-selected={index === active}
              aria-controls={panel.id}
              onClick={() => goTo(index)}
            >
              {panel.label}
            </button>
          ))}
        </div>

        {/*
          שני כפתורים ולא אחד. "כניסה" לבדה לא אמרה למי שעוד אין לו
          חשבון לאן ללכת, ומי שיש לו חשבון חיפש אותה בין כפתורי הניסיון.
        */}
        <div className="lp-nav-actions">
          <button className="lp-btn lp-nav-login" onClick={onLogin}>
            אזור אישי
          </button>

          <button className="lp-btn primary lp-nav-login" onClick={onStart}>
            פתיחת חשבון
          </button>
        </div>
      </nav>

      {/* ────────────────────────────────────── סיפון הלוחות */}

      <div className="lp-deck" id="main" role="main" tabIndex={-1} ref={deckRef}>
        {/* ─────────────────────────────────────────── גיבור */}

        <section
          className="lp-panel lp-dark"
          id="lp-hero"
          role="tabpanel"
          data-panel={0}
          aria-label={PANELS[0].label}
        >
          <div className="lp-inner lp-hero">
            {/* הטקסט ראשון במסמך, ולכן ב-RTL הוא מימין וההדמיה משמאל */}
            <div className="lp-hero-top">
              <div className="lp-hero-text">
                {/*
                  * שתי שורות נפרדות ולא <br> בתוך כותרת אחת: שבירה ידנית
                  * בעברית מייצרת שורה יתומה ברוחבי מסך מסוימים. הנקודה
                  * בתוך ה-em: ב-RTL פיסוק שמחוץ להדגשה מתנתק ממנה.
                  */}
                <h1 className="lp-h1">
                  <span className="lp-h1-line">הסטנדרט החדש של סינון האינטרנט</span>
                  <span className="lp-h1-line">
                    <em>הגנה מתקדמת בכל סביבת גלישה.</em>
                  </span>
                </h1>

                <div className="lp-cta-row">
                  <button className="lp-btn primary" onClick={onStart}>
                    פתיחת חשבון
                  </button>

                  <span className="lp-trial">30 יום ניסיון · ללא כרטיס אשראי</span>
                </div>
              </div>

              <HeroMock />
            </div>

            <div className="lp-open-grid">
              <article className="lp-open-card">
                <h2 className="lp-open-title">
                  <span className="lp-h1-line">סינון אינטרנט למשרד,</span>
                  <span className="lp-h1-line"><em>בלי לגעת באבטחת המידע.</em></span>
                </h2>

                <p className="lp-lead">
                  Filter+‎ מסנן מחשבים שאי אפשר להתקין בהם סינון רגיל. הוא פועל על
                  המחשב עצמו: בלי תעודת אבטחה, בלי לפענח תעבורה מוצפנת ובלי
                  להעביר את הגלישה דרך שרת חיצוני — בדיוק הדברים שבגללם ארגונים
                  דוחים סינון רגיל.
                </p>

                <p className="lp-fit">
                  <span className="lp-fit-label">מתאים ל:</span> {WORKPLACES.join(", ")}
                </p>
              </article>

              <article className="lp-open-card">
                <h2 className="lp-open-title">
                  <span className="lp-h1-line">סינון אינטרנט לבית,</span>
                  <span className="lp-h1-line"><em>בלי להשאיר פתח לעקיפה.</em></span>
                </h2>

                <p className="lp-lead">
                  Filter+‎ שומר שהסינון במחשב יישאר פעיל בכל רשת: בבית, בנקודה
                  חמה מהטלפון או ברשת ציבורית. הוא יושב על המחשב עצמו, בודק
                  שהגלישה עוברת דרך ספק הסינון שלכם, ומתריע או חוסם כשמנסים
                  לעקוף אותו.
                </p>

                <p className="lp-fit">
                  <span className="lp-fit-label">מתאים ל:</span> מחשב ביתי המתחבר לרשתות חיצוניות
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* ────────────────────────────────── מה הבעיה בעצם */}

        <section
          className="lp-panel lp-dark"
          id="lp-gap"
          role="tabpanel"
          data-panel={1}
          aria-label={PANELS[1].label}
        >
          <div className="lp-inner">
            <div className="lp-kicker">הבעיה</div>

            {/*
              שני טורים, בהמשך לחלוקה של המסך הפותח: עבודה מימין ובית
              משמאל. טבלה ולא שתי רשימות, כי כל שורה היא זוג של בעיה
              והמענה שלה, וקורא מסך צריך לקרוא אותן יחד.
            */}
            <div className="lp-gaps">
              {GAPS.map((gap) => (
                <article className="lp-gap-card" key={gap.title}>
                  <header className="lp-gap-head">
                    <Icon name={gap.icon} />

                    <div>
                      <h2 className="lp-gap-title">{gap.title}</h2>
                      <p className="lp-gap-tagline">{gap.tagline}</p>
                    </div>
                  </header>

                  <table className="lp-vs">
                    <thead>
                      <tr>
                        <th scope="col" className="bad">
                          <Mark kind="bad" />
                          הבעיות הנפוצות
                        </th>
                        <th scope="col" className="good">
                          <Mark kind="good" />
                          הפתרון: Filter+‎
                        </th>
                      </tr>
                    </thead>

                    <tbody>
                      {gap.rows.map(([problem, answer]) => (
                        <tr key={problem}>
                          <td>{problem}</td>
                          <td className="good">{answer}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* ───────────────────────────────────── מה מקבלים */}

        <section
          className="lp-panel lp-light"
          id="lp-what"
          role="tabpanel"
          data-panel={2}
          aria-label={PANELS[2].label}
        >
          <div className="lp-inner">
            <div className="lp-kicker">הפתרון</div>

            <h2 className="lp-h2">מה Filter+‎ עושה במחשב.</h2>

            {/*
              כל שורה כאן היא יכולת שקיימת בסוכן או בתוסף היום. מה שעוד
              לא נבנה — חסימת תמונות בכל האתרים, מסרונים, macOS — אינו
              מופיע, גם אם הוא בתוכנית.

              רשת לא שווה של תאים מעוגלים, ולא שש כרטיסיות זהות. התא
              של כלי ה-AI גדול מהשאר ומכיל הדמיה שאפשר להפעיל; "עמיד
              לעקיפה" הוא התא הכהה, כי הוא מה שמחזיק את כל השאר.
            */}
            <div className="lp-bento">
              <div className="lp-cell lp-cell-ai">
                <AiDemo />

                <h4>
                  <Icon name="ai" />
                  כלי בינה מלאכותית
                </h4>
                <p>
                  ב-ChatGPT, Copilot, Claude, Gemini ודומיהם: תמונות מוסתרות,
                  ותשובה שמכילה מילה שחסמתם מטושטשת.
                </p>
              </div>

              <div className="lp-cell lp-cell-wide">
                <h4>
                  <Icon name="list" />
                  רשימה לבנה
                </h4>
                <p>
                  המחשב פותח רק אתרים שאישרתם. מצב למידה אוסף את האתרים שהעבודה
                  צריכה, ואתם בוחרים מתוכם.
                </p>
              </div>

              <div className="lp-cell lp-cell-narrow">
                <h4>
                  <Icon name="audio" />
                  יוטיוב לשמיעה בלבד
                </h4>
                <p>
                  שמע בלי וידאו ובלי תמונות ממוזערות, ורשימת ערוצים שמוצגים
                  במלואם.
                </p>
              </div>

              <div className="lp-cell lp-cell-narrow">
                <h4>
                  <Icon name="clock" />
                  שעות ורשתות
                </h4>
                <p>
                  שעות גלישה מוגדרות, ואישור לכל רשת חדשה. נקודה חמה ו-Wi-Fi
                  ציבורי ממתינים לאישור שלכם.
                </p>
              </div>

              <div className="lp-cell lp-cell-wide">
                <h4>
                  <Icon name="manage" />
                  ניהול מרוכז
                </h4>
                <p>
                  כל המחשבים במסך אחד, קבוצות עם מדיניות משותפת, והתראה בדוא"ל
                  כשמשהו משתנה.
                </p>
              </div>

              <div className="lp-cell lp-cell-lock">
                <h4>
                  <Icon name="lock" />
                  עמיד לעקיפה
                </h4>
                <p>
                  אפשר לחסום VPN ותוכנות עקיפה, וכשסינון יוטיוב או AI פעיל גם
                  דפדפנים אחרים וחלון פרטי. הסרה רק עם קוד חד-פעמי.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ───────────────────────────────────── איך זה עובד */}

        <section
          className="lp-panel lp-white"
          id="lp-how"
          role="tabpanel"
          data-panel={3}
          aria-label={PANELS[3].label}
        >
          <div className="lp-inner">
            <div className="lp-kicker">איך זה עובד</div>

            <h2 className="lp-h2">שלושה שלבים, ואז זה פשוט רץ.</h2>

            {/*
              רשימה ממוספרת בלי מסגרות: המספר הגדול והקו שנמשך ממנו אל
              השלב הבא הם מה שמחבר את השלושה לתהליך אחד. המספר עצמו
              מוסתר מקורא מסך, כי הרשימה כבר ממספרת.
            */}
            <ol className="lp-steps">
              <li className="lp-step">
                <div className="lp-step-head" aria-hidden="true">
                  <span className="lp-step-num">01</span>
                  <i />
                </div>
                <h4>פותחים חשבון</h4>
                <p>
                  הרשמה קצרה, ומקבלים קובץ התקנה שמשויך לחשבון. אין צורך בכרטיס
                  אשראי במשך כל תקופת הניסיון.
                </p>
              </li>

              <li className="lp-step">
                <div className="lp-step-head" aria-hidden="true">
                  <span className="lp-step-num">02</span>
                  <i />
                </div>
                <h4>מתקינים על המחשב</h4>
                <p>
                  המתקין יודע לבד לאיזה חשבון להתחבר. תוך דקות המחשב מופיע במרכז
                  הניהול.
                </p>
              </li>

              <li className="lp-step">
                <div className="lp-step-head" aria-hidden="true">
                  <span className="lp-step-num">03</span>
                  <i />
                </div>
                <h4>בונים את הרשימה</h4>
                <p>
                  מפעילים מצב למידה ליום עבודה, מאשרים את האתרים שנאספו, ומפעילים
                  את הסינון.
                </p>
              </li>
            </ol>

            <p className="lp-fineprint">
              העדכונים מותקנים לבד, והסינון ממשיך לפעול גם כשאין קשר עם השרת.
            </p>

            {/*
              * העיקרון היה לוח נפרד. הוא חלק מהתשובה ל"איך זה עובד",
              * ולכן הוא יושב כאן, מתחת לשלבים, בגרסה קצרה.
              */}
            <div className="lp-principle">
              <h3 className="lp-h3">העיקרון: להחמיר — כן. להקל — לא לבד.</h3>

              <div className="lp-ratchet">
                <div className="lp-ratchet-side yes">
                  <div className="lp-ratchet-label">אפשר מיד</div>
                  <p className="lp-ratchet-text">
                    להוסיף חסימות, לצמצם את הרשימה, לנעול מחשב מרחוק, לחסום גלישה
                    בחיבור לא מסונן.
                  </p>
                </div>

                <div className="lp-ratchet-side no">
                  <div className="lp-ratchet-label">דורש אישור או ידיעה של הנאמן</div>
                  <p className="lp-ratchet-text">
                    להקל את ההגדרות, לאשר רשת, לבטל חסימה ולהסיר את התוכנה.
                    {/* שורה משלה: זה מקרה נפרד, ולא המשך של הרשימה שלפניו */}
                    <span className="lp-ratchet-line">
                      בחשבון בלי נאמן, בעל החשבון מאשר בסיסמה שלו.
                    </span>
                  </p>
                </div>
              </div>

              {/* אחרי הטקסט במסמך, ולצידו במסך: כך נראית בקשה אצל הנאמן */}
              <TrusteeDemo />
            </div>
          </div>
        </section>

        {/* ──────────────────────────────────────────── שאלות */}

        <section
          className="lp-panel lp-light"
          id="lp-faq"
          role="tabpanel"
          data-panel={4}
          aria-label={PANELS[4].label}
        >
          <div className="lp-inner">
            <h2 className="lp-kicker">שאלות ותשובות</h2>

            <Faq />
          </div>
        </section>

        {/* ─────────────────────────────────────────── מחירון */}

        <section
          className="lp-panel lp-dark"
          id="lp-pricing"
          role="tabpanel"
          data-panel={5}
          aria-label={PANELS[5].label}
        >
          <div className="lp-inner lp-pricing">
            <div className="lp-kicker">מחירון</div>

            <h2 className="lp-h2">מתחילים בחינם.</h2>

            <div className="lp-price-card">
              <div className="lp-price-name">מנוי ניסיון</div>
              <div className="lp-price-amount">30 יום חינם</div>

              <p>
                כל האפשרויות פתוחות, בלי כרטיס אשראי ובלי התחייבות.
              </p>

              <button className="lp-btn primary" onClick={onStart}>
                פתיחת חשבון
              </button>
            </div>
          </div>
        </section>

        {/* ──────────────────────────────────────── יצירת קשר */}

        <section
          className="lp-panel lp-white"
          id="lp-contact"
          role="tabpanel"
          data-panel={6}
          aria-label={PANELS[6].label}
        >
          <div className="lp-inner">
            <div className="lp-kicker">יצירת קשר</div>

            <h2 className="lp-h2">נשמח לשמוע מכם.</h2>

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
      </div>

      {/* ──────────────────────────────────── פס תחתון וחיצים */}

      <div className="lp-rail">
        <div className="lp-rail-dots" aria-hidden="true">
          {PANELS.map((panel, index) => (
            <i key={panel.id} className={index === active ? "on" : undefined} />
          ))}
        </div>

        <div className="lp-rail-spacer" />

        <nav className="lp-legal" aria-label="מסמכים">
          <a href="/accessibility.html">נגישות</a>
          <a href="/privacy.html">פרטיות</a>
          <a href="/terms.html">תנאים</a>
        </nav>

        {/* הלוח הקודם נמצא למעלה והבא למטה, והחיצים מצביעים בהתאם */}
        <button
          className="lp-arrow"
          onClick={() => goTo(active - 1)}
          disabled={active === 0}
          aria-label="הקודם"
        >
          <Chevron back />
        </button>

        <button
          className="lp-arrow"
          onClick={() => goTo(active + 1)}
          disabled={active === PANELS.length - 1}
          aria-label="הבא"
        >
          <Chevron back={false} />
        </button>
      </div>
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
        <h4>הפנייה נשלחה.</h4>
        <p>נחזור אליכם בדוא"ל בהקדם.</p>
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
 * שאלות ותשובות: שני טורים נפרדים, אחד לכל קטגוריה.
 *
 * הכלליות מימין והסינון ואבטחת המידע משמאל, כדי שיראו מיד שיש שני
 * סוגים. כל טור נגלל לבדו ומחזיק תשובה פתוחה משלו: פתיחה בטור אחד
 * לא מזיזה דבר בטור השני. בכל טור תשובה אחת פתוחה בכל רגע, כי
 * הלוח הוא מסך אחד בגובה קבוע.
 */
function Faq() {
  return (
    <div className="lp-faq">
      {FAQ.map((category) => <FaqColumn key={category.key} category={category} />)}
    </div>
  );
}

function FaqColumn({ category }: { category: (typeof FAQ)[number] }) {
  const [open, setOpen] = useState<string | null>(null);

  return (
        <section className="lp-faq-col" aria-labelledby={`faq-h-${category.key}`}>
          <h3 className="lp-faq-head" id={`faq-h-${category.key}`}>{category.label}</h3>

          <div className="lp-faq-list">
            {category.items.map((item, i) => {
              const id = `faq-${category.key}-${i}`;
              const isOpen = open === id;

              return (
                <div className={isOpen ? "lp-q open" : "lp-q"} key={item.q}>
                  <h4>
                    <button
                      aria-expanded={isOpen}
                      aria-controls={id}
                      onClick={() => setOpen(isOpen ? null : id)}
                    >
                      <span>{item.q}</span>

                      <svg
                        className="lp-q-mark"
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </button>
                  </h4>

                  {isOpen && (
                    /*
                     * לחיצה על התשובה סוגרת אותה. מי שגורר לסמן טקסט
                     * להעתקה לא רוצה שהיא תיסגר לו, ולכן בחירה פעילה
                     * עוצרת את הסגירה. במקלדת הכפתור שבשאלה עושה זאת.
                     */
                    <div
                      className="lp-a"
                      id={id}
                      role="region"
                      aria-label={item.q}
                      onClick={() => {
                        if (window.getSelection()?.toString()) return;
                        setOpen(null);
                      }}
                    >
                      {item.a.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
  );
}

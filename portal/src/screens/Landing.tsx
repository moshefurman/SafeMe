import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { FaqList } from "../components/FaqList";
import { HeroPulse } from "../components/HeroPulse";
import { HOME_FAQ } from "../data/faq";
import { motionReduced } from "../components/A11yMenu";
import { Logo } from "../components/Logo";
import "../landing.css";

/**
 * דף הנחיתה.
 *
 * הלוח הפותח מציג כותרת אחת לשני השימושים, ומתחתיה שני ריבועים:
 * משרד ובית. מי שנכנס צריך לראות מיד שהמוצר מיועד גם לו.
 *
 * הדף אינו נגלל למטה אלא הצידה: כל מקטע הוא לוח בגובה המסך המלא,
 * והמעבר ביניהם הוא גלילה אופקית שנעצרת על כל לוח. שורת התוויות
 * שמעל היא גם הניווט וגם מד המיקום.
 */

/** הלוחות לפי הסדר, והתווית של כל אחד בסרגל. */
const PANELS = [
  // המסך הפותח: לוח בלי לשונית בסרגל, מגיעים אליו מהלוגו
  { id: "lp-hero", label: "Filter+‎" },
  { id: "lp-gap", label: "הבעיה והפתרון" },
  { id: "lp-what", label: "איך זה עובד" },
  { id: "lp-faq", label: "שאלות ותשובות" },
  { id: "lp-pricing", label: "מחירון" },
  { id: "lp-contact", label: "יצירת קשר" },
] as const;

/**
 * לוח "הבעיה והפתרון": שני קהלים, ולכל אחד לשונית משלו. בכל לשונית
 * חמש שורות, ובכל שורה בעיה נפוצה ומה ש-Filter+ עושה במקומה.
 *
 * כמו בשאלות ותשובות, כל מענה כאן הוא הבטחה: הוא מנוסח לפי מה
 * שהמוצר עושה בפועל, ובאותן מילים שבלוח "איך זה עובד".
 */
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

  /*
   * במסך צר הלשוניות אינן נכנסות בשורה: חמש תוויות ברוחב 375 נחתכו
   * אחרי השלישית, ושורה שנייה בשבילן לקחה רבע מסך. שם הן נפתחות
   * כתפריט מכפתור אחד. במסך רחב הכפתור מוסתר והמצב הזה אינו משפיע.
   */
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (!menuOpen) return;

    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setMenuOpen(false);
    }

    function onPointer(event: PointerEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".lp-tabs, .lp-menu-btn")) return;

      setMenuOpen(false);
    }

    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);

    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, [menuOpen]);

  // המחירון נטען מהשרת. עד שהגיע, או אם לא הגיע, המחירים פשוט אינם מוצגים
  const [plans, setPlans] = useState<PublicPlan[]>([]);

  useEffect(() => {
    api.get<{ plans: PublicPlan[] }>("/api/public/v1/plans")
      .then((r) => setPlans(r.plans ?? []))
      .catch(() => undefined);
  }, []);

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

        <button
          className="lp-menu-btn"
          aria-label="תפריט"
          aria-expanded={menuOpen}
          aria-controls="lp-tabs"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d={menuOpen ? "M6 6 L18 18 M18 6 L6 18" : "M4 7 H20 M4 12 H20 M4 17 H20"} />
          </svg>
        </button>

        <div
          className={menuOpen ? "lp-tabs open" : "lp-tabs"}
          id="lp-tabs"
          role="tablist"
          aria-label="מקטעי הדף"
          ref={tabsRef}
        >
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
              onClick={() => {
                setMenuOpen(false);
                goTo(index);
              }}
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
          className="lp-panel"
          id="lp-hero"
          role="tabpanel"
          data-panel={0}
          aria-label={PANELS[0].label}
        >
          {/* מידע שעובר בקווי הרשת שברקע, ו-Filter+ שמסנן אותו */}
          <HeroPulse />

          <div className="lp-inner lp-open">
            <div className="lp-hero-head">
              {/*
                * הלוגו מעל הכותרת. הכותרת אומרת מה המוצר עושה, והשם,
                * באנגלית ובעברית, נמצא כאן כטקסט ולא כתמונה.
                */}
              <p className="lp-hero-logo">
                <img src="/logo-mark.svg" alt="" aria-hidden="true" width={72} height={72} />
                <span className="lp-hero-word">
                  <b>Filter+</b>
                  <span lang="he">פילטר פלוס</span>
                </span>
              </p>

              {/*
                * שתי שורות נפרדות ולא <br> בתוך כותרת אחת: שבירה ידנית
                * בעברית מייצרת שורה יתומה ברוחבי מסך מסוימים.
                */}
              <h1 className="lp-h1">
                <span className="lp-h1-line">סינון אינטרנט למחשבי Windows</span>{" "}
                <span className="lp-h1-line">
                  <em>הגנה מתקדמת בכל סביבת גלישה</em>
                </span>
              </h1>
            </div>

            <div className="lp-open-grid">
              <article className="lp-open-card">
                <h2 className="lp-open-title">
                  <span className="lp-h1-line">סינון אינטרנט למשרד,</span>
                  <span className="lp-h1-line"><em>מבלי לפגוע באבטחת המידע</em></span>
                </h2>

                <p className="lp-lead">
                  Filter+‎ מסנן מחשבים שאי אפשר להתקין בהם סינון רגיל. הוא פועל על
                  המחשב עצמו: בלי תעודת אבטחה, בלי לפענח תעבורה מוצפנת ובלי
                  להעביר את הגלישה דרך שרת חיצוני — בדיוק הדברים שבגללם ארגונים
                  דוחים סינון רגיל.
                </p>
              </article>

              <article className="lp-open-card">
                <h2 className="lp-open-title">
                  <span className="lp-h1-line">סינון אינטרנט לבית,</span>
                  <span className="lp-h1-line"><em>בלי להשאיר פתח לעקיפה</em></span>
                </h2>

                <p className="lp-lead">
                  Filter+‎ שומר שהסינון במחשב יישאר פעיל בכל רשת: בבית, בנקודה
                  חמה מהטלפון או ברשת ציבורית. הוא יושב על המחשב עצמו, בודק
                  שהגלישה עוברת דרך ספק הסינון שלכם, ומתריע או חוסם כשמנסים
                  לעקוף אותו.
                </p>
              </article>
            </div>

            <div className="lp-open-cta">
              <p className="lp-open-trial">30 יום ניסיון ללא כרטיס אשראי</p>

              <button className="lp-btn primary" onClick={onStart}>
                להצטרפות עכשיו
              </button>
            </div>
          </div>
        </section>

        {/* ────────────────────────────────── מה הבעיה בעצם */}

        <section
          className="lp-panel"
          id="lp-gap"
          role="tabpanel"
          data-panel={1}
          aria-label={PANELS[1].label}
        >
          <div className="lp-inner">
            <div className="lp-kicker">הבעיה והפתרון</div>

            {/* שתי לשוניות, בהמשך לחלוקה של המסך הפותח: עבודה ובית */}
            <GapTabs />
          </div>
        </section>

        {/* ───────────────────────────────────── מה מקבלים */}

        <section
          className="lp-panel"
          id="lp-what"
          role="tabpanel"
          data-panel={2}
          aria-label={PANELS[2].label}
        >
          <div className="lp-inner">
            <div className="lp-kicker">איך זה עובד</div>

            <h2 className="lp-h2">העיקרון: להחמיר — כן. להקל — לא לבד</h2>

            {/* שתי שורות טקסט ולא שני ריבועים: מה אפשר לבד, ומה דורש אישור */}
            <div className="lp-rule">
              <p>
                <b>אפשר מיד:</b> להוסיף חסימות, לצמצם את הרשימה, לנעול
                מחשב מרחוק, לחסום גלישה בחיבור לא מסונן.
              </p>

              <p>
                <b>דורש אישור או ידיעה של הנאמן:</b> להקל את ההגדרות,
                לאשר רשת, לבטל חסימה ולהסיר את התוכנה. בחשבון בלי נאמן, בעל החשבון
                מאשר בסיסמה שלו.
              </p>
            </div>

            {/*
              כל שורה כאן היא יכולת שקיימת בסוכן או בתוסף היום. מה שעוד
              לא נבנה — חסימת תמונות בכל האתרים, מסרונים, macOS — אינו
              מופיע, גם אם הוא בתוכנית.
            */}
            <div className="lp-grid-3 lp-features">
              <div className="lp-card">
                <h3 className="lp-feature-title">
                  רשימה לבנה
                </h3>
                <p>
                  המחשב פותח רק אתרים שאישרתם. מצב למידה אוסף את האתרים שהעבודה
                  צריכה, ואתם בוחרים מתוכם.
                </p>
              </div>

              <div className="lp-card">
                <h3 className="lp-feature-title">
                  כלי בינה מלאכותית
                </h3>
                <p>
                  ב-ChatGPT, Copilot, Claude, Gemini ודומיהם: תמונות מוסתרות,
                  ותשובה שמכילה מילה שחסמתם מטושטשת.
                </p>
              </div>

              <div className="lp-card">
                <h3 className="lp-feature-title">
                  יוטיוב לשמיעה בלבד
                </h3>
                <p>
                  שמע בלי וידאו ובלי תמונות ממוזערות, ורשימת ערוצים שמוצגים
                  במלואם.
                </p>
              </div>

              <div className="lp-card">
                <h3 className="lp-feature-title">
                  שעות ורשתות
                </h3>
                <p>
                  שעות גלישה מוגדרות, ואישור לכל רשת חדשה. נקודה חמה ו-Wi-Fi
                  ציבורי ממתינים לאישור שלכם.
                </p>
              </div>

              <div className="lp-card">
                <h3 className="lp-feature-title">
                  ניהול מרוכז
                </h3>
                <p>
                  כל המחשבים במסך אחד, קבוצות עם מדיניות משותפת, והתראה בדוא"ל
                  כשמשהו משתנה.
                </p>
              </div>

              <div className="lp-card">
                <h3 className="lp-feature-title">
                  עמיד לעקיפה
                </h3>
                <p>
                  אפשר לחסום VPN ותוכנות עקיפה, וכשסינון יוטיוב או AI פעיל גם
                  דפדפנים אחרים וחלון פרטי. הסרה רק עם קוד חד-פעמי.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ──────────────────────────────────────────── שאלות */}

        <section
          className="lp-panel"
          id="lp-faq"
          role="tabpanel"
          data-panel={3}
          aria-label={PANELS[3].label}
        >
          <div className="lp-inner">
            <h2 className="lp-kicker">שאלות ותשובות</h2>

            {/* רק השאלות החשובות, בטור אחד. הרשימה המלאה באזור האישי */}
            <div className="lp-faq-home">
              <FaqList items={HOME_FAQ} idPrefix="faq-home" level="h3" />
            </div>
          </div>
        </section>

        {/* ─────────────────────────────────────────── מחירון */}

        <section
          className="lp-panel"
          id="lp-pricing"
          role="tabpanel"
          data-panel={4}
          aria-label={PANELS[4].label}
        >
          <div className="lp-inner lp-pricing">
            <div className="lp-kicker">מחירון</div>

            <h2 className="lp-h2">מתחילים בחינם</h2>

            <div className={plans.length > 0 ? "lp-price-card with-plans" : "lp-price-card"}>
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

            {/* השלבים היו לוח נפרד ("איך זה עובד"); הם יושבים כאן, מתחת למנוי */}
            <h3 className="lp-h3 lp-steps-head">3 שלבים, וזה פשוט רץ</h3>

            <div className="lp-grid-3 lp-steps">
              <div className="lp-card">
                <div className="lp-step-num">01</div>
                <h4>פותחים חשבון</h4>
                <p>
                  הרשמה קצרה, ומקבלים קובץ התקנה שמשויך לחשבון. אין צורך בכרטיס
                  אשראי במשך כל תקופת הניסיון.
                </p>
              </div>

              <div className="lp-card">
                <div className="lp-step-num">02</div>
                <h4>מתקינים על המחשב</h4>
                <p>
                  המתקין יודע לבד לאיזה חשבון להתחבר. תוך דקות המחשב מופיע במרכז
                  הניהול.
                </p>
              </div>

              <div className="lp-card">
                <div className="lp-step-num">03</div>
                <h4>בונים את הרשימה</h4>
                <p>
                  מפעילים מצב למידה ליום עבודה, מאשרים את האתרים שנאספו, ומפעילים
                  את הסינון.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ──────────────────────────────────────── יצירת קשר */}

        <section
          className="lp-panel"
          id="lp-contact"
          role="tabpanel"
          data-panel={5}
          aria-label={PANELS[5].label}
        >
          <div className="lp-inner">
            <div className="lp-kicker">יצירת קשר</div>

            <h2 className="lp-h2">נשמח לשמוע מכם</h2>

            <p className="lp-contact-lead">יש לכם שאלות או רעיונות לשיפור? כתבו לנו</p>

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
        <h3>הפנייה נשלחה</h3>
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

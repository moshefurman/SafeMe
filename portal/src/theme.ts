import { useEffect, useState } from "react";
import { api } from "./api";

/*
 * תצוגה כהה או בהירה.
 *
 * הבחירה היא מאפיין אחד על <html>‏ (data-theme), וה-CSS עושה את השאר:
 * styles.css מגדיר את אותם משתני צבע פעמיים. הכהה היא ברירת המחדל,
 * ולכן רק "light" נכתב בפועל.
 *
 * ── איפה הבחירה נשמרת ───────────────────────────────────────
 *
 * בשני מקומות, ולכל אחד תפקיד:
 *
 * עוגייה (filterplus_theme, לשנה). היא מה שנקרא לפני הציור הראשון,
 * בסקריפט שבראש index.html ובדפי המסמכים, ולכן אין הבזק של התצוגה
 * הלא נכונה בטעינה. היא גם כל מה שיש למבקר שאינו מחובר. עוגייה ולא
 * localStorage, כי היא משותפת לאתר ולכתובת הניהול (admin.), שהם שני
 * מקורות נפרדים מבחינת האחסון המקומי.
 *
 * חשבון המשתמש (users.theme). מי שמחובר מקבל את הבחירה שלו בכל
 * מחשב ובכל דפדפן. בכניסה החשבון גובר על העוגייה; אם בחשבון עוד
 * לא נבחר דבר, מה שנבחר בדפדפן הזה נשמר אליו.
 *
 * אותו שם עוגייה ואותה קריאה נמצאים גם ב-index.html, ב-public/a11y.js
 * וב-public/404.html. שינוי כאן מחייב שינוי שם.
 */

export type Theme = "dark" | "light";

/** האירוע שמודיע שהתצוגה התחלפה (למשל לציור שעל הקנבס בדף הבית). */
export const THEME_EVENT = "filterplus-theme";

const COOKIE = "filterplus_theme";
const SITE = "filterplus.co.il";

/** צבע סרגל הדפדפן בנייד, זהה ל---ground של כל תצוגה. */
const CHROME_COLOR: Record<Theme, string> = { dark: "#0e1218", light: "#f2f4f7" };

/** יש משתמש מחובר, ולכן בחירה נשמרת גם בחשבון. */
let account = false;

function isTheme(value: unknown): value is Theme {
  return value === "dark" || value === "light";
}

/** מה שנבחר בדפדפן הזה, או null אם מעולם לא נבחר דבר. */
function stored(): Theme | null {
  try {
    const match = /(?:^|;\s*)filterplus_theme=(dark|light)\b/.exec(document.cookie);

    return match ? (match[1] as Theme) : null;
  } catch {
    return null;
  }
}

function store(theme: Theme): void {
  // באתר עצמו העוגייה נכתבת לדומיין כולו, כדי שגם admin. יקרא אותה
  const host = window.location.hostname;
  const domain = host === SITE || host.endsWith(`.${SITE}`) ? `; Domain=${SITE}` : "";
  const secure = window.location.protocol === "https:" ? "; Secure" : "";

  try {
    document.cookie =
      `${COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax${domain}${secure}`;
  } catch {
    // התצוגה חלה גם כשאי אפשר לשמור אותה; היא רק לא תישמר לביקור הבא.
  }
}

export function currentTheme(): Theme {
  // דף הבית נבנה מראש ב-Node (scripts/prerender.mjs), ושם אין מסמך.
  // הוא נבנה בתצוגה הכהה, והדפדפן מתקן מיד כשהוא עולה.
  if (typeof document === "undefined") return "dark";

  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function show(theme: Theme): void {
  const root = document.documentElement;

  if (theme === "light") root.dataset.theme = "light";
  else delete root.dataset.theme;

  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", CHROME_COLOR[theme]);

  window.dispatchEvent(new Event(THEME_EVENT));
}

/**
 * מחיל את הבחירה השמורה. נקרא פעם אחת, לפני הציור הראשון.
 *
 * הסקריפט שבראש index.html כבר עשה זאת; הקריאה כאן מכסה את המקרה
 * שבו הוא לא רץ (שרת הפיתוח אחרי שינוי בדף, למשל).
 */
export function applyStoredTheme(): void {
  show(stored() ?? "dark");
}

/** המשתמש בחר תצוגה: מוחלת מיד, נשמרת בדפדפן, ואם הוא מחובר גם בחשבון. */
export function chooseTheme(theme: Theme): void {
  show(theme);
  store(theme);

  if (account) saveToAccount(theme);
}

function saveToAccount(theme: Theme): void {
  // כישלון כאן אינו מוצג: התצוגה כבר התחלפה ונשמרה בדפדפן, ובכניסה
  // הבאה ממחשב אחר המשתמש פשוט יבחר שוב.
  api.put("/api/portal/v1/auth/theme", { theme }).catch(() => undefined);
}

/**
 * משתמש התחבר. מה ששמור בחשבון גובר על מה ששמור בדפדפן.
 *
 * כשבחשבון לא נבחר דבר, ובדפדפן כן, הבחירה של הדפדפן נשמרת לחשבון:
 * מי שבחר תצוגה בהירה בדף הבית ואז נרשם, לא צריך לבחור שוב.
 */
export function adoptAccountTheme(fromAccount: unknown): void {
  account = true;

  if (isTheme(fromAccount)) {
    store(fromAccount);

    if (fromAccount !== currentTheme()) show(fromAccount);

    return;
  }

  const local = stored();

  if (local !== null) saveToAccount(local);
}

/** המשתמש יצא. התצוגה נשארת כפי שהיא, ובחירה חדשה נשמרת בדפדפן בלבד. */
export function releaseAccountTheme(): void {
  account = false;
}

/** התצוגה הנוכחית, מתעדכנת כשהיא מתחלפת מכל מקום שהוא. */
export function useTheme(): Theme {
  const [theme, setTheme] = useState<Theme>(currentTheme);

  useEffect(() => {
    const sync = (): void => setTheme(currentTheme());

    sync();
    window.addEventListener(THEME_EVENT, sync);

    return () => window.removeEventListener(THEME_EVENT, sync);
  }, []);

  return theme;
}

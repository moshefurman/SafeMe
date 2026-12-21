/**
 * מה נחשב סיסמה מספקת.
 *
 * שלוש דרישות: אורך, אות וספרה, ושהיא אינה מהסוג שמנחשים ראשון.
 * האורך לבדו אינו מספיק ("111111111111" עוברת אותו), ודרישת הרכב
 * לבדה אינה מספיקה ("Password1" עוברת אותה). הבדיקה השלישית היא
 * מה שמאפשר להסתפק בשמונה תווים.
 *
 * ויוצא מן הכלל אחד, בהחלטה של בעל המוצר: סיסמה שיש בה אות, ספרה
 * וגם סימן מתקבלת בלי הבדיקה השלישית, גם אם היא פשוטה יחסית כמו
 * "Aa123456!". הבדיקה דחתה סיסמאות שאנשים רגילים לבחור ושעומדות בכל
 * מה שביקשנו מהם, והם לא הבינו מה עוד רוצים.
 *
 * הקובץ הזה קיים פעמיים, כאן וב-portal/src/passwordPolicy.ts, ושני
 * העותקים חייבים להיות זהים: הפורטל מציג את הבעיה בזמן ההקלדה,
 * והשרת הוא שמכריע. סטייה ביניהם היא מסך שמאשר סיסמה שהשרת דוחה.
 */

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;

/** ניסוח אחד לכל המסכים. */
export const PASSWORD_RULE = `לפחות ${PASSWORD_MIN} תווים, עם אות וספרה`;

/** מילים שמופיעות בראש כל רשימת ניחושים. נבדקות אחרי הסרת ספרות וסימנים. */
const COMMON = new Set([
  "password", "passw", "pass", "qwerty", "qwertyui", "qwertyuiop", "asdf", "asdfgh", "asdfghjk",
  "zxcvbn", "zxcvbnm", "letmein", "welcome", "admin", "administrator", "login", "iloveyou",
  "monkey", "dragon", "master", "abc", "abcd", "abcdef", "test", "user", "secret", "shalom",
  "israel", "שלום", "סיסמה", "סיסמא", "filterplus", "filter", "safeme", "sisma", "aa", "aaa",
]);

const ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm", "/'קראטוןםפ", "שדגכעיחלךף", "זסבהנמצתץ"];

/** רצף עולה או יורד של חמישה תווים: 12345, edcba. */
function hasSequence(text: string): boolean {
  let up = 1;
  let down = 1;

  for (let i = 1; i < text.length; i++) {
    const step = text.charCodeAt(i) - text.charCodeAt(i - 1);

    up = step === 1 ? up + 1 : 1;
    down = step === -1 ? down + 1 : 1;

    if (up >= 5 || down >= 5) return true;
  }

  return false;
}

/** חמישה מקשים סמוכים באותה שורה במקלדת, בשני הכיוונים. */
function hasKeyboardRun(text: string): boolean {
  for (const row of ROWS) {
    const reversed = [...row].reverse().join("");

    for (let i = 0; i + 5 <= row.length; i++) {
      if (text.includes(row.slice(i, i + 5)) || text.includes(reversed.slice(i, i + 5))) return true;
    }
  }

  return false;
}

/**
 * מחזיר מה לא בסדר בסיסמה, או null כשהיא מספקת.
 *
 * context: מחרוזות שמזהות את בעל החשבון, כמו כתובת המייל ושם
 * החשבון. סיסמה שמכילה אחת מהן היא הניחוש הראשון של מי שמכיר אותו.
 */
export function passwordProblem(password: string, context: readonly string[] = []): string | null {
  if (password.length < PASSWORD_MIN) return `הסיסמה חייבת להכיל לפחות ${PASSWORD_MIN} תווים`;
  if (password.length > PASSWORD_MAX) return "הסיסמה ארוכה מדי";

  if (!/\p{L}/u.test(password) || !/\d/.test(password)) {
    return "הסיסמה חייבת לכלול לפחות אות אחת וספרה אחת";
  }

  // אות, ספרה וסימן: מספיק. ראה ראש הקובץ.
  if (/[^\p{L}\p{N}\s]/u.test(password)) return null;

  const lower = password.toLowerCase();

  if (new Set(lower).size < 5) return "הסיסמה חוזרת על אותם תווים. יש לבחור סיסמה מגוונת יותר";

  if (hasSequence(lower) || hasKeyboardRun(lower)) {
    return "הסיסמה מכילה רצף צפוי, כמו 12345 או qwerty";
  }

  // "password1", "Admin2024!": מילה מוכרת עם ספרות סביבה
  // ההודעה מצטטת את האותיות כפי שהוקלדו, כדי שיהיה ברור מה להחליף
  const letters = password.replace(/[^\p{L}]/gu, "");

  if (COMMON.has(letters.toLowerCase())) {
    return `האותיות בסיסמה הן רק "${letters}", וזה קל לניחוש. יש להוסיף מילה משלך`;
  }

  for (const item of context) {
    // מכתובת מייל נבדק החלק שלפני ה-@, שהוא מה שאנשים מקלידים
    const piece = item.trim().toLowerCase().split("@")[0] ?? "";

    if (piece.length >= 4 && lower.includes(piece)) {
      return "הסיסמה מכילה את כתובת המייל או את שם החשבון";
    }
  }

  return null;
}

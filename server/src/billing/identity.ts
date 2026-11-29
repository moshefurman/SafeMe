import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { hashPassword, verifyPassword } from "../auth/password.ts";

/**
 * אימות זהות לצורך בקשת הסרה.
 *
 * ארבע הספרות האחרונות של תעודת הזהות נשמרות כ-hash עם salt ייחודי
 * לכל לקוח. שתי סיבות: החוק מטיל חובות כבדות על מאגר שמכיל מספרי
 * זהות, ודלף מסד נתונים לא אמור לחשוף אפילו את הארבע. המספר המלא,
 * שנאסף מאז 0046, מטופל בתחתית הקובץ ונשמר כגיבוב בלבד.
 *
 * ה-salt הייחודי חיוני כאן במיוחד: מרחב הערכים הוא 10,000 בלבד,
 * ובלי salt טבלת קשת אחת הייתה פותחת את כל המאגר.
 */

const CONTEXT = "FilterPlus/identity/v1";

export interface IdentityDigest {
  hash: Buffer;
  salt: Buffer;
}

export function hashIdLast4(digits: string, salt: Buffer = randomBytes(16)): IdentityDigest {
  if (!/^\d{4}$/.test(digits)) {
    throw new Error("נדרשות ארבע ספרות");
  }

  const hash = createHash("sha256")
    .update(CONTEXT)
    .update(salt)
    .update(digits, "utf8")
    .digest();

  return { hash, salt };
}

/**
 * השוואה בזמן קבוע.
 *
 * מרחב של 10,000 ערכים קטן דיו כדי שדליפת תזמון תהיה משמעותית,
 * ולכן ההשוואה חייבת להיות קבועה ומספר הניסיונות מוגבל ל-3.
 */
export function verifyIdLast4(digits: string, stored: IdentityDigest): boolean {
  if (!/^\d{4}$/.test(digits)) return false;

  const candidate = hashIdLast4(digits, stored.salt).hash;

  return candidate.length === stored.hash.length && timingSafeEqual(candidate, stored.hash);
}

// ---------------------------------------------------------------- מספר מלא

/*
 * מאז 0046 ההרשמה אוספת מספר זהות או ח.פ. מלא, ולא רק ארבע ספרות.
 *
 * ארבע הספרות ממשיכות להישמר כמו קודם, כי מסכי המוקד מכירים אותן.
 * המספר המלא נשמר לצידן כגיבוב scrypt בלבד: אפשר להשוות מולו מספר
 * שהלקוח מוסר, ואי אפשר לשחזר ממנו דבר. מספר של עסק נשמר גם כטקסט
 * בטבלת הדיירים, לצורך החשבונית, וזה נעשה במסלול ההרשמה ולא כאן.
 */

/** ספרות בלבד, מרופד לתשע. מחזיר null כשהקלט אינו מספר באורך סביר. */
export function normalizeIdNumber(raw: string): string | null {
  const digits = raw.replace(/[\s-]/g, "");

  if (!/^\d{5,9}$/.test(digits)) return null;

  return digits.padStart(9, "0");
}

/**
 * ספרת הביקורת של מספר זהות ישראלי.
 *
 * אותו אלגוריתם חל על תעודת זהות, על ח.פ., על עמותה ועל עוסק מורשה:
 * כל ספרה מוכפלת לסירוגין ב-1 וב-2, מכפלה דו-ספרתית מצטמצמת לסכום
 * ספרותיה, והסכום הכולל מתחלק בעשר.
 *
 * זו בדיקת תקינות ולא בדיקת קיום: היא תופסת הקלדה שגויה, ואינה
 * יודעת אם המספר שייך למישהו.
 */
export function isValidIdNumber(raw: string): boolean {
  const id = normalizeIdNumber(raw);

  if (id === null || id === "000000000") return false;

  let sum = 0;

  for (let i = 0; i < 9; i++) {
    const step = Number(id[i]) * ((i % 2) + 1);

    sum += step > 9 ? step - 9 : step;
  }

  return sum % 10 === 0;
}

const ID_PREFIX = "FilterPlus/id-number/v1:";

/** גיבוב המספר המלא. הקידומת מבטיחה שהוא לעולם לא יתנגש בגיבוב סיסמה. */
export async function hashIdNumber(raw: string): Promise<string> {
  const id = normalizeIdNumber(raw);

  if (id === null || !isValidIdNumber(id)) throw new Error("מספר זהות לא תקין");

  return hashPassword(ID_PREFIX + id);
}

export async function verifyIdNumber(raw: string, stored: string): Promise<boolean> {
  const id = normalizeIdNumber(raw);

  if (id === null) return false;

  return verifyPassword(ID_PREFIX + id, stored);
}

/** טלפון ישראלי בפורמט מקומי, ספרות בלבד. null כשאינו נראה כמו מספר. */
export function normalizePhone(raw: string): string | null {
  let digits = raw.replace(/[^\d+]/g, "");

  if (digits.startsWith("+972")) digits = `0${digits.slice(4)}`;
  else if (digits.startsWith("972")) digits = `0${digits.slice(3)}`;

  return /^0\d{8,9}$/.test(digits) ? digits : null;
}

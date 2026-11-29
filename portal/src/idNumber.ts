/**
 * בדיקת תקינות של מספר זהות או ח.פ., בצד הדפדפן.
 *
 * השרת בודק שוב, באותו אלגוריתם (server/src/billing/identity.ts).
 * הבדיקה כאן קיימת כדי שמי שטעה בספרה יראה זאת ליד השדה ובזמן
 * ההקלדה, ולא אחרי שליחת הטופס.
 */

/** ספרות בלבד, מרופד לתשע. null כשהקלט אינו מספר באורך סביר. */
export function normalizeIdNumber(raw: string): string | null {
  const digits = raw.replace(/[\s-]/g, "");

  if (!/^\d{5,9}$/.test(digits)) return null;

  return digits.padStart(9, "0");
}

/**
 * ספרת הביקורת. אותו חישוב לתעודת זהות, לח.פ., לעמותה ולעוסק מורשה.
 *
 * זו בדיקת הקלדה ולא בדיקת קיום: מספר שעובר אותה בנוי נכון, ואין
 * בכך ראיה שהוא שייך למישהו.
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

export function isValidPhone(raw: string): boolean {
  let digits = raw.replace(/[^\d+]/g, "");

  if (digits.startsWith("+972")) digits = `0${digits.slice(4)}`;
  else if (digits.startsWith("972")) digits = `0${digits.slice(3)}`;

  return /^0\d{8,9}$/.test(digits);
}

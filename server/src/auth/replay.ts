import { randomBytes } from "node:crypto";

import type { FastifyRequest } from "fastify";

import type { ActiveSession } from "./session.ts";

/**
 * ביצוע של פעולה שאושרה, בשם בעל החשבון ובלי שהוא מחובר.
 *
 * כשהנאמן מאשר, השרת מבצע את הפעולה בעצמו: הוא שולח לעצמו את אותה
 * בקשה, דרך אותו מסלול ואותן בדיקות. מה שחסר לבקשה כזו הוא הפעלה,
 * כי בעל החשבון אינו מול המסך. המפתח שכאן ממלא את מקומה.
 *
 * המפתח אקראי, חי בזיכרון של התהליך בלבד, ותקף לבקשה אחת: הוא נמחק
 * ברגע שנקרא. הוא אינו נשמר במסד ואינו נשלח לאיש, ולכן בקשה מבחוץ
 * אינה יכולה לשאת אותו. הכותרת לבדה, בלי מפתח חי, אינה עושה דבר.
 */

export const REPLAY_HEADER = "x-filterplus-replay";

const waiting = new Map<string, ActiveSession>();

/** פותח מפתח חד-פעמי להפעלה הנתונה. */
export function issueReplay(session: ActiveSession): string {
  const key = randomBytes(32).toString("base64url");

  waiting.set(key, session);

  return key;
}

/** סוגר מפתח שלא נוצל, למשל כשהבקשה לא הגיעה לשער ההפעלה. */
export function revokeReplay(key: string): void {
  waiting.delete(key);
}

/** ההפעלה שמאחורי המפתח שבבקשה, אם יש. המפתח נמחק בקריאה. */
export function takeReplay(request: FastifyRequest): ActiveSession | null {
  const key = request.headers[REPLAY_HEADER];

  if (typeof key !== "string" || key.length === 0) return null;

  const session = waiting.get(key) ?? null;

  waiting.delete(key);

  return session;
}

import type { FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";

import { withPlatform } from "../db/client.ts";

/**
 * שער הסיסמה לפעולות מקלות.
 *
 * מי שמחובר, ובמיוחד מי שנכנס דרך Google, נשאר מחובר ימים. כל מי
 * שמתיישב מול המחשב שלו יכול לכבות רשימה לבנה, לאשר רשת או למחוק
 * כתובת התראה. לכן פעולה שמקלה על ההגנה דורשת את סיסמת החשבון,
 * ותוקף ההקלדה קצר.
 *
 * רק הקלות. החמרה אינה נעצרת: מי שמוסיף חסימה אינו הסיכון, ועצירה
 * שלו רק מלמדת להקליד סיסמה בלי לחשוב.
 *
 * השער חל על בעל חשבון שיש לו סיסמה. מי שנכנס דרך Google ועוד לא
 * הגדיר סיסמה אינו נעצר: אין מה לדרוש ממנו. אשף ההגדרה מציע לו
 * להגדיר אחת בשלב הראשון.
 *
 * הסדר מול שער הנאמן: הסיסמה קודם. אין טעם לשלוח לנאמן בקשה שאולי
 * לא בעל החשבון ביקש.
 */

export const EASE_MINUTES = 15;

const SYSTEM = { userId: "system", reason: "שער הסיסמה" };

let pool: pg.Pool | null = null;

export function initEaseGate(next: pg.Pool): void {
  pool = next;
}

/**
 * מחזיר true כשהבקשה נעצרה והתשובה כבר נשלחה: המסלול צריך לצאת.
 */
export async function passwordGate(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  if (pool === null) return false;

  // ביצוע של פעולה שהנאמן אישר. הסיסמה נדרשה כשהבקשה נוצרה, ואין מי שיקליד אותה עכשיו.
  if (request.portal?.replay === true) return false;

  const session = request.portal?.session;

  if (!session || session.user.role !== "tenant_owner") return false;

  let row: { has_password: boolean; eased: boolean | null } | undefined;

  try {
    row = await withPlatform(pool, SYSTEM, async (tx) => {
      const r = await tx.query<{ has_password: boolean; eased: boolean | null }>(
        `SELECT u.password_hash IS NOT NULL AS has_password,
                s.eased_until > now()       AS eased
           FROM sessions s
           JOIN users u ON u.id = s.user_id
          WHERE s.id = $1`,
        [session.sessionId],
      );

      return r.rows[0];
    });
  } catch (error) {
    // העמודה נוספה ב-0047. שרת שעלה לפני המיגרציה מתנהג כמו לפניה.
    if ((error as { code?: string }).code === "42703") return false;

    throw error;
  }

  if (!row || !row.has_password || row.eased === true) return false;

  void reply.code(403).send({
    error: "הפעולה מקלה על ההגנה, ולכן נדרשת סיסמת החשבון.",
    passwordRequired: true,
  });

  return true;
}

/** פותח את ההפעלה להקלות לזמן קצוב. נקרא אחרי שהסיסמה אומתה. */
export async function markEased(db: pg.Pool, sessionId: string): Promise<Date> {
  return withPlatform(db, SYSTEM, async (tx) => {
    const r = await tx.query<{ eased_until: Date }>(
      `UPDATE sessions SET eased_until = now() + make_interval(mins => $2)
        WHERE id = $1 RETURNING eased_until`,
      [sessionId, EASE_MINUTES],
    );

    return r.rows[0]!.eased_until;
  });
}

import { createHash, randomInt, timingSafeEqual } from "node:crypto";

import type pg from "pg";

import { withPlatform } from "../db/client.ts";
import type { Mailer } from "../notify/mailer.ts";

/**
 * אימות דו-שלבי בקוד שנשלח בדואר.
 *
 * חלופה לאפליקציית האימות, לאיש צוות שמנהל מערכת הפעיל אותה עבורו.
 * ראה מיגרציה 0057 למה זו החלטה על אדם ולא ברירת מחדל.
 *
 * הקוד: שש ספרות, תקף עשר דקות, חמישה ניסיונות. קוד חדש מחליף את
 * הקודם, ואי אפשר לבקש קוד נוסף לפני שעברה חצי דקה — אחרת כפתור
 * "שלח שוב" הוא דרך להציף תיבת דואר.
 */

const ACTOR = { userId: "system", reason: "אימות דו-שלבי בדואר" };

export const EMAIL_CODE_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const RESEND_SECONDS = 30;

let ready = false;
let checkedAt = 0;

/** האם הטבלה (0057) קיימת. "קיימת" נשמר לתמיד, "חסרה" נבדק שוב אחרי חצי דקה. */
export async function hasMfaEmail(tx: { query: pg.ClientBase["query"] }): Promise<boolean> {
  if (ready) return true;
  if (Date.now() - checkedAt < 30_000) return false;

  const r = await tx.query("SELECT 1 WHERE to_regclass('user_mfa_email') IS NOT NULL");

  ready = r.rows.length > 0;
  checkedAt = Date.now();

  return ready;
}

/** האם האימות של המשתמש הזה הוא קוד בדואר. */
export async function emailMfaEnabled(pool: pg.Pool, userId: string): Promise<boolean> {
  return withPlatform(pool, ACTOR, async (tx) => {
    if (!(await hasMfaEmail(tx))) return false;

    const r = await tx.query("SELECT 1 FROM user_mfa_email WHERE user_id = $1", [userId]);

    return r.rows.length > 0;
  });
}

function hashCode(userId: string, code: string): string {
  return createHash("sha256").update(`${userId}:${code}`, "utf8").digest("hex");
}

/** כתובת הדואר כפי שמותר להציג אותה: מספיק כדי לזהות, לא מספיק כדי ללמד. */
export function maskEmail(email: string): string {
  const at = email.indexOf("@");

  if (at <= 0) return email;

  const name = email.slice(0, at);

  return `${name.slice(0, Math.min(2, name.length))}***${email.slice(at)}`;
}

export type SendOutcome = "sent" | "wait" | "off" | "failed";

/**
 * שולח קוד חדש.
 *
 * off: האימות של המשתמש אינו בדואר. wait: נשלח קוד לפני פחות מחצי
 * דקה, והוא עדיין תקף. failed: הדואר לא יצא, והקוד בוטל כדי שלא
 * יישאר קוד שאיש לא קיבל.
 */
export async function sendEmailCode(
  pool: pg.Pool,
  mailer: Mailer,
  user: { userId: string; email: string },
): Promise<SendOutcome> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");

  const state = await withPlatform(pool, ACTOR, async (tx) => {
    if (!(await hasMfaEmail(tx))) return "off" as const;

    const r = await tx.query<{ recent: boolean }>(
      `SELECT (last_sent_at IS NOT NULL
               AND last_sent_at > now() - ($2::int * interval '1 second')
               AND code_expires_at > now()) AS recent
         FROM user_mfa_email WHERE user_id = $1`,
      [user.userId, RESEND_SECONDS],
    );

    if (!r.rows[0]) return "off" as const;
    if (r.rows[0].recent) return "wait" as const;

    await tx.query(
      `UPDATE user_mfa_email
          SET code_hash = $2,
              code_expires_at = now() + ($3::int * interval '1 minute'),
              attempts = 0,
              last_sent_at = now()
        WHERE user_id = $1`,
      [user.userId, hashCode(user.userId, code), EMAIL_CODE_MINUTES],
    );

    return "sent" as const;
  });

  if (state !== "sent") return state;

  try {
    await mailer.send({
      to: user.email,
      subject: `Filter+‎ · קוד כניסה: ${code}`,
      body: [
        "שלום,",
        "",
        "קוד האימות לכניסה לפורטל הניהול של Filter+‎:",
        "",
        `    ${code}`,
        "",
        `הקוד תקף ${EMAIL_CODE_MINUTES} דקות, ולשימוש אחד.`,
        "",
        "אם לא ניסית להיכנס עכשיו, מישהו מחזיק בסיסמה שלך. יש להחליף אותה",
        "ולהודיע למנהל המערכת.",
        "",
        "— Filter+‎",
      ].join("\n"),
    });

    return "sent";
  } catch {
    await withPlatform(pool, ACTOR, (tx) =>
      tx.query(
        "UPDATE user_mfa_email SET code_hash = NULL, code_expires_at = NULL, last_sent_at = NULL WHERE user_id = $1",
        [user.userId],
      ));

    return "failed";
  }
}

/**
 * בודק קוד, ומכלה אותו כשהוא נכון.
 *
 * כל ניסיון נספר, גם שגוי, ואחרי חמישה הקוד מת: שש ספרות הן מיליון
 * אפשרויות, ובלי התקרה אפשר לנחש אותן בתוך תוקף הקוד.
 */
export async function verifyEmailCode(pool: pg.Pool, userId: string, code: string): Promise<boolean> {
  return withPlatform(pool, ACTOR, async (tx) => {
    if (!(await hasMfaEmail(tx))) return false;

    const r = await tx.query<{ code_hash: string | null }>(
      `UPDATE user_mfa_email
          SET attempts = attempts + 1
        WHERE user_id = $1
          AND code_hash IS NOT NULL
          AND code_expires_at > now()
          AND attempts < $2
      RETURNING code_hash`,
      [userId, MAX_ATTEMPTS],
    );

    const stored = r.rows[0]?.code_hash;

    if (!stored) return false;

    const given = Buffer.from(hashCode(userId, code), "hex");
    const wanted = Buffer.from(stored, "hex");

    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return false;

    await tx.query(
      "UPDATE user_mfa_email SET code_hash = NULL, code_expires_at = NULL WHERE user_id = $1",
      [userId],
    );

    return true;
  });
}

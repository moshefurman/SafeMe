import type pg from "pg";

import { withPlatform } from "../db/client.ts";
import { evaluateTrial, type BillingPlan, type TrialPhase } from "./trial.ts";

/**
 * מה קורה לחשבון שהמנוי או הניסיון שלו נגמרו.
 *
 * ההחלטה של בעל המוצר (30.11.2026), והיא הופכת את מה שהיה כתוב
 * ב-gate.ts וב-trial.ts עד היום:
 *
 *   1. הפורטל עובר לקריאה בלבד.
 *   2. קוד הסרה נשאר זמין. מי שאינו משלם רשאי לצאת.
 *   3. המחשבים נחסמים לגלישה לגמרי, חוץ מהפורטל ומהשרת.
 *   4. לפני החסימה באות התראות: בדוא"ל, בפורטל, ובמחשב עצמו.
 *
 * עד כאן העיקרון היה "ההגנה אינה נפסקת לעולם", ומשמעותו בפועל
 * הייתה שלקוח שהפסיק לשלם המשיך לקבל את המוצר המלא בלי הגבלת זמן.
 * העיקרון עצמו לא נשבר: השרת עדיין אינו מפרק הגנה בגלל חיוב. הוא
 * מחמיר אותה. מחשב של חשבון שפג אינו חוזר לגלישה חופשית, הוא נחסם.
 *
 * ---
 *
 * שלושה דברים שנשמרים כדי שהחסימה לא תהפוך למלכודת.
 *
 * שבוע החסד קודם לכול. החסימה חלה רק אחריו, ועד אז שום דבר אינו
 * משתנה במחשב.
 *
 * הפורטל והשרת נשארים פתוחים מהמחשב החסום, דרך אותו מנגנון
 * שמשאיר אותם פתוחים ברשת שלא אושרה. משם מחדשים, ומשם מנפיקים
 * קוד הסרה.
 *
 * והמתג. חסימת המחשבים פועלת רק כש-BILLING_BLOCK_EXPIRED דולק.
 * פריסה של הקוד הזה אינה חוסמת איש: מדליקים אותו אחרי שבודקים
 * אילו חשבונות ייחסמו. הקריאה בלבד בפורטל אינה תלויה במתג.
 */

export interface BillingLock {
  phase: TrialPhase;

  /** הפורטל בקריאה בלבד. נכון מרגע שהחסד נגמר, בלי קשר למתג. */
  readOnly: boolean;

  /** המחשבים חסומים לגלישה. נכון רק כשהמתג דולק. */
  blocked: boolean;

  /** מתי החסימה נכנסת, או נכנסה, לתוקף. null בחשבון משלם בלי תאריך סיום. */
  blockAt: Date | null;

  /** ימים עד החסימה, כלפי מעלה. אפס כשהיא כבר חלה. null כשאין תאריך. */
  daysToBlock: number | null;

  /** הנוסח שמוצג במחשב החסום. */
  reason: string;

  /** השעון של המסד ברגע הבדיקה. */
  now: Date;
}

export const BLOCK_REASON =
  "המנוי של Filter+ הסתיים, והגלישה חסומה עד לחידושו. "
  + "לחידוש או לקבלת קוד הסרה: www.filterplus.co.il";

const SYSTEM = {
  userId: "00000000-0000-0000-0000-000000000000",
  reason: "בדיקת מצב חיוב",
};

export interface BillingRow {
  plan: BillingPlan;
  trial_ends_at: Date | null;
  paid_until: Date | null;
  grace_days: number;
  db_now: Date;
}

/**
 * החישוב עצמו, בלי מסד. נבדק ומשמש גם את סורק ההתראות.
 */
export function evaluateLock(row: BillingRow, blockEnabled: boolean): BillingLock {
  const state = evaluateTrial(
    {
      plan: row.plan,
      trialEndsAt: row.trial_ends_at,
      paidUntil: row.paid_until,
      graceDays: row.grace_days,
    },
    row.db_now,
  );

  const over = state.phase === "trial_expired" || state.phase === "canceled";

  /*
   * מועד החסימה: סוף החסד.
   *
   * בניסיון ובתשלום זה תאריך הסיום ועוד ימי החסד. בתוך החסד ואחריו
   * evaluateTrial כבר מחזיר את סוף החסד ב-endsAt. מנוי שבוטל נחסם
   * מיד: הלקוח הודיע שהוא יוצא, ואין למה לחכות.
   */
  let blockAt: Date | null = null;

  if (state.phase === "canceled") {
    blockAt = row.db_now;
  } else if (state.phase === "grace" || state.phase === "trial_expired") {
    blockAt = state.endsAt;
  } else {
    const end = row.plan === "paid" ? row.paid_until : row.trial_ends_at;

    blockAt = end === null ? null : new Date(end.getTime() + row.grace_days * 86_400_000);
  }

  const daysToBlock = blockAt === null
    ? null
    : Math.max(0, Math.ceil((blockAt.getTime() - row.db_now.getTime()) / 86_400_000));

  return {
    phase: state.phase,
    readOnly: over,
    blocked: over && blockEnabled,
    blockAt,
    daysToBlock: over ? 0 : daysToBlock,
    reason: BLOCK_REASON,
    now: row.db_now,
  };
}

/**
 * מצב החיוב של דייר.
 *
 * דייר ריק הוא משתמש פלטפורמה, ואינו כפוף לחיוב. דייר שלא נמצא
 * אינו נחסם: תקלת מסד רגעית לא אמורה לחסום לקוחות.
 */
export async function billingLock(
  pool: pg.Pool,
  tenantId: string | null,
  blockEnabled: boolean,
): Promise<BillingLock | null> {
  if (tenantId === null) return null;

  const row = await withPlatform(pool, SYSTEM, async (tx) => {
    const r = await tx.query<BillingRow>(
      `SELECT plan, trial_ends_at, paid_until, grace_days, now() AS db_now
         FROM tenants WHERE id = $1`,
      [tenantId],
    );

    return r.rows[0] ?? null;
  });

  return row === null ? null : evaluateLock(row, blockEnabled);
}

/**
 * מסלולי כתיבה שנשארים פתוחים גם בקריאה בלבד.
 *
 * כל מה שמאפשר לצאת מהמצב: להתחבר ולהתנתק, לחדש, ולהסיר. חשבון
 * שנעול גם מפני חידוש וגם מפני הסרה אינו נעול אלא לכוד.
 */
const OPEN_WHEN_READ_ONLY = [
  "/api/portal/v1/auth/",
  "/api/portal/v1/uninstall/",
  "/api/portal/v1/subscription/",
  "/api/portal/v1/account/billing-email",
] as const;

export function openWhenReadOnly(path: string): boolean {
  return OPEN_WHEN_READ_ONLY.some((prefix) => path.startsWith(prefix));
}

import type { FastifyBaseLogger } from "fastify";
import type pg from "pg";

import { evaluateLock, type BillingRow } from "../billing/lock.ts";
import { withPlatform } from "../db/client.ts";
import type { Mailer } from "../notify/mailer.ts";

/**
 * התראות לפני שהמחשבים נחסמים, וכשהם נחסמים.
 *
 * חסימה מלאה של גלישה היא הדבר החמור ביותר שהמוצר עושה ללקוח,
 * והיא לא אמורה להפתיע אף אחד. לכן בעל החשבון מקבל דוא"ל שבעה
 * ימים, שלושה ימים ויום לפני החסימה, ועוד אחד כשהיא נכנסת לתוקף.
 *
 * ההתראות נשלחות רק לחשבון שיש בו מחשב רשום. לחשבון בלי מחשבים
 * אין מה לחסום, ודוא"ל על חסימה שלא תקרה מלמד להתעלם מהבא.
 *
 * כל התראה נשלחת פעם אחת לכל מועד חסימה. הרישום ביומן הוא גם
 * המונה: מפתח שמורכב מסוג ההתראה ומתאריך החסימה, כך שחשבון
 * שחידש ושוב הגיע לסוף המנוי מקבל סדרה חדשה.
 *
 * הסורק רץ רק כש-BILLING_BLOCK_EXPIRED דולק. בלי המתג המחשבים אינם
 * נחסמים, ודוא"ל שמבטיח חסימה היה שקר.
 */

const SYSTEM = { userId: "system", reason: "התראות לפני חסימה" };

type NoticeKind = "d7" | "d3" | "d1" | "blocked";

interface Row extends BillingRow {
  id: string;
  name: string;
  contact_email: string | null;
  billing_email: string | null;
  devices: number;
}

/** איזו התראה מגיעה לחשבון עכשיו, אם בכלל. */
export function noticeFor(daysToBlock: number | null, over: boolean): NoticeKind | null {
  if (over) return "blocked";
  if (daysToBlock === null) return null;

  /*
   * טווחים ולא ימים מדויקים.
   *
   * סורק שהחמיץ יום (שרת שנפל, פריסה) לא אמור לדלג על ההתראה.
   * כל טווח נשלח פעם אחת, ולכן מי שנכנס אליו באיחור מקבל אותה
   * ברגע שהסורק חוזר.
   */
  if (daysToBlock <= 1) return "d1";
  if (daysToBlock <= 3) return "d3";
  if (daysToBlock <= 7) return "d7";

  return null;
}

function message(kind: NoticeKind, row: Row, blockAt: Date | null, portalUrl: string) {
  const when = blockAt?.toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" }) ?? "";
  const computers = row.devices === 1 ? "המחשב הרשום בחשבון" : `${row.devices} המחשבים הרשומים בחשבון`;

  const days = kind === "d7" ? "שבעה ימים" : kind === "d3" ? "שלושה ימים" : "יום אחד";

  const subject = kind === "blocked"
    ? "Filter+: המנוי הסתיים, והגלישה במחשבים נחסמה"
    : kind === "d1"
      ? "Filter+: מחר הגלישה במחשבים תיחסם"
      : `Filter+: בעוד ${days} הגלישה במחשבים תיחסם`;

  const lead = kind === "blocked"
    ? [
        `המנוי של ${row.name} ב-Filter+ הסתיים, ותקופת החסד אחריו נגמרה.`,
        `הגלישה חסומה עכשיו לגמרי ב${computers}. הגישה למרכז הניהול נשארת פתוחה מהמחשבים האלה.`,
      ]
    : [
        `המנוי של ${row.name} ב-Filter+ הסתיים ולא חודש.`,
        `בעוד ${days}, ב-${when}, הגלישה תיחסם לגמרי ב${computers}.`,
        "החסימה מלאה: שום אתר לא ייפתח, חוץ ממרכז הניהול של Filter+.",
      ];

  return {
    subject,
    body: [
      "שלום,",
      "",
      ...lead,
      "",
      "מה אפשר לעשות:",
      "  לחדש את המנוי. החסימה מוסרת מיד עם החידוש.",
      "  להסיר את התוכנה. קוד הסרה מנפיקים במרכז הניהול, תחת הגדרות, גם כשהמנוי אינו בתוקף.",
      "",
      "מהרגע שהמנוי הסתיים החשבון בקריאה בלבד: אפשר לראות הכול, ואי אפשר לשנות הגדרות.",
      "",
      `מרכז הניהול: ${portalUrl}`,
      "",
      "— Filter+",
    ].join("\n"),
  };
}

export async function sendBillingNotices(
  pool: pg.Pool,
  mailer: Mailer,
  portalUrl: string,
  log: FastifyBaseLogger,
): Promise<number> {
  const due = await withPlatform(pool, SYSTEM, async (tx) => {
    // מופע אחד בלבד שולח בכל רגע, גם כשרצים כמה מופעים של השרת
    const got = await tx.query<{ ok: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtext('filterplus.billing-notices')) AS ok",
    );

    if (!got.rows[0]?.ok) return [];

    const tenants = await tx.query<Row>(
      `SELECT t.id, t.name, t.contact_email::text, t.billing_email::text,
              t.plan, t.trial_ends_at, t.paid_until, t.grace_days, now() AS db_now,
              (SELECT count(*) FROM devices d
                WHERE d.tenant_id = t.id AND d.status <> 'uninstalled')::int AS devices
         FROM tenants t
        WHERE t.status = 'active'
          AND EXISTS (SELECT 1 FROM devices d
                       WHERE d.tenant_id = t.id AND d.status <> 'uninstalled')`,
    );

    const out: Array<{ row: Row; kind: NoticeKind; blockAt: Date | null }> = [];

    for (const row of tenants.rows) {
      const lock = evaluateLock(row, true);
      const kind = noticeFor(lock.daysToBlock, lock.blocked);

      if (kind === null) continue;

      const key = `${kind}:${lock.blockAt?.toISOString().slice(0, 10) ?? "none"}`;

      const seen = await tx.query(
        `SELECT 1 FROM audit_log
          WHERE tenant_id = $1 AND action = 'billing.notice' AND payload->>'key' = $2
          LIMIT 1`,
        [row.id, key],
      );

      if (seen.rows.length > 0) continue;

      /*
       * הרישום לפני השליחה, ובאותה טרנזקציה עם הבדיקה.
       *
       * ההפך, שליחה ואז רישום, שולח שוב בכל סבב אם הרישום נכשל.
       * כאן הכישלון האפשרי הוא התראה שנרשמה ולא יצאה, והוא נכתב
       * ליומן השרת. לקוח שמקבל את אותה אזהרת חסימה כל שעה גרוע
       * מלקוח שהחמיץ אחת מארבע.
       */
      await tx.query(
        `INSERT INTO audit_log (actor_type, action, target_type, target_id, tenant_id, payload)
         VALUES ('system', 'billing.notice', 'tenant', $1, $1, $2)`,
        [row.id, JSON.stringify({ key, kind, daysToBlock: lock.daysToBlock })],
      );

      out.push({ row, kind, blockAt: lock.blockAt });
    }

    return out;
  });

  let sent = 0;

  for (const { row, kind, blockAt } of due) {
    const { subject, body } = message(kind, row, blockAt, portalUrl);

    // גם לכתובת החשבוניות: מי שמשלם הוא לא תמיד מי שפתח את החשבון
    const recipients = [...new Set([row.contact_email, row.billing_email].filter((e): e is string => !!e))];

    for (const to of recipients) {
      try {
        await mailer.send({ to, subject, body });
        sent++;
      } catch (error) {
        log.warn({ err: error, tenant: row.id, kind }, "התראת חסימה לא נשלחה");
      }
    }
  }

  return sent;
}

/** מפעיל על תזמון. מחזיר פונקציית עצירה. */
export function startBillingNoticeWorker(
  pool: pg.Pool,
  mailer: Mailer,
  portalUrl: string,
  log: FastifyBaseLogger,
  everyMs = 60 * 60 * 1000,
): () => void {
  let stopped = false;

  const tick = async (): Promise<void> => {
    if (stopped) return;

    try {
      const sent = await sendBillingNotices(pool, mailer, portalUrl, log);

      if (sent > 0) log.info({ sent }, "נשלחו התראות לפני חסימה");
    } catch (error) {
      // נבלע. מה שלא נשלח עכשיו יישלח בסבב הבא.
      log.warn({ err: error }, "סריקת התראות החסימה נכשלה");
    }
  };

  const timer = setInterval(() => void tick(), everyMs);

  timer.unref?.();
  void tick();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

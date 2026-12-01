import type pg from "pg";
import type { FastifyBaseLogger } from "fastify";

/**
 * מוחק יומני אבחון שתוקפם פג.
 *
 * מדיניות הפרטיות מבטיחה שיומן שנאסף ממחשב נמחק אוטומטית, והמסך
 * בפורטל מציג לכל יומן את תאריך המחיקה שלו. בלי העובד הזה התאריך
 * היה מוצג, עובר, והיומן נשאר.
 *
 * המחיקה עצמה נעשית בפונקציה במסד (מיגרציה 0059) שיודעת למחוק רק
 * מה שפג. לאפליקציה אין הרשאת DELETE על הטבלה, וכך זה נשאר.
 */

const EVERY_MS = 6 * 60 * 60 * 1000;

/** מחזיר כמה יומנים נמחקו, או null כשהפונקציה עוד אינה קיימת במסד. */
export async function purgeExpiredLogs(pool: pg.Pool): Promise<number | null> {
  try {
    const r = await pool.query<{ removed: number }>(
      "SELECT app.purge_expired_device_logs() AS removed",
    );

    return r.rows[0]?.removed ?? 0;
  } catch (error) {
    // 42883: הפונקציה אינה קיימת, כלומר 0059 עוד לא הורצה.
    if ((error as { code?: string }).code === "42883") return null;

    throw error;
  }
}

export function startLogPurgeWorker(
  pool: pg.Pool,
  log: FastifyBaseLogger,
  everyMs = EVERY_MS,
): () => void {
  let stopped = false;
  let warnedMissing = false;

  const tick = async (): Promise<void> => {
    if (stopped) return;

    try {
      const removed = await purgeExpiredLogs(pool);

      if (removed === null) {
        // פעם אחת, ובקול: ענף שקט כאן היה מסתיר מיגרציה שנשכחה,
        // והיומנים היו ממשיכים להישמר בניגוד למה שהובטח.
        if (!warnedMissing) {
          warnedMissing = true;
          log.warn("יומני אבחון שפג תוקפם אינם נמחקים: יש להריץ את מיגרציה 0059.");
        }

        return;
      }

      if (removed > 0) log.info({ removed }, "נמחקו יומני אבחון שפג תוקפם");
    } catch (error) {
      // נבלע. מה שלא נמחק עכשיו יימחק בסבב הבא.
      log.warn({ err: error }, "מחיקת יומני אבחון שפג תוקפם נכשלה");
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

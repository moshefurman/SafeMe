import type { FastifyInstance } from "fastify";

import { expireUnanswered, retryApproved } from "../auth/trustee.ts";

/**
 * מבצע בקשות שהנאמן אישר והביצוע שלהן נכשל, וסוגר בקשות שלא נענו.
 *
 * האישור מבצע את הפעולה מיד. כשזה נכשל, למשל בגלל תקלה רגעית,
 * הבקשה נשארת "אושרה". בלי הסבב הזה היא הייתה מחכה שבעל החשבון
 * ילחץ "בצע עכשיו" על פעולה שכבר ביקש וכבר אושרה.
 */
export function startTrusteeRetryWorker(app: FastifyInstance, everyMs = 5 * 60 * 1000): () => void {
  let stopped = false;
  let running = false;

  const tick = async (): Promise<void> => {
    // סבב שעוד רץ אינו מתחיל שוב: אותה בקשה הייתה נשלחת פעמיים
    if (stopped || running) return;

    running = true;

    try {
      // בנפרד: כישלון בסגירת בקשות ישנות אינו עוצר את ביצוע מה שאושר
      try {
        const expired = await expireUnanswered();

        if (expired > 0) app.log.info({ expired }, "בקשות לנאמן שלא נענו נסגרו");
      } catch (error) {
        app.log.warn({ err: error }, "סגירת בקשות לנאמן שלא נענו נכשלה");
      }

      const result = await retryApproved(app);

      if (result.done + result.failed + result.closed > 0) {
        app.log.info(result, "סבב בקשות שאושרו ולא בוצעו");
      }
    } catch (error) {
      // נבלע. בקשה שלא בוצעה עכשיו תנוסה בסבב הבא.
      app.log.warn({ err: error }, "סבב בקשות שאושרו נכשל");
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), everyMs);

  timer.unref?.();

  // לא מיד בעלייה: השרת עוד לא מוכן לקבל את הבקשות שהוא שולח לעצמו
  const first = setTimeout(() => void tick(), 30_000);

  first.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
    clearTimeout(first);
  };
}

import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { readMailSettings } from "../notify/live-mailer.ts";
import type { Mailer } from "../notify/mailer.ts";

/**
 * טופס יצירת הקשר שבדף הבית.
 *
 * דלת שנייה שפתוחה לאינטרנט בלי אימות, אחרי הרישום העצמי. היא אינה
 * כותבת למסד ואינה חושפת דבר: כל מה שהיא עושה הוא לשלוח הודעת דוא"ל
 * אחת לכתובת התמיכה. לכן ההגנות הן על השליחה עצמה: תקרת קצב לכל
 * כתובת IP, תקרה כוללת, ושדה מלכודת לבוטים.
 *
 * התקרות נשמרות בזיכרון. השרת רץ במופע אחד, ואתחול שמאפס את המונה
 * אינו פרצה: הוא מחזיר לכל היותר עוד חמש הודעות לכתובת.
 */

const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_IP = 5;
const MAX_TOTAL = 60;

const FALLBACK_SUPPORT = "support@filterplus.co.il";

const contactBody = z.object({
  name: z
    .string({ required_error: "יש להזין שם" })
    .trim()
    .min(2, "השם קצר מדי")
    .max(80, "השם ארוך מדי"),

  email: z
    .string({ required_error: "יש להזין כתובת מייל" })
    .trim()
    .email("כתובת המייל אינה תקינה")
    .max(254, "כתובת המייל ארוכה מדי"),

  phone: z.string().trim().max(30, "מספר הטלפון ארוך מדי").optional(),

  message: z
    .string({ required_error: "יש לכתוב הודעה" })
    .trim()
    .min(5, "ההודעה קצרה מדי")
    .max(4000, "ההודעה ארוכה מדי"),

  /** שדה מלכודת: מוסתר מאדם, ובוט ממלא אותו. */
  website: z.string().max(200).optional(),
});

export interface ContactDeps {
  pool: pg.Pool;
  mailer: Mailer;
}

/** שורה אחת, בלי תווי בקרה: הערך נכנס לכותרת ההודעה. */
function oneLine(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
}

export async function registerContactRoutes(
  app: FastifyInstance,
  deps: ContactDeps,
): Promise<void> {
  const { pool, mailer } = deps;

  const sent: { at: number; ip: string }[] = [];

  app.post("/api/public/v1/contact", async (request, reply) => {
    const parsed = contactBody.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? "בקשה לא תקינה",
      });
    }

    const { name, email, phone, message, website } = parsed.data;

    // בוט שמילא את המלכודת מקבל "נשלח", ואינו לומד שזוהה
    if (website !== undefined && website !== "") return reply.send({ ok: true });

    const now = Date.now();
    const ip = request.ip || "unknown";

    while (sent.length > 0 && now - sent[0]!.at > WINDOW_MS) sent.shift();

    if (sent.length >= MAX_TOTAL || sent.filter((s) => s.ip === ip).length >= MAX_PER_IP) {
      return reply.code(429).send({
        error: "נשלחו יותר מדי פניות. נסו שוב מאוחר יותר, או כתבו לנו בדוא\"ל.",
      });
    }

    sent.push({ at: now, ip });

    let to = FALLBACK_SUPPORT;

    try {
      to = (await readMailSettings(pool)).support_email ?? FALLBACK_SUPPORT;
    } catch {
      // בלי הגדרות, הפנייה עדיין נשלחת לכתובת הקבועה
    }

    try {
      await mailer.send({
        to,
        subject: `פנייה מהאתר: ${oneLine(name)}`,
        body: [
          `שם: ${oneLine(name)}`,
          `דוא"ל: ${oneLine(email)}`,
          `טלפון: ${phone ? oneLine(phone) : "לא נמסר"}`,
          "",
          message,
        ].join("\n"),
      });
    } catch (error) {
      request.log.error({ err: error }, "שליחת פנייה מהאתר נכשלה");

      return reply.code(502).send({
        error: "השליחה נכשלה. אפשר לכתוב לנו ישירות ל-support@filterplus.co.il.",
      });
    }

    return reply.send({ ok: true });
  });
}

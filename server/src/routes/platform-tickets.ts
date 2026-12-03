import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";

import { createGuards } from "../auth/guards.ts";
import { isPlatformRole } from "../auth/rbac.ts";
import type { Config } from "../config.ts";
import { withPlatform } from "../db/client.ts";
import type { Mailer } from "../notify/mailer.ts";

/**
 * פניות הצוות: תקלות ושדרוגים.
 *
 * מקום אחד שבו אנשי הצוות פותחים פנייה, מדברים עליה, מצרפים
 * צילומי מסך, וסוגרים אותה כשטופלה.
 *
 * של הצוות בלבד, ושל כל הצוות. אין כאן תחום שמעניקים: מי שעובד
 * בפורטל הניהול רואה את כל הפניות וכותב בכולן, כי פנייה שרק חלק
 * מהצוות רואה אינה מקום לדבר בו. לקוח אינו מגיע לכאן: השער בודק
 * את התפקיד בכל בקשה, והטבלאות עצמן נגישות רק בהקשר פלטפורמה.
 *
 * צילום מסך עולה בבקשה משלו, לפני ההודעה. ההודעה מצרפת אותו לפי
 * מזהה, ורק מי שהעלה אותו יכול לצרף אותו.
 *
 * מה שלא נקרא נרשם לכל איש צוות בנפרד: מתי פתח כל פנייה לאחרונה.
 * הודעה של מישהו אחר שנכתבה אחרי כן היא "חדשה", והפורטל מציג עליה
 * התראה בכל מסך. הודעה יכולה גם להשיב להודעה מסוימת, כך שבשיחה
 * ארוכה ברור על מה עונים.
 *
 * "ממתינה לתגובה שלי" הוא דבר אחר ממה שלא נקרא, והוא אינו נעלם
 * בקריאה: פנייה פתוחה שההודעה האחרונה בה נכתבה בידי מישהו אחר.
 * היא יורדת מהספירה כשעונים בה או כשסוגרים אותה. הודעה בפנייה
 * סגורה פותחת אותה מחדש, כך שתשובה לעולם אינה נשארת בפנייה שאיש
 * אינו מסתכל בה.
 */

/** פנייה פתוחה שההודעה האחרונה בה אינה שלי. me הוא מציין הפרמטר של המזהה שלי. */
function awaitingSql(me: string): string {
  return `(t.status = 'open' AND EXISTS (SELECT 1 FROM (
                             SELECT m.author_id FROM staff_ticket_messages m
                              WHERE m.ticket_id = t.id AND m.kind = 'message'
                              ORDER BY m.created_at DESC, m.id DESC LIMIT 1) lm
                            WHERE lm.author_id IS DISTINCT FROM ${me}))`;
}

interface Deps {
  pool: pg.Pool;
  config: Config;
  mailer: Mailer;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES_PER_MESSAGE = 6;

const uuid = z.string().uuid();

const attachments = z.array(uuid).max(MAX_IMAGES_PER_MESSAGE, "יותר מדי צילומים בהודעה אחת").default([]);

const createBody = z.object({
  kind: z.enum(["bug", "upgrade", "question"]),
  title: z.string().trim().min(3, "חסרה כותרת").max(160, "הכותרת ארוכה מדי"),
  body: z.string().trim().max(8000, "ההודעה ארוכה מדי").default(""),
  attachments,
});

const messageBody = z.object({
  body: z.string().trim().max(8000, "ההודעה ארוכה מדי").default(""),
  attachments,
  /** ההודעה שעליה משיבים, אם יש. */
  replyTo: uuid.nullish(),
});

function missingTable(error: unknown): boolean {
  return (error as { code?: string }).code === "42P01";
}

const NOT_READY = "טבלאות הפניות עוד לא קיימות במסד (מיגרציה 0050).";
const NOT_READY_51 = "פנייה מסוג שאלה דורשת את מיגרציה 0051, והיא עוד לא רצה.";

/*
 * מיגרציה 0051 מוסיפה את מה שלא נקרא, את התשובה להודעה ואת סוג
 * "שאלה". המיגרציות בייצור רצות ביד, ולכן הקוד עולה לפניה: עד
 * שהיא רצה, הפניות עובדות כמו קודם, בלי שלושת אלה.
 *
 * תשובה חיובית נשמרת לתמיד. שלילית נבדקת שוב אחרי חצי דקה.
 */
let extrasReady = false;
let extrasCheckedAt = 0;

async function hasExtras(tx: { query: (sql: string) => Promise<{ rows: unknown[] }> }): Promise<boolean> {
  if (extrasReady) return true;
  if (Date.now() - extrasCheckedAt < 30_000) return false;

  const r = await tx.query(
    `SELECT 1
       FROM information_schema.columns
      WHERE table_name = 'staff_ticket_messages' AND column_name = 'reply_to'
        AND to_regclass('staff_ticket_reads') IS NOT NULL`,
  );

  extrasReady = r.rows.length > 0;
  extrasCheckedAt = Date.now();

  return extrasReady;
}

/**
 * סוג התמונה לפי הבתים הראשונים, ולא לפי מה שהדפדפן הצהיר.
 *
 * הקובץ מוגש אחר כך חזרה לדפדפן של איש צוות אחר, מאותו מקור של
 * הפורטל. קובץ שהוכרז כתמונה והוא משהו אחר לא נכנס.
 */
function sniffImage(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }

  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";

  if (bytes.length >= 6) {
    const head = bytes.subarray(0, 6).toString("latin1");

    if (head === "GIF87a" || head === "GIF89a") return "image/gif";
  }

  if (bytes.length >= 12
    && bytes.subarray(0, 4).toString("latin1") === "RIFF"
    && bytes.subarray(8, 12).toString("latin1") === "WEBP") {
    return "image/webp";
  }

  return null;
}

export async function registerPlatformTicketRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool, config, mailer } = deps;
  const guards = createGuards(pool, config);

  /*
   * דוא"ל לשאר הצוות על הודעה חדשה.
   *
   * ההתראה שבפורטל מגיעה רק למי שהפורטל פתוח אצלו. הדוא"ל הוא
   * בשביל כל השאר, ולכן הוא נשלח לכל איש צוות פעיל חוץ מהכותב.
   *
   * שיחה ערה היא עשרות הודעות, ועשרות הודעות דוא"ל היו גורמות לכך
   * שמפסיקים לקרוא אותן. לכן לכל איש צוות נשלח דוא"ל אחד על כל
   * פנייה, עד שהוא פותח אותה: notified_at נרשם בשליחה, והשליחה
   * הבאה יוצאת רק אחרי קריאה מאוחרת ממנו. מי שהפנייה פתוחה אצלו
   * ברגע זה (קרא בשתי הדקות האחרונות) רואה את ההודעה על המסך,
   * ואינו מקבל דוא"ל.
   *
   * רץ אחרי שההודעה נשמרה, ואינו ממתין: כשל בדואר אינו סיבה
   * שההודעה עצמה תיכשל.
   */
  let notifyReady = false;
  let notifyCheckedAt = 0;

  /*
   * כל איש צוות יכול לכבות לעצמו את הדוא"ל (מיגרציה 0053).
   *
   * חסר שורה פירושו "שולחים": ברירת המחדל היא לקבל, ורק מי שכיבה
   * נרשם. עד שהטבלה קיימת כולם מקבלים, כמו לפני שהמתג נוסף.
   */
  let prefsReady = false;
  let prefsCheckedAt = 0;

  async function hasPrefs(tx: { query: (sql: string) => Promise<{ rows: unknown[] }> }): Promise<boolean> {
    if (prefsReady) return true;
    if (Date.now() - prefsCheckedAt < 30_000) return false;

    const r = await tx.query("SELECT 1 WHERE to_regclass('staff_ticket_prefs') IS NOT NULL");

    prefsReady = r.rows.length > 0;
    prefsCheckedAt = Date.now();

    return prefsReady;
  }

  function notifyStaff(ticketId: string, authorId: string, body: string, isNew: boolean): void {
    void (async () => {
      const found = await withPlatform(
        pool,
        { userId: authorId, reason: "התראת דואר על פניית צוות" },
        async (tx) => {
          if (!notifyReady) {
            if (Date.now() - notifyCheckedAt < 30_000) return null;

            const c = await tx.query(
              `SELECT 1 FROM information_schema.columns
                WHERE table_name = 'staff_ticket_reads' AND column_name = 'notified_at'`,
            );

            notifyCheckedAt = Date.now();
            notifyReady = c.rows.length > 0;

            if (!notifyReady) return null;
          }

          const t = await tx.query<{ number: number; title: string; author: string | null }>(
            `SELECT t.number, t.title,
                    (SELECT COALESCE(u.display_name, u.email) FROM users u WHERE u.id = $2) AS author
               FROM staff_tickets t WHERE t.id = $1`,
            [ticketId, authorId],
          );

          if (t.rows.length === 0) return null;

          const optOut = (await hasPrefs(tx))
            ? `AND NOT EXISTS (SELECT 1 FROM staff_ticket_prefs p
                                WHERE p.user_id = u.id AND NOT p.mail_enabled)`
            : "";

          // הבחירה והסימון בפקודה אחת, כדי ששתי הודעות סמוכות לא ישלחו שני מכתבים
          const r = await tx.query<{ user_id: string }>(
            `INSERT INTO staff_ticket_reads (user_id, ticket_id, read_at, notified_at)
             SELECT u.id, $1, '-infinity', now()
               FROM users u
              WHERE u.tenant_id IS NULL
                AND u.role IN ('platform_admin', 'support_operator')
                AND u.status = 'active'
                AND u.id <> $2
                ${optOut}
             ON CONFLICT (user_id, ticket_id) DO UPDATE SET notified_at = now()
              WHERE (staff_ticket_reads.notified_at IS NULL
                     OR staff_ticket_reads.notified_at <= staff_ticket_reads.read_at)
                AND staff_ticket_reads.read_at < now() - interval '2 minutes'
             RETURNING user_id`,
            [ticketId, authorId],
          );

          if (r.rows.length === 0) return null;

          const e = await tx.query<{ email: string }>(
            "SELECT email FROM users WHERE id = ANY($1::uuid[])",
            [r.rows.map((row) => row.user_id)],
          );

          return { ticket: t.rows[0]!, emails: e.rows.map((row) => row.email) };
        },
      );

      if (found === null) return;

      const { ticket, emails } = found;
      const author = ticket.author ?? "איש צוות";
      const base = (config.ADMIN_URL ?? config.PORTAL_URL).replace(/\/+$/, "");
      const text = body.length > 600 ? `${body.slice(0, 600)}…` : body;

      for (const to of emails) {
        try {
          await mailer.send({
            to,
            subject: isNew
              ? `Filter+‎ · פנייה חדשה #${ticket.number}: ${ticket.title}`
              : `Filter+‎ · הודעה חדשה בפנייה #${ticket.number}: ${ticket.title}`,
            body: [
              isNew
                ? `פנייה חדשה נפתחה בפניות הצוות, בידי ${author}.`
                : `הודעה חדשה בפניות הצוות, מאת ${author}.`,
              "",
              `פנייה #${ticket.number}: ${ticket.title}`,
              "",
              text !== "" ? text : "(צילום מסך, בלי טקסט)",
              "",
              "לקריאה ולתשובה, בלשונית \"פניות\" בפורטל הניהול:",
              base,
              "",
              "על הודעות נוספות בפנייה הזו לא יישלח דוא\"ל נוסף עד שתיפתח.",
              "את הדוא\"ל הזה אפשר לכבות בלשונית \"פניות\", במתג שבראש המסך.",
              "",
              "— Filter+‎",
            ].join("\n"),
          });
        } catch (error) {
          app.log.error({ err: error }, "שליחת התראת דואר על פניית צוות נכשלה.");
        }
      }
    })().catch((error: unknown) => {
      app.log.error({ err: error }, "התראת דואר על פניית צוות נכשלה.");
    });
  }

  /** רק צוות החברה. לקוח מקבל אותה תשובה כמו על כל מסלול שאין לו. */
  async function requireStaff(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    if (!isPlatformRole(request.portal!.session.user.role)) {
      await reply.code(403).send({ error: "אין הרשאה לפעולה זו.", mfaRequired: false });
    }
  }

  const staff = [guards.requireSession, requireStaff, guards.requirePlatformMfa];

  type Tx = { query: pg.PoolClient["query"] };

  /** מצרף להודעה את הצילומים שהועלו בשבילה. מחזיר false אם אחד מהם אינו של הכותב. */
  async function claim(tx: Tx, messageId: string, userId: string, ids: string[]): Promise<boolean> {
    const unique = [...new Set(ids)];

    if (unique.length === 0) return true;

    const r = await tx.query(
      `UPDATE staff_ticket_attachments
          SET message_id = $1
        WHERE id = ANY($2::uuid[]) AND message_id IS NULL AND uploaded_by = $3`,
      [messageId, unique, userId],
    );

    return (r.rowCount ?? 0) === unique.length;
  }

  // ---------------------------------------------------------------- רשימת הפניות

  app.get("/api/portal/v1/platform/tickets", { preHandler: staff }, async (request, reply) => {
    const session = request.portal!.session;

    try {
      const rows = await withPlatform(
        pool,
        { userId: session.user.userId, reason: "פניות הצוות" },
        async (tx) => {
          const extras = await hasExtras(tx);

          // הודעות של אחרים שנכתבו אחרי הפעם האחרונה שפתחתי את הפנייה
          const unread = extras
            ? `(SELECT count(*)::int FROM staff_ticket_messages m
                 WHERE m.ticket_id = t.id
                   AND m.author_id IS DISTINCT FROM $1
                   AND m.created_at > COALESCE(
                         (SELECT r.read_at FROM staff_ticket_reads r
                           WHERE r.user_id = $1 AND r.ticket_id = t.id), '-infinity'))`
            : "0";

          const r = await tx.query(
            `SELECT t.id, t.number, t.kind, t.title, t.status,
                    t.created_at, t.last_activity_at, t.closed_at,
                    ${unread} AS unread,
                    ${awaitingSql("$1")} AS awaiting,
                    COALESCE(u.display_name, u.email) AS created_by,
                    (SELECT count(*)::int FROM staff_ticket_messages m
                      WHERE m.ticket_id = t.id AND m.kind = 'message') AS messages,
                    (SELECT COALESCE(a.display_name, a.email)
                       FROM staff_ticket_messages m
                       LEFT JOIN users a ON a.id = m.author_id
                      WHERE m.ticket_id = t.id
                      ORDER BY m.created_at DESC
                      LIMIT 1) AS last_author
               FROM staff_tickets t
               LEFT JOIN users u ON u.id = t.created_by
              ORDER BY (t.status = 'open') DESC, t.last_activity_at DESC
              LIMIT 500`,
            [session.user.userId],
          );

          return r.rows as Array<Record<string, unknown>>;
        },
      );

      return reply.send({
        available: true,
        tickets: rows.map((t) => ({
          id: t["id"],
          number: t["number"],
          kind: t["kind"],
          title: t["title"],
          status: t["status"],
          createdBy: t["created_by"],
          createdAt: t["created_at"],
          lastActivityAt: t["last_activity_at"],
          lastAuthor: t["last_author"],
          closedAt: t["closed_at"],
          messages: t["messages"],
          unread: t["unread"],
          awaiting: t["awaiting"],
        })),
      });
    } catch (error) {
      // הקוד עלה לפני שהמיגרציה רצה: המסך אומר זאת, במקום שגיאה פנימית
      if (missingTable(error)) return reply.send({ available: false, tickets: [] });

      throw error;
    }
  });

  // ---------------------------------------------------------------- ההעדפה שלי

  app.get("/api/portal/v1/platform/tickets/prefs", { preHandler: staff }, async (request, reply) => {
    const session = request.portal!.session;

    const view = await withPlatform(
      pool,
      { userId: session.user.userId, reason: "פניות הצוות" },
      async (tx) => {
        if (!(await hasPrefs(tx))) return { available: false, mail: true };

        const r = await tx.query<{ mail_enabled: boolean }>(
          "SELECT mail_enabled FROM staff_ticket_prefs WHERE user_id = $1",
          [session.user.userId],
        );

        return { available: true, mail: r.rows[0]?.mail_enabled ?? true };
      },
    );

    return reply.send(view);
  });

  app.put("/api/portal/v1/platform/tickets/prefs", { preHandler: staff }, async (request, reply) => {
    const session = request.portal!.session;
    const parsed = z.object({ mail: z.boolean() }).safeParse(request.body);

    if (!parsed.success) return reply.code(400).send({ error: "בקשה שגויה" });

    const saved = await withPlatform(
      pool,
      { userId: session.user.userId, reason: "העדפת דואר בפניות הצוות" },
      async (tx) => {
        if (!(await hasPrefs(tx))) return false;

        // כל איש צוות קובע רק לעצמו: המזהה נלקח מההפעלה, ולא מהבקשה
        await tx.query(
          `INSERT INTO staff_ticket_prefs (user_id, mail_enabled)
           VALUES ($1, $2)
           ON CONFLICT (user_id) DO UPDATE SET mail_enabled = $2, updated_at = now()`,
          [session.user.userId, parsed.data.mail],
        );

        return true;
      },
    );

    if (!saved) {
      return reply.code(503).send({ error: "המתג דורש את מיגרציה 0053, והיא עוד לא רצה." });
    }

    return reply.send({ mail: parsed.data.mail });
  });

  // ---------------------------------------------------------------- מה שלא נקרא

  /*
   * כמה הודעות של אחרים עוד לא קראתי, ומה האחרונה שבהן.
   *
   * הפורטל שואל את זה כל כמה שניות, מכל מסך, ומציג התראה כשהאחרונה
   * מתחלפת. לכן התשובה קטנה, והיא אינה נכשלת כשהמיגרציה חסרה: בלי
   * הטבלאות פשוט אין מה שלא נקרא.
   */
  app.get("/api/portal/v1/platform/tickets/unread", { preHandler: staff }, async (request, reply) => {
    const session = request.portal!.session;

    try {
      const { row, awaiting } = await withPlatform(
        pool,
        { userId: session.user.userId, reason: "פניות הצוות" },
        async (tx) => {
          // כמה פניות מחכות לתגובה שלי. נשאר גם אחרי שקראתי אותן.
          const w = await tx.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM staff_tickets t WHERE ${awaitingSql("$1")}`,
            [session.user.userId],
          );

          const awaiting = w.rows[0]?.n ?? 0;

          if (!(await hasExtras(tx))) return { row: null, awaiting };

          const r = await tx.query(
            `SELECT m.id, m.kind, m.body, m.created_at,
                    t.id AS ticket_id, t.number, t.title,
                    COALESCE(a.display_name, a.email) AS author,
                    EXISTS (SELECT 1 FROM staff_ticket_attachments x WHERE x.message_id = m.id) AS has_image,
                    count(*) OVER ()::int AS total
               FROM staff_ticket_messages m
               JOIN staff_tickets t ON t.id = m.ticket_id
               LEFT JOIN users a ON a.id = m.author_id
               LEFT JOIN staff_ticket_reads r ON r.ticket_id = t.id AND r.user_id = $1
              WHERE m.author_id IS DISTINCT FROM $1
                AND m.created_at > COALESCE(r.read_at, '-infinity')
              ORDER BY m.created_at DESC, m.id DESC
              LIMIT 1`,
            [session.user.userId],
          );

          return { row: (r.rows[0] as Record<string, unknown> | undefined) ?? null, awaiting };
        },
      );

      if (row === null) return reply.send({ count: 0, latest: null, awaiting });

      return reply.send({
        count: row["total"],
        awaiting,
        latest: {
          id: row["id"],
          kind: row["kind"],
          // תחילת ההודעה בלבד: ההתראה היא קריאה לפתוח, ולא מקום לקרוא בו
          preview: String(row["body"] ?? "").slice(0, 140),
          hasImage: row["has_image"],
          at: row["created_at"],
          author: row["author"],
          ticketId: row["ticket_id"],
          number: row["number"],
          title: row["title"],
        },
      });
    } catch (error) {
      if (missingTable(error)) return reply.send({ count: 0, latest: null, awaiting: 0 });

      throw error;
    }
  });

  // ---------------------------------------------------------------- פנייה חדשה

  app.post("/api/portal/v1/platform/tickets", { preHandler: staff }, async (request, reply) => {
    const session = request.portal!.session;
    const parsed = createBody.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "בקשה שגויה" });
    }

    const { kind, title, body, attachments: ids } = parsed.data;

    if (body === "" && ids.length === 0) {
      return reply.code(400).send({ error: "יש לתאר את הפנייה, או לצרף צילום מסך." });
    }

    try {
      const created = await withPlatform(
        pool,
        { userId: session.user.userId, reason: "פתיחת פניית צוות" },
        async (tx) => {
          // לפני 0051 המסד מכיר רק תקלה ושדרוג, והיה דוחה את השורה
          if (kind === "question" && !(await hasExtras(tx))) return null;

          const t = await tx.query<{ id: string; number: number }>(
            `INSERT INTO staff_tickets (kind, title, created_by)
             VALUES ($1, $2, $3)
             RETURNING id, number`,
            [kind, title, session.user.userId],
          );

          const ticket = t.rows[0]!;

          const m = await tx.query<{ id: string }>(
            `INSERT INTO staff_ticket_messages (ticket_id, author_id, body)
             VALUES ($1, $2, $3)
             RETURNING id`,
            [ticket.id, session.user.userId, body],
          );

          const complete = await claim(tx, m.rows[0]!.id, session.user.userId, ids);

          return { ...ticket, complete };
        },
      );

      if (created === null) return reply.code(503).send({ error: NOT_READY_51 });

      notifyStaff(created.id, session.user.userId, body, true);

      return reply.code(201).send({
        id: created.id,
        number: created.number,
        // הפנייה נשמרה גם כשצילום חסר: עדיף פנייה בלי צילום על פנייה שאבדה
        ...(created.complete ? {} : { note: "הפנייה נפתחה, אבל אחד הצילומים לא נמצא ולא צורף." }),
      });
    } catch (error) {
      if (missingTable(error)) return reply.code(503).send({ error: NOT_READY });

      throw error;
    }
  });

  // ---------------------------------------------------------------- פנייה אחת, עם השיחה

  app.get("/api/portal/v1/platform/tickets/:id", { preHandler: staff }, async (request, reply) => {
    const session = request.portal!.session;
    const id = uuid.safeParse((request.params as { id?: string }).id);

    if (!id.success) return reply.code(404).send({ error: "הפנייה לא נמצאה" });

    try {
      const view = await withPlatform(
        pool,
        { userId: session.user.userId, reason: "פניות הצוות" },
        async (tx) => {
          const t = await tx.query(
            `SELECT t.id, t.number, t.kind, t.title, t.status, t.created_at, t.closed_at,
                    COALESCE(u.display_name, u.email) AS created_by,
                    COALESCE(c.display_name, c.email) AS closed_by
               FROM staff_tickets t
               LEFT JOIN users u ON u.id = t.created_by
               LEFT JOIN users c ON c.id = t.closed_by
              WHERE t.id = $1`,
            [id.data],
          );

          if (t.rows.length === 0) return null;

          const extras = await hasExtras(tx);

          // פתיחת הפנייה היא הקריאה שלה. המסך מתרענן בעצמו, ולכן מה
          // שמגיע בזמן שהיא פתוחה נחשב נקרא.
          if (extras) {
            await tx.query(
              `INSERT INTO staff_ticket_reads (user_id, ticket_id, read_at)
               VALUES ($1, $2, now())
               ON CONFLICT (user_id, ticket_id) DO UPDATE SET read_at = now()`,
              [session.user.userId, id.data],
            );
          }

          const m = await tx.query(
            `SELECT m.id, m.kind, m.body, m.created_at, m.author_id,
                    ${extras ? "m.reply_to" : "NULL::uuid AS reply_to"},
                    COALESCE(a.display_name, a.email) AS author
               FROM staff_ticket_messages m
               LEFT JOIN users a ON a.id = m.author_id
              WHERE m.ticket_id = $1
              ORDER BY m.created_at, m.id`,
            [id.data],
          );

          // בלי התוכן: התמונות נמשכות אחת אחת, רק כשהדפדפן מציג אותן
          const a = await tx.query(
            `SELECT x.id, x.message_id, x.mime, x.size_bytes
               FROM staff_ticket_attachments x
               JOIN staff_ticket_messages m ON m.id = x.message_id
              WHERE m.ticket_id = $1
              ORDER BY x.created_at, x.id`,
            [id.data],
          );

          return {
            ticket: t.rows[0] as Record<string, unknown>,
            messages: m.rows as Array<Record<string, unknown>>,
            attachments: a.rows as Array<Record<string, unknown>>,
          };
        },
      );

      if (view === null) return reply.code(404).send({ error: "הפנייה לא נמצאה" });

      const t = view.ticket;

      return reply.send({
        me: session.user.userId,
        ticket: {
          id: t["id"],
          number: t["number"],
          kind: t["kind"],
          title: t["title"],
          status: t["status"],
          createdBy: t["created_by"],
          createdAt: t["created_at"],
          closedBy: t["closed_by"],
          closedAt: t["closed_at"],
        },
        messages: view.messages.map((m) => ({
          id: m["id"],
          kind: m["kind"],
          body: m["body"],
          at: m["created_at"],
          author: m["author"],
          mine: m["author_id"] === session.user.userId,
          replyTo: m["reply_to"] ?? null,
          attachments: view.attachments
            .filter((x) => x["message_id"] === m["id"])
            .map((x) => ({ id: x["id"], mime: x["mime"], size: x["size_bytes"] })),
        })),
      });
    } catch (error) {
      if (missingTable(error)) return reply.code(503).send({ error: NOT_READY });

      throw error;
    }
  });

  // ---------------------------------------------------------------- הודעה בשיחה

  app.post("/api/portal/v1/platform/tickets/:id/messages", { preHandler: staff }, async (request, reply) => {
    const session = request.portal!.session;
    const id = uuid.safeParse((request.params as { id?: string }).id);
    const parsed = messageBody.safeParse(request.body);

    if (!id.success) return reply.code(404).send({ error: "הפנייה לא נמצאה" });

    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "בקשה שגויה" });
    }

    const { body, attachments: ids } = parsed.data;
    const replyTo = parsed.data.replyTo ?? null;

    if (body === "" && ids.length === 0) {
      return reply.code(400).send({ error: "ההודעה ריקה." });
    }

    try {
      const outcome = await withPlatform(
        pool,
        { userId: session.user.userId, reason: "הודעה בפניית צוות" },
        async (tx) => {
          const t = await tx.query<{ status: string }>(
            "SELECT status FROM staff_tickets WHERE id = $1 FOR UPDATE",
            [id.data],
          );

          if (t.rows.length === 0) return "missing" as const;

          /*
           * הודעה בפנייה סגורה פותחת אותה מחדש.
           *
           * פנייה סגורה אינה ברשימת הפתוחות, ותשובה שנכתבה בה הייתה
           * נשארת במקום שאיש אינו מסתכל בו. הפתיחה נרשמת בשיחה כמו
           * פתיחה בכפתור, אלפית שנייה לפני ההודעה, כדי שתופיע מעליה.
           */
          if (t.rows[0]!.status === "closed") {
            await tx.query(
              `UPDATE staff_tickets
                  SET status = 'open', closed_by = NULL, closed_at = NULL, last_activity_at = now()
                WHERE id = $1`,
              [id.data],
            );

            await tx.query(
              `INSERT INTO staff_ticket_messages (ticket_id, author_id, kind, created_at)
               VALUES ($1, $2, 'reopened', now() - interval '1 millisecond')`,
              [id.data, session.user.userId],
            );
          } else {
            await tx.query("UPDATE staff_tickets SET last_activity_at = now() WHERE id = $1", [id.data]);
          }

          const extras = await hasExtras(tx);

          // משיבים רק להודעה מאותה פנייה. מזהה מפנייה אחרת נשמט בשקט:
          // ההודעה עצמה חשובה יותר מהציטוט שמעליה.
          let target: string | null = null;

          if (extras && replyTo !== null) {
            const found = await tx.query(
              "SELECT 1 FROM staff_ticket_messages WHERE id = $1 AND ticket_id = $2 AND kind = 'message'",
              [replyTo, id.data],
            );

            if (found.rows.length > 0) target = replyTo;
          }

          const m = extras
            ? await tx.query<{ id: string }>(
                `INSERT INTO staff_ticket_messages (ticket_id, author_id, body, reply_to)
                 VALUES ($1, $2, $3, $4)
                 RETURNING id`,
                [id.data, session.user.userId, body, target],
              )
            : await tx.query<{ id: string }>(
                `INSERT INTO staff_ticket_messages (ticket_id, author_id, body)
                 VALUES ($1, $2, $3)
                 RETURNING id`,
                [id.data, session.user.userId, body],
              );

          return (await claim(tx, m.rows[0]!.id, session.user.userId, ids))
            ? ("ok" as const)
            : ("partial" as const);
        },
      );

      if (outcome === "missing") return reply.code(404).send({ error: "הפנייה לא נמצאה" });

      notifyStaff(id.data, session.user.userId, body, false);

      return reply.code(201).send(
        outcome === "partial"
          ? { note: "ההודעה נשלחה, אבל אחד הצילומים לא נמצא ולא צורף." }
          : {},
      );
    } catch (error) {
      if (missingTable(error)) return reply.code(503).send({ error: NOT_READY });

      throw error;
    }
  });

  // ---------------------------------------------------------------- סגירה ופתיחה מחדש

  for (const action of ["close", "reopen"] as const) {
    app.post(`/api/portal/v1/platform/tickets/:id/${action}`, { preHandler: staff }, async (request, reply) => {
      const session = request.portal!.session;
      const id = uuid.safeParse((request.params as { id?: string }).id);

      if (!id.success) return reply.code(404).send({ error: "הפנייה לא נמצאה" });

      const closing = action === "close";

      try {
        const outcome = await withPlatform(
          pool,
          { userId: session.user.userId, reason: closing ? "סגירת פניית צוות" : "פתיחת פניית צוות מחדש" },
          async (tx) => {
            // רק מעבר אמיתי: סגירה של פנייה סגורה אינה משנה דבר ואינה נרשמת בשיחה
            const t = await tx.query(
              `UPDATE staff_tickets
                  SET status = $2,
                      closed_by = $3,
                      closed_at = CASE WHEN $2 = 'closed' THEN now() ELSE NULL END,
                      last_activity_at = now()
                WHERE id = $1 AND status <> $2
                RETURNING id`,
              [id.data, closing ? "closed" : "open", closing ? session.user.userId : null],
            );

            if (t.rows.length === 0) {
              const exists = await tx.query("SELECT 1 FROM staff_tickets WHERE id = $1", [id.data]);

              return exists.rows.length === 0 ? ("missing" as const) : ("same" as const);
            }

            await tx.query(
              "INSERT INTO staff_ticket_messages (ticket_id, author_id, kind) VALUES ($1, $2, $3)",
              [id.data, session.user.userId, closing ? "closed" : "reopened"],
            );

            return "ok" as const;
          },
        );

        if (outcome === "missing") return reply.code(404).send({ error: "הפנייה לא נמצאה" });

        return reply.send({});
      } catch (error) {
        if (missingTable(error)) return reply.code(503).send({ error: NOT_READY });

        throw error;
      }
    });
  }

  // ---------------------------------------------------------------- צילומי מסך

  app.post(
    "/api/portal/v1/platform/tickets/attachments",
    { preHandler: staff, bodyLimit: MAX_IMAGE_BYTES },
    async (request, reply) => {
      const session = request.portal!.session;
      const body = request.body;

      if (!Buffer.isBuffer(body) || body.length === 0) {
        return reply.code(400).send({ error: "לא התקבל קובץ." });
      }

      const mime = sniffImage(body);

      if (mime === null) {
        return reply.code(415).send({ error: "אפשר לצרף רק תמונה: PNG, JPEG, WebP או GIF." });
      }

      try {
        const id = await withPlatform(
          pool,
          { userId: session.user.userId, reason: "צילום מסך לפניית צוות" },
          async (tx) => {
            // צילום שהועלה ולא צורף לאף הודעה: נמחק אחרי יממה
            await tx.query(
              `DELETE FROM staff_ticket_attachments
                WHERE message_id IS NULL AND created_at < now() - interval '1 day'`,
            );

            const r = await tx.query<{ id: string }>(
              `INSERT INTO staff_ticket_attachments (uploaded_by, mime, size_bytes, content)
               VALUES ($1, $2, $3, $4)
               RETURNING id`,
              [session.user.userId, mime, body.length, body],
            );

            return r.rows[0]!.id;
          },
        );

        return reply.code(201).send({ id });
      } catch (error) {
        if (missingTable(error)) return reply.code(503).send({ error: NOT_READY });

        throw error;
      }
    },
  );

  app.get("/api/portal/v1/platform/tickets/attachments/:id", { preHandler: staff }, async (request, reply) => {
    const session = request.portal!.session;
    const id = uuid.safeParse((request.params as { id?: string }).id);

    if (!id.success) return reply.code(404).send({ error: "הצילום לא נמצא" });

    try {
      const row = await withPlatform(
        pool,
        { userId: session.user.userId, reason: "צילום מסך בפניית צוות" },
        async (tx) => {
          // צילום שעוד לא צורף נראה רק למי שהעלה אותו
          const r = await tx.query<{ mime: string; content: Buffer }>(
            `SELECT mime, content FROM staff_ticket_attachments
              WHERE id = $1 AND (message_id IS NOT NULL OR uploaded_by = $2)`,
            [id.data, session.user.userId],
          );

          return r.rows[0] ?? null;
        },
      );

      if (row === null) return reply.code(404).send({ error: "הצילום לא נמצא" });

      return reply
        .header("content-type", row.mime)
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; sandbox")
        .header("content-disposition", "inline")
        // התוכן של מזהה אינו משתנה, והוא פרטי: רק בדפדפן של מי שביקש
        .header("cache-control", "private, max-age=86400, immutable")
        .send(row.content);
    } catch (error) {
      if (missingTable(error)) return reply.code(503).send({ error: NOT_READY });

      throw error;
    }
  });
}

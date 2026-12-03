import { createHash, randomBytes } from "node:crypto";

import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { z } from "zod";

import { createGuards } from "../auth/guards.ts";
import { hashPassword } from "../auth/password.ts";
import { ADMIN_AREAS, isGrantable } from "../auth/rbac.ts";
import type { Config } from "../config.ts";
import { withPlatform } from "../db/client.ts";
import type { Mailer } from "../notify/mailer.ts";

/**
 * צוות והרשאות, ויומן הפעולות.
 *
 * רק מנהל מערכת מנהל את הצוות. ההרשאה לכך ("admin.staff") אינה
 * ניתנת להענקה, ולכן איש צוות אינו יכול ליצור איש צוות אחר, וגם
 * לא להרחיב לעצמו הרשאות.
 *
 * מנהל מערכת עצמו אינו נוצר כאן. הוא נוצר בפקודה מול המסד, בידי מי
 * שמחזיק בגישה אליו: זה השער שמבדיל בין "מישהו בצוות" לבין
 * "הבעלים". מכאן נוצרים רק אנשי צוות עם תחומים מסומנים.
 *
 * איש צוות חדש אינו מקבל סיסמה מאיש: נשלח אליו קישור לקביעת
 * סיסמה, ובכניסה הראשונה הוא רושם אימות דו-שלבי. עד אז החשבון
 * במצב "מוזמן" ואינו פעיל.
 */

interface Deps {
  pool: pg.Pool;
  config: Config;
  mailer: Mailer;
}

const uuid = z.string().uuid();

const areas = z
  .array(z.string())
  .max(ADMIN_AREAS.length)
  .refine((list) => list.every(isGrantable), "תחום לא מוכר");

const createBody = z.object({
  email: z.string().trim().toLowerCase().email("כתובת לא תקינה").max(200),
  name: z.string().trim().min(1, "חסר שם").max(80),
  permissions: areas,
});

const permissionsBody = z.object({ permissions: areas });

const reasonBody = z.object({
  reason: z.string().trim().min(5, "יש לכתוב סיבה, לפחות כמה מילים").max(300),
});

function tokenHash(raw: string): Buffer {
  return createHash("sha256").update(raw, "utf8").digest();
}

function missingTable(error: unknown): boolean {
  return (error as { code?: string }).code === "42P01";
}

export async function registerPlatformStaffRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool, config, mailer } = deps;
  const guards = createGuards(pool, config);

  const staff = [
    guards.requireSession,
    guards.requirePlatformMfa,
    guards.requirePermission("admin.staff"),
  ];

  const audit = [
    guards.requireSession,
    guards.requirePlatformMfa,
    guards.requirePermission("admin.audit"),
  ];

  /** קישור לקביעת סיסמה. אותו מנגנון של איפוס סיסמה, בנוסח של הזמנה. */
  async function sendSetPassword(
    tx: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
    user: { id: string; email: string; name: string },
    ip: string,
    invite: boolean,
  ): Promise<() => Promise<boolean>> {
    const raw = randomBytes(32).toString("base64url");

    await tx.query(
      "UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL",
      [user.id],
    );

    await tx.query(
      "INSERT INTO password_resets (user_id, token_hash, requested_ip) VALUES ($1, $2, $3)",
      [user.id, tokenHash(raw), ip],
    );

    const base = (config.ADMIN_URL ?? config.PORTAL_URL).replace(/\/+$/, "");
    const url = `${base}/reset?token=${raw}`;

    // הדוא"ל יוצא אחרי שהטרנזקציה נסגרה, כדי שקישור לא יישלח על שורה שבוטלה
    return async () => {
      try {
        await mailer.send({
          to: user.email,
          subject: invite ? "Filter+‎ · הוזמנת לצוות" : "Filter+‎ · קביעת סיסמה חדשה",
          body: [
            `שלום ${user.name},`,
            "",
            invite
              ? "נפתח עבורך חשבון בפורטל הניהול של Filter+‎."
              : "התבקשה קביעת סיסמה חדשה לחשבון שלך בפורטל הניהול של Filter+‎.",
            "לקביעת סיסמה:",
            url,
            "",
            "הקישור תקף לשעה. אחרי קביעת הסיסמה, בכניסה הראשונה תתבקש לרשום",
            "אימות דו-שלבי באפליקציית אימות בטלפון.",
            "",
            "אם אינך מכיר את הבקשה, התעלם מההודעה.",
            "",
            "— Filter+‎",
          ].join("\n"),
        });

        return true;
      } catch (error) {
        app.log.error({ err: error }, "שליחת קישור לאיש צוות נכשלה.");

        return false;
      }
    };
  }

  // ---------------------------------------------------------------- רשימת הצוות

  app.get("/api/portal/v1/platform/staff", { preHandler: staff }, async (request, reply) => {
    const session = request.portal!.session;
    const actor = { userId: session.user.userId, reason: "מסך צוות" };

    const users = await withPlatform(pool, actor, async (tx) => {
      const r = await tx.query<{
        id: string; email: string; display_name: string | null; role: string; status: string;
        mfa_enrolled_at: Date | null; last_login_at: Date | null; created_at: Date;
      }>(
        `SELECT id, email::text AS email, display_name, role::text AS role, status::text AS status,
                mfa_enrolled_at, last_login_at, created_at
           FROM users WHERE tenant_id IS NULL ORDER BY created_at`,
      );

      return r.rows;
    });

    let grants = new Map<string, string[]>();
    let available = true;

    try {
      grants = await withPlatform(pool, actor, async (tx) => {
        const r = await tx.query<{ user_id: string; permission: string }>(
          "SELECT user_id, permission FROM staff_permissions");

        const map = new Map<string, string[]>();

        for (const row of r.rows) map.set(row.user_id, [...(map.get(row.user_id) ?? []), row.permission]);

        return map;
      });
    } catch (error) {
      if (!missingTable(error)) throw error;

      available = false;
    }

    // מי שהאימות שלו הוא קוד בדואר. ריק כשהטבלה (0057) עוד אינה קיימת.
    let byEmail = new Set<string>();
    let emailMfaAvailable = true;

    try {
      byEmail = await withPlatform(pool, actor, async (tx) => {
        const r = await tx.query<{ user_id: string }>("SELECT user_id FROM user_mfa_email");

        return new Set(r.rows.map((row) => row.user_id));
      });
    } catch (error) {
      if (!missingTable(error)) throw error;

      emailMfaAvailable = false;
    }

    return reply.send({
      available,
      emailMfaAvailable,
      areas: ADMIN_AREAS,
      me: session.user.userId,
      staff: users.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.display_name,
        admin: u.role === "platform_admin",
        status: u.status,
        mfa: u.mfa_enrolled_at !== null,
        mfaMethod: byEmail.has(u.id) ? "email" : "app",
        lastLoginAt: u.last_login_at?.toISOString() ?? null,
        createdAt: u.created_at.toISOString(),
        permissions: grants.get(u.id) ?? [],
      })),
    });
  });

  // ---------------------------------------------------------------- איש צוות חדש

  app.post("/api/portal/v1/platform/staff", { preHandler: staff }, async (request, reply) => {
    const session = request.portal!.session;
    const parsed = createBody.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "פרטים לא תקינים" });
    }

    const { email, name, permissions } = parsed.data;

    // סיסמה אקראית שאיש אינו רואה. איש הצוות קובע את שלו דרך הקישור.
    const placeholder = await hashPassword(randomBytes(24).toString("base64url"));

    let send: (() => Promise<boolean>) | null = null;

    const created = await withPlatform(
      pool,
      { userId: session.user.userId, reason: "יצירת איש צוות" },
      async (tx) => {
        const taken = await tx.query("SELECT 1 FROM users WHERE email = $1", [email]);

        if ((taken.rowCount ?? 0) > 0) return null;

        const r = await tx.query<{ id: string }>(
          `INSERT INTO users (tenant_id, email, password_hash, display_name, role, status)
           VALUES (NULL, $1, $2, $3, 'support_operator', 'invited')
           RETURNING id`,
          [email, placeholder, name],
        );

        const id = r.rows[0]!.id;

        for (const permission of new Set(permissions)) {
          await tx.query(
            "INSERT INTO staff_permissions (user_id, permission, granted_by) VALUES ($1, $2, $3)",
            [id, permission, session.user.userId],
          );
        }

        await tx.query(
          `INSERT INTO audit_log (actor_type, actor_id, actor_ip, action, payload)
           VALUES ('platform_user', $1, $2::inet, 'staff.created', $3)`,
          [session.user.userId, request.ip, JSON.stringify({ user: email, permissions })],
        );

        send = await sendSetPassword(tx, { id, email, name }, request.ip, true);

        return id;
      },
    );

    if (created === null) {
      return reply.code(409).send({ error: "הכתובת כבר רשומה, כאיש צוות או כלקוח." });
    }

    const sent = send !== null && await (send as () => Promise<boolean>)();

    return reply.send({
      ok: true,
      note: sent
        ? `נשלחה אל ${email} הזמנה עם קישור לקביעת סיסמה. הקישור תקף לשעה.`
        : `החשבון נוצר, אך שליחת ההזמנה נכשלה. אפשר לשלוח שוב בכפתור "שלח קישור סיסמה".`,
    });
  });

  // ---------------------------------------------------------------- שינוי הרשאות

  app.put<{ Params: { id: string } }>(
    "/api/portal/v1/platform/staff/:id/permissions",
    { preHandler: staff },
    async (request, reply) => {
      const session = request.portal!.session;
      const parsed = permissionsBody.safeParse(request.body);

      if (!parsed.success || !uuid.safeParse(request.params.id).success) {
        return reply.code(400).send({ error: "בקשה לא תקינה" });
      }

      const done = await withPlatform(
        pool,
        { userId: session.user.userId, reason: "שינוי הרשאות צוות" },
        async (tx) => {
          const target = await tx.query<{ email: string; role: string }>(
            "SELECT email::text AS email, role::text AS role FROM users WHERE id = $1 AND tenant_id IS NULL",
            [request.params.id],
          );

          if (!target.rows[0]) return "missing" as const;

          // מנהל מערכת מחזיק בכל התחומים מעצם התפקיד, ואין מה לסמן לו
          if (target.rows[0].role === "platform_admin") return "admin" as const;

          await tx.query("DELETE FROM staff_permissions WHERE user_id = $1", [request.params.id]);

          for (const permission of new Set(parsed.data.permissions)) {
            await tx.query(
              "INSERT INTO staff_permissions (user_id, permission, granted_by) VALUES ($1, $2, $3)",
              [request.params.id, permission, session.user.userId],
            );
          }

          await tx.query(
            `INSERT INTO audit_log (actor_type, actor_id, actor_ip, action, payload)
             VALUES ('platform_user', $1, $2::inet, 'staff.permissions_changed', $3)`,
            [session.user.userId, request.ip,
              JSON.stringify({ user: target.rows[0].email, permissions: parsed.data.permissions })],
          );

          return "ok" as const;
        },
      );

      if (done === "missing") return reply.code(404).send({ error: "איש הצוות אינו קיים" });

      if (done === "admin") {
        return reply.code(409).send({ error: "מנהל מערכת מחזיק בכל ההרשאות, ואי אפשר לצמצם אותן מכאן." });
      }

      return reply.send({ ok: true, note: "ההרשאות עודכנו, ונכנסות לתוקף מיד." });
    },
  );

  // ---------------------------------------------------------------- השבתה והפעלה

  app.post<{ Params: { id: string }; Body: { enabled?: boolean } }>(
    "/api/portal/v1/platform/staff/:id/status",
    { preHandler: staff },
    async (request, reply) => {
      const session = request.portal!.session;
      const enabled = (request.body as { enabled?: unknown })?.enabled === true;

      if (!uuid.safeParse(request.params.id).success) {
        return reply.code(404).send({ error: "איש הצוות אינו קיים" });
      }

      // מי שמשבית את עצמו ננעל בחוץ, ואין מי שיחזיר אותו
      if (request.params.id === session.user.userId) {
        return reply.code(409).send({ error: "אי אפשר להשבית את החשבון שאיתו אתה מחובר." });
      }

      const done = await withPlatform(
        pool,
        { userId: session.user.userId, reason: "השבתה או הפעלה של איש צוות" },
        async (tx) => {
          const target = await tx.query<{ email: string; role: string; mfa: boolean }>(
            `SELECT email::text AS email, role::text AS role, mfa_enrolled_at IS NOT NULL AS mfa
               FROM users WHERE id = $1 AND tenant_id IS NULL`,
            [request.params.id],
          );

          if (!target.rows[0]) return "missing" as const;

          // מנהל מערכת אינו מושבת מכאן: זה נעשה מול המסד, בידי הבעלים
          if (target.rows[0].role === "platform_admin") return "admin" as const;

          /*
           * חשבון צוות פעיל חייב אימות דו-שלבי. מי שעוד לא רשם
           * חוזר למצב "מוזמן", וירשום בכניסה הבאה.
           */
          const status = !enabled ? "disabled" : target.rows[0].mfa ? "active" : "invited";

          await tx.query("UPDATE users SET status = $2::user_status WHERE id = $1", [request.params.id, status]);

          if (!enabled) {
            await tx.query(
              "UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
              [request.params.id],
            );
          }

          await tx.query(
            `INSERT INTO audit_log (actor_type, actor_id, actor_ip, action, payload)
             VALUES ('platform_user', $1, $2::inet, $3, $4)`,
            [session.user.userId, request.ip, enabled ? "staff.enabled" : "staff.disabled",
              JSON.stringify({ user: target.rows[0].email })],
          );

          return "ok" as const;
        },
      );

      if (done === "missing") return reply.code(404).send({ error: "איש הצוות אינו קיים" });

      if (done === "admin") {
        return reply.code(409).send({ error: "מנהל מערכת אינו מושבת מכאן." });
      }

      return reply.send({
        ok: true,
        note: enabled ? "החשבון הופעל." : "החשבון הושבת, וכל ההפעלות שלו נותקו.",
      });
    },
  );

  // ---------------------------------------------------------------- קישור סיסמה ואיפוס אימות

  app.post<{ Params: { id: string } }>(
    "/api/portal/v1/platform/staff/:id/send-reset",
    { preHandler: staff },
    async (request, reply) => {
      const session = request.portal!.session;

      if (!uuid.safeParse(request.params.id).success) {
        return reply.code(404).send({ error: "איש הצוות אינו קיים" });
      }

      let send: (() => Promise<boolean>) | null = null;

      const target = await withPlatform(
        pool,
        { userId: session.user.userId, reason: "קישור סיסמה לאיש צוות" },
        async (tx) => {
          const r = await tx.query<{ id: string; email: string; display_name: string | null; status: string }>(
            `SELECT id, email::text AS email, display_name, status::text AS status
               FROM users WHERE id = $1 AND tenant_id IS NULL`,
            [request.params.id],
          );

          const found = r.rows[0];

          if (!found || found.status === "disabled") return found ?? null;

          send = await sendSetPassword(
            tx, { id: found.id, email: found.email, name: found.display_name ?? found.email }, request.ip, false);

          await tx.query(
            `INSERT INTO audit_log (actor_type, actor_id, actor_ip, action, payload)
             VALUES ('platform_user', $1, $2::inet, 'staff.password_link_sent', $3)`,
            [session.user.userId, request.ip, JSON.stringify({ user: found.email })],
          );

          return found;
        },
      );

      if (target === null) return reply.code(404).send({ error: "איש הצוות אינו קיים" });
      if (target.status === "disabled") return reply.code(409).send({ error: "החשבון מושבת." });

      const sent = send !== null && await (send as () => Promise<boolean>)();

      return sent
        ? reply.send({ ok: true, note: `נשלח אל ${target.email} קישור לקביעת סיסמה. הוא תקף לשעה.` })
        : reply.code(502).send({ error: "שליחת הדוא\"ל נכשלה. כדאי לבדוק את הגדרות הדואר היוצא." });
    },
  );

  /**
   * איפוס אימות דו-שלבי לאיש צוות שאיבד את הטלפון.
   *
   * החשבון חוזר למצב "מוזמן": המסד אינו מרשה חשבון צוות פעיל בלי
   * אימות דו-שלבי, ובכניסה הבאה הוא נרשם מחדש.
   */
  app.post<{ Params: { id: string } }>(
    "/api/portal/v1/platform/staff/:id/reset-mfa",
    { preHandler: staff },
    async (request, reply) => {
      const session = request.portal!.session;
      const parsed = reasonBody.safeParse(request.body);

      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "חסרה סיבה" });
      }

      if (!uuid.safeParse(request.params.id).success) {
        return reply.code(404).send({ error: "איש הצוות אינו קיים" });
      }

      if (request.params.id === session.user.userId) {
        return reply.code(409).send({ error: "אי אפשר לאפס את האימות של החשבון שאיתו אתה מחובר." });
      }

      const done = await withPlatform(
        pool,
        { userId: session.user.userId, reason: "איפוס אימות דו-שלבי לאיש צוות" },
        async (tx) => {
          const r = await tx.query<{ email: string }>(
            `UPDATE users
                SET mfa_secret = NULL, mfa_enrolled_at = NULL,
                    status = CASE WHEN status = 'disabled' THEN status ELSE 'invited'::user_status END
              WHERE id = $1 AND tenant_id IS NULL AND role = 'support_operator'
          RETURNING email::text AS email`,
            [request.params.id],
          );

          if (!r.rows[0]) return null;

          await tx.query(
            "UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
            [request.params.id],
          );

          await tx.query(
            `INSERT INTO audit_log (actor_type, actor_id, actor_ip, action, payload)
             VALUES ('platform_user', $1, $2::inet, 'staff.mfa_reset', $3)`,
            [session.user.userId, request.ip,
              JSON.stringify({ user: r.rows[0].email, reason: parsed.data.reason })],
          );

          return r.rows[0];
        },
      );

      if (done === null) {
        return reply.code(404).send({ error: "איש הצוות אינו קיים, או שהוא מנהל מערכת." });
      }

      return reply.send({
        ok: true,
        note: `האימות הדו-שלבי של ${done.email} אופס. בכניסה הבאה הוא ירשום אותו מחדש.`,
      });
    },
  );

  /**
   * קובע איך איש צוות מאמת: באפליקציה, או בקוד שנשלח בדואר.
   *
   * דואר: מסומן שהוא רשום לאימות, כך שבכניסה הבאה הוא מתבקש לקוד
   * ואינו נשלח לרשום אפליקציה. אפליקציה שכבר נרשמה נשארת.
   *
   * אפליקציה: הסימון מוסר. מי שמעולם לא רשם אפליקציה חוזר למצב
   * "מוזמן" ורושם אותה בכניסה הבאה, בדיוק כמו אחרי איפוס.
   *
   * רק לאנשי צוות, לא למנהלי מערכת: חשבון שיכול להעניק הרשאות
   * ולשנות את האימות של אחרים נשאר על אפליקציה.
   */
  app.post<{ Params: { id: string } }>(
    "/api/portal/v1/platform/staff/:id/mfa-method",
    { preHandler: staff },
    async (request, reply) => {
      const session = request.portal!.session;
      const parsed = z.object({ method: z.enum(["app", "email"]) }).safeParse(request.body);

      if (!parsed.success) return reply.code(400).send({ error: "בקשה לא תקינה" });

      if (!uuid.safeParse(request.params.id).success) {
        return reply.code(404).send({ error: "איש הצוות אינו קיים" });
      }

      const email = parsed.data.method === "email";

      let done: { email: string; reenroll: boolean } | null;

      try {
        done = await withPlatform(
          pool,
          { userId: session.user.userId, reason: "שינוי שיטת האימות של איש צוות" },
          async (tx) => {
            const u = await tx.query<{ email: string; mfa_secret: string | null }>(
              `SELECT email::text AS email, mfa_secret
                 FROM users
                WHERE id = $1 AND tenant_id IS NULL AND role = 'support_operator'`,
              [request.params.id],
            );

            const user = u.rows[0];

            if (!user) return null;

            let reenroll = false;

            if (email) {
              await tx.query(
                `INSERT INTO user_mfa_email (user_id, enabled_by) VALUES ($1, $2)
                 ON CONFLICT (user_id) DO NOTHING`,
                [request.params.id, session.user.userId],
              );

              await tx.query(
                "UPDATE users SET mfa_enrolled_at = COALESCE(mfa_enrolled_at, now()) WHERE id = $1",
                [request.params.id],
              );
            } else {
              await tx.query("DELETE FROM user_mfa_email WHERE user_id = $1", [request.params.id]);

              if (user.mfa_secret === null) {
                reenroll = true;

                await tx.query(
                  `UPDATE users
                      SET mfa_enrolled_at = NULL,
                          status = CASE WHEN status = 'disabled' THEN status ELSE 'invited'::user_status END
                    WHERE id = $1`,
                  [request.params.id],
                );

                await tx.query(
                  "UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
                  [request.params.id],
                );
              }
            }

            await tx.query(
              `INSERT INTO audit_log (actor_type, actor_id, actor_ip, action, payload)
               VALUES ('platform_user', $1, $2::inet, 'staff.mfa_method', $3)`,
              [session.user.userId, request.ip,
                JSON.stringify({ user: user.email, method: parsed.data.method })],
            );

            return { email: user.email, reenroll };
          },
        );
      } catch (error) {
        if (!missingTable(error)) throw error;

        return reply.code(503).send({ error: "ההגדרה הזו עוד לא זמינה בשרת. יש להריץ את מיגרציה 0057." });
      }

      if (done === null) {
        return reply.code(404).send({ error: "איש הצוות אינו קיים, או שהוא מנהל מערכת." });
      }

      return reply.send({
        ok: true,
        note: email
          ? `מעכשיו ${done.email} יקבל את קוד האימות בדואר, בכל כניסה.`
          : done.reenroll
            ? `${done.email} חזר לאימות באפליקציה. בכניסה הבאה הוא ירשום אותה.`
            : `${done.email} חזר לאימות באפליקציה.`,
      });
    },
  );

  // ---------------------------------------------------------------- יומן הפעולות

  app.get<{ Querystring: { q?: string } }>(
    "/api/portal/v1/platform/audit",
    { preHandler: audit },
    async (request, reply) => {
      const session = request.portal!.session;
      const q = typeof request.query.q === "string" ? request.query.q.trim().slice(0, 80) : "";

      const rows = await withPlatform(
        pool,
        { userId: session.user.userId, reason: "יומן פעולות" },
        async (tx) => {
          const r = await tx.query(
            `SELECT a.at, a.action, a.payload,
                    CASE
                      WHEN a.actor_type IN ('platform_user', 'tenant_user') AND u.role IS NOT NULL
                        THEN CASE WHEN u.role IN ('platform_admin', 'support_operator')
                                  THEN 'platform_user' ELSE 'tenant_user' END
                      ELSE a.actor_type::text
                    END AS actor_type,
                    u.email::text AS actor_email, t.name AS tenant_name, a.tenant_id
               FROM audit_log a
               LEFT JOIN users u ON u.id = a.actor_id
               LEFT JOIN tenants t ON t.id = a.tenant_id
              WHERE $1 = ''
                 OR a.action ILIKE '%' || $1 || '%'
                 OR u.email::text ILIKE '%' || $1 || '%'
                 OR t.name ILIKE '%' || $1 || '%'
              ORDER BY a.at DESC LIMIT 300`,
            [q],
          );

          return r.rows;
        },
      );

      return reply.send({ entries: rows });
    },
  );
}

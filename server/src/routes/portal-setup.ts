import { randomBytes } from "node:crypto";

import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { z } from "zod";

import { hashEnrollToken } from "../auth/device-token.ts";
import { createGuards } from "../auth/guards.ts";
import type { Config } from "../config.ts";
import { withPlatform } from "../db/client.ts";
import { fileNameForToken } from "../installer/filename.ts";
import type { Mailer } from "../notify/mailer.ts";

/**
 * אשף הגדרת החשבון, ומה שנשען עליו.
 *
 * ההרשמה פותחת חשבון, והאשף מגדיר אותו: סיסמה לשינויים, מי מחזיק
 * את המפתח, רשתות, רשימה לבנה, הגדרות נוספות, תוכנית, והתקנה.
 *
 * רוב השלבים אינם שומרים כאן דבר. הנאמן נשמר במסלולי הנאמן, הרשימה
 * הלבנה במסלולים שלה, וכן הלאה: האשף הוא סדר שבו עוברים על מסכים
 * קיימים, ולא עותק שני שלהם. מה שנשמר כאן הוא רק ההתקדמות עצמה,
 * ושלושה דברים שלא היה להם בית: בחירת תוכנית, כתובת לחשבוניות,
 * וזימוני התקנה.
 *
 * שני מצבים שונים, ושניהם מוצגים לבעל החשבון:
 *
 *   האשף נסגר (setup_completed_at): הוא עבר על כל השלבים.
 *
 *   החשבון מוגדר במלואו: האשף נסגר, ואין שלב שמחכה למשהו. שלב
 *   מחכה כשהוא תלוי במה שעוד לא קרה, למשל הקלטת רשימה לבנה
 *   שדורשת מחשב מותקן, או נאמן שעוד לא אישר.
 */

export const SETUP_STEPS = [
  "password", "key", "networks", "whitelist", "extras", "plan", "install",
] as const;

export type SetupStep = (typeof SETUP_STEPS)[number];

/** done: הושלם. skipped: בעל החשבון דילג. waiting: נבחר, ומחכה לתנאי חיצוני. */
const STEP_STATES = ["done", "skipped", "waiting"] as const;

type StepState = (typeof STEP_STATES)[number];

type SetupMap = Partial<Record<SetupStep, { state: StepState; at: string }>>;

const stepBody = z.object({ state: z.enum(STEP_STATES) });

const planBody = z.object({
  planId: z.string().uuid(),
  interval: z.enum(["monthly", "yearly"]),
});

const billingEmailBody = z.object({
  /** ריק פירושו: לשלוח לכתובת ההרשמה. */
  email: z.union([z.literal(""), z.string().trim().toLowerCase().email().max(254)]),
});

const inviteBody = z.object({
  invites: z
    .array(z.object({
      email: z.string().trim().toLowerCase().email("כתובת לא תקינה").max(254),
      name: z.string().trim().max(80).optional(),
    }))
    .min(1, "יש להזין לפחות כתובת אחת")
    .max(50),
});

interface Deps {
  pool: pg.Pool;
  config: Config;
  mailer: Mailer;
}

const INVITE_DAYS = 14;

export async function registerSetupRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool, config, mailer } = deps;
  const guards = createGuards(pool, config);
  const base = [guards.requireSession, guards.requirePlatformMfa];
  const portalUrl = config.PORTAL_URL.replace(/\/+$/, "");

  /** רק בעל חשבון מגדיר את החשבון. */
  function owner(request: { portal?: { session: { user: { userId: string; role: string; tenantId: string | null } } } }):
    { tenantId: string; userId: string } | null {
    const user = request.portal?.session.user;

    return user && user.role === "tenant_owner" && user.tenantId
      ? { tenantId: user.tenantId, userId: user.userId }
      : null;
  }

  const actor = (userId: string, reason: string) => ({ userId, reason });

  // ---------------------------------------------------------------- מצב האשף

  app.get("/api/portal/v1/setup", { preHandler: base }, async (request, reply) => {
    const who = owner(request);

    // צוות החברה ומשתמשים שאינם בעלי חשבון אינם רואים אשף
    if (who === null) return reply.send({ applies: false });

    const row = await withPlatform(pool, actor(who.userId, "מצב אשף ההגדרה"), async (tx) => {
      const r = await tx.query<{
        setup: SetupMap;
        setup_completed_at: Date | null;
        billing_email: string | null;
        contact_email: string | null;
        has_password: boolean;
        google: boolean;
        devices: number;
      }>(
        `SELECT t.setup, t.setup_completed_at, t.billing_email::text, t.contact_email::text,
                u.password_hash IS NOT NULL AS has_password,
                u.google_sub IS NOT NULL    AS google,
                (SELECT count(*) FROM devices d
                  WHERE d.tenant_id = t.id AND d.status <> 'uninstalled')::int AS devices
           FROM tenants t
           JOIN users u ON u.id = $2
          WHERE t.id = $1`,
        [who.tenantId, who.userId],
      );

      return r.rows[0] ?? null;
    });

    if (row === null) return reply.send({ applies: false });

    const steps = SETUP_STEPS.map((key) => ({
      key,
      state: row.setup[key]?.state ?? "todo",
      at: row.setup[key]?.at ?? null,
    }));

    const waiting = steps.filter((s) => s.state === "waiting").length;
    const untouched = steps.filter((s) => s.state === "todo").length;

    return reply.send({
      applies: true,
      steps,
      completedAt: row.setup_completed_at?.toISOString() ?? null,

      /*
       * שלושה מצבים, ולא דגל אחד.
       *
       *   open     האשף עוד לא נסגר
       *   waiting  האשף נסגר, ויש שלבים שמחכים
       *   complete הכול מוגדר
       */
      status: row.setup_completed_at === null ? "open" : waiting > 0 ? "waiting" : "complete",
      waiting,
      untouched,

      hasPassword: row.has_password,
      googleLinked: row.google,
      deviceCount: row.devices,
      billingEmail: row.billing_email,
      contactEmail: row.contact_email,
    });
  });

  app.post<{ Params: { key: string } }>(
    "/api/portal/v1/setup/steps/:key",
    { preHandler: base },
    async (request, reply) => {
      const who = owner(request);

      if (who === null) return reply.code(403).send({ error: "רק בעל החשבון מגדיר את החשבון" });

      const key = request.params.key as SetupStep;
      const parsed = stepBody.safeParse(request.body);

      if (!SETUP_STEPS.includes(key) || !parsed.success) {
        return reply.code(400).send({ error: "שלב לא מוכר" });
      }

      await withPlatform(pool, actor(who.userId, "התקדמות באשף ההגדרה"), async (tx) => {
        await tx.query(
          `UPDATE tenants
              SET setup = setup || jsonb_build_object($2::text,
                    jsonb_build_object('state', $3::text, 'at', now())),
                  updated_at = now()
            WHERE id = $1`,
          [who.tenantId, key, parsed.data.state],
        );
      });

      return reply.send({ ok: true });
    },
  );

  /** סגירת האשף. שלב שלא נגעו בו נרשם כדילוג, כדי שהמצב יהיה מפורש. */
  app.post("/api/portal/v1/setup/complete", { preHandler: base }, async (request, reply) => {
    const who = owner(request);

    if (who === null) return reply.code(403).send({ error: "רק בעל החשבון מגדיר את החשבון" });

    await withPlatform(pool, actor(who.userId, "סגירת אשף ההגדרה"), async (tx) => {
      const current = await tx.query<{ setup: SetupMap }>(
        "SELECT setup FROM tenants WHERE id = $1 FOR UPDATE",
        [who.tenantId],
      );

      const setup: SetupMap = { ...(current.rows[0]?.setup ?? {}) };
      const now = new Date().toISOString();

      for (const key of SETUP_STEPS) {
        if (setup[key] === undefined) setup[key] = { state: "skipped", at: now };
      }

      await tx.query(
        `UPDATE tenants
            SET setup = $2, setup_completed_at = COALESCE(setup_completed_at, now()),
                updated_at = now()
          WHERE id = $1`,
        [who.tenantId, JSON.stringify(setup)],
      );
    });

    return reply.send({ ok: true });
  });

  // ---------------------------------------------------------------- תוכנית

  /*
   * בחירת תוכנית.
   *
   * הסליקה עוד לא מחוברת, ולכן הבחירה אינה מחייבת דבר: המנוי נשאר
   * trialing עד סוף תקופת הניסיון, והיא קובעת שני דברים אמיתיים
   * כבר עכשיו. הראשון, מכסת המחשבים: רישום מחשב נבדק מולה. השני,
   * המחיר שיוצג ללקוח כשהסליקה תחובר, כפי שהיה ביום הבחירה.
   *
   * מי שלא בוחר נשאר על תוכנית הניסיון שקיבל בהרשמה: חמישה מחשבים.
   *
   * הקטנה מתחת למספר המחשבים הרשומים נדחית. אחרת המכסה הייתה מספר
   * על המסך שהמציאות כבר עברה אותו.
   */
  app.post("/api/portal/v1/subscription/plan", { preHandler: base }, async (request, reply) => {
    const who = owner(request);

    if (who === null) return reply.code(403).send({ error: "רק בעל החשבון בוחר תוכנית" });

    const parsed = planBody.safeParse(request.body);

    if (!parsed.success) return reply.code(400).send({ error: "בקשה לא תקינה" });

    const { planId, interval } = parsed.data;

    const result = await withPlatform(pool, actor(who.userId, "בחירת תוכנית"), async (tx) => {
      const plan = await tx.query<{
        id: string; name: string; device_limit: number;
        monthly_agorot: number; yearly_agorot: number; features: string[];
      }>(
        `SELECT id, name, device_limit, monthly_agorot, yearly_agorot, features
           FROM plans WHERE id = $1 AND active`,
        [planId],
      );

      const p = plan.rows[0];

      if (!p) return { kind: "no-plan" as const };

      const used = await tx.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM devices WHERE tenant_id = $1 AND status <> 'uninstalled'",
        [who.tenantId],
      );

      if ((used.rows[0]?.n ?? 0) > p.device_limit) {
        return { kind: "too-small" as const, used: used.rows[0]!.n, limit: p.device_limit };
      }

      const price = interval === "yearly" ? p.yearly_agorot : p.monthly_agorot;

      const live = await tx.query<{ id: string; status: string }>(
        "SELECT id, status::text FROM subscriptions WHERE tenant_id = $1 AND status <> 'canceled' FOR UPDATE",
        [who.tenantId],
      );

      const current = live.rows[0];

      // מנוי שכבר משלם משתנה דרך המוקד: שם יש חיוב, זיכוי יחסי וחשבונית
      if (current && current.status !== "trialing") return { kind: "paying" as const };

      if (current) {
        await tx.query(
          `UPDATE subscriptions
              SET plan_id = $2, interval_unit = $3::billing_interval, price_agorot = $4,
                  device_limit = $5, features = $6, updated_at = now()
            WHERE id = $1`,
          [current.id, p.id, interval, price, p.device_limit, p.features],
        );
      } else {
        await tx.query(
          `INSERT INTO subscriptions
             (tenant_id, plan_id, interval_unit, status, price_agorot, device_limit,
              features, current_period_end)
           SELECT $1, $2, $3::billing_interval, 'trialing', $4, $5, $6, t.trial_ends_at
             FROM tenants t WHERE t.id = $1`,
          [who.tenantId, p.id, interval, price, p.device_limit, p.features],
        );
      }

      await tx.query(
        `INSERT INTO audit_log (actor_type, actor_id, action, target_type, target_id, tenant_id, payload)
         VALUES ('tenant_user', $1, 'subscription.plan_chosen', 'tenant', $2, $2, $3)`,
        [who.userId, who.tenantId, JSON.stringify({ plan: p.name, interval, deviceLimit: p.device_limit })],
      );

      return { kind: "ok" as const, name: p.name, limit: p.device_limit };
    });

    if (result.kind === "no-plan") return reply.code(404).send({ error: "התוכנית אינה זמינה" });

    if (result.kind === "paying") {
      return reply.code(409).send({ error: "שינוי תוכנית במנוי פעיל נעשה דרך המוקד." });
    }

    if (result.kind === "too-small") {
      return reply.code(409).send({
        error: `בחשבון רשומים ${result.used} מחשבים, והתוכנית כוללת ${result.limit}. `
          + "יש לבחור תוכנית גדולה יותר, או להסיר מחשבים מהחשבון.",
      });
    }

    return reply.send({ ok: true, planName: result.name, deviceLimit: result.limit });
  });

  /** לאן נשלחות חשבוניות, כשזו אינה כתובת ההרשמה. */
  app.put("/api/portal/v1/account/billing-email", { preHandler: base }, async (request, reply) => {
    const who = owner(request);

    if (who === null) return reply.code(403).send({ error: "רק בעל החשבון משנה פרטי חיוב" });

    const parsed = billingEmailBody.safeParse(request.body);

    if (!parsed.success) return reply.code(400).send({ error: "כתובת המייל אינה תקינה" });

    await withPlatform(pool, actor(who.userId, "כתובת לחשבוניות"), async (tx) => {
      await tx.query(
        "UPDATE tenants SET billing_email = NULLIF($2, ''), updated_at = now() WHERE id = $1",
        [who.tenantId, parsed.data.email],
      );
    });

    return reply.send({ ok: true });
  });

  // ---------------------------------------------------------------- רישיונות וזימונים

  /**
   * כמה רישיונות יש, וכמה פנויים.
   *
   * זימון שנשלח וטרם נוצל תופס רישיון. בלי זה אפשר לשלוח עשרים
   * זימונים לחשבון של חמישה, וחמישה עשר אנשים היו מגלים זאת רק
   * כשהמתקין דוחה אותם.
   */
  async function seats(tx: { query: pg.ClientBase["query"] }, tenantId: string) {
    const r = await tx.query<{ device_limit: number | null; used: number; invited: number }>(
      `SELECT (SELECT s.device_limit FROM subscriptions s
                WHERE s.tenant_id = $1 AND s.status <> 'canceled') AS device_limit,
              (SELECT count(*) FROM devices d
                WHERE d.tenant_id = $1 AND d.status <> 'uninstalled')::int AS used,
              (SELECT count(*) FROM enroll_tokens e
                WHERE e.tenant_id = $1 AND e.invited_email IS NOT NULL
                  AND e.revoked_at IS NULL AND e.expires_at > now()
                  AND e.uses < e.max_uses)::int AS invited`,
      [tenantId],
    );

    const row = r.rows[0]!;

    return {
      // חשבון ותיק בלי שורת מנוי אינו מוגבל, כמו לפני 0047
      limit: row.device_limit,
      used: row.used,
      invited: row.invited,
      free: row.device_limit === null ? null : Math.max(0, row.device_limit - row.used - row.invited),
    };
  }

  app.get("/api/portal/v1/install-invites", { preHandler: base }, async (request, reply) => {
    const who = owner(request);

    if (who === null) return reply.code(403).send({ error: "רק בעל החשבון מזמין להתקנה" });

    const data = await withPlatform(pool, actor(who.userId, "רשימת זימוני התקנה"), async (tx) => {
      const list = await tx.query<{
        id: string; invited_email: string; invited_name: string | null;
        created_at: Date; expires_at: Date; uses: number; revoked_at: Date | null; expired: boolean;
      }>(
        `SELECT id, invited_email::text, invited_name, created_at, expires_at, uses, revoked_at,
                expires_at <= now() AS expired
           FROM enroll_tokens
          WHERE tenant_id = $1 AND invited_email IS NOT NULL
          ORDER BY created_at DESC
          LIMIT 200`,
        [who.tenantId],
      );

      return { seats: await seats(tx, who.tenantId), rows: list.rows };
    });

    return reply.send({
      seats: data.seats,
      invites: data.rows.map((r) => ({
        id: r.id,
        email: r.invited_email,
        name: r.invited_name,
        sentAt: r.created_at.toISOString(),
        expiresAt: r.expires_at.toISOString(),
        // installed: המתקין רץ והמחשב נרשם. pending: נשלח וטרם נוצל.
        status: r.uses > 0 ? "installed" : r.revoked_at !== null ? "canceled" : r.expired ? "expired" : "pending",
      })),
    });
  });

  app.post("/api/portal/v1/install-invites", { preHandler: base }, async (request, reply) => {
    const who = owner(request);

    if (who === null) return reply.code(403).send({ error: "רק בעל החשבון מזמין להתקנה" });

    const parsed = inviteBody.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "בקשה לא תקינה" });
    }

    // כתובת שהוקלדה פעמיים היא זימון אחד
    const wanted = [...new Map(parsed.data.invites.map((i) => [i.email, i])).values()];

    const prepared = await withPlatform(pool, actor(who.userId, "זימון להתקנה"), async (tx) => {
      // נעילת שורת הדייר, כדי ששתי שליחות במקביל לא יספרו אותה מכסה פנויה
      const tenant = await tx.query<{ name: string }>(
        "SELECT name FROM tenants WHERE id = $1 FOR UPDATE",
        [who.tenantId],
      );

      const state = await seats(tx, who.tenantId);

      if (state.free !== null && wanted.length > state.free) {
        return { kind: "no-seats" as const, state };
      }

      const issued: Array<{ email: string; name: string | null; token: string }> = [];

      for (const invite of wanted) {
        const token = `ENR-${randomBytes(12).toString("hex").toUpperCase()}`;

        /*
         * אותה רצפה כמו בקישור שבעל החשבון מוריד בעצמו (ראו ההערה
         * ב-portal-signup): מצב תצפית, עד שתתקבל החלטה להפעיל אכיפה.
         */
        await tx.query(
          `INSERT INTO enroll_tokens
             (tenant_id, token_hash, install_profile, enforcement_mode, policy_floor,
              max_uses, expires_at, created_by, invited_email, invited_name)
           VALUES ($1, $2, 'organization', 'enforce', $3, 1,
                   now() + make_interval(days => $4), $5, $6, $7)`,
          [
            who.tenantId,
            hashEnrollToken(token),
            JSON.stringify({
              mode: "monitor", onRedAction: "warn",
              minScoreForGreen: 85, minScoreForYellow: 60, requireProvider: [],
            }),
            INVITE_DAYS,
            who.userId,
            invite.email,
            invite.name ?? null,
          ],
        );

        issued.push({ email: invite.email, name: invite.name ?? null, token });
      }

      await tx.query(
        `INSERT INTO audit_log (actor_type, actor_id, action, target_type, target_id, tenant_id, payload)
         VALUES ('tenant_user', $1, 'install.invited', 'tenant', $2, $2, $3)`,
        [who.userId, who.tenantId, JSON.stringify({ sent: issued.length })],
      );

      return { kind: "ok" as const, issued, tenantName: tenant.rows[0]?.name ?? "" };
    });

    if (prepared.kind === "no-seats") {
      const s = prepared.state;

      return reply.code(409).send({
        error: s.free === 0
          ? `אין רישיון פנוי. המנוי כולל ${s.limit} מחשבים: ${s.used} רשומים ו-${s.invited} זימונים פתוחים.`
          : `נשארו ${s.free} רישיונות פנויים, וביקשת לשלוח ${wanted.length} זימונים.`,
        seats: s,
      });
    }

    /*
     * השליחה אחרי שהטרנזקציה נסגרה.
     *
     * דוא"ל שיצא לפני commit שנכשל הוא קישור שאינו עובד בתיבה של
     * מישהו. ההפך, אסימון שנשמר ודוא"ל שלא יצא, מדווח כאן לבעל
     * החשבון בשמו, והוא יכול לשלוח שוב.
     */
    const failed: string[] = [];

    for (const invite of prepared.issued) {
      try {
        await sendInvite(prepared.tenantName, invite);
      } catch (error) {
        app.log.warn({ err: error, to: invite.email }, "שליחת זימון התקנה נכשלה");
        failed.push(invite.email);
      }
    }

    return reply.send({ ok: true, sent: prepared.issued.length - failed.length, failed });
  });

  function sendInvite(
    tenantName: string,
    invite: { email: string; name: string | null; token: string },
  ): Promise<void> {
    return mailer.send({
      to: invite.email,
      subject: `התקנת Filter+ במחשב שלך (${tenantName})`,
      body: [
        invite.name ? `${invite.name} שלום,` : "שלום,",
        "",
        `${tenantName} ביקשו להתקין במחשב שלך את Filter+, תוכנת סינון אינטרנט.`,
        "",
        "ההתקנה:",
        `  1. מורידים את המתקין מהקישור: ${portalUrl}/d/${fileNameForToken(invite.token)}`,
        "  2. מריצים את הקובץ במחשב שעליו רוצים להתקין. אין מה להקליד.",
        "",
        "הקובץ כבר מקושר לחשבון: קוד הרישום נמצא בשם הקובץ, ולכן אין לשנות את השם.",
        `אם המתקין מבקש בכל זאת קוד רישום, זה הקוד: ${invite.token}`,
        "",
        `הקישור מיועד למחשב אחד, ותקף ${INVITE_DAYS} ימים.`,
        "",
        "— Filter+",
      ].join("\n"),
    });
  }

  const inviteParams = z.object({ id: z.string().uuid() });

  /**
   * ביטול זימון שטרם נוצל.
   *
   * הקישור שנשלח מפסיק לעבוד, והרישיון שהזימון תפס מתפנה. זה מה
   * שעושים כשהכתובת הוקלדה בטעות: קוד הרישום כבר יושב בתיבה של
   * מישהו אחר. זימון שכבר הותקן אינו מתבטל כאן; מחשב מסירים
   * ממסך המחשבים.
   */
  app.post("/api/portal/v1/install-invites/:id/cancel", { preHandler: base }, async (request, reply) => {
    const who = owner(request);

    if (who === null) return reply.code(403).send({ error: "רק בעל החשבון מבטל זימון" });

    const params = inviteParams.safeParse(request.params);

    if (!params.success) return reply.code(400).send({ error: "מזהה לא תקין" });

    const changed = await withPlatform(pool, actor(who.userId, "ביטול זימון להתקנה"), async (tx) => {
      const r = await tx.query(
        `UPDATE enroll_tokens SET revoked_at = now()
          WHERE id = $1 AND tenant_id = $2 AND invited_email IS NOT NULL
            AND uses = 0 AND revoked_at IS NULL`,
        [params.data.id, who.tenantId],
      );

      if ((r.rowCount ?? 0) > 0) {
        await tx.query(
          `INSERT INTO audit_log (actor_type, actor_id, action, target_type, target_id, tenant_id, payload)
           VALUES ('tenant_user', $1, 'install.invite_canceled', 'tenant', $2, $2, $3)`,
          [who.userId, who.tenantId, JSON.stringify({ invite: params.data.id })],
        );
      }

      return r.rowCount ?? 0;
    });

    if (changed === 0) {
      return reply.code(409).send({ error: "הזימון כבר נוצל או בוטל" });
    }

    return reply.send({ ok: true });
  });

  /**
   * שליחה חוזרת של זימון.
   *
   * הקוד נשמר במסד רק כגיבוב, ולכן אי אפשר לשלוח שוב את אותו קישור.
   * השליחה החוזרת מנפיקה קוד חדש לאותה שורה: הקישור הקודם מפסיק
   * לעבוד, והתוקף מתחיל מחדש. הרישיון נשאר אותו רישיון.
   *
   * זימון שפג תוקפו אינו תופס רישיון, ולכן חידושו דורש רישיון פנוי.
   */
  app.post("/api/portal/v1/install-invites/:id/resend", { preHandler: base }, async (request, reply) => {
    const who = owner(request);

    if (who === null) return reply.code(403).send({ error: "רק בעל החשבון מזמין להתקנה" });

    const params = inviteParams.safeParse(request.params);

    if (!params.success) return reply.code(400).send({ error: "מזהה לא תקין" });

    const prepared = await withPlatform(pool, actor(who.userId, "שליחה חוזרת של זימון"), async (tx) => {
      const tenant = await tx.query<{ name: string }>(
        "SELECT name FROM tenants WHERE id = $1 FOR UPDATE",
        [who.tenantId],
      );

      const found = await tx.query<{
        invited_email: string; invited_name: string | null;
        uses: number; revoked_at: Date | null; expired: boolean;
      }>(
        `SELECT invited_email::text, invited_name, uses, revoked_at, expires_at <= now() AS expired
           FROM enroll_tokens
          WHERE id = $1 AND tenant_id = $2 AND invited_email IS NOT NULL
          FOR UPDATE`,
        [params.data.id, who.tenantId],
      );

      const row = found.rows[0];

      if (!row) return { kind: "missing" as const };
      if (row.uses > 0) return { kind: "used" as const };
      if (row.revoked_at !== null) return { kind: "canceled" as const };

      if (row.expired) {
        const state = await seats(tx, who.tenantId);

        if (state.free !== null && state.free < 1) return { kind: "no-seats" as const };
      }

      const token = `ENR-${randomBytes(12).toString("hex").toUpperCase()}`;

      await tx.query(
        `UPDATE enroll_tokens
            SET token_hash = $2, created_at = now(),
                expires_at = now() + make_interval(days => $3)
          WHERE id = $1`,
        [params.data.id, hashEnrollToken(token), INVITE_DAYS],
      );

      return {
        kind: "ok" as const,
        tenantName: tenant.rows[0]?.name ?? "",
        invite: { email: row.invited_email, name: row.invited_name, token },
      };
    });

    if (prepared.kind === "missing") return reply.code(404).send({ error: "הזימון אינו קיים" });
    if (prepared.kind === "used") return reply.code(409).send({ error: "הזימון כבר נוצל, והמחשב רשום" });
    if (prepared.kind === "canceled") {
      return reply.code(409).send({ error: "הזימון בוטל. אפשר לשלוח זימון חדש לאותה כתובת." });
    }
    if (prepared.kind === "no-seats") {
      return reply.code(409).send({ error: "אין רישיון פנוי לחידוש הזימון" });
    }

    try {
      await sendInvite(prepared.tenantName, prepared.invite);
    } catch (error) {
      app.log.warn({ err: error, to: prepared.invite.email }, "שליחה חוזרת של זימון נכשלה");

      return reply.code(502).send({ error: "השליחה נכשלה. אפשר לנסות שוב." });
    }

    return reply.send({ ok: true, email: prepared.invite.email });
  });
}

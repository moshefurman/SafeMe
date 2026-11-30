import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { withPlatform } from "../db/client.ts";
import { hashPassword } from "../auth/password.ts";
import { passwordProblem } from "../auth/password-policy.ts";
import {
  hashIdLast4,
  hashIdNumber,
  isValidIdNumber,
  normalizeIdNumber,
  normalizePhone,
} from "../billing/identity.ts";
import { fileNameForToken } from "../installer/filename.ts";
import { hashEnrollToken } from "../auth/device-token.ts";
import { createSession } from "../auth/session.ts";
import { TRIAL_DAYS, evaluateTrial } from "../billing/trial.ts";
import type { Config } from "../config.ts";

/**
 * רישום עצמי ותקופת ניסיון.
 *
 * לקוח פותח חשבון בעצמו, בלי אשראי ובלי שיחה עם מוקד, ומקבל 30 יום.
 * בסוף הרישום הוא מקבל אסימון התקנה, כדי שהמסלול מהרשמה עד מחשב
 * מוגן יהיה רצוף ולא יעבור דרך אימייל שעדיין אין לנו ספק לשלוח בו.
 *
 * זו הדלת היחידה במערכת שפתוחה לאינטרנט בלי אימות מוקדם, ולכן היא
 * מוגבלת בקצב ומתועדת.
 */

const SYSTEM = { userId: "system", reason: "רישום עצמי" };

/** תקרות שמונעות פתיחת חשבונות המונית מאותו מקור. */
const SIGNUP_WINDOW = "1 hour";
const MAX_SIGNUPS_PER_IP = 5;

/*
 * לכל שדה ניסוח משלו, ובמכוון.
 *
 * המסלול מחזיר את הודעת השדה הראשון שנכשל, וברירת המחדל של zod
 * היא "Required" באנגלית — שהודעה כזו הגיעה למשתמש בטופס הרשמה
 * עברי היא תקלה בפני עצמה.
 *
 * כאן דווקא רצוי ניסוח ספציفי ולא הודעה גורפת: זהו טופס שמשתמש
 * ממלא, ו"כתובת המייל אינה תקינה" מכוון אותו למה לתקן. בהתחברות
 * ההיגיון הפוך — שם הודעה גורפת מונעת דליפת מידע על קיום חשבון.
 */
const signupBody = z.object({
  email: z
    .string({ required_error: "יש להזין כתובת מייל" })
    .email("כתובת המייל אינה תקינה")
    .max(254, "כתובת המייל ארוכה מדי"),

  password: z
    .string({ required_error: "יש להזין סיסמה" })
    // התוכן נבדק ב-passwordProblem, אחרי הסכימה: הבדיקה צריכה את הכתובת ואת שם החשבון
    .min(1, "יש להזין סיסמה")
    .max(200, "הסיסמה ארוכה מדי"),

  displayName: z
    .string({ required_error: "יש להזין את שמך" })
    .min(2, "השם קצר מדי")
    .max(80, "השם ארוך מדי"),

  accountName: z
    .string({ required_error: "יש להזין שם חשבון" })
    .min(2, "שם החשבון קצר מדי")
    .max(80, "שם החשבון ארוך מדי"),

  /*
   * אדם פרטי או עסק.
   *
   * זו ההבחנה היחידה שנשארה מסוגי החשבון, והיא קובעת דבר אחד:
   * האם המספר שלמטה נשמר גם כטקסט, לחשבונית (עסק), או כגיבוב
   * בלבד (אדם פרטי). ראו 0046.
   */
  legalKind: z.enum(["person", "business"], {
    errorMap: () => ({ message: "יש לבחור: אדם פרטי או עסק" }),
  }),

  /*
   * מספר זהות או ח.פ. מלא, עם ספרת ביקורת תקינה.
   *
   * נאסף כאן ולא בזמן ההסרה, כי בזמן ההסרה אין מול מה להשוות.
   * בדיקת ספרת הביקורת תופסת הקלדה שגויה; היא אינה יודעת אם
   * המספר שייך למי שהקליד אותו.
   */
  idNumber: z
    .string({ required_error: "יש להזין מספר זהות או ח.פ." })
    .refine(isValidIdNumber, "מספר הזהות או הח.פ. אינו תקין. בדקו את הספרות."),

  phone: z
    .string({ required_error: "יש להזין מספר טלפון" })
    .refine((v) => normalizePhone(v) !== null, "מספר הטלפון אינו תקין"),
});

export interface SignupDeps {
  pool: pg.Pool;
  config: Config;
}

export async function registerSignupRoutes(
  app: FastifyInstance,
  deps: SignupDeps,
): Promise<void> {
  const { pool, config } = deps;
  const secureCookie = config.NODE_ENV === "production";

  app.post("/api/portal/v1/signup", async (request, reply) => {
    const parsed = signupBody.safeParse(request.body);
    const ip = request.ip || null;

    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? "בקשה לא תקינה",
      });
    }

    const { email, password, displayName, accountName, legalKind } = parsed.data;

    const problem = passwordProblem(password, [email, accountName]);

    if (problem !== null) return reply.code(400).send({ error: problem });

    // שניהם כבר עברו את הסכימה, ולכן אינם null
    const idNumber = normalizeIdNumber(parsed.data.idNumber)!;
    const phone = normalizePhone(parsed.data.phone)!;

    // scrypt איטי במכוון, ולכן מחוץ לטרנזקציה
    const idNumberHash = await hashIdNumber(idNumber);

    const tooMany = await withPlatform(pool, SYSTEM, async (tx) => {
      const r = await tx.query<{ n: string }>(
        "SELECT app.recent_signups(NULLIF($1, '')::inet, $2::interval) AS n",
        [ip ?? "", SIGNUP_WINDOW],
      );

      return Number(r.rows[0]!.n) >= MAX_SIGNUPS_PER_IP;
    });

    if (tooMany) {
      return reply.code(429).send({
        error: "נפתחו יותר מדי חשבונות מכתובת זו. נסה שוב מאוחר יותר.",
      });
    }

    const result = await withPlatform(pool, SYSTEM, async (tx) => {
      const taken = await tx.query("SELECT 1 FROM users WHERE email = $1", [email]);

      if (taken.rows.length > 0) return { kind: "taken" as const };

      const tenant = await tx.query<{ id: string; trial_ends_at: Date; db_now: Date }>(
        `INSERT INTO tenants
           (type, name, contact_email, plan, trial_started_at, trial_ends_at, created_via,
            legal_kind, business_number, contact_phone)
         VALUES ('organization', $1, $2, 'trial', now(),
                 now() + make_interval(days => $3), 'self_signup', $4, $5, $6)
         -- now() נשלף יחד עם התאריך, כדי שספירת הימים תתבצע כולה
         -- בשעון אחד. סטייה של שניות בין השרת לבסיס הנתונים מספיקה
         -- כדי להציג 31 ימים במקום 30.
         RETURNING id, trial_ends_at, now() AS db_now`,
        [accountName, email, TRIAL_DAYS, legalKind,
          legalKind === "business" ? idNumber : null, phone],
      );

      const tenantId = tenant.rows[0]!.id;
      const passwordHash = await hashPassword(password);

      // אסימון אימות המייל נוצר עכשיו ונשלח כשיהיה ספק מייל.
      // עד אז החשבון פעיל אך מסומן כלא מאומת.
      const verifyToken = randomBytes(24).toString("base64url");

      const user = await tx.query<{ id: string }>(
        `INSERT INTO users
           (tenant_id, email, password_hash, display_name, role, status, email_verify_hash)
         VALUES ($1, $2, $3, $4, 'tenant_owner', 'active', $5)
         RETURNING id`,
        [
          tenantId,
          email,
          passwordHash,
          displayName,
          createHash("sha256").update(verifyToken, "utf8").digest(),
        ],
      );

      // בניסיון אין אשראי, ולכן העוגן היחיד לאימות הסרה הוא ת"ז.
      // הסימון method='id_only' אומר למסך המוקד מה קיים בפועל.
      // ארבע הספרות נגזרות מהמספר המלא, ונשמרות כמו קודם לצד הגיבוב שלו
      const identity = hashIdLast4(idNumber.slice(-4));

      await tx.query(
        `INSERT INTO verification_profiles
           (tenant_id, method, id_last4_hash, id_salt, id_set_at,
            id_number_hash, id_number_set_at)
         VALUES ($1, 'id_only', $2, $3, now(), $4, now())`,
        [tenantId, identity.hash, identity.salt, idNumberHash],
      );

      /*
       * מנוי ניסיון: חמישה מחשבים, עד סוף תקופת הניסיון.
       *
       * בלי שורת מנוי מגבלת המחשבים אינה חלה, וחשבון ניסיון היה
       * רושם בלי גבול. SELECT ולא VALUES: אם תוכנית הניסיון חסרה
       * (0047 לא רצה) לא נוצר מנוי, וההרשמה אינה נופלת.
       */
      await tx.query(
        `INSERT INTO subscriptions
           (tenant_id, plan_id, interval_unit, status, price_agorot, device_limit,
            features, current_period_end)
         SELECT $1, p.id, 'monthly', 'trialing', 0, p.device_limit, p.features,
                now() + make_interval(days => $2)
           FROM plans p WHERE p.code = 'trial-5'`,
        [tenantId, TRIAL_DAYS],
      );

      // אסימון התקנה ראשון, כדי שהמסלול מהרשמה עד מחשב מוגן יהיה רצוף
/*
 * רצפת המחשב בהרשמה עצמית.
 *
 * monitor ו-warn, ולא enforce ו-lockout — וזו החלטה מפורשת לשלב
 * הפיילוט. המחשב מודד הכול ומדווח הכול, ואינו חוסם על סמך מסקנה
 * שהוא הסיק בעצמו.
 *
 * הסיבה אינה זהירות כללית אלא ניסיון: המוצר נעל מחשב אמיתי פעמיים,
 * בשני מנגנונים שונים, ובשני המקרים החסימה מנעה את הבדיקה שהייתה
 * משחררת אותה. שני הגורמים תוקנו — אבל תיקון שלא נצפה בשטח אינו
 * תיקון מוכח, ומחיר טעות כאן הוא משפחה בלי אינטרנט.
 *
 * מה שכן נאכף גם כאן: רשת שנחסמה במפורש, נעילה יזומה מהפורטל,
 * וחלונות זמן. אלה החלטות של ההורה ולא מסקנות של הסוכן.
 *
 * להפעלת האכיפה: לשנות כאן ל-enforce ו-lockout, ובאותה מידה
 * ב-baseline.ts — התבנית אינה יכולה להיות מקלה מהרצפה, אחרת היא
 * נדחית כולה. יש על כך בדיקה.
 */
      const enrollToken = `ENR-${randomBytes(12).toString("hex").toUpperCase()}`;

      await tx.query(
        `INSERT INTO enroll_tokens
           (tenant_id, token_hash, install_profile, enforcement_mode, policy_floor,
            max_uses, expires_at, created_by)
         VALUES ($1, $2, 'organization', 'enforce', $3, 10,
                 now() + interval '30 days', $4)`,
        [
          tenantId,
          hashEnrollToken(enrollToken),
          JSON.stringify({
            mode: "monitor",
            onRedAction: "warn",
            minScoreForGreen: 85,
            minScoreForYellow: 60,
            requireProvider: [],
          }),
          user.rows[0]!.id,
        ],
      );

      await tx.query(
        `INSERT INTO audit_log (actor_type, actor_id, action, target_type, target_id, tenant_id, payload)
         VALUES ('tenant_user', $1, 'tenant.signup', 'tenant', $2, $2, $3)`,
        [
          user.rows[0]!.id,
          tenantId,
          JSON.stringify({ via: "self_signup", trialDays: TRIAL_DAYS }),
        ],
      );

      return {
        kind: "ok" as const,
        tenantId,
        userId: user.rows[0]!.id,
        trialEndsAt: tenant.rows[0]!.trial_ends_at,
        dbNow: tenant.rows[0]!.db_now,
        enrollToken,
        verifyToken,
      };
    });

    await withPlatform(pool, SYSTEM, async (tx) => {
      await tx.query(
        "INSERT INTO signup_attempts (ip, email, success) VALUES (NULLIF($1, '')::inet, $2, $3)",
        [ip ?? "", email, result.kind === "ok"],
      );
    });

    if (result.kind === "taken") {
      // מודים שהכתובת תפוסה, במכוון. ההסתרה כאן הייתה עולה למשתמש
      // אמיתי יותר ממה שהיא מונעת מתוקף, שממילא יגלה זאת בניסיון כניסה.
      return reply.code(409).send({ error: "כתובת המייל כבר רשומה במערכת" });
    }

    const session = await createSession(
      pool,
      { id: result.userId, tenantId: result.tenantId },
      {
        ip,
        userAgent: request.headers["user-agent"] ?? null,
        mfaVerified: false,
      },
    );

    void reply.header(
      "Set-Cookie",
      [
        `filterplus_session=${encodeURIComponent(session.token)}`,
        "HttpOnly",
        "SameSite=Strict",
        "Path=/",
        `Expires=${session.expiresAt.toUTCString()}`,
        ...(secureCookie ? ["Secure"] : []),
      ].join("; "),
    );

    const trial = evaluateTrial(
      { plan: "trial", trialEndsAt: result.trialEndsAt, paidUntil: null },
      result.dbNow,
    );

    return reply.send({
      csrfToken: session.csrfToken,
      tenantId: result.tenantId,
      trial: {
        phase: trial.phase,
        daysLeft: trial.daysLeft,
        endsAt: result.trialEndsAt.toISOString(),
      },
      // מוצג פעם אחת. המשתמש מזין אותו במתקין.
      enrollToken: result.enrollToken,
      // שם הקובץ שיישא את האסימון. הפורטל בונה ממנו קישור
      // יחסי, ולכן אין צורך שהשרת ידע מהי הכתובת הציבורית שלו.
      installerFileName: fileNameForToken(result.enrollToken),
      // עד שייבחר ספק מייל, אסימון האימות מוחזר לצורכי פיתוח בלבד
      ...(config.NODE_ENV !== "production" ? { verifyToken: result.verifyToken } : {}),
    });
  });

  /** אימות כתובת המייל. הקישור יישלח כשייבחר ספק מייל. */
  app.post("/api/portal/v1/verify-email", async (request, reply) => {
    const token = (request.body as { token?: string } | undefined)?.token;

    if (!token) return reply.code(400).send({ error: "חסר אסימון אימות" });

    const verified = await withPlatform(pool, SYSTEM, async (tx) => {
      const r = await tx.query(
        `UPDATE users SET email_verified_at = now(), email_verify_hash = NULL
         WHERE email_verify_hash = $1 AND email_verified_at IS NULL
         RETURNING id`,
        [createHash("sha256").update(token, "utf8").digest()],
      );

      return (r.rowCount ?? 0) > 0;
    });

    if (!verified) return reply.code(400).send({ error: "אסימון האימות אינו תקף" });

    return reply.send({ ok: true });
  });
}

import type { FastifyReply, FastifyRequest } from "fastify";
import { billingLock, openWhenReadOnly } from "../billing/lock.ts";
import type pg from "pg";
import { ACTIVE_HEADER, CSRF_HEADER, SESSION_COOKIE, csrfMatches, resolveSession } from "./session.ts";
import { takeReplay } from "./replay.ts";
import {
  FRESH_MFA_WINDOW_MS,
  LEGACY_SUPPORT_GRANTS,
  authorize,
  isAdminPermission,
  isPlatformRole,
  requiresFreshMfa,
  type Permission,
} from "./rbac.ts";
import { withPlatform } from "../db/client.ts";
import type { Config } from "../config.ts";

/**
 * שומרי הסף של הפורטל.
 *
 * שלוש שכבות שמופעלות בסדר קבוע:
 *   1. הפעלה תקפה + CSRF בבקשות משנות-מצב
 *   2. משתמש פלטפורמה אימת גורם שני בהפעלה הזו
 *   3. ההרשאה הספציפית לפעולה, כולל טריות האימות
 *
 * הפרדה למודול משלהן, כדי ששני קובצי המסלולים ישתמשו באותה
 * לוגיקה בדיוק ולא בשני העתקים שמתפצלים עם הזמן.
 */

export function readCookie(request: FastifyRequest, name: string): string | undefined {
  const header = request.headers.cookie;

  if (!header) return undefined;

  for (const part of header.split(";")) {
    const index = part.indexOf("=");

    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;

    return decodeURIComponent(part.slice(index + 1).trim());
  }

  return undefined;
}

export interface Guards {
  requireSession(request: FastifyRequest, reply: FastifyReply): Promise<void>;
  requirePlatformMfa(request: FastifyRequest, reply: FastifyReply): Promise<void>;
  requirePermission(permission: Permission): (r: FastifyRequest, y: FastifyReply) => Promise<void>;
}

/**
 * התחומים שהוענקו לאיש צוות.
 *
 * נקראים מהמסד בכל בקשה ולא נשמרים בהפעלה: הרשאה שנשללה צריכה
 * להפסיק לעבוד מיד, ולא כשההפעלה של אותו אדם תפקע.
 */
export async function staffGrants(pool: pg.Pool, userId: string): Promise<Set<string>> {
  try {
    return await withPlatform(pool, { userId: "system", reason: "בדיקת הרשאות צוות" }, async (tx) => {
      const r = await tx.query<{ permission: string }>(
        "SELECT permission FROM staff_permissions WHERE user_id = $1",
        [userId],
      );

      return new Set(r.rows.map((row) => row.permission));
    });
  } catch (error) {
    // הטבלה עוד לא נוצרה: הקוד עלה לפני שהמיגרציה רצה
    if ((error as { code?: string }).code === "42P01") return new Set(LEGACY_SUPPORT_GRANTS);

    throw error;
  }
}

export function createGuards(pool: pg.Pool, _config: Config): Guards {
  async function requireSession(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    /*
     * פעולה שהנאמן אישר, והשרת מבצע בשם בעל החשבון.
     *
     * אין לה עוגייה ואין לה CSRF, כי אין דפדפן: השרת שלח אותה
     * לעצמו. מה שמזהה אותה הוא מפתח חד-פעמי שחי בזיכרון התהליך.
     * כל שאר הבדיקות, כולל נעילת המנוי למטה, חלות עליה כרגיל.
     */
    const replayed = takeReplay(request);

    const token = readCookie(request, SESSION_COOKIE);
    const active = request.headers[ACTIVE_HEADER] === "1";
    const session = replayed ?? (token ? await resolveSession(pool, token, active) : null);

    if (!session) {
      await reply.code(401).send({ error: "נדרשת התחברות" });
      return;
    }

    const mutating = !["GET", "HEAD", "OPTIONS"].includes(request.method);

    // העוגייה נשלחת אוטומטית על ידי הדפדפן, ולכן היא לבדה אינה
    // מוכיחה שהבקשה יצאה מהאתר שלנו
    if (replayed === null && mutating
      && !csrfMatches(session, request.headers[CSRF_HEADER] as string | undefined)) {
      await reply.code(403).send({ error: "אסימון CSRF חסר או שגוי" });
      return;
    }

    request.portal = replayed === null ? { session } : { session, replay: true };

    /*
     * חשבון שהמנוי שלו נגמר נמצא בקריאה בלבד.
     *
     * כאן, ולא בכל מסלול בנפרד: מסלול כתיבה חדש שיישכח להוסיף לו
     * את הבדיקה היה פתוח בשקט. כל מסלולי הפורטל עוברים בשער הזה,
     * ורשימת החריגים קצרה ומפורשת: התחברות, חידוש, והסרה.
     *
     * רק בקשות כתיבה, ורק משתמשי דייר. קריאה נשארת פתוחה תמיד,
     * כי חשבון שאינו רואה את מצבו אינו יכול להבין למה לחדש.
     */
    if (mutating && session.user.tenantId !== null && !isPlatformRole(session.user.role)
      && !openWhenReadOnly(request.url.split("?")[0]!)) {
      const lock = await billingLock(pool, session.user.tenantId, false);

      if (lock?.readOnly) {
        await reply.code(402).send({
          error: lock.phase === "canceled"
            ? "המנוי בוטל, והחשבון בקריאה בלבד. אפשר להנפיק קוד הסרה, או לחדש את המנוי."
            : "המנוי הסתיים, והחשבון בקריאה בלבד. אפשר לחדש את המנוי, או להנפיק קוד הסרה.",
          readOnly: true,
        });
      }
    }
  }

  async function requirePlatformMfa(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const session = request.portal!.session;

    /*
     * שני סוגי משתמשים חייבים לאמת, ומסיבות שונות.
     *
     * צוות החברה — כי כך נדרש. משתמש דייר שרשם לעצמו — כי אחרת
     * ההגדרה שהוא הפעיל אינה עושה דבר, והמסך שאומר לו שהוא מוגן
     * משקר.
     *
     * מי שלא רשם ואינו חייב עובר כאן בלי שינוי.
     */
    if (!isPlatformRole(session.user.role) && !session.user.mfaEnrolled) return;

    if (session.mfaVerifiedAt === null) {
      await reply.code(403).send({
        error: "נדרש אימות דו-שלבי",
        mfaRequired: true,
        mfaEnrolled: session.user.mfaEnrolled,
      });
    }
  }

  /**
   * בודק הרשאה. שיוך המשאב לדייר נבדק בשאילתה עצמה דרך RLS,
   * ולכן כאן נבדקים רק התפקיד וטריות האימות.
   */
  function requirePermission(permission: Permission) {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const session = request.portal!.session;

      /*
       * תחומי הניהול נבדקים לכל איש צוות בנפרד.
       *
       * מנהל מערכת מחזיק בכולם, ועובר במסלול הרגיל למטה. איש צוות
       * אחר מחזיק רק במה שהוענק לו, ולכן התפקיד שלו לבדו אינו
       * עונה על השאלה: צריך לשאול את המסד.
       */
      if (isAdminPermission(permission) && session.user.role !== "platform_admin") {
        const granted = session.user.role === "support_operator"
          && (await staffGrants(pool, session.user.userId)).has(permission);

        if (!granted) {
          await reply.code(403).send({ error: "אין הרשאה לפעולה זו.", mfaRequired: false });
          return;
        }

        const fresh = session.mfaVerifiedAt !== null
          && Date.now() - session.mfaVerifiedAt.getTime() <= FRESH_MFA_WINDOW_MS;

        if (requiresFreshMfa(permission) && !fresh) {
          await reply.code(403).send({
            error: "הפעולה דורשת אימות דו-שלבי מחדש.",
            mfaRequired: true,
          });
        }

        return;
      }

      const outcome = authorize({
        role: session.user.role,
        permission,
        mfaVerifiedAt: session.mfaVerifiedAt,
        userTenantId: session.user.tenantId,
      });

      if (outcome.allowed) return;

      await reply
        .code(outcome.needsMfa ? 403 : 403)
        .send({ error: outcome.reason, mfaRequired: outcome.needsMfa });
    };
  }

  return { requireSession, requirePlatformMfa, requirePermission };
}

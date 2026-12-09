import type { FastifyInstance } from "fastify";
import { trusteeGate } from "../auth/trustee.ts";
import type pg from "pg";
import { z } from "zod";

import { withPlatform, withTenant } from "../db/client.ts";
import { createGuards } from "../auth/guards.ts";
import type { Config } from "../config.ts";
import type { Signer } from "../crypto/signing.ts";
import type { DeviceSecretDeriver } from "../crypto/device-secret.ts";
import { loadContext, sendToAll } from "../notify/alerts.ts";
import { deviceAlertMessage, type Mailer } from "../notify/mailer.ts";
import {
  buildSigningInput,
  generateHmacResponse,
  hwidHashHex,
  parseChallenge,
  LEGACY_UNINSTALL_CONTEXT,
  UNINSTALL_CONTEXT,
  type UninstallChallenge,
} from "../crypto/challenge.ts";
import { compareVersions, parseVersion } from "../updates/decide.ts";

/**
 * הגרסה הראשונה של הסוכן שנבנתה אחרי שינוי השם ל-FilterPlus.
 *
 * כל סוכן שלפניה מאמת קוד הסרה מול מחרוזת ההפרדה הישנה. הגבול
 * נקבע לפי התגים: v1.1.60 היא הראשונה שמכילה את שינוי השם.
 */
const FIRST_RENAMED_AGENT = { major: 1, minor: 1, patch: 60 };

/** קוד הסרה, ולצידו קוד חלופי כשיש יותר מתשובה אפשרית אחת. */
interface IssuedCode {
  code: string;
  alternativeCode: string | null;
}

const ALTERNATIVE_NOTE =
  " אם המחשב דוחה את הקוד, יש להקליד את הקוד החלופי. הוא מיועד למחשב שנרשם בתקופה אחרת.";

/**
 * הנפקת קודי הסרה למוקד.
 *
 * זו הפעולה הרגישה ביותר במוצר. קוד הסרה מפרק את ההגנה על מחשב
 * מסוים — וכל שאר המנגנון, מהמחגר ועד השמירה ההדדית, נשען על כך
 * שאי אפשר להשיג אותו בלי לעבור כאן.
 *
 * ולכן שני מסלולים ולא אחד:
 *
 *   lookup   מפענח את האתגר ואומר של מי המחשב. אינו מנפיק דבר.
 *   issue    מנפיק, ורק אחרי שהנציג אישר שהוא אימת זהות.
 *
 * ההפרדה אינה בירוקרטיה. נציג שמקבל קוד באותה קריאה שבה הוא רואה
 * את פרטי החשבון עלול להנפיק לפני שאימת — והפיצול הופך את האימות
 * לצעד שקורה, ולא לצעד שמניחים שקרה.
 *
 * צוות החברה בלבד. הורה שיכול להנפיק לעצמו קוד הסרה מחזיק מוצר
 * שאינו מגן על דבר, ובדיוק מפני זה נבנה כל השאר.
 */

const lookupBody = z.object({
  challenge: z.string().trim().min(20).max(80),
});

const issueBody = z.object({
  challenge: z.string().trim().min(20).max(80),

  /*
   * אישור מפורש שהזהות אומתה.
   *
   * הוא אינו מוודא דבר טכנית — נציג יכול לסמן בלי לאמת. מה שהוא
   * כן עושה הוא להפוך את האימות לפעולה שנרשמת בשמו ביומן הביקורת,
   * ולכן ניתנת לבדיקה בדיעבד כשמתברר שמחשב שוחרר שלא כדין.
   */
  identityVerified: z.literal(true),

  reason: z.string().trim().min(3).max(300),
});

const SYSTEM = {
  userId: "00000000-0000-0000-0000-000000000000",
  reason: "הנפקת קוד הסרה",
};

interface Deps {
  pool: pg.Pool;
  config: Config;
  uninstallSigner: Signer;

  /** גוזר סוד ההסרה. חסר פירושו שכל הקודים ארוכים. */
  deriver?: DeviceSecretDeriver | undefined;

  /** לשליחת ההודעה על הנפקת קוד. חסר פירושו שלא נשלחת הודעה. */
  mailer?: Mailer | undefined;
}

export async function registerUninstallRoutes(
  app: FastifyInstance,
  deps: Deps,
): Promise<void> {
  const { pool, config, uninstallSigner, deriver, mailer } = deps;
  const guards = createGuards(pool, config);

  /**
   * מודיע לבעל החשבון שהונפק קוד הסרה.
   *
   * האתר, התנאים והמסך בפורטל אומרים שעל כל הנפקה נשלחת התראה, ועד
   * כאן שום דבר לא נשלח: ההנפקה נרשמה ביומן, ומי שלא פתח אותו לא
   * ידע. קוד הסרה הוא ההקלה הגדולה מכולן, ולכן ההודעה יוצאת תמיד,
   * לכל כתובות ההתראה של החשבון, בלי תלות בהגדרות ההתראות ובשעות
   * השקט.
   *
   * כישלון בשליחה אינו מכשיל את ההנפקה. מי שעומד מול מחשב נעול
   * וצריך את הקוד לא אמור להיתקע בגלל ספק דואר שלא ענה.
   */
  async function notifyIssued(
    tenantId: string,
    deviceLabel: string,
    by: "self_service" | "support",
    who: string,
  ): Promise<void> {
    if (mailer === undefined) return;

    try {
      const context = await withPlatform(pool, SYSTEM, (tx) => loadContext(tx, tenantId));

      if (context === null || context.recipients.length === 0) return;

      const message = deviceAlertMessage({
        to: "",
        deviceName: deviceLabel,
        headline: "הונפק קוד הסרה",
        detail: by === "support"
          ? "התמיכה של Filter+‎ הנפיקה קוד להסרת התוכנה מהמחשב."
          : `הונפק במרכז הניהול קוד להסרת התוכנה מהמחשב, מהחשבון של ${who}.`,
        explanation: [
          "מי שמקליד את הקוד במחשב מסיר ממנו את Filter+‎, והמחשב נשאר בלי הגנה.",
          "הקוד מתאים למחשב הזה בלבד, ולבקשת ההסרה שהוצגה בו.",
          "אם לא ביקשתם את ההסרה, כדאי להחליף את סיסמת החשבון ולפנות אלינו.",
        ],
        portalUrl: config.PORTAL_URL,
      });

      await sendToAll(mailer, message, context.recipients);
    } catch (error) {
      app.log.warn({ err: error }, "ההודעה על הנפקת קוד הסרה לא נשלחה");
    }
  }

  /*
   * שער המוקד. פלטפורמה בלבד, עם אימות שני טרי.
   */
  const base = [
    guards.requireSession,
    guards.requirePlatformMfa,
    guards.requirePermission("admin.uninstall"),
  ];

  /*
   * שער ההורה.
   *
   * מי שבחר בהתקנה "הסרה עצמית" מנפיק לעצמו, ואינו זקוק למוקד.
   * מי שבחר "רק דרך המוקד" מקבל כאן סירוב — וזו כל הנקודה של
   * הבחירה ההיא. הבדיקה עצמה למטה, כי היא תלויה בדייר ולא בתפקיד.
   */
  const ownerBase = [
    guards.requireSession,
    guards.requirePermission("devices.viewOwn"),
  ];

  /**
   * אופן ההסרה של הדייר, כפי שנבחר בהתקנה.
   */
  async function uninstallPolicyOf(tenantId: string): Promise<"self_service" | "support_only"> {
    return withTenant(pool, tenantId, async (tx) => {
      const r = await tx.query<{ uninstall_policy: "self_service" | "support_only" }>(
        "SELECT uninstall_policy FROM tenants WHERE id = $1",
        [tenantId],
      );

      // חשבון שלא נמצא נחשב מחמיר. היעדר תשובה אינו היתר.
      return r.rows[0]?.uninstall_policy ?? "support_only";
    });
  }

  /**
   * רושם את ההנפקה. הנפקת מוקד היא תמיד בתשלום, והאילוץ במסד אוכף זאת.
   */
  async function recordIssuance(
    tenantId: string,
    deviceId: string | null,
    issuedBy: string,
    channel: "self_service" | "support",
    reason: string | null,
  ): Promise<void> {
    await withPlatform(pool, SYSTEM, async (tx) => {
      await tx.query(
        `INSERT INTO uninstall_issuances
           (tenant_id, device_id, issued_by, channel, billable, reason)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [tenantId, deviceId, issuedBy, channel, channel === "support", reason],
      );
    });
  }

  /**
   * מוצא את המחשב שהאתגר שייך לו.
   *
   * האתגר נושא שמונה בתים של גיבוב מזהה החומרה, ולא את המזהה עצמו,
   * ולכן החיפוש הוא על גיבוב שמחושב מכל מחשב במסד. בהיקף של אלפי
   * מחשבים זו סריקה זולה, והיא נמנעת מלשמור עמודה נוספת שכל
   * תפקידה לשרת את המסלול הזה.
   */
  async function findDevice(challenge: UninstallChallenge) {
    return withPlatform(pool, SYSTEM, async (tx) => {
      const r = await tx.query<{
        id: string;
        hwid: string;
        name: string;
        tenant_id: string;
        uninstall_key_mode: string;
        agent_version: string | null;
        tenant_name: string;
        owner_email: string | null;
        status: string;
        last_seen_at: Date | null;
      }>(
        `SELECT d.id, d.hwid, d.status, d.tenant_id, d.uninstall_key_mode, d.agent_version,
                COALESCE(d.display_name, d.machine_name, 'מחשב ללא שם') AS name,
                t.name AS tenant_name,
                (SELECT email FROM users
                  WHERE tenant_id = d.tenant_id AND role = 'tenant_owner'
                  ORDER BY created_at LIMIT 1) AS owner_email,
                s.last_seen_at
           FROM devices d
           JOIN tenants t ON t.id = d.tenant_id
           LEFT JOIN device_state s ON s.device_id = d.id`,
      );

      return r.rows.find(
        (row) => hwidHashHex(row.hwid) === challenge.hwidHash.toString("hex").toUpperCase(),
      ) ?? null;
    });
  }

  /**
   * מנפיק קוד הסרה למחשב, לפי מה שהמחשב מצהיר שהוא יודע לאמת.
   *
   * שני מסלולי ההנפקה — המוקד והשירות העצמי — חייבים לענות אותה
   * תשובה. הם לא ענו: המוקד בחר לפי המסד, והשירות העצמי חתם RSA
   * תמיד בלי לבדוק דבר. כלומר ההורה קיבל מהפורטל קוד בן שש מאות
   * תווים גם כשהמחשב שלו כבר ידע לאמת קוד קצר, וזה נראה בדיוק כמו
   * תקלה במסד בזמן שהמסד היה תקין.
   *
   * ההכרעה לפי האתגר, כי הסוכן מייצר אותו מהמצב ששמור אצלו — זו
   * ההצהרה היחידה על מה שהוא באמת יודע לאמת. המסד הוא מה שאנחנו
   * מאמינים שקרה, והשניים יכולים להיפרד כשהפעימה משדרגת ובכתיבה
   * אצל הסוכן משהו נכשל.
   *
   * מחזיר null כשנדרש קוד קצר ואין גזירת סודות — המצב היחיד שאין
   * בו תשובה נכונה להנפיק.
   *
   * ---
   *
   * מחשבים מלפני שינוי השם.
   *
   * שינוי השם ל-FilterPlus החליף שתי מחרוזות שהקוד תלוי בהן: זו
   * שהסוכן מאמת מולה, וזו שממנה השרת גוזר את סוד המחשב. מחשב ותיק
   * נשאר עם הישנות, והקוד שהונפק לו נדחה כ"קוד שגוי".
   *
   * המחרוזת שהסוכן מאמת מולה ידועה: היא נקבעת בגרסה שלו, והגרסה
   * מדווחת בכל פעימה.
   *
   * המחרוזת שממנה נגזר הסוד אינה ידועה. הסוד נמסר ברישום או בשדרוג
   * מ-RSA, והשרת אינו רושם מתי. מחשב ותיק שהתעדכן לסוכן חדש מחזיק
   * סוד ישן, ומחשב שנרשם מחדש אחרי שינוי השם מחזיק סוד חדש. לכן
   * בקוד קצר מוחזרות שתי האפשרויות: הסבירה יותר ראשונה, והשנייה
   * כקוד חלופי. המסך במחשב נותן שלושה ניסיונות, ושניים מספיקים.
   */
  async function issueCode(
    challenge: UninstallChallenge,
    device: {
      id: string;
      hwid: string;
      uninstall_key_mode: string;
      agent_version: string | null;
    } | null,
    log: { warn: (o: unknown, m: string) => void },
  ): Promise<IssuedCode | null> {
    const wantsHmac = challenge.mode === "Hmac";

    if (device !== null && wantsHmac !== (device.uninstall_key_mode === "hmac")) {
      log.warn(
        { device: device.id, challenge: challenge.mode, stored: device.uninstall_key_mode },
        "מצב קוד ההסרה במסד אינו תואם למה שהמחשב מצהיר. האתגר קובע.",
      );
    }

    // גרסה שאינה נפרשת נחשבת חדשה: כך נהג המסלול עד היום.
    const agent = parseVersion(device?.agent_version ?? "");
    const legacyAgent = agent !== null && compareVersions(agent, FIRST_RENAMED_AGENT) < 0;
    const context = legacyAgent ? LEGACY_UNINSTALL_CONTEXT : UNINSTALL_CONTEXT;

    if (wantsHmac) {
      if (!deriver || device === null) return null;

      const likely = legacyAgent ? "legacy" : "current";
      const other = legacyAgent ? "current" : "legacy";

      return {
        code: generateHmacResponse(
          challenge, await deriver.derive(device.hwid, likely), context),
        alternativeCode: generateHmacResponse(
          challenge, await deriver.derive(device.hwid, other), context),
      };
    }

    return {
      code: (await uninstallSigner.sign(buildSigningInput(challenge, context)))
        .toString("base64"),
      alternativeCode: null,
    };
  }

  /*
   * קודי זיהוי שנשלחו מהמחשבים, בכפתור "שלח לתמיכה" במסך ההסרה.
   *
   * הרשימה חוסכת לנציג הקלדה של 36 תווים ולמתקשר הקראה שלהם. היא
   * אינה מקצרת את האימות: בחירה בשורה ממלאת את קוד הזיהוי ומובילה
   * לאותו lookup ולאותו issue, עם אותו אישור ואותה סיבה.
   *
   * יממה אחורה, ולא רק שלושים הדקות שבהן הקוד תקף. בקשה שפגה מוצגת
   * כפגה: הנציג שמתקשר חזרה צריך לדעת שמישהו ביקש, ולבקש ממנו להפיק
   * קוד חדש.
   */
  app.get("/api/portal/v1/uninstall/requests", { preHandler: base }, async (_request, reply) => {
    const rows = await withPlatform(pool, SYSTEM, async (tx) => {
      // המיגרציות מורצות ביד, והקוד עולה לפניהן.
      const t = await tx.query("SELECT 1 WHERE to_regclass('uninstall_requests') IS NOT NULL");

      if (t.rows.length === 0) return [];

      const r = await tx.query<{
        device_id: string;
        challenge: string;
        requested_at: Date;
        name: string;
        tenant_name: string;
        owner_email: string | null;
        contact_phone: string | null;
      }>(
        `SELECT q.device_id, q.challenge, q.requested_at,
                COALESCE(d.display_name, d.machine_name, 'מחשב ללא שם') AS name,
                t.name AS tenant_name,
                t.contact_phone,
                (SELECT email FROM users
                  WHERE tenant_id = q.tenant_id AND role = 'tenant_owner'
                  ORDER BY created_at LIMIT 1) AS owner_email
           FROM uninstall_requests q
           JOIN devices d ON d.id = q.device_id
           JOIN tenants t ON t.id = q.tenant_id
          WHERE q.handled_at IS NULL
            AND q.requested_at > now() - interval '24 hours'
          ORDER BY q.requested_at DESC
          LIMIT 100`,
      );

      return r.rows;
    });

    return reply.send({
      requests: rows.map((row) => ({
        deviceId: row.device_id,
        challenge: row.challenge,
        requestedAt: row.requested_at,
        ageMinutes: Math.round((Date.now() - row.requested_at.getTime()) / 60_000),
        deviceName: row.name,
        tenantName: row.tenant_name,
        ownerEmail: row.owner_email,
        contactPhone: row.contact_phone,
      })),
    });
  });

  app.post("/api/portal/v1/uninstall/lookup", { preHandler: base }, async (request, reply) => {
    const parsed = lookupBody.safeParse(request.body);

    if (!parsed.success) return reply.code(400).send({ error: "קוד אתגר חסר" });

    let challenge: UninstallChallenge;

    try {
      challenge = parseChallenge(parsed.data.challenge);
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : "קוד האתגר אינו תקין",
      });
    }

    const device = await findDevice(challenge);

    return reply.send({
      /*
       * גיל האתגר, ולא רק חותמת.
       *
       * הוא תקף שלושים דקות, והנציג צריך לדעת מיד אם הוא מדבר עם
       * מישהו שהפיק קוד ישן — כי אז ההנפקה תיכשל אצל הלקוח והשיחה
       * תתחיל מחדש.
       */
      issuedUtc: challenge.issuedUtc.toISOString(),
      ageMinutes: Math.round((Date.now() - challenge.issuedUtc.getTime()) / 60_000),
      offlineEmergency: challenge.offlineEmergency,

      device: device === null ? null : {
        name: device.name,
        tenantName: device.tenant_name,
        ownerEmail: device.owner_email,
        status: device.status,
        lastSeenAt: device.last_seen_at,
      },
    });
  });

  app.post("/api/portal/v1/uninstall/issue", { preHandler: base }, async (request, reply) => {
    const session = request.portal!.session;
    const parsed = issueBody.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "יש לאשר שהזהות אומתה ולציין סיבה",
      });
    }

    let challenge: UninstallChallenge;

    try {
      challenge = parseChallenge(parsed.data.challenge);
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : "קוד האתגר אינו תקין",
      });
    }

    const device = await findDevice(challenge);

    /*
     * הקוד נחתם דרך ה-Signer ולא ממפתח מקומי.
     *
     * בייצור המפתח הפרטי יושב ב-KMS ואינו יוצא ממנו לעולם, ולכן
     * החתימה מתבצעת שם. זהו גם מפתח נפרד ממפתח המדיניות: שרת שנפרץ
     * ויכול לחתום מדיניות אינו יכול לחתום הסרות.
     */
    /*
     * קוד קצר למי שיכול, ארוך למי שלא.
     *
     * מחשב שנרשם עם סוד נגזר מאמת HMAC, והקוד הוא עשרים וארבעה
     * תווים — כזה שאפשר להכתיב בטלפון. זה כל ההבדל בין מסלול מוקד
     * שעובד לבין כזה שקיים על הנייר: מחשב חסום בלי אינטרנט, והורה
     * שמחייג, אינם יכולים להעביר שש מאות תווים.
     *
     * מחשבים שנרשמו קודם לא קיבלו סוד מעולם, והם ממשיכים ב-RSA.
     *
     * ---
     *
     * הבחירה לפי האתגר, לא לפי המסד.
     *
     * הסוכן מייצר את האתגר מהמצב ששמור אצלו, ולכן האתגר הוא ההצהרה
     * היחידה שאפשר לסמוך עליה על מה שהוא באמת יודע לאמת. המסד הוא
     * מה שאנחנו מאמינים שקרה — והשניים יכולים להיפרד: הפעימה משדרגת
     * את המסד, ואם הסוכן דחה את הסוד או שהכתיבה נכשלה, הוא נשאר
     * ב-RSA בלי שאיש ידע.
     *
     * במצב הזה בחירה לפי המסד מנפיקה קוד קצר לסוכן שמאמת ב-RSA:
     * הסרה שנכשלת בשני המסלולים, בדיוק כשההורה על הקו עם המוקד.
     * בחירה לפי האתגר אינה יכולה לטעות — במקרה הגרוע היא מנפיקה
     * קוד ארוך, וזה מטריד ולא חוסם.
     */
    const issued = await issueCode(challenge, device, request.log);

    if (issued === null) {
      return reply.code(503).send({
        error: "המחשב מצפה לקוד קצר, ואין כרגע גזירת סודות בשרת.",
      });
    }

    await withPlatform(pool, SYSTEM, async (tx) => {
      await tx.query(
        `INSERT INTO audit_log
           (actor_type, actor_id, action, target_type, target_id, tenant_id, payload)
         VALUES ('platform_user', $1, 'uninstall.code.issued', 'device', $2, NULL, $3)`,
        [
          session.user.userId,
          device?.id ?? null,
          JSON.stringify({
            hwidHash: challenge.hwidHash.toString("hex").toUpperCase(),
            nonce: challenge.nonce.toString("hex"),
            reason: parsed.data.reason,
            deviceName: device?.name ?? null,
            tenantName: device?.tenant_name ?? null,
            matched: device !== null,
          }),
        ],
      );
    });

    /*
     * הנפקת מוקד היא תמיד בתשלום.
     *
     * נרשמת כאן ולא במערכת חיוב חיצונית, כי מה שקובע שמגיע חיוב
     * הוא שאדם במוקד הנפיק קוד — והעובדה הזו ידועה בדיוק ברגע
     * הזה. הגבייה נעשית מחוץ למערכת, וצריך מקום אחד שיודע כמה
     * ולמי.
     */
    if (device?.tenant_id) {
      await recordIssuance(
        device.tenant_id, device.id, session.user.userId, "support", parsed.data.reason);

      /*
       * הבקשה שנשלחה מהמחשב טופלה, ויורדת מהרשימה במוקד.
       *
       * כישלון כאן אינו מכשיל את ההנפקה: הקוד כבר נחתם ותועד, ושורה
       * שנשארה ברשימה היא מטרד ולא נזק.
       */
      try {
        await withPlatform(pool, SYSTEM, async (tx) => {
          const t = await tx.query(
            "SELECT 1 WHERE to_regclass('uninstall_requests') IS NOT NULL");

          if (t.rows.length === 0) return;

          await tx.query(
            "UPDATE uninstall_requests SET handled_at = now() WHERE device_id = $1 AND handled_at IS NULL",
            [device.id],
          );
        });
      } catch (error) {
        app.log.warn({ err: error }, "סימון בקשת ההסרה כמטופלת נכשל");
      }

      await notifyIssued(device.tenant_id, device.name, "support", session.user.email);
    }

    app.log.warn(
      { hwidHash: challenge.hwidHash.toString("hex").toUpperCase(), by: session.user.email },
      "הונפק קוד הסרה",
    );

    return reply.send({
      code: issued.code,
      alternativeCode: issued.alternativeCode,
      note: (device === null
        ? "הקוד הונפק, אך המחשב אינו מוכר במערכת. ההנפקה תועדה."
        : `הקוד הונפק עבור ${device.name} (${device.tenant_name}). ההנפקה תועדה.`)
        + (issued.alternativeCode === null ? "" : ALTERNATIVE_NOTE),
    });
  });

  /*
   * ---------------------------------------------------------------- ההורה
   *
   * הנפקה עצמית, למי שבחר בה בהתקנה.
   *
   * אין כאן identityVerified ואין סיבה חופשית: ההורה מאמת את עצמו
   * בכניסה לפורטל, ואין לו למי להסביר. מה שכן נשמר הוא הרישום —
   * כל הנפקה מתועדת, גם כשאיש לא צריך לאשר אותה.
   *
   * המחשב חייב להיות שלו. אתגר של מחשב מדייר אחר נדחה באותה
   * תשובה כמו אתגר שאינו מוכר, כדי שלא ניתן יהיה למפות מחשבים
   * של אחרים דרך ההבדל.
   */
  app.post("/api/portal/v1/uninstall/self", { preHandler: ownerBase }, async (request, reply) => {
    const session = request.portal!.session;
    const tenantId = session.user.tenantId;

    if (!tenantId) return reply.code(403).send({ error: "אין חשבון משויך" });

    const parsed = z.object({ challenge: z.string().trim().min(20).max(80) })
      .safeParse(request.body);

    if (!parsed.success) return reply.code(400).send({ error: "קוד הזיהוי אינו תקין" });

    const policy = await uninstallPolicyOf(tenantId);

    if (policy !== "self_service") {
      /*
       * זו הסירוב שההורה ביקש לעצמו.
       *
       * הניסוח מזכיר לו שזו הבחירה שלו ולא מגבלה שהוטלה עליו —
       * ברגע שבו הוא הכי מתפתה, זה ההבדל בין "המערכת מציקה לי"
       * לבין "החלטתי כך כשהייתי צלול".
       */
      return reply.code(403).send({
        error: "בהתקנה נבחר שההסרה תיעשה דרך המוקד בלבד. יש לפנות אליו.",
        policy,
      });
    }

    // הסרה היא ההקלה הגדולה מכולן, ולכן היא הראשונה שעוברת דרך הנאמן
    if (await trusteeGate(request, reply, "להנפיק קוד הסרה, שמסיר את Filter+‎ ממחשב")) return;

    let challenge: UninstallChallenge;

    try {
      challenge = parseChallenge(parsed.data.challenge);
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : "קוד הזיהוי אינו תקין",
      });
    }

    const device = await findDevice(challenge);

    if (device === null || device.tenant_id !== tenantId) {
      return reply.code(404).send({ error: "הקוד אינו שייך למחשב בחשבון הזה" });
    }

    /*
     * אותה הנפקה בדיוק כמו במסלול המוקד.
     *
     * המסלול הזה חתם RSA תמיד ולא בדק מצב מעולם — כלומר ההורה קיבל
     * מהפורטל קוד בן שש מאות תווים גם כשהמחשב שלו כבר ידע לאמת קוד
     * קצר. זה נראה כמו תקלה במסד, והמסד היה תקין לגמרי.
     */
    const issuedSelf = await issueCode(challenge, device, request.log);

    if (issuedSelf === null) {
      return reply.code(503).send({
        error: "המחשב מצפה לקוד קצר, ואין כרגע גזירת סודות בשרת.",
      });
    }

    await withPlatform(pool, SYSTEM, async (tx) => {
      await tx.query(
        `INSERT INTO audit_log
           (actor_type, actor_id, action, target_type, target_id, tenant_id, payload)
         VALUES ('tenant_user', $1, 'uninstall.code.selfIssued', 'device', $2, $3, $4)`,
        [
          session.user.userId,
          device.id,
          tenantId,
          JSON.stringify({
            hwidHash: challenge.hwidHash.toString("hex").toUpperCase(),
            deviceName: device.name,
          }),
        ],
      );
    });

    await recordIssuance(tenantId, device.id, session.user.userId, "self_service", null);

    await notifyIssued(
      tenantId, device.name, "self_service", session.user.displayName ?? session.user.email);

    app.log.warn(
      { device: device.id, by: session.user.email },
      "הורה הנפיק לעצמו קוד הסרה",
    );

    return reply.send({
      code: issuedSelf.code,
      alternativeCode: issuedSelf.alternativeCode,
      note: `הקוד הונפק עבור ${device.name}. ההנפקה תועדה.`
        + (issuedSelf.alternativeCode === null ? "" : ALTERNATIVE_NOTE),
    });
  });

  /*
   * ---------------------------------------------------------------- ההגדרה
   *
   * מה נבחר, והאם עוד אפשר לשנות.
   *
   * locked אינו נגזר בממשק אלא נשלח מכאן, כי הוא נאכף בטריגר במסד
   * ולא בקוד. שני מקומות שמחשבים את אותו כלל מתפצלים בסוף, ואז
   * הממשק מציג כפתור שהמסד ידחה.
   */
  app.get("/api/portal/v1/uninstall/policy", { preHandler: ownerBase }, async (request, reply) => {
    const tenantId = request.portal!.session.user.tenantId;

    if (!tenantId) return reply.code(403).send({ error: "אין חשבון משויך" });

    const row = await withTenant(pool, tenantId, async (tx) => {
      const r = await tx.query<{ policy: string; changed_at: Date | null }>(
        `SELECT uninstall_policy AS policy, uninstall_policy_changed_at AS changed_at
           FROM tenants WHERE id = $1`,
        [tenantId],
      );

      return r.rows[0] ?? null;
    });

    if (row === null) return reply.code(404).send({ error: "החשבון לא נמצא" });

    return reply.send({
      policy: row.policy,
      locked: row.changed_at !== null,
      chosenAt: row.changed_at,
    });
  });

  /*
   * הבחירה עצמה. פעם אחת, בהתקנה.
   *
   * הבקשה אינה בודקת נעילה לפני הכתיבה, ובכוונה: הטריגר במסד הוא
   * הסמכות, ובדיקה מקדימה כאן הייתה יוצרת מרוץ בין שתי לשוניות
   * פתוחות. מה שכן נעשה כאן הוא לתרגם את שגיאת המסד להסבר.
   */
  app.post("/api/portal/v1/uninstall/policy", { preHandler: ownerBase }, async (request, reply) => {
    const session = request.portal!.session;
    const tenantId = session.user.tenantId;

    if (!tenantId) return reply.code(403).send({ error: "אין חשבון משויך" });

    const parsed = z.object({
      policy: z.enum(["self_service", "support_only"]),
    }).safeParse(request.body);

    if (!parsed.success) return reply.code(400).send({ error: "בחירה אינה תקינה" });

    try {
      await withTenant(pool, tenantId, async (tx) => {
        await tx.query(
          `UPDATE tenants
              SET uninstall_policy = $2::uninstall_policy,
                  uninstall_policy_changed_by = $3
            WHERE id = $1`,
          [tenantId, parsed.data.policy, session.user.userId],
        );
      });
    } catch (error) {
      /*
       * check_violation הוא הטריגר, ולא תקלה.
       *
       * ההודעה שלו כתובה למשתמש, ולכן היא מועברת כפי שהיא במקום
       * להיבלע ולהפוך ל"שגיאה פנימית".
       */
      const code = (error as { code?: string }).code;

      if (code === "23514") {
        return reply.code(409).send({
          error: "שינוי אופן ההסרה מחייב פנייה למוקד. הבחירה נעשית פעם אחת.",
        });
      }

      throw error;
    }

    await withPlatform(pool, SYSTEM, async (tx) => {
      await tx.query(
        `INSERT INTO audit_log
           (actor_type, actor_id, action, target_type, target_id, tenant_id, payload)
         VALUES ('tenant_user', $1, 'uninstall.policy.chosen', 'tenant', $2, $2, $3)`,
        [session.user.userId, tenantId, JSON.stringify({ policy: parsed.data.policy })],
      );
    });

    return reply.send({ ok: true, policy: parsed.data.policy, locked: true });
  });
}

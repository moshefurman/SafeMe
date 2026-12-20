import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { withPlatform, withTenant, type TxClient } from "../db/client.ts";
import { hashEnrollToken, issueDeviceToken, verifyDeviceToken } from "../auth/device-token.ts";
import { buildEnvelope, envelopeFromStored, type Signer } from "../crypto/signing.ts";
import type { Config } from "../config.ts";
import { sampleReason, type DeviceSnapshot } from "../telemetry/retention.ts";
import { canonicalTamperKind, describeTamper, severityFor, type Severity } from "../telemetry/severity.ts";
import {
  MAX_OBSERVED_DOMAINS,
  MAX_SITE_REQUESTS,
  OBSERVED_GRACE_MS,
  hasSiteRequests,
  looksAdult,
  normalizeObserved,
} from "../policy/whitelist.ts";
import { trackNetwork } from "../network/track.ts";
import { closeRequestsOfRemovedDevices, requestFromDevice, requestNetworkFromDevice } from "../auth/trustee.ts";
import {
  closeAlertsOfRemovedDevice,
  deviceName,
  loadContext,
  raiseAlert,
  resolveAlert,
  sendToAll,
  type Notify,
} from "../notify/alerts.ts";
import { buildUpdateOffer } from "../updates/offer.ts";
import { isAtLeastAsStrict, type PolicyFloor } from "../policy/floor.ts";
import { hwidHashHex, parseChallenge, type UninstallChallenge } from "../crypto/challenge.ts";
import { billingVerdict } from "../billing/gate.ts";
import { billingLock } from "../billing/lock.ts";
import { markGrantsApplied, pendingLooseningGrant } from "../policy/loosening.ts";
import { compareVersions, parseVersion } from "../updates/decide.ts";
import type { DeviceSecretDeriver } from "../crypto/device-secret.ts";

/**
 * ממשק המחשב. שישה מסלולים שהסוכן ב-Windows מדבר איתם.
 *
 * כל המסלולים פרט ל-health ול-enroll דורשים אסימון מחשב תקף,
 * ופועלים בהקשר הדייר של אותו מחשב בלבד.
 */

const SYSTEM_ACTOR = {
  userId: "00000000-0000-0000-0000-000000000000",
  reason: "רישום מחשב",
};

/**
 * הגרסה הראשונה שקוראת את שדרוג קוד ההסרה מהפעימה.
 *
 * מתחת לה השדה נזרק בשקט, ושדרוג במסד היה מנתק את ההנפקה מהאימות.
 */
const UPGRADE_MIN_AGENT = { major: 1, minor: 1, patch: 34 };

// ---------------------------------------------------------------- סכמות

const enrollBody = z.object({
  /*
   * קוד ההתקנה אינו חובה.
   *
   * מחשב שכבר רשום נרשם מחדש בלי קוד תקף: כך הוא מחדש את אסימון
   * המחשב כשזה פג. אבל עדכון של הסוכן דורס את קובץ התצורה ומוחק
   * ממנו את קוד ההתקנה, ואז הבקשה הגיעה בלי השדה בכלל ונדחתה כאן
   * ב-400, לפני שמישהו בדק אם המחשב מוכר.
   *
   * נצפה בשטח: מחשב שעודכן איבד קשר שבוע אחרי הרישום, ברגע שהאסימון
   * פג, ונשאר מנותק. סוכן מנותק גם אינו מקבל עדכונים, ולכן התיקון
   * חייב להיות כאן ולא רק במתקין.
   *
   * קוד חסר או ריק אינו מתאים לאף שורה, ולכן הבקשה מגיעה למסלול
   * של מחשב רשום ופעיל, ושם מוכרעת.
   */
  enrollToken: z.string().max(200).nullish().transform((value) => value ?? ""),
  hwid: z.string().min(10).max(64),
  machineName: z.string().max(128).optional(),
  osVersion: z.string().max(128).optional(),
  agentVersion: z.string().max(32).optional(),
  installId: z.string().uuid().optional(),

  /*
   * מה נבחר בהתקנה לגבי אופן ההסרה.
   *
   * מוחל רק אם טרם נבחר לדייר הזה. התקנה שנייה באותו חשבון אינה
   * דרך לשנות את ההגדרה — לשם כך יש את המוקד, בתשלום.
   */
  uninstallPolicy: z.enum(["self_service", "support_only"]).optional(),

  /*
   * הרף המתירני ביותר שהחשבון ירשה לעצמו.
   *
   * נבחר בהתקנה ולא בפורטל, מאותה סיבה כמו הגדרת ההסרה: זה הרגע
   * שבו ההורה מחליט, והוא צלול. ביקור עתידי בפורטל הוא רגע אחר —
   * הוא כבר לא עומד מול המחשב, וההגבלה כבר מפריעה לו.
   *
   * מוחל רק אם טרם נקבע, ולכן התקנה שנייה אינה דרך לעקוף.
   */
  networkFloor: z.enum(["strict", "balanced", "lenient"]).optional(),
});

const adapterSchema = z.object({
  name: z.string().max(128),
  ssid: z.string().max(64).nullish(),
  gateway: z.string().max(64).nullish(),
  // מזהה את הנתב הפיזי. זה מה שמבדיל בין רשת ביתית לבין טלפון
  // שמשתף אינטרנט, גם כששם הרשת זהה.
  gatewayMac: z.string().max(32).nullish(),
  localIp: z.string().max(64).nullish(),
  isVirtualVpn: z.boolean().optional(),
});

const heartbeatBody = z.object({
  hwid: z.string(),
  agentVersion: z.string().max(32).optional(),
  policyVersion: z.number().int().nonnegative().optional(),
  sentUtc: z.string().datetime({ offset: true }).optional(),
  sequence: z.number().int().nonnegative(),
  /*
   * "whitelist": המחשב גולש רק לאתרים שאושרו. מצב מוגן בפני עצמו —
   * לא "מסונן על ידי ספק" ולא "אינו מסונן" — ולכן ערך משלו.
   */
  status: z.enum(["unknown", "safe", "lowFilter", "unfiltered", "blocked", "whitelist"]),
  score: z.number().int().min(0).max(100),
  activeAdapters: z.array(adapterSchema).max(16).default([]),
  publicIp: z.string().max(64).nullish(),
  detectedProvider: z.string().max(64).nullish(),

  /*
   * ספק האינטרנט שמאחורי הרשת.
   *
   * מפתח ה-ASN הוא מה שמושווה; השם הוא לתצוגה. חסר פירושו שהסוכן
   * לא הצליח לקרוא — ולא שאין ספק, וזו ההבחנה שמונעת נעילה של
   * מחשב שהרשת שלו חסומה ולכן גם הקריאה שלו נכשלה.
   */
  ispKey: z.string().max(128).nullish(),
  ispName: z.string().max(256).nullish(),

  /*
   * רמת הסינון כפי שהספק מדווח: שם דרגה, או מספר כשהשם לא נקרא.
   * סוכן ישן אינו שולח אותה, וספק שאינו מדווח רמה משאיר אותה ריקה.
   */
  filterLevel: z.string().trim().max(64).nullish(),
  failedProbes: z.array(z.string().max(64)).max(64).default([]),

  /*
   * היתרי הקלה שהמחשב כבר החיל.
   *
   * הרצפה הרשומה מתעדכנת לפי זה בלבד — ולא ברגע ההנפקה, כי הסוכן
   * רשאי לדחות. סוכן ישן אינו שולח את השדה, ואז הרצפה הרשומה לא
   * תתעדכן: ההיתר הבא ייצא מרצפה ישנה ויידחה בסוכן. עדיף מלנחש.
   */
  appliedGrantNonces: z.array(z.string().max(64)).max(50).default([]),
  tamperEvents: z
    .array(
      z.object({
        kind: z.string().max(64),
        utc: z.string().datetime({ offset: true }).optional(),
        detail: z.string().max(1024).nullish(),
      }),
    )
    .max(50)
    .default([]),
  wfpFilterCount: z.number().int().nonnegative().optional(),
  uptimeSec: z.number().int().nonnegative().optional(),
  lockoutActive: z.boolean().default(false),
});

/*
 * שמות שנצפו בזמן למידה.
 *
 * השם נבדק כאן באורך בלבד. הצורה נבדקת אחר כך, שם אחרי שם, ושם
 * פגום מדולג — בקשה שלמה שנדחית בגלל שורה אחת הייתה מאבדת את כל
 * השאר, והסוכן היה שולח אותה שוב ושוב.
 */
/** בקשות לאישור אתר מדף החסימה. מעט, ושם בלבד. */
const siteRequestsBody = z.object({
  domains: z.array(z.string().max(253)).max(50),
});

const observedBody = z.object({
  domains: z.array(
    z.object({
      name: z.string().max(253),
      count: z.number().int().min(0).max(1_000_000_000).default(1),
    }),
  ).max(500),
});

const eventsBody = z.array(
  z.object({
    kind: z.string().max(64),
    utc: z.string().datetime({ offset: true }).optional(),
    detail: z.string().max(1024).nullish(),
  }),
).max(200);

/** שמות הפקודות כפי שהסוכן מצפה להם ב-RemoteCommand.Type. */
const TYPE_MAP: Record<string, string> = {
  lockout: "Lockout",
  release_lockout: "ReleaseLockout",
  run_audit: "RunAudit",
  refresh_policy: "RefreshPolicy",
  collect_logs: "CollectLogs",
};

/** הסוכן שולח camelCase, בסיס הנתונים משתמש ב-snake_case. */
const STATUS_MAP: Record<string, string> = {
  unknown: "unknown",
  safe: "safe",
  lowFilter: "low_filter",
  unfiltered: "unfiltered",
  blocked: "blocked",
  whitelist: "whitelist",
};

/**
 * ממיר את כל ערכי הארגומנטים למחרוזות.
 *
 * RemoteCommand.Args בסוכן הוא Dictionary<string, string>. jsonb מחזיר
 * מספרים כמספרים, ו-System.Text.Json זורק כשהוא פוגש מספר במקום
 * מחרוזת. בלי ההמרה הזו כל פקודת נעילה הייתה מפילה את הפעימה בסוכן —
 * וזה היה מתגלה רק בשטח.
 */
function stringifyArgs(args: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};

  for (const [key, value] of Object.entries(args)) {
    if (value === null || value === undefined) continue;
    out[key] = typeof value === "string" ? value : String(value);
  }

  return out;
}

// ---------------------------------------------------------------- הקשר בקשה

export interface DeviceContext {
  deviceId: string;
  tenantId: string;
  hwid: string;
}

declare module "fastify" {
  interface FastifyRequest {
    device?: DeviceContext;
  }
}

export interface DeviceRoutesDeps {
  pool: pg.Pool;
  signer: Signer;
  looseningSigner: Signer;
  uninstallSigner: Signer;
  updateSigner: Signer;
  config: Config;

  /**
   * גוזר סוד ההסרה. חסר פירושו שהמצב נשאר Rsa.
   *
   * לא חובה, ובכוונה: פריסה בלי KMS עדיין עובדת, פשוט עם קוד
   * ארוך. עדיף קוד שאי אפשר להכתיב מקוד שאי אפשר לאמת.
   */
  deriver?: DeviceSecretDeriver | undefined;

  /**
   * לאן הולכות ההתראות שפעימת הלב פותחת.
   *
   * חסר פירושו שההתראות נרשמות ואינן נשלחות. זה מצב לבדיקות, לא
   * לייצור: הורה שלא קיבל "המחשב מחובר בלי סינון" הוא הורה
   * שההגדרה במסך שלו שיקרה לו.
   */
  notify?: Notify | undefined;
}

// ---------------------------------------------------------------- התראות מפעימה

interface HeartbeatTransition {
  deviceId: string;
  tenantId: string;
  prev: { status: string; lockout: boolean; health: string };
  status: string;
  lockout: boolean;
  provider: string | null;
  ssid: string | null;
  tamper: ReadonlyArray<{ kind: string; detail: string | null; severity: Severity }>;
  network: { isNew: boolean; ssid: string | null; reason: string } | null;
}

/**
 * מצבים שבהם החיבור מסונן, או חסום עד שיהיה.
 *
 * רשימה לבנה ביניהם: מחשב שגולש רק לאתרים שאושרו מוגן גם ברשת
 * שאינה מסוננת, ולכן מעבר אליה סוגר התראת "אינו מסונן" בדיוק כמו
 * חזרה לספק מאושר. בלעדיה ההתראה הייתה נשארת פתוחה לנצח על מחשב
 * שההורה זה עתה הגן עליו.
 */
const FILTERED_OR_BLOCKED = new Set(["safe", "low_filter", "blocked", "whitelist"]);

/**
 * מה שפעימה אחת אומרת להורה.
 *
 * כל התראה נפתחת במעבר ונסגרת במעבר ההפוך. "עדיין לא מסונן" אינו
 * אירוע חדש — זה אותו אירוע שנמשך, וההתראה הפתוחה כבר אומרת זאת.
 *
 */
async function raiseFromHeartbeat(
  tx: TxClient,
  notify: Notify | null,
  t: HeartbeatTransition,
): Promise<void> {
  // חזרה לדיווח סוגרת "הפסיק לדווח". בלי זה השתיקה הבאה נבלעת.
  if (t.prev.health === "missing" || t.prev.health === "offline") {
    await resolveAlert(tx, notify, { deviceId: t.deviceId, kind: "device.silent", notice: false });
  }

  // ---- סינון ----
  const wasUnfiltered = t.prev.status === "unfiltered";

  if (t.status === "unfiltered" && !wasUnfiltered) {
    const where = t.ssid ? ` (רשת: ${t.ssid})` : "";
    const detail = t.provider
      ? `המחשב יוצא לאינטרנט דרך ${t.provider}, שאינו ספק סינון מאושר${where}.`
      : `המחשב יוצא לאינטרנט שלא דרך ספק סינון מאושר${where}.`;

    await recordEvent(tx, t, "device.unfiltered", "critical", detail);
    await raiseAlert(tx, notify, { deviceId: t.deviceId, kind: "device.unfiltered", detail });
  } else if (wasUnfiltered && FILTERED_OR_BLOCKED.has(t.status)) {
    await resolveAlert(tx, notify, { deviceId: t.deviceId, kind: "device.unfiltered", notice: false });
  }

  // ---- נעילה ----
  if (t.lockout && !t.prev.lockout) {
    const detail = "המחשב ננעל. הגלישה בו חסומה.";

    await recordEvent(tx, t, "device.lockout", "warning", detail);
    await raiseAlert(tx, notify, { deviceId: t.deviceId, kind: "device.lockout", detail });
  } else if (!t.lockout && t.prev.lockout) {
    await recordEvent(tx, t, "device.lockout.released", "info", "המחשב שוחרר מנעילה.");
    await resolveAlert(tx, notify, { deviceId: t.deviceId, kind: "device.lockout", notice: true });
  }

  // ---- חבלה ----
  //
  // התראה אחת לפעימה, על החמור שבאירועים. אירועי מידע — אייקון
  // שנסגר, שירות שקרס והתאושש — נרשמים ואינם מעירים הורה.
  const serious = t.tamper.filter((e) => e.severity !== "info");

  if (serious.length > 0) {
    const worst = serious.find((e) => e.severity === "critical") ?? serious[0]!;
    const others = serious.length - 1;
    const detail = describeTamper(worst.kind, worst.detail)
      + (others > 0 ? ` ועוד ${others} ${others === 1 ? "אירוע" : "אירועים"} באותה פעימה.` : "");

    await raiseAlert(tx, notify, { deviceId: t.deviceId, kind: "device.tamper", detail });
  }

  // ---- רשת חדשה ----
  if (t.network?.isNew) {
    const name = t.network.ssid ?? "רשת ללא שם";
    const detail = `${name}. ${t.network.reason}`;

    await recordEvent(tx, t, "network.new", "info", detail);
    await raiseAlert(tx, notify, { deviceId: t.deviceId, kind: "network.new", detail });
  }
}

async function recordEvent(
  tx: TxClient,
  t: { deviceId: string; tenantId: string },
  kind: string,
  severity: Severity,
  detail: string,
): Promise<void> {
  await tx.query(
    `INSERT INTO events (device_id, tenant_id, kind, severity, detail, occurred_at)
     VALUES ($1, $2, $3, $4, $5, now())`,
    [t.deviceId, t.tenantId, kind, severity, detail],
  );
}

// ---------------------------------------------------------------- מסלולים

export async function registerDeviceRoutes(
  app: FastifyInstance,
  deps: DeviceRoutesDeps,
): Promise<void> {
  const { pool, signer, looseningSigner, uninstallSigner, updateSigner, config, deriver } = deps;
  const notify = deps.notify ?? null;

  /**
   * התראה לבעל החשבון: ניסו להתקין מחשב, ואין רישיון פנוי.
   *
   * ההודעה במתקין מגיעה למי שעומד מול המחשב, ובמשרד זה כמעט אף
   * פעם לא מי שיכול להרחיב את המנוי. בלי ההודעה הזו בעל החשבון
   * שומע על כך רק כשהעובד מתלונן.
   *
   * פעם אחת בשש שעות לחשבון: מתקין שמריצים שוב ושוב לא אמור להציף
   * תיבה. הרישום ביומן הוא גם המונה וגם התיעוד.
   */
  async function warnNoSeat(tenantId: string, limit: number, machine: string | null): Promise<void> {
    if (notify === null) return;

    try {
      const to = await withPlatform(pool, SYSTEM_ACTOR, async (tx) => {
        const recent = await tx.query(
          `SELECT 1 FROM audit_log
            WHERE tenant_id = $1 AND action = 'license.exhausted'
              AND at > now() - interval '6 hours' LIMIT 1`,
          [tenantId],
        );

        if (recent.rows.length > 0) return null;

        await tx.query(
          `INSERT INTO audit_log (actor_type, action, target_type, target_id, tenant_id, payload)
           VALUES ('system', 'license.exhausted', 'tenant', $1, $1, $2)`,
          [tenantId, JSON.stringify({ limit, machine })],
        );

        const t = await tx.query<{ contact_email: string | null }>(
          "SELECT contact_email::text FROM tenants WHERE id = $1",
          [tenantId],
        );

        return t.rows[0]?.contact_email ?? null;
      });

      if (to === null) return;

      await notify.mailer.send({
        to,
        subject: "Filter+: ניסיון התקנה נדחה, אין רישיון פנוי",
        body: [
          "שלום,",
          "",
          machine
            ? `ניסו להתקין את Filter+ במחשב "${machine}", וההתקנה נדחתה.`
            : "ניסו להתקין את Filter+ במחשב נוסף, וההתקנה נדחתה.",
          `המנוי כולל ${limit} מחשבים, וכולם בשימוש.`,
          "",
          "מה אפשר לעשות:",
          "  להסיר מהחשבון מחשב שאינו בשימוש (הגדרות, הסרת מחשב מהחשבון).",
          "  לבחור תוכנית עם יותר מחשבים (מנוי ותשלומים).",
          "",
          `מרכז הניהול: ${notify.portalUrl}`,
          "",
          "— Filter+",
        ].join("\n"),
      });
    } catch (error) {
      app.log.warn({ err: error, tenantId }, "התראת רישיון חסר נכשלה");
    }
  }

  /** אימות אסימון מחשב. נכשל בשקט אחיד כדי לא לדלוף מידע לתוקף. */
  async function requireDevice(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const header = request.headers.authorization;

    if (!header?.startsWith("Bearer ")) {
      await reply.code(401).send({ error: "נדרש אסימון מחשב" });
      return;
    }

    const claims = await verifyDeviceToken(config.DEVICE_TOKEN_SECRET, header.slice(7).trim());

    if (!claims) {
      await reply.code(401).send({ error: "אסימון מחשב אינו תקף" });
      return;
    }

    // כותרת ה-HWID חייבת להתאים לאסימון. אסימון שהועתק למכונה אחרת נדחה.
    const hwidHeader = request.headers["x-filterplus-hwid"];

    if (typeof hwidHeader !== "string" || hwidHeader !== claims.hwid) {
      await reply.code(401).send({ error: "אי התאמה בין האסימון למזהה החומרה" });
      return;
    }

    const active = await withTenant(pool, claims.tenantId, async (tx) => {
      const r = await tx.query(
        `SELECT 1 FROM device_tokens
         WHERE jti = $1 AND revoked_at IS NULL AND expires_at > now()`,
        [claims.jti],
      );
      return r.rows.length === 1;
    });

    if (!active) {
      await reply.code(401).send({ error: "האסימון בוטל או פג תוקפו" });
      return;
    }

    request.device = {
      deviceId: claims.deviceId,
      tenantId: claims.tenantId,
      hwid: claims.hwid,
    };
  }

  // ---------------------------------------------------------------- health

  /*
   * שורש ה-API.
   *
   * הוא אינו מגיש דבר, וזה נכון — אבל 404 כאן שולח כל מי שהדביק
   * את הכתובת בדפדפן לחשוב שהשירות שבור. ההפניה עולה שורה אחת
   * וחוסכת את הבלבול, ובדרך גם מנקה את יומן הבקשות מבדיקות
   * הבריאות של Render שפוגעות בשורש.
   */
  app.get("/", async (_request, reply) => reply.redirect(config.PORTAL_URL, 302));

  /*
   * בריאות, ומה בדיוק פרוס.
   *
   * עד כאן הוא החזיר ok ושעה בלבד, ולכן לא הייתה שום דרך מבחוץ
   * לדעת איזה קוד רץ. שלוש פעמים הלילה הזה עלה: "פרסתי" מול
   * התנהגות שמתאימה לקוד ישן, ובכל פעם נדרש סבב שלם כדי לגלות
   * שהפריסה עוד לא הסתיימה — או שהיא כן, והבעיה במקום אחר.
   *
   * commit מגיע מ-Render. מחוץ לסביבה שלה הוא פשוט לא ידוע, וזה
   * עדיף על ערך שנראה אמיתי ואינו.
   */
  const deployedCommit = process.env["RENDER_GIT_COMMIT"]?.slice(0, 7) ?? null;
  const startedUtc = new Date().toISOString();

  app.get("/api/v1/health", async () => ({
    ok: true,
    serverUtc: new Date().toISOString(),
    commit: deployedCommit,
    startedUtc,
  }));

  // ---------------------------------------------------------------- בדיקה לפני התקנה

  /*
   * האם ההתקנה הזו תצליח להירשם, לפני שמתקינים.
   *
   * הרישום עצמו קורה אחרי ההתקנה, מתוך השירות וברקע. מי שעמד מול
   * המתקין ראה "הותקן בהצלחה" גם כשהחשבון מלא, והמחשב נשאר מותקן
   * ולא רשום, בלי שאיש יודע למה. המתקין שואל כאן לפני שהוא נוגע
   * במחשב, ומציג את התשובה.
   *
   * התשובה היא תמיד 200 עם ok. מתקין שפוגש שרת ישן מקבל 404, מבין
   * שאין בדיקה, וממשיך כמו קודם.
   *
   * זו הערכה ולא הכרעה: הרישום עצמו בודק שוב. מחשב שכבר רשום
   * ומותקן מחדש אינו תופס רישיון נוסף, וכאן אי אפשר לדעת זאת כי
   * המתקין אינו יודע את מזהה החומרה. לכן המתקין מזהיר ומאפשר
   * להמשיך, ואינו חוסם.
   */
  app.post("/api/v1/enroll/check", async (request, reply) => {
    const raw = (request.body as { enrollToken?: unknown } | undefined)?.enrollToken;

    if (typeof raw !== "string" || raw.length === 0 || raw.length > 100) {
      return reply.code(400).send({ error: "בקשה לא תקינה" });
    }

    const row = await withPlatform(pool, SYSTEM_ACTOR, async (tx) => {
      const r = await tx.query<{ tenant_id: string; device_limit: number | null; used: number }>(
        `SELECT t.tenant_id, s.device_limit,
                (SELECT count(*) FROM devices d
                  WHERE d.tenant_id = t.tenant_id AND d.status <> 'uninstalled')::int AS used
           FROM enroll_tokens t
           LEFT JOIN subscriptions s
                  ON s.tenant_id = t.tenant_id AND s.status <> 'canceled'
          WHERE t.token_hash = $1
            AND t.revoked_at IS NULL
            AND t.expires_at > now()
            AND t.uses < t.max_uses`,
        [hashEnrollToken(raw)],
      );

      return r.rows[0] ?? null;
    });

    if (row === null) {
      return reply.send({
        ok: false,
        reason: "token",
        message: "קוד ההתקנה אינו תקף, כבר נוצל או שפג תוקפו. יש לבקש קישור התקנה חדש מבעל החשבון.",
      });
    }

    if (row.device_limit !== null && row.used >= row.device_limit) {
      void warnNoSeat(row.tenant_id, row.device_limit, null);

      return reply.send({
        ok: false,
        reason: "no-seat",
        message: `אין רישיון פנוי בחשבון. המנוי כולל ${row.device_limit} מחשבים, וכולם בשימוש. `
          + "בעל החשבון קיבל על כך הודעה. הוא יכול להסיר מחשב שאינו בשימוש, או להרחיב את המנוי.",
      });
    }

    return reply.send({ ok: true });
  });

  // ---------------------------------------------------------------- enroll

  app.post("/api/v1/enroll", async (request, reply) => {
    const parsed = enrollBody.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({ error: "בקשת רישום אינה תקינה" });
    }

    const body = parsed.data;
    const tokenHash = hashEnrollToken(body.enrollToken);

    const result = await withPlatform(pool, SYSTEM_ACTOR, async (tx) => {
      const tokenRow = await tx.query<{
        id: string;
        tenant_id: string;
        install_profile: string;
        enforcement_mode: string;
        policy_floor: unknown;
      }>(
        `SELECT id, tenant_id, install_profile, enforcement_mode, policy_floor
         FROM enroll_tokens
         WHERE token_hash = $1
           AND revoked_at IS NULL
           AND expires_at > now()
           AND uses < max_uses
         FOR UPDATE`,
        [tokenHash],
      );

      const token = tokenRow.rows[0];

      if (!token) {
        /*
         * רישום חוזר של מחשב קיים שהאסימון שלו נדחה.
         *
         * כשה-DEVICE_TOKEN_SECRET משתנה (יצירה מחדש של השירות,
         * סיבוב מכוון), כל ה-JWT הקיימים נפסלים. הסוכן מאפס את
         * ה-token ומנסה enroll מחדש, אבל אסימון הרישום שבקונפיג
         * עלול לפוג בינתיים.
         *
         * מחשב שכבר רשום ופעיל באותו חשבון אינו צריך enroll token
         * חדש — ההוכחה שהוא לגיטימי היא שהוא כבר רשום. בלי זה,
         * סיבוב הסוד גורם לכל הצי לאבד קשר לנצח.
         *
         * זה לא פוגע באבטחה: מחשב שמכיר את ה-HWID שלו ואת
         * ה-enrollToken (גם אם פג) כבר מותקן בתוך FilterPlus על אותו
         * חומרה. תוקף חיצוני לא מחזיק את שניהם.
         */
        const existing = await tx.query<{
          id: string;
          tenant_id: string;
          install_profile: string;
          enforcement_mode: string;
          policy_floor: unknown;
          status: string;
        }>(
          `SELECT d.id, d.tenant_id, d.install_profile, d.enforcement_mode,
                  d.policy_floor, d.status
             FROM devices d
            WHERE d.hwid = $1 AND d.status = 'active'`,
          [body.hwid],
        );

        const dev = existing.rows[0];
        if (!dev) return { kind: "bad-token" as const };

        await tx.query(
          `INSERT INTO device_state (device_id, tenant_id) VALUES ($1, $2)
           ON CONFLICT (device_id) DO UPDATE SET heartbeat_seq = 0`,
          [dev.id, dev.tenant_id],
        );

        return {
          kind: "ok" as const,
          deviceId: dev.id,
          tenantId: dev.tenant_id,
          installProfile: dev.install_profile,
          enforcementMode: dev.enforcement_mode,
          policyFloor: dev.policy_floor,
          reenroll: true,
        };
      }

      /*
       * לקוח מושעה אינו רושם מחשבים חדשים.
       *
       * tenant_status היה מוגדר בסכמה ולא נקרא בשום מקום, כלומר
       * השעיה הייתה שינוי שאינו משנה דבר. כפתור שנראה כאילו הוא
       * עושה משהו ואינו עושה גרוע מהיעדרו — מי שלוחץ עליו מפסיק
       * לחפש דרך אחרת.
       *
       * מה שהיא חוסמת: רישום חדש וכניסה לפורטל. מה שהיא אינה
       * נוגעת בו: מחשבים שכבר מוגנים. שרת שיכול לפרק הגנה מרחוק
       * הופך פריצה אליו לכיבוי כל הצי בבת אחת.
       */
      const tenantState = await tx.query<{ status: string }>(
        "SELECT status::text AS status FROM tenants WHERE id = $1",
        [token.tenant_id],
      );

      if (tenantState.rows[0]?.status !== "active") {
        return { kind: "tenant-inactive" as const };
      }

      /*
       * מגבלת המחשבים של המנוי.
       *
       * max_devices יושב בטבלת הרישיונות מהיום הראשון ולא נאכף
       * מעולם — כלומר כל חשבון יכול היה לרשום בלי גבול, ומנוי
       * לשלושה מחשבים היה מספר על מסך בלבד.
       *
       * הספירה מדלגת על מחשבים שהוסרו: מי שהסיר מחשב פינה מקום,
       * ואחרת החלפת מחשב הייתה שורפת רישיון לצמיתות.
       *
       * ורישום חוזר של אותו מחשב אינו נספר. מחשב שנרשם מחדש —
       * אחרי מחיקת מצב או התקנה חוזרת — אינו מחשב נוסף, וספירה
       * שלא מבחינה הייתה נועלת דווקא את מי שכבר משלם.
       */
      const limit = await tx.query<{ device_limit: number; used: number }>(
        `SELECT s.device_limit,
                (SELECT count(*) FROM devices d
                  WHERE d.tenant_id = s.tenant_id
                    AND d.status <> 'uninstalled'
                    AND d.hwid <> $2)::int AS used
           FROM subscriptions s
          WHERE s.tenant_id = $1 AND s.status <> 'canceled'`,
        [token.tenant_id, body.hwid],
      );

      /*
       * רישום חוזר של מחשב קיים אינו הרחבה.
       *
       * בדיקת ה-HWID נשלפת לפני בדיקת החיוב כדי שמחשב שכבר רשום
       * ופעיל לא ייחסם כשהניסיון פג. הגנה על מחשבים קיימים אינה
       * נפסקת לעולם — זו החלטת מוצר מכוונת (ראה billing/gate.ts).
       *
       * בלי זה, סיבוב DEVICE_TOKEN_SECRET + ניסיון שפג = כל הצי
       * מאבד קשר לנצח, שזה בדיוק מה שקרה.
       */
      const existing = await tx.query<{ policy_floor: unknown; status: string }>(
        "SELECT policy_floor, status FROM devices WHERE tenant_id = $1 AND hwid = $2",
        [token.tenant_id, body.hwid],
      );

      const isReenroll = existing.rows[0]?.status === "active";

      /*
       * מצב החיוב, אחרי המגבלה ולפני היצירה.
       *
       * ניסיון שפג חוסם רישום מחשב חדש — וזה כל מה שהוא חוסם.
       * מחשבים קיימים ממשיכים להגן, כי שרת שמפרק הגנה על סמך
       * חיוב הוא שרת שפריצה אליו מכבה את כל הצי.
       */
      if (!isReenroll) {
        const billing = await billingVerdict(pool, token.tenant_id);

        if (!billing.mayExpand) {
          return { kind: "billing" as const, reason: billing.reason ?? "" };
        }
      }

      const quota = limit.rows[0];

      if (quota && quota.used >= quota.device_limit) {
        return {
          kind: "device-limit" as const,
          limit: quota.device_limit,
          tenantId: token.tenant_id,
        };
      }

      /*
       * רישום חוזר של אותו מחשב אינו יוצר כפילות. זה קורה בשגרה
       * אחרי התקנה מחדש, ואין סיבה להכשיל אותו.
       *
       * הרצפה מתעדכנת רק כשהאסימון החדש **מחמיר** לפחות כמו
       * הקיימת. זהו אותו מחגר שחל על המדיניות, ומאותה סיבה: מי
       * שמשיג קישור התקנה לפרופיל מקל לא אמור להוריד בו מחשב
       * שכבר מוגן. ילד שמצא קישור הוא בדיוק התרחיש.
       *
       * להרפיה אמיתית יש להסיר את המחשב מהפורטל ואז להתקין
       * מחדש — פעולה מאומתת של ההורה, ולא תופעת לוואי של הרצת
       * קובץ.
       *
       * הבאג שזה מתקן: קודם הרצפה לא התעדכנה כלל, ולכן מחשב
       * נשאר לנצח ברצפה שאיתה נרשם בפעם הראשונה — גם כשההורה
       * יצר קישור חדש במפורש.
       */
      /*
       * מחשב שהוסר מהחשבון נחשב חדש.
       *
       * זה מה שהופך את ההסרה בפורטל לפעולה בעלת משמעות. בלי
       * התנאי הזה היא סימנה את השורה ותו לא: רישום חוזר פגע
       * באותה שורה, הפעיל אותה מחדש, ושמר את הרצפה הישנה — כי
       * הרפיה נדחית. ההורה עשה בדיוק את מה שנאמר לו, ושום דבר
       * לא השתנה.
       *
       * ההרפיה מותרת כאן משום שההסרה עצמה היא הפעולה המאומתת:
       * היא דורשת התחברות לפורטל והרשאה, ומי שביצע אותה הצהיר
       * שהוא רוצה להתחיל מחדש עם המחשב הזה.
       */
      const retired = existing.rows[0]?.status === "uninstalled";

      const tighter = retired || isAtLeastAsStrict(
        token.policy_floor as PolicyFloor,
        existing.rows[0]?.policy_floor as PolicyFloor | undefined,
      );

      const device = await tx.query<{ id: string; policy_floor: unknown }>(
        `INSERT INTO devices
           (tenant_id, hwid, machine_name, os_version, agent_version,
            install_profile, enforcement_mode, policy_floor)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (tenant_id, hwid) DO UPDATE SET
           machine_name  = EXCLUDED.machine_name,
           os_version    = EXCLUDED.os_version,
           agent_version = EXCLUDED.agent_version,
           status        = 'active',
           install_profile  = CASE WHEN $9 THEN EXCLUDED.install_profile
                                   ELSE devices.install_profile END,
           enforcement_mode = CASE WHEN $9 THEN EXCLUDED.enforcement_mode
                                   ELSE devices.enforcement_mode END,
           policy_floor     = CASE WHEN $9 THEN EXCLUDED.policy_floor
                                   ELSE devices.policy_floor END
         RETURNING id, policy_floor`,
        [
          token.tenant_id,
          body.hwid,
          body.machineName ?? null,
          body.osVersion ?? null,
          body.agentVersion ?? null,
          token.install_profile,
          token.enforcement_mode,
          JSON.stringify(token.policy_floor),
          tighter,
        ],
      );

      await tx.query("UPDATE enroll_tokens SET uses = uses + 1 WHERE id = $1", [token.id]);

      /*
       * רישום מאפס את מונה הפעימות.
       *
       * המונה נשמר אצל הסוכן בקובץ המצב. מחשב שהמצב שלו נמחק —
       * הסרה שלא הושלמה, התקנה נקייה — מתחיל למנות מאפס, בזמן
       * שהשרת זוכר מספר גבוה. הגנת הרצף בפעימה דוחה אז כל דיווח
       * כ"ישן", last_seen_at לא מתעדכן לעולם, והמחשב מוצג כמנותק
       * לנצח בזמן שהוא מדווח כל דקה.
       *
       * זה נצפה בשטח, והוא הטעה במיוחד: הצעות עדכון כן חזרו בתשובה,
       * ולכן נראה שהתקשורת תקינה לגמרי.
       *
       * רישום הוא הרגע היחיד שבו אנחנו יודעים בוודאות שהצד השני
       * התחיל מחדש, ולכן זה המקום לאפס.
       */
      await tx.query(
        `INSERT INTO device_state (device_id, tenant_id) VALUES ($1, $2)
         ON CONFLICT (device_id) DO UPDATE SET heartbeat_seq = 0`,
        [device.rows[0]!.id, token.tenant_id],
      );

      /*
       * הבחירה שנעשתה בהתקנה, אם עוד לא נבחרה.
       *
       * התנאי על uninstall_policy_changed_at הוא מה שהופך את זה
       * לחד-פעמי: התקנה שנייה באותו חשבון תשלח ערך ולא תשנה דבר.
       * זה מכוון — שינוי עובר דרך המוקד בתשלום, ולא דרך התקנה
       * חוזרת שכל אחד יכול להריץ.
       *
       * הטריגר במסד חוסם ממילא, אבל הוא היה זורק שגיאה ומפיל את
       * הרישום כולו. כאן זה פשוט לא קורה, וההתקנה ממשיכה.
       */
      if (body.uninstallPolicy) {
        await tx.query(
          `UPDATE tenants
              SET uninstall_policy = $2::uninstall_policy
            WHERE id = $1 AND uninstall_policy_changed_at IS NULL`,
          [token.tenant_id, body.uninstallPolicy],
        );

      /*
       * רצפת מדיניות הרשתות, מההתקנה.
       *
       * אותו כלל בדיוק כמו הגדרת ההסרה: נקבעת פעם אחת, והתנאי על
       * changed_at הוא מה שמונע מהתקנה שנייה לשנות אותה. הורה
       * שהחליט בהתקנה על סינון הדוק לא יעקוף את ההחלטה בכך שיתקין
       * מחשב נוסף עם בחירה אחרת.
       *
       * ומחמירים גם את המדיניות הנוכחית אם היא מקלה מהרצפה
       * החדשה — אחרת האילוץ במסד היה דוחה את כל העדכון, וההתקנה
       * הייתה נכשלת על משהו שההורה בכלל לא שלט בו.
       */
      if (body.networkFloor) {
        await tx.query(
          `UPDATE tenants
              SET network_policy_floor = $2::network_policy,
                  network_policy = CASE
                    WHEN (CASE network_policy WHEN 'strict' THEN 1 WHEN 'balanced' THEN 2 ELSE 3 END)
                       > (CASE $2::network_policy WHEN 'strict' THEN 1 WHEN 'balanced' THEN 2 ELSE 3 END)
                    THEN $2::network_policy
                    ELSE network_policy
                  END
            WHERE id = $1 AND network_policy_floor_changed_at IS NULL`,
          [token.tenant_id, body.networkFloor],
        );
      }
      }

      return {
        kind: "ok" as const,
        deviceId: device.rows[0]!.id,
        tenantId: token.tenant_id,
        installProfile: token.install_profile,
        enforcementMode: token.enforcement_mode,
        policyFloor: device.rows[0]!.policy_floor,
      };
    });

    if (result.kind === "bad-token") {
      return reply.code(403).send({ error: "אסימון הרישום אינו תקף, נוצל או פג תוקפו" });
    }

    if (result.kind === "billing") {
      return reply.code(403).send({ error: result.reason });
    }

    if (result.kind === "device-limit") {
      // בעל החשבון צריך לדעת, לא רק מי שעומד מול המתקין
      void warnNoSeat(result.tenantId, result.limit, body.machineName ?? null);

      /*
       * מספר במפורש, ולא "חרגת מהמכסה".
       *
       * ההורה צריך לדעת כמה מותר לו וכמה יש לו כדי להחליט — להסיר
       * מחשב ישן או להרחיב את המנוי. הודעה בלי מספר שולחת אותו
       * למוקד.
       */
      return reply.code(403).send({
        error: `המנוי כולל ${result.limit} מחשבים, וכולם בשימוש. `
          + "אפשר להסיר מחשב שאינו בשימוש, או להרחיב את המנוי במרכז הניהול.",
      });
    }

    if (result.kind === "tenant-inactive") {
      /*
       * ניסוח שאומר מה קרה ולמי לפנות.
       *
       * "אסימון לא תקף" היה שולח את ההורה לחפש קישור חדש, והקישור
       * תקין לגמרי — החשבון הוא שמושעה.
       */
      return reply.code(403).send({
        error: "החשבון מושעה. יש לפנות לתמיכה כדי לחדש אותו לפני התקנת מחשבים נוספים.",
      });
    }

    const issued = await issueDeviceToken(
      config.DEVICE_TOKEN_SECRET,
      config.DEVICE_TOKEN_TTL_DAYS,
      { deviceId: result.deviceId, tenantId: result.tenantId, hwid: body.hwid },
    );

    await withTenant(pool, result.tenantId, async (tx) =>
      tx.query(
        `INSERT INTO device_tokens (device_id, tenant_id, jti, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [result.deviceId, result.tenantId, issued.jti, issued.expiresAt],
      ),
    );

    // רצפת המדיניות נשלחת חתומה. המחשב מאמת אותה ושומר אותה מוגנת,
    // ומכאן והלאה דוחה כל מדיניות שנמוכה ממנה. ראה 3.2.3.
    const floor = await buildEnvelope(signer, {
      hwid: body.hwid,
      floor: result.policyFloor,
      issuedUtc: new Date().toISOString(),
    });

    /*
     * סוד ההסרה של המחשב, נגזר ולא נשמר.
     *
     * הוא מה שמאפשר קוד של עשרים וארבעה תווים במקום חתימת RSA
     * בת שש מאות — כלומר קוד שאפשר להכתיב בטלפון. זה חשוב בדיוק
     * במצב שבשבילו המוקד קיים: מחשב חסום, בלי אינטרנט, והורה
     * שמחייג.
     *
     * נשלח פעם אחת בלבד, ברישום. השרת אינו שומר אותו ויכול לגזור
     * אותו שוב מה-hwid, ולכן דליפת מסד אינה פותחת אף מחשב.
     *
     * כשאין גוזר מוגדר, המצב נשאר Rsa. עדיף קוד ארוך מקוד שאי
     * אפשר לאמת.
     */
    const deviceSecret = deriver ? await deriver.derive(body.hwid) : null;

    if (deviceSecret) {
      await withPlatform(pool, SYSTEM_ACTOR, async (tx) => {
        await tx.query(
          "UPDATE devices SET uninstall_key_mode = 'hmac' WHERE id = $1",
          [result.deviceId],
        );
      });
    }

    return reply.send({
      deviceId: result.deviceId,
      deviceToken: issued.token,
      installProfile: result.installProfile,
      enforcementMode: result.enforcementMode,
      policyFloor: floor.envelope,
      uninstallKeyMode: deviceSecret ? "Hmac" : "Rsa",
      deviceSecret: deviceSecret?.toString("base64") ?? null,
      serverPublicKeyPem: await signer.publicKeyPem(),
      // מפתח שלישי ונפרד. קוד ההסרה מאומת בו בלבד, כדי שמי שיכול
      // לחתום מדיניות לא יוכל בכך גם להסיר מחשבים.
      uninstallPublicKeyPem: await uninstallSigner.publicKeyPem(),
      // מפתח נפרד. הסוכן מאמת בו היתרי הקלה בלבד, ולעולם לא
      // מקבל הקלה מתחת לרצפה שנחתמה במפתח המדיניות.
      looseningPublicKeyPem: await looseningSigner.publicKeyPem(),
      // מפתח רביעי ונפרד. עדכון הוא הרצת קוד ב-SYSTEM, ולכן הוא
      // מאומת במפתח שאינו חותם דבר אחר.
      updatePublicKeyPem: await updateSigner.publicKeyPem(),
      signingKid: signer.kid,
    });
  });

  // ---------------------------------------------------------------- policy

  app.get("/api/v1/policy", { preHandler: requireDevice }, async (request, reply) => {
    const device = request.device!;

    const policy = await withTenant(pool, device.tenantId, async (tx) => {
      const r = await tx.query<{
        id: string;
        version: number;
        etag: string;
        signed_bytes: Buffer;
        signature: Buffer;
        signing_kid: string;
      }>(
        `SELECT p.id, p.version, p.etag, p.signed_bytes, p.signature, p.signing_kid
         FROM policies p
         LEFT JOIN device_policy_assignments a ON a.policy_id = p.id AND a.device_id = $1
         /*
          * שכבה של מחשב אחר אינה מדיניות הדייר.
          *
          * מדיניות מחשב נכתבת עם tenant_id, ולכן היא נראית כאן
          * בדיוק כמו מדיניות של הדייר כולו — ועם מספר גרסה גבוה
          * יותר, כי היא נוצרת מאוחר. בלי הסינון, מחשב אחד היה
          * מקבל את השכבה של מחשב אחר, או שארית של שכבה שכבר
          * בוטלה.
          */
         WHERE a.device_id IS NOT NULL
            OR ((p.tenant_id = $2 OR p.tenant_id IS NULL)
                AND NOT EXISTS (
                  SELECT 1 FROM device_policy_assignments x WHERE x.policy_id = p.id
                ))
         ORDER BY (a.device_id IS NOT NULL) DESC,
                  (p.tenant_id IS NOT NULL) DESC,
                  p.version DESC
         LIMIT 1`,
        [device.deviceId, device.tenantId],
      );

      return r.rows[0] ?? null;
    });

    if (!policy) {
      return reply.code(404).send({ error: "טרם הוגדרה מדיניות עבור המחשב" });
    }

    if (request.headers["if-none-match"] === policy.etag) {
      return reply.code(304).send();
    }

    return reply
      .header("ETag", policy.etag)
      .send(envelopeFromStored(policy.signing_kid, policy.signed_bytes, policy.signature));
  });

  // ---------------------------------------------------------------- heartbeat

  app.post("/api/v1/heartbeat", { preHandler: requireDevice }, async (request, reply) => {
    const device = request.device!;
    const parsed = heartbeatBody.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({ error: "פעימה אינה תקינה" });
    }

    const body = parsed.data;
    const status = STATUS_MAP[body.status] ?? "unknown";
    const ssid = body.activeAdapters.find((a) => a.ssid)?.ssid ?? null;

    const outcome = await withTenant(pool, device.tenantId, async (tx) => {
      // פעימה ישנה שהגיעה באיחור לא תדרוס מצב עדכני יותר
      // המצב הקודם נשלף באותה שאילתה שדורסת אותו, דרך צילום שנלקח
      // לפני העדכון. בלי זה היה צריך סבב נוסף לבסיס הנתונים בכל
      // פעימה — בדיוק העלות שהדגימה באה לחסוך.
      const state = await tx.query<{
        prev_status: string;
        prev_score: number | null;
        prev_provider: string | null;
        prev_lockout: boolean;
        prev_policy_version: number | null;
        prev_sample_at: Date | null;
        prev_health: string;
      }>(
        `UPDATE device_state SET
           last_seen_at = now(),
           last_status  = $2::security_status,
           last_score   = $3,
           detected_provider = $4,
           public_ip    = NULLIF($5, '')::inet,
           wifi_ssid    = $6,
           lockout_active = $7,
           wfp_filter_count = $8,
           policy_version = $9,
           /*
            * המספר שהתקבל, ולא הגבוה מבין השניים.
            *
            * GREATEST היה משמר את המונה הישן גם כשהתקבלה פעימה
            * מסוכן שהתחיל מחדש — כלומר המחשב היה משתחרר לרגע דרך
            * מילוט חמש הדקות ונתקע מיד שוב, ומהבהב בפורטל בין
            * מדווח למנותק.
            *
            * השמירה על הסדר נעשית בתנאי WHERE למטה. כאן רק רושמים
            * מה נאמר.
            */
           heartbeat_seq = $10,
           -- פעימה מחזירה לתקינות, אך אינה מוחקת סימון חבלה:
           -- מחשב שהוכח שחובל אינו נקי רק מפני שהוא מדווח שוב.
           health = CASE WHEN device_state.health = 'tampered'
                        THEN device_state.health
                        ELSE 'healthy'::dead_man_state END,
           updated_at   = now()
         FROM (
           SELECT last_status, last_score, detected_provider,
                  lockout_active, policy_version, last_sample_at, health
           FROM device_state WHERE device_id = $1
         ) AS prev
         /*
          * הרצף שומר על סדר, לא על זהות.
          *
          * שינוי סדר בין פעימות קורה בשניות, לא בדקות. מחשב שלא
          * נשמע חמש דקות ושולח מספר נמוך אינו פעימה שהגיעה באיחור
          * אלא סוכן שהמונה שלו התחיל מחדש — וזה קורה בכל מחיקת
          * מצב.
          *
          * בלי המילוט הזה מחשב כזה נשאר תקוע לנצח: כל דיווח נדחה,
          * ואין שום אירוע שישחרר אותו חוץ מרישום מחדש. הזהות ממילא
          * נשמרת על ידי אסימון המחשב, ולא על ידי המספר הזה.
          */
         WHERE device_state.device_id = $1
           AND (device_state.heartbeat_seq <= $10
                OR device_state.last_seen_at < now() - interval '5 minutes')
         RETURNING prev.last_status        AS prev_status,
                   prev.last_score         AS prev_score,
                   prev.detected_provider  AS prev_provider,
                   prev.lockout_active     AS prev_lockout,
                   prev.policy_version     AS prev_policy_version,
                   prev.last_sample_at     AS prev_sample_at,
                   prev.health::text       AS prev_health`,
        [
          device.deviceId,
          status,
          body.score,
          body.detectedProvider ?? null,
          body.publicIp ?? "",
          ssid,
          body.lockoutActive,
          body.wfpFilterCount ?? null,
          body.policyVersion ?? null,
          body.sequence,
        ],
      );

      // ---- היסטוריה: נשמרת רק כשיש בה מידע ----
      //
      // device_state לעיל כבר מחזיקה את המצב החי, וזה מה שהדשבורד
      // קורא. שורה כאן נכתבת רק בשינוי מצב או אחת לשעה. ראה
      // src/telemetry/retention.ts ומיגרציה 0014.
      const row = state.rows[0];

      const prev: DeviceSnapshot | null = row
        ? {
            status: row.prev_status,
            score: row.prev_score,
            provider: row.prev_provider,
            lockoutActive: row.prev_lockout,
            policyVersion: row.prev_policy_version,
            lastSampleAt: row.prev_sample_at,
          }
        : null;

      const reason = sampleReason(
        prev,
        {
          status,
          score: body.score,
          provider: body.detectedProvider ?? null,
          lockoutActive: body.lockoutActive,
          policyVersion: body.policyVersion ?? null,
          hasTamperEvents: body.tamperEvents.length > 0,
        },
        new Date(),
      );

      if (reason !== null) {
        // ההכנסה וסימון זמן הדגימה באותה שאילתה: אם אחת מהן תיכשל
        // ייווצר פער שבו סימן החיים השעתי לא יופעל שוב לעולם.
        await tx.query(
          `WITH sample AS (
             INSERT INTO heartbeats
               (device_id, tenant_id, sent_at, sequence, status, score,
                policy_version, lockout_active, payload)
             VALUES ($1, $2, $3, $4, $5::security_status, $6, $7, $8, $9)
             RETURNING device_id
           )
           UPDATE device_state SET last_sample_at = now()
           WHERE device_id = (SELECT device_id FROM sample)`,
          [
            device.deviceId,
            device.tenantId,
            body.sentUtc ?? null,
            body.sequence,
            status,
            body.score,
            body.policyVersion ?? null,
            body.lockoutActive,
            JSON.stringify({
              adapters: body.activeAdapters,
              failedProbes: body.failedProbes,
              uptimeSec: body.uptimeSec ?? null,
              agentVersion: body.agentVersion ?? null,
              sampleReason: reason,
            }),
          ],
        );
      }

      for (const event of body.tamperEvents) {
        // הסוכן משדר camelCase; במסד ובפורטל השם הוא snake_case.
        // בלי ההמרה שום טבלה לא מזהה את האירוע — לא החומרה כאן
        // ולא התרגום להורה בפורטל.
        const kind = canonicalTamperKind(event.kind);

        await tx.query(
          // החומרה נגזרת מהסוג ואינה קבועה. אירוע שמשמעותו שההגנה
          // לא פעלה בפועל חייב לבלוט מול ניסיון שנחסם.
          `INSERT INTO events (device_id, tenant_id, kind, severity, detail, occurred_at)
           VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now()))`,
          [
            device.deviceId,
            device.tenantId,
            kind,
            severityFor(kind),
            event.detail ?? null,
            event.utc ?? null,
          ],
        );
      }

      const policy = await tx.query<{ etag: string }>(
        /*
         * אותו כלל, וגם כאן.
         *
         * ה-ETag שנשלח בפעימה הוא מה שמפעיל את משיכת המדיניות.
         * אם הוא מגיע משורה אחרת מזו שתוגש בפועל, המחשב ימשוך
         * שוב ושוב או לא ימשוך כלל.
         */
        `SELECT p.etag FROM policies p
          LEFT JOIN device_policy_assignments a
                 ON a.policy_id = p.id AND a.device_id = $2
         WHERE a.device_id IS NOT NULL
            OR ((p.tenant_id = $1 OR p.tenant_id IS NULL)
                AND NOT EXISTS (
                  SELECT 1 FROM device_policy_assignments x WHERE x.policy_id = p.id
                ))
         ORDER BY (a.device_id IS NOT NULL) DESC,
                  (p.tenant_id IS NOT NULL) DESC,
                  p.version DESC LIMIT 1`,
        [device.tenantId, device.deviceId],
      );

      // פקודות ישנות פוקעות לפני האיסוף, כדי שמחשב שחזר אחרי
      // שבוע לא ייחסם בגלל בקשה ששכחו ממנה
      await tx.query(
        `UPDATE device_commands SET status = 'expired'
         WHERE device_id = $1 AND status = 'pending' AND expires_at <= now()`,
        [device.deviceId],
      );

      // איסוף וסימון כנמסר באותה שאילתה: פקודה לא תימסר פעמיים
      const commands = await tx.query<{
        id: string;
        type: string;
        args: Record<string, string>;
        reason: string | null;
      }>(
        `UPDATE device_commands SET status = 'delivered', delivered_at = now()
         WHERE id IN (
           SELECT id FROM device_commands
           WHERE device_id = $1 AND status = 'pending'
           ORDER BY created_at
           LIMIT 10
           FOR UPDATE SKIP LOCKED
         )
         RETURNING id, type::text AS type, args, reason`,
        [device.deviceId],
      );

      // ---- הרשת שהמחשב מחובר אליה ----
      //
      // רשת חדשה אינה מאושרת. ההכרעה חוזרת לסוכן בתשובה, והוא זה
      // שאוכף — השרת אינו יכול לחסום תעבורה במחשב מרוחק.
      /*
       * מצב האכיפה של המחשב.
       *
       * אינו משפיע על ההכרעה — רשת שצריך לחסום היא רשת שצריך לחסום —
       * אלא על מה שנרשם שקרה. במצב תצפית שום דבר לא נחסם בפועל,
       * ורישום "נחסם" הוא דיווח על מה שלא קרה.
       */
      const mode = await tx.query<{ enforcement_mode: string }>(
        "SELECT enforcement_mode FROM devices WHERE id = $1",
        [device.deviceId],
      );

      const network = await trackNetwork(
        tx,
        { deviceId: device.deviceId, tenantId: device.tenantId },
        body.activeAdapters,
        body.detectedProvider ?? null,
        { key: body.ispKey ?? null, name: body.ispName ?? null },
        mode.rows[0]?.enforcement_mode ?? "monitor",
        body.filterLevel?.trim() || null,
      );

      // ---- התראות להורה ----
      //
      // עד כאן פעימת הלב רשמה מעברים ולא אמרה עליהם דבר לאיש. מסך
      // ההתראות הציע "חיבור לא מסונן", "חבלה", "נעילה" ו"רשת חדשה",
      // וההגדרה נשמרה במסד בלי שאף מסלול יקרא אותה. ההורה שסימן
      // "מיד" וחיבר את המחשב לרשת פתוחה לא קיבל דבר.
      //
      // רק על פעימה שהתקבלה: פעימה שנדחתה כישנה אינה מעבר.
      //
      // בנקודת שמירה, כדי שכשל בהתראה לא יפיל את הפעימה. הפעימה
      // היא מה שמחזיק את המחשב מדווח; התראה שנכשלה היא הודעה
      // שהתאחרה. בלי נקודת השמירה, שגיאת SQL אחת הייתה מבטלת את
      // כל הטרנזקציה — כולל הרישום שהמחשב חי.
      if (row) {
        await tx.query("SAVEPOINT alerts");

        try {
          await raiseFromHeartbeat(tx, notify, {
            deviceId: device.deviceId,
            tenantId: device.tenantId,
            prev: {
              status: row.prev_status,
              lockout: row.prev_lockout,
              health: row.prev_health,
            },
            status,
            lockout: body.lockoutActive,
            provider: body.detectedProvider ?? null,
            ssid,
            tamper: body.tamperEvents.map((e) => ({
              kind: canonicalTamperKind(e.kind),
              detail: e.detail ?? null,
              severity: severityFor(e.kind),
            })),
            network: network ? { isNew: network.isNew, ssid: network.ssid, reason: network.reason } : null,
          });

          await tx.query("RELEASE SAVEPOINT alerts");
        } catch (error) {
          await tx.query("ROLLBACK TO SAVEPOINT alerts");
          request.log.warn({ err: error, device: device.deviceId }, "התראה מפעימת לב נכשלה");
        }
      }

      /*
       * הגרסה המדווחת, כשהיא משתנה.
       *
       * היא נכתבה ברישום בלבד, ולכן השורה במסד נשארה תקועה על
       * הגרסה שהותקנה פעם ראשונה — לנצח. הפורטל הציג אותה, וכך
       * גם כלי האבחון, ושניהם היו משקרים בדיוק אחרי עדכון מוצלח:
       * הסוכן מתעדכן, המסד ממשיך לומר את הישנה, ומי שבודק מסיק
       * שהעדכון נכשל.
       *
       * ההחלטה על העדכון עצמה מסתמכת על מה שהפעימה מדווחת ולא על
       * המסד, ולכן לא נוצרה לולאת עדכון — רק עיוורון.
       *
       * IS DISTINCT FROM כדי שפעימה רגילה לא תכתוב שורה סתם.
       */
      if (body.agentVersion) {
        await tx.query(
          `UPDATE devices SET agent_version = $2
            WHERE id = $1 AND agent_version IS DISTINCT FROM $2`,
          [device.deviceId, body.agentVersion],
        );
      }

      /*
       * מחשב שמסומן כמוסר וממשיך לדווח חוזר לרשימה.
       *
       * הסימון מגיע מהסוכן ברגע שההסרה אושרה, לפני שהיא בוצעה. אם
       * המחיקה נכשלה — והיא כבר נכשלה, פעמיים — המחשב ממשיך לאכוף
       * בזמן שהוא נעלם מהפורטל. כלומר ההורה מאבד את הדבר היחיד
       * שמראה לו מה מוגן, בדיוק כשמשהו השתבש.
       *
       * פעימה היא הוכחה שהסוכן חי. אין מצב שבו נכון להסתיר אותו.
       */
      /*
       * לא ברבע השעה שאחרי דיווח ההסרה.
       *
       * הסוכן מדווח על ההסרה וממשיך לרוץ עוד כמה שניות, עד שהסקריפט
       * מוחק אותו. פעימה שיצאה בחלון הזה החזירה את המחשב לרשימה רגע
       * אחרי שסומן, ומאותו רגע הוא היה מחשב פעיל שהפסיק לדווח: בלוח
       * הופיע "הפסיק לדווח" במקום הסרה.
       *
       * מחיקה שנכשלה ממשיכה לדווח גם אחרי רבע שעה, ואז היא חוזרת.
       */
      const revived = await tx.query(
        `UPDATE devices SET status = 'active', uninstalled_at = NULL
          WHERE id = $1 AND status = 'uninstalled'
            AND (uninstalled_at IS NULL OR uninstalled_at < now() - interval '15 minutes')`,
        [device.deviceId],
      );

      if (revived.rowCount) {
        // המחשב חי, ולכן ההתראה על הסרתו אינה נכונה עוד.
        await resolveAlert(tx, notify, {
          deviceId: device.deviceId, kind: "device.uninstalled", notice: false });

        request.log.warn(
          { device: device.deviceId },
          "מחשב שסומן כמוסר ממשיך לדווח. הוחזר לרשימה.",
        );
      }

      /*
       * היתר הקלה ממתין, אם יש.
       *
       * באותו ערוץ כמו הצעת העדכון ומאותה סיבה: זה המקום היחיד
       * שכל מחשב עובר בו תמיד, ומחשב כבוי יקבל כשיחזור.
       *
       * חתום במפתח ההיתרים ולא במפתח המדיניות — הסוכן אוכף את
       * ההפרדה בעצמו, וזו כל ההגנה: שרת שנפרץ ויכול לחתום מדיניות
       * אינו יכול בכך גם להוריד רצפות.
       */
      const applied = await markGrantsApplied(pool, {
        deviceId: device.deviceId,
        nonces: body.appliedGrantNonces,
      });

      if (applied !== null) {
        request.log.warn(
          { device: device.deviceId, floor: applied },
          "המחשב דיווח שהחיל היתר הקלה. הרצפה הרשומה עודכנה.",
        );
      }

      const grant = await pendingLooseningGrant(pool, looseningSigner, {
        deviceId: device.deviceId,
        tenantId: device.tenantId,
        hwid: body.hwid,
      });

      // ---- הצעת עדכון ----
      //
      // ההצעה אינה רק "יש גרסה חדשה". היא גם ההיתר היחיד שבגללו
      // השמירה הכפולה תסבול עצירה של השירות בלי לזעוק חבלה, ולכן
      // היא חתומה במפתח נפרד, קשורה למחשב, ובעלת תוקף קצר.
      // המארח שהסוכן פנה אליו בפעימה הזו. ההצעה תבנה עליו את כתובת
      // ההורדה, כדי שהעדכון יזרום דרך אותו מארח שהסוכן כבר מגיע
      // אליו. תו לא חוקי ב-Host נדחה, ואז ההצעה נופלת חזרה ל-GitHub.
      const host = request.headers.host;
      const baseUrl =
        host && /^[A-Za-z0-9.-]+(:\d+)?$/.test(host) ? `https://${host}` : null;

      const update = await buildUpdateOffer(
        tx,
        updateSigner,
        { deviceId: device.deviceId, hwidHash: hwidHashHex(body.hwid) },
        body.agentVersion ?? null,
        new Date(),
        baseUrl,
      );

      return {
        stale: state.rows.length === 0,
        policyEtag: policy.rows[0]?.etag ?? null,
        commands: commands.rows,
        update,
        grant,
        network,
      };
    });

    /*
     * שדרוג מחשב שנרשם לפני שהיה מי שיגזור סוד.
     *
     * המצב נקבע ברישום בלבד, והתקנה מעל התקנה קיימת היא שדרוג —
     * היא אינה עוברת דרך enroll. כלומר מחשב שנרשם לפני שהמפתח
     * הוגדר היה נשאר rsa לנצח, גם אחרי עשר התקנות, ומקבל קוד
     * הסרה בן שש מאות תווים שאי אפשר להכתיב בטלפון.
     *
     * נצפה בשטח בדיוק כך: הכול הוגדר, הגזירה פעילה, והפורטל
     * המשיך להנפיק חתימת RSA.
     *
     * הפעימה היא המקום היחיד שכל מחשב עובר בו תמיד. השדרוג קורה
     * פעם אחת — התנאי על rsa דואג לכך — והסוד נשלח בתשובה כדי
     * שהסוכן ישמור אותו, בדיוק כמו ברישום.
     */
    /*
     * רק סוכן שיודע לקלוט את השדרוג.
     *
     * 1.1.34 היא הראשונה שקוראת את uninstallKeyMode מהפעימה. סוכן
     * ישן יזרוק את השדה בשקט — ואז המסד אומר hmac, הפורטל מנפיק
     * קוד קצר, והסוכן ממשיך לאמת ב-RSA. כלומר הסרה שאינה אפשרית
     * בשום מסלול, גרוע בהרבה מקוד ארוך.
     *
     * הבדיקה כאן ולא בסוכן, כי הצד שאינו יודע לקרוא את השדה הוא
     * גם הצד שאינו יכול לסרב לו.
     *
     * גרסה שאינה נפרשת נחשבת ישנה. ניחוש לטובה כאן עולה בדיוק
     * במקרה שהגנו עליו.
     */
    const agent = parseVersion(body.agentVersion ?? "");
    const agentKnowsUpgrade =
      agent !== null && compareVersions(agent, UPGRADE_MIN_AGENT) >= 0;

    const upgrade = deriver && agentKnowsUpgrade
      ? await withTenant(pool, device.tenantId, async (tx) => {
          const r = await tx.query<{ hwid: string }>(
            `UPDATE devices SET uninstall_key_mode = 'hmac'
              WHERE id = $1 AND uninstall_key_mode = 'rsa'
              RETURNING hwid`,
            [device.deviceId],
          );

          return r.rows[0] ?? null;
        })
      : null;

    /*
     * הגזירה מהעמודה ולא מ-body.hwid, למרות שהם אמורים להיות זהים.
     *
     * ההנפקה בפורטל גוזרת מ-device.hwid, וסוד שנגזר ממקור אחר היה
     * מייצר קוד תקין לחלוטין שפשוט אינו מתאים — בלי שגיאה בשום צד.
     */
    const upgradedSecret = upgrade ? await deriver!.derive(upgrade.hwid) : null;

    if (upgradedSecret) {
      request.log.warn(
        { device: device.deviceId },
        "המחשב שודרג לקוד הסרה קצר. הסוד נשלח בפעימה.",
      );
    }

    /*
     * מנוי שנגמר חוסם את המחשב לגלישה.
     *
     * החסימה נשלחת כהכרעה על הרשת, ולא כפקודה חדשה: זה ערוץ שכל
     * גרסת סוכן כבר אוכפת, בכל מצב אכיפה, והוא משאיר את השרת ואת
     * הפורטל פתוחים. משם מחדשים ומשם מנפיקים קוד הסרה. פקודת
     * נעילה, לעומתו, מוגבלת בזמן ופגה מעצמה.
     *
     * ההכרעה האמיתית על הרשת נדרסת כל עוד החסימה בתוקף. אחרי
     * חידוש היא חוזרת, ואם באותה פעימה אין הכרעה (אין מתאם מזוהה)
     * נשלח שחרור מפורש, פעם אחת, רק למחשב שסומן כחסום.
     *
     * הכול מאחורי BILLING_BLOCK_EXPIRED. כשהוא כבוי המסלול אינו
     * נוגע בעמודה מ-0048, ולכן אינו תלוי בכך שהמיגרציה רצה.
     */
    let network = outcome.network;

    /*
     * רשת שממתינה לאישור, בחשבון שיש בו נאמן שמאשר: הבקשה יוצאת אליו
     * מכאן, והמחשב אומר זאת. בלי זה ההודעה במחשב שלחה את מי שיושב
     * מולו לבעל החשבון, שנדרש להיכנס ולאשר רק כדי שהבקשה תעבור לנאמן.
     *
     * אחרי שהעסקה נסגרה, כי אישור הנאמן צריך למצוא את שורת הרשת.
     */
    if (network !== null) {
      const { networkId, ...forAgent } = network;

      network = forAgent;

      if (forAgent.action === "await_approval" && networkId) {
        try {
          const trustees = await requestNetworkFromDevice({
            tenantId: device.tenantId,
            deviceId: device.deviceId,
            networkId,
          });

          if (trustees !== null) {
            const name = forAgent.ssid?.trim() ? `"${forAgent.ssid.trim()}"` : "רשת ללא שם";

            network = {
              ...forAgent,
              reason: `${name} ממתינה לאישור הנאמן (${trustees}). הבקשה נשלחה אליו בדוא"ל, והגלישה תיפתח אחרי שיאשר.`,
            };
          }
        } catch (error) {
          request.log.warn({ err: error, device: device.deviceId }, "העברת בקשת רשת לנאמן נכשלה");
        }
      }
    }

    let licenseValid = true;
    let licenseExpiresUtc: string | undefined;

    if (config.BILLING_BLOCK_EXPIRED === "true") {
      const lock = await billingLock(pool, device.tenantId, true);

      if (lock !== null) {
        licenseValid = !lock.blocked;
        licenseExpiresUtc = lock.blockAt?.toISOString();

        if (lock.blocked) {
          network = {
            action: "block",
            reason: lock.reason,
            ssid: outcome.network?.ssid ?? null,
            isNew: false,
          } as typeof outcome.network;

          await withTenant(pool, device.tenantId, async (tx) => {
            await tx.query(
              "UPDATE devices SET billing_blocked_at = now() WHERE id = $1 AND billing_blocked_at IS NULL",
              [device.deviceId],
            );
          });
        } else {
          const released = await withTenant(pool, device.tenantId, async (tx) => {
            const r = await tx.query(
              "UPDATE devices SET billing_blocked_at = NULL WHERE id = $1 AND billing_blocked_at IS NOT NULL",
              [device.deviceId],
            );

            return (r.rowCount ?? 0) > 0;
          });

          if (released && network === null) {
            network = { action: "allow", reason: "", ssid: null, isNew: false } as typeof outcome.network;
          }
        }
      }
    }

    return reply.send({
      ok: true,
      serverUtc: new Date().toISOString(),
      policyEtag: outcome.policyEtag,
      licenseValid,

      // מועד החסימה הצפוי. הסוכן מזהיר לפיו את מי שיושב מול המחשב.
      ...(licenseExpiresUtc ? { licenseExpiresUtc } : {}),

      /*
       * נשלח פעם אחת, ורק בשדרוג. פעימה רגילה אינה נושאת סוד —
       * אין סיבה שהוא יעבור ברשת שוב ושוב אחרי שהגיע.
       */
      ...(upgradedSecret
        ? {
            uninstallKeyMode: "Hmac",
            deviceSecret: upgradedSecret.toString("base64"),
          }
        : {}),

      // מעטפה חתומה במפתח העדכונים, או null כשאין מה להציע.
      // הסוכן מאמת אותה במפתח שקיבל ברישום, ולעולם לא במפתח אחר.
      update: outcome.update,

      // היתר להורדת רצפה, כשהונפק אחד וטרם נמסר.
      looseningGrant: outcome.grant,

      // ההכרעה על הרשת הנוכחית. null כשאין מתאם מזוהה.
      network,
      commands: outcome.commands.map((c) => ({
        id: c.id,
        // הסוכן מצפה ל-PascalCase, בסיס הנתונים שומר snake_case
        type: TYPE_MAP[c.type] ?? c.type,
        args: stringifyArgs({ ...c.args, ...(c.reason ? { reason: c.reason } : {}) }),
      })),
      ...(outcome.stale ? { note: "התקבלה פעימה ישנה; המצב לא עודכן" } : {}),
    });
  });

  // ---------------------------------------------------------------- audit

  app.post("/api/v1/audit", { preHandler: requireDevice }, async (request, reply) => {
    const device = request.device!;
    const report = request.body;

    await withTenant(pool, device.tenantId, async (tx) =>
      tx.query(
        `INSERT INTO events (device_id, tenant_id, kind, severity, detail, occurred_at)
         VALUES ($1, $2, 'audit.report', 'info', $3, now())`,
        [device.deviceId, device.tenantId, JSON.stringify(report).slice(0, 1024)],
      ),
    );

    return reply.send({ ok: true });
  });

  // ---------------------------------------------------------------- events

  app.post("/api/v1/events", { preHandler: requireDevice }, async (request, reply) => {
    const device = request.device!;
    const parsed = eventsBody.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({ error: "רשימת אירועים אינה תקינה" });
    }

    await withTenant(pool, device.tenantId, async (tx) => {
      for (const event of parsed.data) {
        // אותו נרמול ואותה חומרה כמו בפעימה. הסוכן שולח לכאן את
        // הכיבוי המסודר שלו, ואין סיבה שיירשם אחרת.
        const kind = canonicalTamperKind(event.kind);

        await tx.query(
          `INSERT INTO events (device_id, tenant_id, kind, severity, detail, occurred_at)
           VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now()))`,
          [device.deviceId, device.tenantId, kind, severityFor(kind), event.detail ?? null, event.utc ?? null],
        );
      }
    });

    return reply.send({ ok: true, accepted: parsed.data.length });
  });

  // ---------------------------------------------------------------- רשימה לבנה: למידה

  /**
   * שמות שהמחשב ביקש בזמן שחלון הלמידה היה פתוח.
   *
   * זה חומר הגלם שממנו ההורה בוחר מה לאשר. דבר כאן אינו מאשר
   * כלום: השורות נכתבות לטבלת "נצפה", והמעבר ממנה לרשימת ההיתר
   * דורש לחיצה של ההורה ובדיקת תוכן.
   *
   * מתקבל רק כשלמידה פעילה למחשב הזה, או עד עשר דקות אחרי שנגמרה
   * — הסוכן שולח במנות, והמנה האחרונה יוצאת אחרי סוף החלון. מחוץ
   * לזה התשובה היא 200 עם ignored, ולעולם לא שגיאה: סוכן שמקבל
   * שגיאה מנסה שוב, ודיווח שאין מה לעשות איתו היה חוזר לנצח.
   */
  app.post("/api/v1/whitelist/observed", { preHandler: requireDevice }, async (request, reply) => {
    const device = request.device!;
    const parsed = observedBody.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({ error: "רשימת השמות אינה תקינה" });
    }

    /*
     * אותו שם יכול להופיע פעמיים במנה, בכתיב שונה. מאחדים לפני
     * הכתיבה: ON CONFLICT אינו מסוגל לעדכן אותה שורה פעמיים
     * בפקודה אחת, והמנה כולה הייתה נופלת.
     */
    const counts = new Map<string, number>();

    for (const entry of parsed.data.domains) {
      const name = normalizeObserved(entry.name);

      if (name === null) continue;

      counts.set(name, (counts.get(name) ?? 0) + Math.max(entry.count, 1));
    }

    const accepted = await withTenant(pool, device.tenantId, async (tx) => {
      const window = await tx.query<{ open: boolean }>(
        `SELECT (learning_until IS NOT NULL
                 AND learning_until + ($2::int * interval '1 millisecond') > now()) AS open
           FROM device_whitelist WHERE device_id = $1`,
        [device.deviceId, OBSERVED_GRACE_MS],
      );

      if (window.rows[0]?.open !== true) return null;
      if (counts.size === 0) return 0;

      /*
       * תקרה לכל מחשב.
       *
       * מעליה שמות חדשים אינם נוספים, אבל הקיימים ממשיכים להיספר.
       * סוכן פגום — או מישהו שמחזיק אסימון מחשב — לא ימלא את המסד
       * בשמות אקראיים.
       */
      const existing = await tx.query<{ n: string }>(
        "SELECT count(*) AS n FROM device_whitelist_observed WHERE device_id = $1",
        [device.deviceId],
      );

      const room = Math.max(0, MAX_OBSERVED_DOMAINS - Number(existing.rows[0]?.n ?? 0));
      const names = [...counts.keys()];
      const hits = names.map((n) => counts.get(n)!);

      const r = await tx.query(
        `WITH incoming AS (
           SELECT * FROM unnest($3::text[], $4::bigint[]) AS t(domain, hits)
         ),
         known AS (
           UPDATE device_whitelist_observed o
              SET hits = o.hits + i.hits, last_seen_at = now()
             FROM incoming i
            WHERE o.device_id = $1 AND o.domain = i.domain
        RETURNING o.domain
         ),
         fresh AS (
           INSERT INTO device_whitelist_observed (device_id, tenant_id, domain, hits)
           SELECT $1, $2, i.domain, i.hits
             FROM incoming i
            WHERE NOT EXISTS (
                    SELECT 1 FROM device_whitelist_observed o
                     WHERE o.device_id = $1 AND o.domain = i.domain)
            LIMIT $5
           ON CONFLICT (device_id, domain) DO UPDATE
              SET hits = device_whitelist_observed.hits + EXCLUDED.hits, last_seen_at = now()
        RETURNING domain
         )
         SELECT (SELECT count(*) FROM known) + (SELECT count(*) FROM fresh) AS n`,
        [device.deviceId, device.tenantId, names, hits, room],
      );

      return Number((r.rows[0] as { n: string } | undefined)?.n ?? 0);
    });

    if (accepted === null) return reply.send({ ok: true, ignored: true });

    return reply.send({ ok: true, accepted });
  });

  /**
   * בקשות לאישור אתר, מדף החסימה שבמחשב.
   *
   * מי שיושב מול המחשב לחץ "בקש אישור" על אתר שאינו ברשימה. הבקשה
   * נרשמת, ומי שמנהל את החשבון מקבל דואר ורואה אותה בפורטל. דבר
   * כאן אינו מאשר: האישור הוא לחיצה בפורטל, עם בדיקת התוכן והנאמן
   * כמו בכל הוספה.
   *
   * דואר יוצא פעם ביממה לכל אתר. לחיצות חוזרות על אותו כפתור
   * נספרות, ואינן שולחות שוב.
   *
   * התשובה היא תמיד 200. סוכן שמקבל שגיאה מחזיר את הבקשות לתור
   * ושולח שוב, ובקשה שהשרת אינו רוצה הייתה חוזרת לנצח.
   */
  app.post("/api/v1/whitelist/requests", { preHandler: requireDevice }, async (request, reply) => {
    const device = request.device!;
    const parsed = siteRequestsBody.safeParse(request.body);

    if (!parsed.success) return reply.code(400).send({ error: "רשימת השמות אינה תקינה" });

    const names = [...new Set(
      parsed.data.domains
        .map((d) => normalizeObserved(d))
        // אתר שממילא אי אפשר לאשר אינו נרשם, ואינו שולח דואר.
        .filter((d): d is string => d !== null && d.includes(".") && !looksAdult(d)),
    )];

    if (names.length === 0) return reply.send({ ok: true, accepted: 0 });

    const outcome = await withTenant(pool, device.tenantId, async (tx) => {
      if (!(await hasSiteRequests(tx))) return null;

      const existing = await tx.query<{ domain: string }>(
        "SELECT domain FROM device_whitelist_requests WHERE device_id = $1",
        [device.deviceId],
      );

      // מעל התקרה שמות חדשים אינם נוספים; הקיימים ממשיכים להיספר.
      const known = new Set(existing.rows.map((r) => r.domain));
      let room = Math.max(0, MAX_SITE_REQUESTS - known.size);

      const accepted = names.filter((n) => {
        if (known.has(n)) return true;
        if (room === 0) return false;

        room--;
        return true;
      });

      if (accepted.length === 0) return { accepted: 0, due: [] as string[], name: "", recipients: [] as string[] };

      const r = await tx.query<{ domain: string; due: boolean }>(
        `INSERT INTO device_whitelist_requests AS q (device_id, tenant_id, domain)
         SELECT $1, $2, d FROM unnest($3::text[]) AS d
         ON CONFLICT (device_id, domain) DO UPDATE
            SET hits = q.hits + 1, last_requested_at = now()
         RETURNING q.domain,
                   (q.notified_at IS NULL OR q.notified_at < now() - interval '24 hours') AS due`,
        [device.deviceId, device.tenantId, accepted],
      );

      const due = r.rows.filter((x) => x.due).map((x) => x.domain);

      if (due.length > 0) {
        await tx.query(
          `UPDATE device_whitelist_requests SET notified_at = now()
            WHERE device_id = $1 AND domain = ANY($2::text[])`,
          [device.deviceId, due],
        );
      }

      const context = due.length > 0 ? await loadContext(tx, device.tenantId) : null;

      return {
        accepted: accepted.length,
        due,
        name: due.length > 0 ? await deviceName(tx, device.deviceId) : "",
        recipients: context?.recipients ?? [],
      };
    });

    if (outcome === null) return reply.send({ ok: true, ignored: true });

    /*
     * בחשבון שיש בו נאמן שמאשר, הבקשה הולכת ישר אליו.
     *
     * הוא ממילא מי שמחליט. עד כאן הדואר הגיע לבעל החשבון, שנדרש
     * להיכנס, לאשר ולהקליד סיסמה רק כדי שהבקשה תעבור לנאמן, ואחרי
     * אישור הנאמן לחזור ולאשר שוב.
     */
    let toTrustee = false;

    if (outcome.due.length > 0) {
      try {
        toTrustee = await requestFromDevice({
          tenantId: device.tenantId,
          deviceId: device.deviceId,
          deviceName: outcome.name,
          domains: outcome.due,
        });
      } catch (error) {
        app.log.warn({ err: error, deviceId: device.deviceId }, "העברת בקשת אתר לנאמן נכשלה");
      }
    }

    if (!toTrustee && notify !== null && outcome.due.length > 0 && outcome.recipients.length > 0) {
      try {
        await sendToAll(notify.mailer, {
          to: "",
          subject: outcome.due.length === 1
            ? `Filter+: בקשה לאשר את האתר ${outcome.due[0]}`
            : `Filter+: בקשה לאשר ${outcome.due.length} אתרים`,
          body: [
            "שלום,",
            "",
            `במחשב "${outcome.name}" ביקשו לאשר גלישה ${outcome.due.length === 1 ? "לאתר שאינו" : "לאתרים שאינם"} ברשימה הלבנה:`,
            "",
            ...outcome.due.map((d) => `  ${d}`),
            "",
            "האתר נשאר חסום עד שתאשרו אותו. כדי לאשר או לדחות, היכנסו למרכז הניהול,",
            "פתחו את המחשב, ובחרו \"רשימה לבנה\". הבקשות מופיעות בראש המסך.",
            "",
            `מרכז הניהול: ${notify.portalUrl}`,
            "",
            "— Filter+",
          ].join("\n"),
        }, outcome.recipients);
      } catch (error) {
        app.log.warn({ err: error, deviceId: device.deviceId }, "דואר על בקשת אישור אתר נכשל");
      }
    }

    return reply.send({ ok: true, accepted: outcome.accepted });
  });

  /**
   * קוד הזיהוי ממסך ההסרה, נשלח לתמיכה בלחיצה.
   *
   * עד כאן מי שמסיר הקריא לנציג 36 תווים בטלפון, והנציג הקליד אותם.
   * הכפתור במסך ההסרה שולח אותם לכאן, והם מופיעים במסך המוקד.
   *
   * המסלול אינו מנפיק ואינו מאשר דבר. ההנפקה נשארת במוקד, אחרי אימות
   * זהות, וקוד ההסרה נמסר לאדם ולא נשלח חזרה למחשב: מי שיושב מול
   * המחשב הוא לא בהכרח מי שמותר לו להסיר.
   *
   * קוד זיהוי של מחשב אחר נדחה. אסימון של מחשב אחד אינו דרך להכניס
   * למוקד בקשה בשם מחשב אחר.
   */
  let uninstallRequestsReady = false;

  app.post("/api/v1/uninstall/request", { preHandler: requireDevice }, async (request, reply) => {
    const device = request.device!;

    const parsed = z.object({ challenge: z.string().trim().min(20).max(80) })
      .safeParse(request.body);

    if (!parsed.success) return reply.code(400).send({ error: "קוד הזיהוי חסר" });

    let challenge: UninstallChallenge;

    try {
      challenge = parseChallenge(parsed.data.challenge);
    } catch {
      return reply.code(400).send({ error: "קוד הזיהוי אינו תקין" });
    }

    if (challenge.hwidHash.toString("hex").toUpperCase() !== hwidHashHex(device.hwid)) {
      return reply.code(400).send({ error: "קוד הזיהוי אינו שייך למחשב הזה" });
    }

    const stored = await withTenant(pool, device.tenantId, async (tx) => {
      // המיגרציות מורצות ביד, והקוד עולה לפניהן.
      if (!uninstallRequestsReady) {
        const t = await tx.query(
          "SELECT 1 WHERE to_regclass('uninstall_requests') IS NOT NULL");

        if (t.rows.length === 0) return false;

        uninstallRequestsReady = true;
      }

      await tx.query(
        `INSERT INTO uninstall_requests AS q (device_id, tenant_id, challenge)
         VALUES ($1, $2, $3)
         ON CONFLICT (device_id) DO UPDATE
            SET challenge = EXCLUDED.challenge, requested_at = now(), handled_at = NULL`,
        [device.deviceId, device.tenantId, challenge.display],
      );

      return true;
    });

    // הסוכן מציג למשתמש שהשליחה נכשלה, והוא מוסר את הקוד בטלפון.
    if (!stored) return reply.code(503).send({ error: "השליחה לתמיכה אינה זמינה כרגע" });

    request.log.info({ device: device.deviceId }, "קוד זיהוי להסרה נשלח לתמיכה מהמחשב");

    return reply.send({ ok: true });
  });

  /**
   * המחשב מודיע שהוא מוסר.
   *
   * בלי זה מחשב שהוסר בהצלחה נשאר ברשימה לנצח, וההורה רואה מכשירים
   * שכבר אינם קיימים — כלומר הרשימה מפסיקה להיות תמונה של מה שמוגן,
   * וזו התמונה היחידה שיש לו.
   *
   * הדיווח מגיע רק אחרי אימות קוד הסרה תקף, ולכן הוא אינו דרך לחמוק
   * מהרשימה: מי שיכול לשלוח אותו כבר קיבל אישור להסיר. וגם אילו נשלח
   * בזדון, הוא אינו מכבה אכיפה בשום מחשב — הוא רק מסמן שורה.
   *
   * הסימון ולא מחיקה, כמו ב-retire הידני. מחשב שנעלם מהמאגר בלי
   * עקבות הוא בדיוק מה שמסתיר הסרה לא מורשית.
   */
  app.post("/api/v1/uninstalled", { preHandler: requireDevice }, async (request, reply) => {
    const device = request.device!;

    const marked = await withTenant(pool, device.tenantId, async (tx) => {
      const r = await tx.query<{ machine_name: string | null }>(
        `UPDATE devices
            SET status = 'uninstalled', uninstalled_at = now()
          WHERE id = $1 AND status <> 'uninstalled'
      RETURNING machine_name`,
        [device.deviceId],
      );

      const row = r.rows[0] ?? null;

      if (row !== null) {
        /*
         * התראה על ההסרה, בלוח ובדואר.
         *
         * עד כאן ההסרה רק סימנה שורה. המחשב ירד מהרשימה בשקט, ומה
         * שנשאר בלוח היו ההתראות הישנות שלו, שכבר לא יכלו להיסגר.
         * מי שלא עקב אחרי רשימת המחשבים לא ידע שמחשב הפסיק להיות
         * מוגן, וזה הדבר האחד שהלוח קיים כדי לומר.
         *
         * רק בסימון הראשון: דיווח חוזר אינו הסרה נוספת.
         */
        await closeAlertsOfRemovedDevice(tx, device.deviceId);
        await closeRequestsOfRemovedDevices(tx, { tenantId: device.tenantId });

        await raiseAlert(tx, notify, {
          deviceId: device.deviceId,
          kind: "device.uninstalled",
          detail: "Filter+‎ הוסר מהמחשב בקוד הסרה תקף. המחשב אינו מסונן עוד.",
        });
      }

      return row;
    });

    request.log.warn(
      { device: device.deviceId, machine: marked?.machine_name ?? null },
      marked ? "המחשב דיווח על הסרה וסומן." : "דיווח הסרה על מחשב שכבר מסומן.",
    );

    return reply.send({ ok: true });
  });

  /**
   * יומן שנאסף מהמחשב, בעקבות בקשה מפורשת.
   *
   * הגוף הוא gzip גולמי ולא JSON: יומן אירועים של יממה הוא מאות
   * קילובייטים של שורות חוזרות, והוא מתכווץ פי עשרה. עטיפה
   * ב-base64 בתוך JSON הייתה מנפחת אותו בשליש בדיוק בכיוון הלא
   * נכון.
   *
   * הגבול נאכף כאן וגם בסוכן. צד אחד שסומך על השני הוא צד אחד
   * שאפשר לעקוף, ובקשה בת מאה מגה-בייט אינה תקלה אלא התקפה.
   */
  app.post(
    "/api/v1/logs",
    {
      preHandler: requireDevice,
      bodyLimit: 4 * 1024 * 1024,
    },
    async (request, reply) => {
      const device = request.device!;
      const body = request.body;

      if (!Buffer.isBuffer(body) || body.length === 0) {
        return reply.code(400).send({ error: "גוף הבקשה אינו יומן דחוס" });
      }

      const commandId = typeof request.headers["x-filterplus-command"] === "string"
        ? request.headers["x-filterplus-command"]
        : null;

      const stored = await withTenant(pool, device.tenantId, async (tx) => {
        const r = await tx.query<{ id: string }>(
          `INSERT INTO device_logs
             (device_id, tenant_id, command_id, agent_version, body, byte_length, collected_at)
           VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()))
        RETURNING id`,
          [
            device.deviceId,
            device.tenantId,
            /*
             * מזהה שאינו uuid נשמר כ-NULL ולא מפיל את הקליטה.
             *
             * היומן הוא מה שחשוב כאן. כותרת פגומה שגורמת לאיבוד
             * הראיה היא בדיוק ההפך ממה שהמנגנון נועד לו.
             */
            commandId && /^[0-9a-f-]{36}$/i.test(commandId) ? commandId : null,
            typeof request.headers["x-filterplus-agent"] === "string"
              ? request.headers["x-filterplus-agent"].slice(0, 32)
              : null,
            body,
            body.length,
            typeof request.headers["x-filterplus-collected"] === "string"
              ? request.headers["x-filterplus-collected"]
              : null,
          ],
        );

        return r.rows[0]!.id;
      });

      request.log.warn(
        { device: device.deviceId, bytes: body.length },
        "התקבל יומן מהמחשב.",
      );

      return reply.send({ ok: true, id: stored });
    },
  );
}

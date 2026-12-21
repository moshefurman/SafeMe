import { createHash, randomBytes } from "node:crypto";

import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";

import { hwidHashHex, parseChallenge } from "../crypto/challenge.ts";
import { withPlatform, type TxClient } from "../db/client.ts";
import { passwordGate } from "./ease.ts";
import { REPLAY_HEADER, issueReplay, revokeReplay } from "./replay.ts";
import type { ActiveSession } from "./session.ts";
import type { Mailer, Message } from "../notify/mailer.ts";

/**
 * שער הנאמן.
 *
 * כל מסלול שמקל על ההגנה קורא ל-gate() לפני שהוא מבצע. השער מחליט
 * אחת משלוש:
 *
 *   אין נאמן פעיל, או שהבקשה אינה של בעל חשבון: הפעולה ממשיכה.
 *
 *   מצב inform: הפעולה ממשיכה, והנאמנים מקבלים הודעה אחרי שהצליחה.
 *
 *   מצב approve: הפעולה נעצרת. נוצרת בקשה, הנאמנים מקבלים קישור,
 *   ובעל החשבון מקבל תשובה שאומרת שזה ממתין. כשנאמן מאשר, השרת
 *   מבצע את הפעולה בעצמו (executeApproved), ואיש אינו נדרש לחזור
 *   עליה.
 *
 * הביצוע הוא אותה בקשה בדיוק, שהשרת שולח לעצמו דרך אותו מסלול.
 * כך היא עוברת את אותן בדיקות תקינות, מנוי ותוכן כמו לחיצה של בעל
 * החשבון, והשער מזהה אותה לפי הגיבוב ונותן לה לעבור. עד כאן בעל
 * החשבון נדרש לחזור ולבצע אחרי האישור: שתי פעולות לאותו דבר, ומי
 * שלא ידע על השנייה חשב שאישור הנאמן לא עבד.
 *
 * אם הביצוע נכשל, האישור נשמר, והשרת מנסה שוב בעצמו במשך יממה
 * (retryApproved). בעל החשבון אינו נדרש לשום צעד אחרי שביקש: כפתור
 * "בצע עכשיו" שהיה כאן נראה כמו אישור שלישי לאותה פעולה. אחרי יממה
 * בלי הצלחה הבקשה נסגרת, והוא מקבל על כך הודעה.
 *
 * האישור תקף לפעולה אחת בדיוק: אותה שיטה, אותו נתיב, אותו גוף.
 * אישור להוסיף אתר אחד לרשימה הלבנה אינו אישור להוסיף אחר.
 */

export type TrusteeMode = "inform" | "approve";

interface Deps {
  pool: pg.Pool;
  mailer: Mailer;
  portalUrl: string;
  log: FastifyBaseLogger;
}

let deps: Deps | null = null;

export function initTrusteeGate(next: Deps): void {
  deps = next;
}

const SYSTEM = { userId: "system", reason: "שער הנאמן" };

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function newToken(): string {
  return randomBytes(24).toString("base64url");
}

/** גיבוב יציב של גוף הבקשה: סדר המפתחות אינו משנה. */
export function bodyHash(method: string, path: string, body: unknown): string {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);

    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => [k, stable(v)]),
      );
    }

    return value;
  };

  return createHash("sha256")
    .update(`${method} ${path}\n${JSON.stringify(stable(body ?? {}))}`, "utf8")
    .digest("hex");
}

/** טבלה שעוד לא נוצרה. הקוד עולה לפני שהמיגרציה רצה, ואז אין נאמנים. */
function missingTable(error: unknown): boolean {
  return (error as { code?: string }).code === "42P01";
}

export interface ActiveTrustee {
  id: string;
  name: string;
  email: string;
}

export interface TrusteeState {
  mode: TrusteeMode;
  trustees: ActiveTrustee[];
  tenantName: string;
}

/**
 * הנאמנים הפעילים של חשבון.
 *
 * פעיל הוא מי שאישר את התפקיד ושהסרתו עוד לא נכנסה לתוקף. מי
 * שהסרתו נכנסה לתוקף נמחק כאן, בקריאה: אין צורך בתהליך רקע, כי
 * הרגע שבו זה משנה הוא בדיוק הרגע שבו מישהו שואל.
 */
export async function loadTrusteeState(pool: pg.Pool, tenantId: string): Promise<TrusteeState> {
  try {
    return await withPlatform(pool, SYSTEM, async (tx) => {
      await tx.query(
        `DELETE FROM trustees
          WHERE tenant_id = $1
            AND removal_effective_at IS NOT NULL
            AND removal_effective_at <= now()`,
        [tenantId],
      );

      const settings = await tx.query<{ mode: TrusteeMode }>(
        "SELECT mode FROM trustee_settings WHERE tenant_id = $1",
        [tenantId],
      );

      const rows = await tx.query<ActiveTrustee>(
        `SELECT id, name, email FROM trustees
          WHERE tenant_id = $1 AND verified_at IS NOT NULL
          ORDER BY created_at`,
        [tenantId],
      );

      const tenant = await tx.query<{ name: string }>(
        "SELECT name FROM tenants WHERE id = $1",
        [tenantId],
      );

      return {
        mode: settings.rows[0]?.mode ?? "approve",
        trustees: rows.rows,
        tenantName: tenant.rows[0]?.name ?? "החשבון",
      };
    });
  } catch (error) {
    if (missingTable(error)) return { mode: "approve", trustees: [], tenantName: "החשבון" };

    throw error;
  }
}

/**
 * שליחה אחת, עם ניסיון שני.
 *
 * הודעה לנאמן היא מה שמחזיק את בעל החשבון מחכה: עד שהיא מגיעה שום
 * דבר לא זז. כישלון חולף אצל ספק הדוא"ל (עומס, מגבלת קצב) היה נבלע
 * כאן, המסך אמר "נשלחה בקשה", והנאמן לא קיבל דבר עד שמישהו לחץ על
 * תזכורת. לכן ניסיון שני אחרי שנייה וחצי, ורק אז כישלון.
 *
 * אותה הודעה פעמיים, במקרה הנדיר שהראשונה יצאה בכל זאת, אינה מזיקה:
 * זה אותו קישור לאותה בקשה.
 */
const SEND_RETRY_MS = 1500;

async function send(message: Message): Promise<boolean> {
  if (deps === null) return false;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await deps.mailer.send(message);

      // גם הצלחה נרשמת. בלי השורה הזו אי אפשר היה לדעת מהיומן אם הודעה
      // שהנאמן "לא קיבל" יצאה מכאן או לא נשלחה כלל. trusteeMail לחיפוש.
      deps.log.info({ trusteeMail: "sent", to: message.to, attempt }, "הודעה לנאמן נמסרה לספק הדואר");

      return true;
    } catch (error) {
      deps.log.warn({ err: error, trusteeMail: "failed", to: message.to, attempt }, "שליחת הודעה לנאמן נכשלה");

      if (attempt === 1) await new Promise((resolve) => setTimeout(resolve, SEND_RETRY_MS));
    }
  }

  return false;
}

/**
 * מתי יצאה לאחרונה הודעה על כל בקשה, כדי שלחיצה חוזרת לא תציף.
 *
 * בזיכרון ולא במסד: זו הגנה מפני רצף לחיצות, לא רישום. אחרי הפעלה
 * מחדש של השרת הלחיצה הבאה פשוט שולחת שוב, וזה בסדר.
 */
const RESEND_AFTER_MS = 2 * 60_000;
const lastSent = new Map<string, number>();

function markSent(requestId: string): void {
  lastSent.set(requestId, Date.now());

  // המפה אינה גדלה בלי גבול: מה שעבר את החלון כבר אינו משנה דבר
  if (lastSent.size > 5000) {
    const cutoff = Date.now() - RESEND_AFTER_MS;

    for (const [id, at] of lastSent) if (at < cutoff) lastSent.delete(id);
  }
}

const WHERE_TO_REMIND = "בלשונית \"היסטוריה והתראות\", תחת בקשות לנאמן";

/** ההודעה לנאמן על בקשה שממתינה לו. */
export function requestMessage(input: {
  to: string;
  trusteeName: string;
  tenantName: string;
  requesterName: string;
  summary: string;
  link: string;
}): Message {
  return {
    to: input.to,
    subject: `Filter+‎ · בקשה לאישורך: ${input.summary}`,
    body: [
      `שלום ${input.trusteeName},`,
      "",
      `אתה הנאמן של ${input.tenantName} ב-Filter+‎.`,
      `${input.requesterName} מבקש:`,
      "",
      `    ${input.summary}`,
      "",
      "הפעולה לא תתבצע בלי אישורך. לאישור או לדחייה:",
      input.link,
      "",
      `הבקשה ממתינה לתשובתך ${EXPIRE_DAYS} ימים. אם לא תענה עד אז היא תיסגר מעצמה, והפעולה לא תתבצע.`,
      "אם אינך בטוח, אל תאשר.",
      "",
      "— Filter+‎",
    ].join("\n"),
  };
}

/** ההודעה לנאמן על בקשה שנסגרה בלי תשובה. */
function expiredMessage(input: { to: string; trusteeName: string; tenantName: string; summary: string }): Message {
  return {
    to: input.to,
    subject: `Filter+‎ · הבקשה נסגרה בלי תשובה: ${input.summary}`,
    body: [
      `שלום ${input.trusteeName},`,
      "",
      `לפני ${EXPIRE_DAYS} ימים נשלחה אליך בקשה מ${input.tenantName}:`,
      "",
      `    ${input.summary}`,
      "",
      "הבקשה לא נענתה, ולכן נסגרה מעצמה. הפעולה לא בוצעה, והקישור שנשלח אליך כבר אינו פעיל.",
      "אין צורך לעשות דבר. אם הפעולה עדיין נחוצה, בעל החשבון יבקש אותה שוב ותקבל הודעה חדשה.",
      "",
      "— Filter+‎",
    ].join("\n"),
  };
}

/**
 * כמה ימים בקשה ממתינה לנאמן.
 *
 * עד דצמבר 2026 בקשה חיכתה בלי סוף. בקשה מלפני שבועיים עדיין "תפסה"
 * את אותו שינוי: מי שביקש אותו שוב קיבל "כבר ממתינה", ולנאמן לא נשלח
 * דבר. שלושה ימים, בהחלטה של בעל המוצר.
 */
export const EXPIRE_DAYS = 3;

/**
 * סוגר בקשות שלא נענו, ומודיע לנאמן על כל אחת.
 *
 * נקרא בסבב הרקע לכל החשבונות, ובשער לחשבון אחד: השרת נרדם כשאין
 * פעילות, והסבב לבדו היה משאיר בקשה ישנה פתוחה בדיוק ברגע שבעל
 * החשבון חוזר ומבקש אותה שוב.
 *
 * העדכון הוא שמחזיר את השורות, ולכן שתי קריאות בו-זמנית אינן שולחות
 * את אותה הודעה פעמיים.
 */
export async function expireUnanswered(tenantId?: string): Promise<number> {
  if (deps === null) return 0;

  const { pool, log } = deps;

  let closed: Array<{ id: string; tenant_id: string; summary: string }>;

  try {
    closed = await withPlatform(pool, SYSTEM, async (tx) => {
      const r = await tx.query<{ id: string; tenant_id: string; summary: string }>(
        `UPDATE trustee_requests
            SET status = 'expired', decided_at = now(), decide_hash = NULL
          WHERE status = 'pending'
            AND created_at < now() - make_interval(days => $1)
            AND ($2::uuid IS NULL OR tenant_id = $2::uuid)
        RETURNING id, tenant_id, summary`,
        [EXPIRE_DAYS, tenantId ?? null],
      );

      for (const row of r.rows) {
        await tx.query(
          `INSERT INTO audit_log (actor_type, action, tenant_id, payload)
           VALUES ('system', 'trustee.request.expired', $1, $2)`,
          [row.tenant_id, JSON.stringify({ request: row.id, summary: row.summary })],
        );
      }

      return r.rows;
    });
  } catch (error) {
    const code = (error as { code?: string }).code;

    // 23514: המצב "expired" נוסף ב-0064. שרת שעלה לפני המיגרציה מתנהג כמו לפניה.
    if (code === "23514" || missingTable(error)) return 0;

    throw error;
  }

  const states = new Map<string, TrusteeState>();

  for (const row of closed) {
    try {
      let state = states.get(row.tenant_id);

      if (!state) {
        state = await loadTrusteeState(pool, row.tenant_id);
        states.set(row.tenant_id, state);
      }

      const current = state;

      await notifyTrustees(current, (t) => expiredMessage({
        to: t.email,
        trusteeName: t.name,
        tenantName: current.tenantName,
        summary: row.summary,
      }));
    } catch (error) {
      // הבקשה כבר נסגרה. הודעה שלא יצאה אינה סיבה להפיל את הסבב.
      log.warn({ err: error, requestId: row.id }, "הודעה לנאמן על בקשה שנסגרה נכשלה");
    }
  }

  return closed.length;
}

/** ההודעה לנאמן על הקלה שכבר בוצעה, במצב שבו הוא רק מיודע. */
function informMessage(input: {
  to: string;
  trusteeName: string;
  tenantName: string;
  requesterName: string;
  summary: string;
}): Message {
  return {
    to: input.to,
    subject: `Filter+‎ · שינוי בהגנה: ${input.summary}`,
    body: [
      `שלום ${input.trusteeName},`,
      "",
      `אתה הנאמן של ${input.tenantName} ב-Filter+‎.`,
      `${input.requesterName} ביצע עכשיו:`,
      "",
      `    ${input.summary}`,
      "",
      "ההודעה לידיעתך בלבד. בחשבון הזה הנאמן מקבל הודעות ואינו נדרש לאשר.",
      "",
      "— Filter+‎",
    ].join("\n"),
  };
}

export async function notifyTrustees(
  state: TrusteeState,
  build: (trustee: ActiveTrustee) => Message,
): Promise<number> {
  let sent = 0;

  for (const trustee of state.trustees) {
    if (await send(build(trustee))) sent++;
  }

  return sent;
}

/**
 * השער עצמו.
 *
 * מחזיר true כשהבקשה נעצרה והתשובה כבר נשלחה: המסלול צריך לצאת.
 * מחזיר false כשהפעולה רשאית להמשיך.
 */
export async function trusteeGate(
  request: FastifyRequest,
  reply: FastifyReply,
  summary: string,
): Promise<boolean> {
  // הסיסמה קודם: אין טעם לשלוח לנאמן בקשה שאולי לא בעל החשבון ביקש
  if (await passwordGate(request, reply)) return true;

  if (deps === null) return false;

  const session = request.portal?.session;

  // רק בעל חשבון. צוות החברה פועל דרך המוקד, עם תיעוד משלו.
  if (!session || session.user.role !== "tenant_owner" || !session.user.tenantId) return false;

  const tenantId = session.user.tenantId;
  const state = await loadTrusteeState(deps.pool, tenantId);

  if (state.trustees.length === 0) return false;

  const requester = session.user.displayName ?? session.user.email;

  if (state.mode === "inform") {
    // אחרי שהתשובה יצאה, ורק אם הפעולה הצליחה. הודעה על הקלה
    // שנכשלה הייתה מלמדת את הנאמן להתעלם מההודעות.
    reply.raw.once("finish", () => {
      if (reply.statusCode >= 400) return;

      void notifyTrustees(state, (t) => informMessage({
        to: t.email,
        trusteeName: t.name,
        tenantName: state.tenantName,
        requesterName: requester,
        summary,
      }));
    });

    return false;
  }

  const method = request.method.toUpperCase();
  const path = request.url.split("?")[0]!;
  const hash = bodyHash(method, path, request.body);

  const { pool, portalUrl } = deps;

  // בקשה ישנה שלא נענתה נסגרת לפני הבדיקה, כדי שהבקשה הזו תיפתח כחדשה
  await expireUnanswered(tenantId);

  const outcome = await withPlatform(pool, SYSTEM, async (tx) => {
    // אישור שכבר ניתן לפעולה הזו בדיוק: מנוצל פעם אחת, והפעולה עוברת
    const approved = await tx.query<{ id: string }>(
      `UPDATE trustee_requests
          SET status = 'executed', executed_at = now()
        WHERE id = (
          SELECT id FROM trustee_requests
           WHERE tenant_id = $1 AND body_hash = $2 AND status = 'approved'
           ORDER BY decided_at DESC LIMIT 1
           FOR UPDATE SKIP LOCKED
        )
      RETURNING id`,
      [tenantId, hash],
    );

    if (approved.rows[0]) return { kind: "pass" as const };

    // ביצוע אוטומטי שלא מצא את האישור שלו: לא יוצרים בקשה חדשה בשמו
    if (request.portal?.replay === true) {
      return { kind: "waiting" as const, token: null, id: null, fresh: false };
    }

    /*
     * בקשה זהה שכבר ממתינה: לא נוצרת עוד אחת.
     *
     * מי שחוזר על הפעולה אומר "הנאמן עוד לא קיבל", ולכן החזרה היא
     * תזכורת: הקישור מוחלף וההודעה נשלחת שוב, כמו בכפתור "שלח
     * תזכורת". לא יותר מפעם בשתי דקות, כדי שרצף לחיצות לא ישלח רצף
     * הודעות.
     */
    const pending = await tx.query<{ id: string }>(
      `SELECT id FROM trustee_requests
        WHERE tenant_id = $1 AND body_hash = $2 AND status = 'pending' LIMIT 1`,
      [tenantId, hash],
    );

    const waiting = pending.rows[0];

    if (waiting) {
      if (Date.now() - (lastSent.get(waiting.id) ?? 0) < RESEND_AFTER_MS) {
        return { kind: "waiting" as const, token: null, id: waiting.id, fresh: false };
      }

      const again = newToken();

      await tx.query(
        "UPDATE trustee_requests SET decide_hash = $2 WHERE id = $1 AND status = 'pending'",
        [waiting.id, hashToken(again)],
      );

      return { kind: "waiting" as const, token: again, id: waiting.id, fresh: false };
    }

    const token = newToken();

    const created = await tx.query<{ id: string }>(
      `INSERT INTO trustee_requests
         (tenant_id, requested_by, summary, method, path, body, body_hash, decide_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        tenantId, session.user.userId, summary, method, path,
        JSON.stringify(request.body ?? {}), hash, hashToken(token),
      ],
    );

    await tx.query(
      `INSERT INTO audit_log (actor_type, actor_id, action, tenant_id, payload)
       VALUES ('tenant_user', $1, 'trustee.request.created', $2, $3)`,
      [session.user.userId, tenantId, JSON.stringify({ summary, method, path })],
    );

    return { kind: "waiting" as const, token, id: created.rows[0]!.id, fresh: true };
  });

  if (outcome.kind === "pass") return false;

  // null: לא נשלח דבר עכשיו. מספר: כמה הודעות יצאו בפועל.
  let sent: number | null = null;

  if (outcome.token !== null) {
    const token = outcome.token;

    sent = await notifyTrustees(state, (t) => requestMessage({
      to: t.email,
      trusteeName: t.name,
      tenantName: state.tenantName,
      requesterName: requester,
      summary,
      link: `${portalUrl}/trustee?token=${token}&by=${t.id}`,
    }));

    if (sent > 0 && outcome.id !== null) markSent(outcome.id);
  }

  const names = state.trustees.map((t) => t.name).join(", ");

  /*
   * ההודעה אומרת מה קרה בפועל, ולא מה שהיה אמור לקרות.
   *
   * "נשלחה אליו בקשה" נאמר כאן גם כשהשליחה נכשלה, ובעל החשבון חיכה
   * לנאמן שלא קיבל דבר. ומי שהנאמן שלו עוד לא רואה את ההודעה צריך
   * לדעת שדוא"ל לוקח לפעמים כמה דקות, ומה עושים אם לא הגיע.
   */
  const error = sent === null
    ? `הפעולה כבר ממתינה לאישור הנאמן (${names}), והבקשה נשלחה אליו לפני רגע. `
      + `דוא"ל מגיע לפעמים אחרי כמה דקות. אם לא הגיע, אפשר לשלוח תזכורת ${WHERE_TO_REMIND}.`
    : sent === 0
      ? `הפעולה דורשת אישור של הנאמן (${names}). הבקשה נשמרה, אבל שליחת הדוא"ל אליו נכשלה. `
        + `אפשר לשלוח אותה שוב ${WHERE_TO_REMIND}.`
      : outcome.fresh
        ? `הפעולה דורשת אישור של הנאמן (${names}). הבקשה נשלחה אליו בדוא"ל עכשיו, והפעולה תתבצע מעצמה כשיאשר. `
          + `דוא"ל מגיע לפעמים אחרי כמה דקות. אם לא הגיע, אפשר לשלוח תזכורת ${WHERE_TO_REMIND}.`
        : `הפעולה כבר ממתינה לאישור הנאמן (${names}). נשלחה אליו עכשיו תזכורת בדוא"ל, `
          + "והפעולה תתבצע מעצמה כשיאשר.";

  await reply.code(409).send({ error, trusteePending: true });

  return true;
}

/** בקשה על מחשב אחד: המזהה שלו יושב בנתיב. */
const DEVICE_PATH_SQL = "^/api/portal/v1/devices/[0-9a-fA-F-]{36}/";

const UNINSTALL_SELF_PATH = "/api/portal/v1/uninstall/self";

/**
 * סוגר בקשות שהמחשב שלהן כבר לא בחשבון.
 *
 * בקשה נשארה "ממתינה" גם אחרי שהמחשב הוסר. בעל החשבון המשיך לשלוח
 * עליה תזכורות, והנאמן אישר או דחה פעולה על מחשב שאינו קיים: שני
 * הצדדים ראו בקשה חיה, ולא הייתה מאחוריה שום פעולה.
 *
 * נקרא ברגע ההסרה, וגם לפני כל מקום שמציג בקשה או שולח אותה שוב,
 * כדי לסגור גם בקשות שנשארו מלפני התיקון.
 *
 * רץ בתוך נקודת שמירה: כישלון כאן לא מפיל את העסקה שקראה לו,
 * שהיא לפעמים הסרת המחשב עצמה.
 */
export async function closeRequestsOfRemovedDevices(
  tx: TxClient,
  by: { tenantId?: string; decideHash?: string },
): Promise<string[]> {
  if (!by.tenantId && !by.decideHash) return [];

  const filter = [by.tenantId ?? null, by.decideHash ?? null];

  await tx.query("SAVEPOINT trustee_moot");

  try {
    /*
     * בקשת "הסר מחשב מהחשבון" שאושרה אינה נסגרת כאן: היא זו שמסירה
     * את המחשב, והיא מסומנת "בוצעה" רגע אחרי שההסרה נשמרת.
     */
    const byPath = await tx.query<{ id: string }>(
      `UPDATE trustee_requests r
          SET status = 'cancelled', decide_hash = NULL
        WHERE r.status IN ('pending', 'approved')
          AND ($1::uuid IS NULL OR r.tenant_id = $1::uuid)
          AND ($2::text IS NULL OR r.decide_hash = $2::text)
          AND r.path ~ $3
          AND NOT (r.status = 'approved' AND r.path ~ '/retire$')
          AND NOT EXISTS (
            SELECT 1 FROM devices d
             WHERE d.tenant_id = r.tenant_id
               AND d.id::text = lower(substring(r.path from '/devices/([0-9a-fA-F-]{36})/'))
               AND d.status::text <> 'uninstalled')
      RETURNING r.id`,
      [...filter, DEVICE_PATH_SQL],
    );

    const closed = byPath.rows.map((r) => r.id);

    // קוד הסרה: המחשב מזוהה בקוד הזיהוי שבגוף הבקשה, ולא בנתיב
    const codes = await tx.query<{ id: string; tenant_id: string; body: unknown }>(
      `SELECT r.id, r.tenant_id, r.body
         FROM trustee_requests r
        WHERE r.status IN ('pending', 'approved')
          AND ($1::uuid IS NULL OR r.tenant_id = $1::uuid)
          AND ($2::text IS NULL OR r.decide_hash = $2::text)
          AND r.path = $3`,
      [...filter, UNINSTALL_SELF_PATH],
    );

    for (const row of codes.rows) {
      let wanted: string;

      try {
        const body = typeof row.body === "string" ? JSON.parse(row.body) as unknown : row.body;
        const challenge = (body as { challenge?: unknown } | null)?.challenge;

        if (typeof challenge !== "string") continue;

        wanted = parseChallenge(challenge).hwidHash.toString("hex").toUpperCase();
      } catch {
        continue;
      }

      const devices = await tx.query<{ hwid: string; status: string }>(
        "SELECT hwid, status::text AS status FROM devices WHERE tenant_id = $1",
        [row.tenant_id],
      );

      const mine = devices.rows.filter((d) => hwidHashHex(d.hwid) === wanted);

      // קוד שלא מזהה אף מחשב נשאר: לא ידוע שהמחשב הוסר
      if (mine.length === 0 || mine.some((d) => d.status !== "uninstalled")) continue;

      const r = await tx.query(
        `UPDATE trustee_requests SET status = 'cancelled', decide_hash = NULL
          WHERE id = $1 AND status IN ('pending', 'approved')`,
        [row.id],
      );

      if ((r.rowCount ?? 0) > 0) closed.push(row.id);
    }

    await tx.query("RELEASE SAVEPOINT trustee_moot");

    return closed;
  } catch (error) {
    await tx.query("ROLLBACK TO SAVEPOINT trustee_moot");

    if (deps !== null && !missingTable(error)) {
      deps.log.warn({ err: error }, "סגירת בקשות של מחשב שהוסר נכשלה");
    }

    return [];
  }
}

/**
 * על מה הפעולה חלה, במילים שהנאמן מבין.
 *
 * הנאמן אינו רואה את מרכז הניהול. "למחוק שעות חסימה" בלי שם המחשב
 * הוא בקשה שאי אפשר לשקול, ולכן השם נכנס לתיאור עצמו.
 */
export async function targetLabel(
  tenantId: string,
  target: { deviceId?: string; groupId?: string; networkId?: string },
): Promise<string> {
  if (deps === null) return "";

  try {
    return await withPlatform(deps.pool, SYSTEM, async (tx) => {
      if (target.deviceId) {
        const r = await tx.query<{ name: string }>(
          `SELECT COALESCE(NULLIF(display_name, ''), machine_name, 'מחשב ללא שם') AS name
             FROM devices WHERE id = $1 AND tenant_id = $2`,
          [target.deviceId, tenantId],
        );

        return r.rows[0] ? `במחשב "${r.rows[0].name}"` : "במחשב";
      }

      if (target.groupId) {
        const r = await tx.query<{ name: string }>(
          "SELECT name FROM device_groups WHERE id = $1 AND tenant_id = $2",
          [target.groupId, tenantId],
        );

        return r.rows[0] ? `בקבוצה "${r.rows[0].name}"` : "בקבוצה";
      }

      if (target.networkId) {
        const r = await tx.query<{ ssid: string | null }>(
          "SELECT ssid FROM known_networks WHERE id = $1 AND tenant_id = $2",
          [target.networkId, tenantId],
        );

        return `"${r.rows[0]?.ssid?.trim() || "רשת ללא שם"}"`;
      }

      return "";
    });
  } catch {
    // התיאור הוא נוחות. כישלון בו אינו אמור לעצור את השער.
    return "";
  }
}

// ---------------------------------------------------------------- ביצוע אחרי אישור

const NO_SESSION = "00000000-0000-0000-0000-000000000000";

export interface Execution {
  /** הפעולה בוצעה. */
  done: boolean;
  /** הפעולה מחכה לבעל החשבון, כי התוצאה שלה מוצגת לו על המסך. */
  waitsForOwner?: boolean;
  /** מה לומר לנאמן ולבעל החשבון, כשיש מה להוסיף. */
  detail: string | null;
}

/**
 * פעולות שאינן מבוצעות בלי בעל החשבון מול המסך.
 *
 * הנפקת קוד הסרה מחזירה קוד, והקוד הוא כל העניין. ביצוע אוטומטי
 * הנפיק אותו, זרק את התשובה, וסימן את הבקשה "בוצעה": בעל החשבון קיבל
 * הודעה שהפעולה בוצעה ולא היה לו קוד, ובקשה חדשה חזרה לנאמן. לכן
 * האישור נשמר, והקוד מונפק כשבעל החשבון לוחץ "הצג קוד הסרה".
 */
const SHOWN_TO_OWNER = new Set(["POST /api/portal/v1/uninstall/self"]);

export function waitsForOwner(method: string, path: string): boolean {
  return SHOWN_TO_OWNER.has(`${method.toUpperCase()} ${path}`);
}

/**
 * מבצע בקשה שהנאמן אישר.
 *
 * נקרא אחרי שהאישור נשמר. השרת שולח לעצמו את הבקשה המקורית, בשם
 * בעל החשבון, והשער מזהה את האישור ומנצל אותו.
 *
 * אינו זורק. ביצוע שנכשל משאיר את הבקשה במצב "אושרה", והסבב הבא של
 * retryApproved מנסה שוב: אישור שהנאמן נתן אינו הולך לאיבוד בגלל תקלה.
 */
export async function executeApproved(app: FastifyInstance, requestId: string): Promise<Execution> {
  if (deps === null) return { done: false, detail: null };

  const { pool, log } = deps;

  try {
    const row = await withPlatform(pool, SYSTEM, async (tx) => {
      const r = await tx.query<{
        tenant_id: string;
        method: string;
        path: string;
        body: unknown;
        summary: string;
        user_id: string | null;
        email: string | null;
        display_name: string | null;
        mfa_enrolled_at: Date | null;
      }>(
        // בעל החשבון שביקש, ואם הבקשה באה מהמחשב, בעל החשבון הוותיק ביותר
        `SELECT r.tenant_id, r.method, r.path, r.body, r.summary,
                u.id AS user_id, u.email::text AS email, u.display_name, u.mfa_enrolled_at
           FROM trustee_requests r
           LEFT JOIN LATERAL (
             SELECT id, email, display_name, mfa_enrolled_at
               FROM users
              WHERE tenant_id = r.tenant_id
                AND role::text = 'tenant_owner'
                AND status::text IN ('active', 'invited')
              ORDER BY (id = r.requested_by) DESC NULLS LAST, created_at
              LIMIT 1
           ) u ON true
          WHERE r.id = $1 AND r.status = 'approved'`,
        [requestId],
      );

      return r.rows[0] ?? null;
    });

    if (row === null) return { done: false, detail: null };

    if (row.user_id === null || row.email === null) {
      log.warn({ requestId }, "בקשה שאושרה לא בוצעה: אין בעל חשבון פעיל");

      return { done: false, detail: null };
    }

    if (waitsForOwner(row.method, row.path)) {
      await send({
        to: row.email,
        subject: `Filter+‎ · הנאמן אישר: ${row.summary}`,
        body: [
          "שלום,",
          "",
          "הנאמן אישר את הבקשה:",
          "",
          `    ${row.summary}`,
          "",
          "הקוד מחכה במרכז הניהול: היסטוריה והתראות, בקשות לנאמן, ושם \"הצג קוד הסרה\". האישור תקף ליממה.",
          "",
          "— Filter+‎",
        ].join("\n"),
      });

      return { done: false, detail: null, waitsForOwner: true };
    }

    const session: ActiveSession = {
      sessionId: NO_SESSION,
      // הנאמן אישר עכשיו. זה מה שעומד במקום האימות של מי שאינו מול המסך.
      mfaVerifiedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      csrfHash: Buffer.alloc(0),
      user: {
        userId: row.user_id,
        tenantId: row.tenant_id,
        email: row.email,
        role: "tenant_owner",
        displayName: row.display_name,
        mfaEnrolled: row.mfa_enrolled_at !== null,
      },
    };

    const key = issueReplay(session);

    let status = 0;
    let payload: Record<string, unknown> = {};

    try {
      const response = await app.inject({
        method: row.method as "POST" | "PUT" | "PATCH" | "DELETE",
        url: row.path,
        headers: { [REPLAY_HEADER]: key },
        payload: (row.body ?? {}) as Record<string, unknown>,
      });

      status = response.statusCode;

      try {
        const parsed: unknown = JSON.parse(response.body);

        if (parsed !== null && typeof parsed === "object") payload = parsed as Record<string, unknown>;
      } catch {
        // תשובה בלי גוף, או שאינה JSON. הקוד לבדו מספיק.
      }
    } finally {
      revokeReplay(key);
    }

    if (status < 200 || status >= 300) {
      // השער אולי כבר ניצל את האישור לפני שהמסלול נכשל. הוא חוזר, כדי שאפשר יהיה לבצע ביד.
      await withPlatform(pool, SYSTEM, async (tx) => {
        await tx.query(
          `UPDATE trustee_requests SET status = 'approved', executed_at = NULL
            WHERE id = $1 AND status = 'executed'`,
          [requestId],
        );
      });

      const reason = typeof payload["error"] === "string" ? payload["error"] : null;

      log.warn({ requestId, status, reason }, "ביצוע אוטומטי של בקשה שאושרה נכשל");

      return { done: false, detail: reason };
    }

    // מסלול שלא נזקק לשער הפעם (ההקלה כבר אינה הקלה) לא ניצל את האישור. הוא נסגר כאן.
    await withPlatform(pool, SYSTEM, async (tx) => {
      await tx.query(
        `UPDATE trustee_requests SET status = 'executed', executed_at = now()
          WHERE id = $1 AND status = 'approved'`,
        [requestId],
      );

      await tx.query(
        `INSERT INTO audit_log (actor_type, action, tenant_id, payload)
         VALUES ('system', 'trustee.request.executed', $1, $2)`,
        [row.tenant_id, JSON.stringify({ request: requestId, summary: row.summary })],
      );
    });

    /*
     * הוספת אתרים עונה 200 גם כשדבר לא נוסף: כל אתר נבדק בנפרד,
     * ואתר שנדחה בבדיקת התוכן מפורט בתשובה. זה לא כשל של הביצוע,
     * אבל מי שאישר צריך לדעת שהאתר לא נפתח.
     */
    let detail: string | null = null;

    if (payload["added"] === 0 && Array.isArray(payload["results"])) {
      const refused = (payload["results"] as Array<{ ok?: boolean; domain?: string; reason?: string }>)
        .filter((x) => x.ok === false);

      if (refused.length > 0) {
        detail = refused
          .map((x) => `${x.domain ?? "האתר"} לא נוסף${x.reason ? `: ${x.reason}` : ""}`)
          .join("; ");
      }
    }

    await send(outcomeMessage({ to: row.email, summary: row.summary, done: true, detail }));

    return { done: true, detail };
  } catch (error) {
    log.error({ err: error, requestId }, "ביצוע אוטומטי של בקשה שאושרה נפל");

    return { done: false, detail: null };
  }
}

/** כמה זמן אחרי האישור השרת ממשיך לנסות לבצע. */
const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * כמה זמן אחרי האישור הסבב עוד אינו נוגע בבקשה.
 *
 * האישור עצמו מבצע מיד. סבב שרץ באותו רגע היה שולח את אותה בקשה
 * פעם שנייה, נכשל על אישור שכבר נוצל, ומחזיר את הבקשה ל"אושרה".
 */
const RETRY_GRACE_MS = 2 * 60 * 1000;

/**
 * סבב על בקשות שאושרו ועוד לא בוצעו.
 *
 * בקשה מהיממה האחרונה מבוצעת שוב. בקשה ישנה יותר נסגרת: הקלה
 * שמתבצעת פתאום ימים אחרי שהתבקשה מפתיעה יותר משהיא עוזרת, ומי
 * שעדיין צריך אותה מבקש שוב.
 */
export async function retryApproved(app: FastifyInstance): Promise<{ done: number; failed: number; closed: number }> {
  const counts = { done: 0, failed: 0, closed: 0 };

  if (deps === null) return counts;

  const { pool } = deps;

  let rows: Array<{
    id: string; tenant_id: string; summary: string; method: string; path: string;
    stale: boolean; email: string | null;
  }>;

  try {
    rows = await withPlatform(pool, SYSTEM, async (tx) => {
      const r = await tx.query<(typeof rows)[number]>(
        `SELECT r.id, r.tenant_id, r.summary, r.method, r.path,
                r.decided_at < now() - ($1::text || ' milliseconds')::interval AS stale,
                u.email::text AS email
           FROM trustee_requests r
           LEFT JOIN LATERAL (
             SELECT email FROM users
              WHERE tenant_id = r.tenant_id
                AND role::text = 'tenant_owner'
                AND status::text IN ('active', 'invited')
              ORDER BY (id = r.requested_by) DESC NULLS LAST, created_at
              LIMIT 1
           ) u ON true
          WHERE r.status = 'approved'
            AND r.decided_at < now() - ($2::text || ' milliseconds')::interval
          ORDER BY r.decided_at
          LIMIT 50`,
        [String(RETRY_WINDOW_MS), String(RETRY_GRACE_MS)],
      );

      return r.rows;
    });
  } catch (error) {
    if (missingTable(error)) return counts;

    throw error;
  }

  for (const row of rows) {
    if (!row.stale) {
      // מחכה ללחיצה של בעל החשבון, ולא לסבב
      if (waitsForOwner(row.method, row.path)) continue;

      const outcome = await executeApproved(app, row.id);

      if (outcome.done) counts.done++;
      else counts.failed++;

      continue;
    }

    const closed = await withPlatform(pool, SYSTEM, async (tx) => {
      const r = await tx.query(
        `UPDATE trustee_requests SET status = 'cancelled'
          WHERE id = $1 AND status = 'approved'`,
        [row.id],
      );

      if ((r.rowCount ?? 0) === 0) return false;

      await tx.query(
        `INSERT INTO audit_log (actor_type, action, tenant_id, payload)
         VALUES ('system', 'trustee.request.expired', $1, $2)`,
        [row.tenant_id, JSON.stringify({ request: row.id, summary: row.summary })],
      );

      return true;
    });

    if (!closed) continue;

    counts.closed++;

    if (row.email !== null) {
      await send({
        to: row.email,
        subject: `Filter+‎ · בקשה שאושרה לא בוצעה: ${row.summary}`,
        body: [
          "שלום,",
          "",
          "הנאמן אישר את הבקשה:",
          "",
          `    ${row.summary}`,
          "",
          "הפעולה לא בוצעה, והבקשה נסגרה. אם היא עדיין נחוצה, אפשר לבקש אותה שוב במרכז הניהול.",
          "",
          "— Filter+‎",
        ].join("\n"),
      });
    }
  }

  return counts;
}

/** ההודעה לבעל החשבון על מה שקרה אחרי שהנאמן אישר. */
function outcomeMessage(input: { to: string; summary: string; done: boolean; detail: string | null }): Message {
  return {
    to: input.to,
    subject: `Filter+‎ · הנאמן אישר: ${input.summary}`,
    body: [
      "שלום,",
      "",
      "הנאמן אישר את הבקשה:",
      "",
      `    ${input.summary}`,
      "",
      input.detail !== null
        ? `הבקשה טופלה, אבל: ${input.detail}`
        : "הפעולה בוצעה. אין צורך לעשות דבר.",
      "",
      "— Filter+‎",
    ].join("\n"),
  };
}

// ---------------------------------------------------------------- בקשות מדף החסימה

/** הנתיב שבו מוסיפים אתרים לרשימה הלבנה של מחשב. */
export function whitelistAddPath(deviceId: string): string {
  return `/api/portal/v1/devices/${deviceId}/whitelist/domains`;
}

/**
 * הגיבוב של "הוסף את האתר הזה למחשב הזה".
 *
 * זהה למה שהפורטל שולח כשמאשרים בקשה אחת, ולכן בקשה שנוצרה מדף
 * החסימה ובקשה שבעל החשבון שלח לנאמן על אותו אתר הן אותה בקשה.
 */
export function siteRequestHash(deviceId: string, domain: string): string {
  return bodyHash("POST", whitelistAddPath(deviceId), { domains: [domain], source: "manual" });
}

/** האם בחשבון יש נאמן שמאשר. */
export async function trusteeApproves(tenantId: string): Promise<boolean> {
  if (deps === null) return false;

  const state = await loadTrusteeState(deps.pool, tenantId);

  return state.mode === "approve" && state.trustees.length > 0;
}

/** אילו מהגיבובים ממתינים עכשיו לנאמן. */
export async function pendingHashes(tenantId: string, hashes: string[]): Promise<Set<string>> {
  if (deps === null || hashes.length === 0) return new Set();

  try {
    return await withPlatform(deps.pool, SYSTEM, async (tx) => {
      const r = await tx.query<{ body_hash: string }>(
        `SELECT body_hash FROM trustee_requests
          WHERE tenant_id = $1 AND status = 'pending' AND body_hash = ANY($2::text[])`,
        [tenantId, hashes],
      );

      return new Set(r.rows.map((x) => x.body_hash));
    });
  } catch (error) {
    if (missingTable(error)) return new Set();

    throw error;
  }
}

/** מבטל בקשות ממתינות לפי גיבוב. הקישור שנשלח לנאמן מפסיק לעבוד. */
export async function cancelPending(tenantId: string, hashes: string[]): Promise<number> {
  if (deps === null || hashes.length === 0) return 0;

  try {
    return await withPlatform(deps.pool, SYSTEM, async (tx) => {
      const r = await tx.query(
        `UPDATE trustee_requests
            SET status = 'cancelled', decided_at = now(), decide_hash = NULL
          WHERE tenant_id = $1 AND status = 'pending' AND body_hash = ANY($2::text[])`,
        [tenantId, hashes],
      );

      return r.rowCount ?? 0;
    });
  } catch (error) {
    if (missingTable(error)) return 0;

    throw error;
  }
}

/**
 * בקשה לאשר רשת, שנוצרת כשמחשב מתחבר לרשת שממתינה לאישור.
 *
 * בחשבון שיש בו נאמן שמאשר, הבקשה הולכת ישר אליו, כמו בקשת אתר מדף
 * החסימה. עד כאן המחשב נחסם ואמר "ממתינה לאישור מנהל החשבון": בעל
 * החשבון נדרש להיכנס למרכז הניהול (ממחשב אחר, כי זה חסום), לאשר
 * ולהקליד סיסמה, ורק אז הבקשה יצאה לנאמן. הנאמן ממילא מי שמחליט.
 *
 * הבקשה זהה למה שהפורטל שולח כשמאשרים רשת לכל החשבון, ולכן בעל
 * חשבון שלוחץ "אשר" על אותה רשת אינו יוצר בקשה שנייה.
 *
 * לא יותר מבקשה אחת ליממה לאותה רשת. המחשב מדווח כל כמה דקות, ובלי
 * זה נאמן שדחה היה מקבל את אותה בקשה שוב בפעימה הבאה.
 *
 * מחזיר את שמות הנאמנים כשבקשה ממתינה אצלם, ו-null כשאין נאמן
 * שמאשר או שהבקשה האחרונה כבר נענתה.
 */
export async function requestNetworkFromDevice(input: {
  tenantId: string;
  deviceId: string;
  networkId: string;
}): Promise<string | null> {
  if (deps === null) return null;

  const { pool, portalUrl } = deps;
  const state = await loadTrusteeState(pool, input.tenantId);

  if (state.mode !== "approve" || state.trustees.length === 0) return null;

  const names = state.trustees.map((t) => t.name).join(", ");
  const path = `/api/portal/v1/networks/${input.networkId}/decide`;
  const body = { approval: "approved" };
  const hash = bodyHash("POST", path, body);

  const network = await targetLabel(input.tenantId, { networkId: input.networkId });
  const device = (await targetLabel(input.tenantId, { deviceId: input.deviceId })).replace(/^במחשב /, "");
  const summary = `לאשר את הרשת ${network} לכל המחשבים בחשבון (המחשב ${device} התחבר אליה ונחסם)`;

  const outcome = await withPlatform(pool, SYSTEM, async (tx) => {
    const recent = await tx.query<{ status: string }>(
      `SELECT status FROM trustee_requests
        WHERE tenant_id = $1 AND body_hash = $2
          AND (status IN ('pending', 'approved') OR created_at > now() - interval '24 hours')
        ORDER BY created_at DESC LIMIT 1`,
      [input.tenantId, hash],
    );

    if (recent.rows[0]) {
      return { waiting: recent.rows[0].status === "pending" || recent.rows[0].status === "approved", token: null };
    }

    const fresh = newToken();

    await tx.query(
      `INSERT INTO trustee_requests
         (tenant_id, requested_by, summary, method, path, body, body_hash, decide_hash)
       VALUES ($1, NULL, $2, 'POST', $3, $4, $5, $6)`,
      [input.tenantId, summary, path, JSON.stringify(body), hash, hashToken(fresh)],
    );

    await tx.query(
      `INSERT INTO audit_log (actor_type, action, tenant_id, payload)
       VALUES ('system', 'trustee.request.created', $1, $2)`,
      [input.tenantId, JSON.stringify({ summary, method: "POST", path, origin: "new_network" })],
    );

    return { waiting: true, token: fresh };
  });

  if (outcome.token !== null) {
    const token = outcome.token;

    await notifyTrustees(state, (t) => requestMessage({
      to: t.email,
      trusteeName: t.name,
      tenantName: state.tenantName,
      requesterName: `מי שיושב מול המחשב ${device}`,
      summary,
      link: `${portalUrl}/trustee?token=${token}&by=${t.id}`,
    }));
  }

  return outcome.waiting ? names : null;
}

/**
 * בקשה לאשר אתר, שנלחצה בדף החסימה שבמחשב.
 *
 * בחשבון שיש בו נאמן שמאשר, הבקשה הולכת ישר אליו: הוא ממילא מי
 * שמחליט, והעצירה אצל בעל החשבון רק הוסיפה צעד. הנאמן מקבל קישור,
 * ואישור שלו מוסיף את האתר מיד, דרך executeApproved.
 *
 * אין כאן סיסמה, כי אין בעל חשבון שמבקש: מי שיושב מול המחשב ביקש,
 * והנאמן הוא שמחליט. בדיקת התוכן רצה ברגע ההוספה כמו בכל אישור.
 *
 * מחזיר true כשהבקשות נמסרו לנאמן. false פירושו שאין נאמן שמאשר,
 * והקורא מודיע לבעל החשבון כמו עד כה.
 */
export async function requestFromDevice(input: {
  tenantId: string;
  deviceId: string;
  deviceName: string;
  domains: string[];
}): Promise<boolean> {
  if (deps === null) return false;

  const { pool, portalUrl } = deps;
  const state = await loadTrusteeState(pool, input.tenantId);

  if (state.mode !== "approve" || state.trustees.length === 0) return false;

  const path = whitelistAddPath(input.deviceId);

  for (const domain of input.domains) {
    const body = { domains: [domain], source: "manual" };
    const hash = bodyHash("POST", path, body);
    const summary = `להוסיף לרשימה הלבנה במחשב "${input.deviceName}" את: ${domain} (התבקש מדף החסימה שבמחשב)`;

    const token = await withPlatform(pool, SYSTEM, async (tx) => {
      // בקשה זהה שכבר ממתינה או אושרה: לא נוצרת עוד אחת, ולא נשלח עוד דוא"ל
      const open = await tx.query(
        `SELECT 1 FROM trustee_requests
          WHERE tenant_id = $1 AND body_hash = $2 AND status IN ('pending', 'approved') LIMIT 1`,
        [input.tenantId, hash],
      );

      if (open.rows[0]) return null;

      const fresh = newToken();

      await tx.query(
        `INSERT INTO trustee_requests
           (tenant_id, requested_by, summary, method, path, body, body_hash, decide_hash)
         VALUES ($1, NULL, $2, 'POST', $3, $4, $5, $6)`,
        [input.tenantId, summary, path, JSON.stringify(body), hash, hashToken(fresh)],
      );

      await tx.query(
        `INSERT INTO audit_log (actor_type, action, tenant_id, payload)
         VALUES ('system', 'trustee.request.created', $1, $2)`,
        [input.tenantId, JSON.stringify({ summary, method: "POST", path, origin: "block_page" })],
      );

      return fresh;
    });

    if (token === null) continue;

    await notifyTrustees(state, (t) => requestMessage({
      to: t.email,
      trusteeName: t.name,
      tenantName: state.tenantName,
      requesterName: `מי שיושב מול המחשב "${input.deviceName}"`,
      summary,
      link: `${portalUrl}/trustee?token=${token}&by=${t.id}`,
    }));
  }

  return true;
}

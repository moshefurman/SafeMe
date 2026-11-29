import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { z } from "zod";

import { createGuards } from "../auth/guards.ts";
import { trusteeGate } from "../auth/trustee.ts";
import type { Config } from "../config.ts";
import type { Signer } from "../crypto/signing.ts";
import { withPlatform } from "../db/client.ts";
import {
  MODE_LABEL,
  MODE_RANK,
  customRulesSchema,
  type FilterPermit,
  type RuleMode,
} from "../network/rules.ts";
import { listProviders } from "../policy/providers.ts";
import { rebuildAssignedPolicies, rebuildTenantPolicies } from "../policy/recompose.ts";

/**
 * הגדרות החיבור בפורטל: לאילו רשתות המחשבים רשאים להתחבר.
 *
 * מסך אחד, שלושה היקפים. ההגדרה של החשבון היא ברירת המחדל; קבוצה
 * ומחשב יכולים לחרוג ממנה, והחריגה גוברת. הלוגיקה עצמה ב-rules.ts,
 * והיא נאכפת בפעימה, בהכרעה על הרשת.
 *
 * שלוש הרמות הוותיקות של החשבון ממשיכות להיכתב ל-tenants.network_policy,
 * עם הרצפה שנקבעה בהתקנה. שורה לחשבון ב-connection_rules קיימת רק
 * בהגדרה ידנית, והיא נמחקת כשחוזרים לאחת משלוש הרמות: שני מקורות
 * לאותה הגדרה הם מקור אחד שאיש אינו יודע איזה מהם קובע.
 */

const scopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("account") }),
  z.object({ kind: z.literal("group"), id: z.string().uuid() }),
  z.object({ kind: z.literal("device"), id: z.string().uuid() }),
]);

const saveBody = z.object({
  scope: scopeSchema,
  mode: z.enum(["strict", "balanced", "lenient", "custom"]),
  names: customRulesSchema.shape.names.default([]),
  filters: customRulesSchema.shape.filters.default([]),
});

interface Deps {
  pool: pg.Pool;
  config: Config;
  signer: Signer;
}

interface RuleRow {
  mode: RuleMode;
  names: string[];
  filters: FilterPermit[];
  group_id: string | null;
  device_id: string | null;
  group_name: string | null;
  device_name: string | null;
}

/** שם אחד לכל רשת, בלי כפילויות שנבדלות רק ברישיות. */
function uniqueNames(names: readonly string[]): string[] {
  const seen = new Map<string, string>();

  for (const name of names) {
    const key = name.trim().toLowerCase();

    if (key !== "" && !seen.has(key)) seen.set(key, name.trim());
  }

  return [...seen.values()];
}

export async function registerConnectionRuleRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool, config, signer } = deps;
  const guards = createGuards(pool, config);

  const read = [guards.requireSession, guards.requirePlatformMfa];
  const write = [...read, guards.requirePermission("networks.approve")];

  const actor = (userId: string, reason: string) => ({ userId, reason });

  async function publish(userId: string, log: FastifyInstance["log"], tenantId: string): Promise<void> {
    /*
     * ההגדרה נכנסת למדיניות החתומה, כמו בשינוי מדיניות הרשתות.
     *
     * הדגל שאומר לסוכן לחסום רשת חדשה עד שתגיע הכרעה נגזר ממנה,
     * והסוכן אוכף רק מה שנחתם. כישלון בפרסום אינו מחזיר שגיאה: ההגדרה
     * כבר נשמרה, וההכרעה בפעימה קוראת אותה ישירות מהטבלה.
     */
    try {
      await rebuildTenantPolicies(pool, signer, userId);
      await rebuildAssignedPolicies(pool, signer, userId);
    } catch (error) {
      log.error({ err: error, tenant: tenantId }, "פרסום המדיניות אחרי שינוי הגדרות החיבור נכשל.");
    }
  }

  // ---------------------------------------------------------------- קריאה

  app.get("/api/portal/v1/connection-rules", { preHandler: read }, async (request, reply) => {
    const session = request.portal!.session;
    const tenantId = session.user.tenantId;

    if (!tenantId) return reply.code(400).send({ error: "אין דייר משויך" });

    const data = await withPlatform(pool, actor(session.user.userId, "קריאת הגדרות החיבור"), async (tx) => {
      const tenant = await tx.query<{ policy: RuleMode; floor: RuleMode }>(
        `SELECT network_policy::text AS policy, network_policy_floor::text AS floor
           FROM tenants WHERE id = $1`,
        [tenantId],
      );

      const rules = await tx.query<RuleRow>(
        `SELECT c.mode, c.names, c.filters, c.group_id, c.device_id,
                g.name AS group_name,
                COALESCE(NULLIF(d.display_name, ''), d.machine_name) AS device_name
           FROM connection_rules c
           LEFT JOIN device_groups g ON g.id = c.group_id
           LEFT JOIN devices d       ON d.id = c.device_id
          WHERE c.tenant_id = $1
          ORDER BY g.name NULLS FIRST, device_name`,
        [tenantId],
      );

      return { tenant: tenant.rows[0] ?? null, rules: rules.rows };
    });

    if (data.tenant === null) return reply.code(404).send({ error: "הדייר אינו קיים" });

    const account = data.rules.find((r) => r.group_id === null && r.device_id === null);

    const providers = (await listProviders(pool))
      .filter((p) => p.enabled)
      .map((p) => ({
        key: p.key,
        name: p.displayName,
        // הרמות כפי שהספק מציג אותן, מהמקלה למחמירה. ריק: הספק אינו מדווח רמה.
        levels: p.detection.httpMarkers?.levelNames ?? [],
      }));

    return reply.send({
      account: account
        ? { mode: account.mode, names: account.names, filters: account.filters }
        : { mode: data.tenant.policy, names: [], filters: [] },

      // המצב המתירני ביותר שהחשבון רשאי לבחור, כפי שנקבע בהתקנה
      floor: data.tenant.floor,

      overrides: data.rules
        .filter((r) => r.group_id !== null || r.device_id !== null)
        .map((r) => ({
          kind: r.group_id !== null ? "group" : "device",
          id: r.group_id ?? r.device_id,
          label: r.group_id !== null ? r.group_name : r.device_name,
          mode: r.mode,
          names: r.names,
          filters: r.filters,
        })),

      providers,
    });
  });

  // ---------------------------------------------------------------- שמירה

  app.put("/api/portal/v1/connection-rules", { preHandler: write }, async (request, reply) => {
    const session = request.portal!.session;
    const tenantId = session.user.tenantId;

    if (!tenantId) return reply.code(400).send({ error: "אין דייר משויך" });

    const parsed = saveBody.safeParse(request.body);

    if (!parsed.success) return reply.code(400).send({ error: "ההגדרה אינה תקינה" });

    const { scope, mode } = parsed.data;
    const names = mode === "custom" ? uniqueNames(parsed.data.names) : [];
    const filters = mode === "custom" ? parsed.data.filters : [];

    if (mode === "custom" && names.length === 0 && filters.length === 0) {
      return reply.code(400).send({
        error: "בהגדרה ידנית יש לבחור לפחות שם רשת אחד או סוג סינון אחד. "
          + "כדי לחסום כל רשת חדשה בוחרים \"מחמיר\".",
      });
    }

    // היעד שייך לחשבון הזה, ושמו לתיאור הבקשה לנאמן
    const target = await withPlatform(pool, actor(session.user.userId, "אימות היקף הגדרת החיבור"), async (tx) => {
      const tenant = await tx.query<{ floor: RuleMode }>(
        "SELECT network_policy_floor::text AS floor FROM tenants WHERE id = $1",
        [tenantId],
      );

      let label = "לכל החשבון";
      let found = true;

      if (scope.kind === "group") {
        const g = await tx.query<{ name: string }>(
          "SELECT name FROM device_groups WHERE id = $1 AND tenant_id = $2",
          [scope.id, tenantId],
        );

        found = g.rows.length > 0;
        label = `לקבוצה ${g.rows[0]?.name ?? ""}`;
      } else if (scope.kind === "device") {
        const d = await tx.query<{ name: string | null }>(
          `SELECT COALESCE(NULLIF(display_name, ''), machine_name) AS name
             FROM devices WHERE id = $1 AND tenant_id = $2`,
          [scope.id, tenantId],
        );

        found = d.rows.length > 0;
        label = `למחשב ${d.rows[0]?.name ?? ""}`;
      }

      return { floor: tenant.rows[0]?.floor ?? "lenient", label, found };
    });

    if (!target.found) return reply.code(404).send({ error: "הקבוצה או המחשב אינם קיימים בחשבון" });

    /*
     * הרצפה חלה על כל היקף, ולא רק על החשבון.
     *
     * אחרת מי שהתחייב בהתקנה לא להקל היה עוקף זאת בהגדרה מקלה
     * למחשב אחד, וזה בדיוק המחשב שהרצפה נועדה לו.
     */
    if (MODE_RANK[mode] > MODE_RANK[target.floor]) {
      return reply.code(403).send({
        error: `בהתקנה נקבע שהחשבון לא יֵקל מעבר ל"${MODE_LABEL[target.floor]}". `
          + "שינוי הרף נעשה דרך המוקד.",
      });
    }

    /*
     * כל שינוי שאינו "מחמיר" עובר בשער.
     *
     * אין דרך פשוטה להשוות שתי הגדרות ידניות ולומר איזו מקלה:
     * הוספת שם רשת מקלה, הסרת ספק מחמירה, ושינוי אחד יכול לעשות
     * את שניהם. במקום לנחש, רק המעבר לרמה המחמירה פטור.
     */
    if (mode !== "strict") {
      const what = mode === "custom"
        ? `לקבוע ${target.label} אילו רשתות מותרות: `
          + [
            names.length > 0 ? `לפי שם (${names.join(", ")})` : null,
            filters.length > 0
              ? `לפי סינון (${filters.map((f) => f.levels === null ? f.provider : `${f.provider}: ${f.levels.join("/")}`).join(", ")})`
              : null,
          ].filter(Boolean).join(", ")
        : `לקבוע ${target.label} את היחס לרשתות חדשות ל"${MODE_LABEL[mode]}"`;

      if (await trusteeGate(request, reply, what)) return reply;
    }

    await withPlatform(pool, actor(session.user.userId, "שמירת הגדרות החיבור"), async (tx) => {
      if (scope.kind === "account" && mode !== "custom") {
        // אחת משלוש הרמות: נכתבת לעמודה של החשבון, והשורה הידנית נמחקת
        await tx.query(
          "UPDATE tenants SET network_policy = $2::network_policy, updated_at = now() WHERE id = $1",
          [tenantId, mode],
        );

        await tx.query(
          "DELETE FROM connection_rules WHERE tenant_id = $1 AND group_id IS NULL AND device_id IS NULL",
          [tenantId],
        );
      } else {
        const groupId = scope.kind === "group" ? scope.id : null;
        const deviceId = scope.kind === "device" ? scope.id : null;

        const updated = await tx.query(
          `UPDATE connection_rules
              SET mode = $4, names = $5, filters = $6, updated_at = now(), updated_by = $7
            WHERE tenant_id = $1
              AND group_id  IS NOT DISTINCT FROM $2::uuid
              AND device_id IS NOT DISTINCT FROM $3::uuid`,
          [tenantId, groupId, deviceId, mode, names, JSON.stringify(filters), session.user.userId],
        );

        if ((updated.rowCount ?? 0) === 0) {
          await tx.query(
            `INSERT INTO connection_rules
               (tenant_id, group_id, device_id, mode, names, filters, updated_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [tenantId, groupId, deviceId, mode, names, JSON.stringify(filters), session.user.userId],
          );
        }
      }

      await tx.query(
        `INSERT INTO audit_log (actor_type, actor_id, action, target_type, target_id, tenant_id, payload)
         VALUES ('tenant_user', $1, 'settings.connectionRules', 'network', $2, $3, $4)`,
        [
          session.user.userId,
          scope.kind === "account" ? tenantId : scope.id,
          tenantId,
          JSON.stringify({ scope: scope.kind, mode, names, filters }),
        ],
      );
    });

    await publish(session.user.userId, request.log, tenantId);

    return reply.send({ ok: true });
  });

  // ---------------------------------------------------------------- ביטול חריגה

  /**
   * מחיקת החריגה של קבוצה או של מחשב. מכאן הם חוזרים להגדרה שמעליהם.
   *
   * עוברת בשער תמיד: חריגה מחמירה שנמחקת היא הקלה, והשרת אינו
   * מנסה לנחש מה היה מחמיר ממה.
   */
  app.delete<{ Params: { kind: string; id: string } }>(
    "/api/portal/v1/connection-rules/:kind/:id",
    { preHandler: write },
    async (request, reply) => {
      const session = request.portal!.session;
      const tenantId = session.user.tenantId;

      if (!tenantId) return reply.code(400).send({ error: "אין דייר משויך" });

      const parsed = scopeSchema.safeParse({ kind: request.params.kind, id: request.params.id });

      if (!parsed.success || parsed.data.kind === "account") {
        return reply.code(400).send({ error: "בקשה לא תקינה" });
      }

      const scope = parsed.data;

      if (await trusteeGate(request, reply,
        scope.kind === "group"
          ? "לבטל את הגדרות החיבור המיוחדות של קבוצה, כך שתחול עליה ההגדרה של החשבון"
          : "לבטל את הגדרות החיבור המיוחדות של מחשב, כך שתחול עליו ההגדרה של הקבוצה או של החשבון")) {
        return reply;
      }

      const removed = await withPlatform(pool, actor(session.user.userId, "ביטול חריגת חיבור"), async (tx) => {
        const r = await tx.query(
          `DELETE FROM connection_rules
            WHERE tenant_id = $1 AND ${scope.kind === "group" ? "group_id" : "device_id"} = $2`,
          [tenantId, scope.id],
        );

        if ((r.rowCount ?? 0) > 0) {
          await tx.query(
            `INSERT INTO audit_log (actor_type, actor_id, action, target_type, target_id, tenant_id, payload)
             VALUES ('tenant_user', $1, 'settings.connectionRules.removed', 'network', $2, $3, $4)`,
            [session.user.userId, scope.id, tenantId, JSON.stringify({ scope: scope.kind })],
          );
        }

        return (r.rowCount ?? 0) > 0;
      });

      if (!removed) return reply.code(404).send({ error: "אין הגדרה מיוחדת להיקף הזה" });

      await publish(session.user.userId, request.log, tenantId);

      return reply.send({ ok: true });
    },
  );
}

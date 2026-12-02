import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { z } from "zod";

import { withPlatform } from "../db/client.ts";
import { createGuards } from "../auth/guards.ts";
import type { Config } from "../config.ts";
import type { Signer } from "../crypto/signing.ts";
import { recomposeAll, republishBaseline } from "../policy/baseline.ts";
import {
  MAX_BLOCKLIST_DOMAINS,
  blockProblem,
  loadBlocklist,
} from "../policy/blocklist.ts";
import { normalizeDomain, splitDomainInput } from "../policy/whitelist.ts";

/**
 * ניהול הרשימה השחורה של הפלטפורמה.
 *
 * הרשאת פלטפורמה בלבד, אותה הרשאה שעורכת את ספקי הסינון: שתיהן
 * קובעות מה חל על כל מחשב בכל חשבון. ללקוח אין כאן מסלול בכלל,
 * גם לא לקריאה.
 *
 * כמו בספקים, שינוי כאן מפרסם מדיניות בסיס חתומה חדשה, ואחריה
 * מורכבות מחדש מדיניות הדיירים והמחשבים. שם ששמור בטבלה ולא נחתם
 * אינו חוסם דבר.
 */

const addBody = z.object({
  /** שם אחד או רשימה מודבקת: רווחים, פסיקים ושורות מפרידים. */
  domains: z.string().min(1).max(200_000),
  note: z.string().trim().max(200).optional(),
});

interface Deps {
  pool: pg.Pool;
  config: Config;
  signer: Signer;
}

export async function registerBlocklistRoutes(
  app: FastifyInstance,
  deps: Deps,
): Promise<void> {
  const { pool, config, signer } = deps;
  const guards = createGuards(pool, config);

  const base = [
    guards.requireSession,
    guards.requirePlatformMfa,
    guards.requirePermission("admin.providers"),
  ];

  /** פרסום הבסיס, ואז הרכבת כל מה שנגזר ממנו. */
  async function publish(): Promise<number> {
    const version = await republishBaseline(pool, signer, config.PORTAL_URL);

    await recomposeAll(pool, signer);

    return version;
  }

  app.get("/api/portal/v1/blocklist", { preHandler: base }, async (_request, reply) => {
    const rows = await loadBlocklist(pool);

    return reply.send({ domains: rows, max: MAX_BLOCKLIST_DOMAINS });
  });

  app.post("/api/portal/v1/blocklist", { preHandler: base }, async (request, reply) => {
    const parsed = addBody.safeParse(request.body);

    if (!parsed.success) return reply.code(400).send({ error: "יש להזין לפחות אתר אחד" });

    const session = request.portal!.session;
    const wanted = new Set<string>();
    const rejected: Array<{ input: string; reason: string }> = [];

    for (const raw of splitDomainInput(parsed.data.domains)) {
      const domain = normalizeDomain(raw, { stripWww: true });

      if (domain === null) {
        rejected.push({ input: raw.slice(0, 80), reason: "אינו שם אתר תקין" });
        continue;
      }

      const problem = blockProblem(domain);

      if (problem !== null) {
        rejected.push({ input: domain, reason: problem });
        continue;
      }

      wanted.add(domain);
    }

    if (wanted.size === 0) {
      return reply.code(400).send({
        error: rejected[0]?.reason ?? "לא נמצא אתר להוספה",
        rejected: rejected.slice(0, 50),
      });
    }

    const result = await withPlatform(
      pool,
      { userId: session.user.userId, reason: "הוספה לרשימה השחורה" },
      async (tx) => {
        const count = await tx.query<{ n: string }>("SELECT count(*) AS n FROM global_blocklist");

        if (Number(count.rows[0]!.n) + wanted.size > MAX_BLOCKLIST_DOMAINS) return null;

        const r = await tx.query<{ domain: string }>(
          `INSERT INTO global_blocklist (domain, note, created_by)
           SELECT d, $2, $3 FROM unnest($1::text[]) AS d
           ON CONFLICT (domain) DO NOTHING
           RETURNING domain`,
          [[...wanted], parsed.data.note ?? null, session.user.userId],
        );

        const added = r.rows.map((x) => x.domain);

        if (added.length > 0) {
          await tx.query(
            `INSERT INTO audit_log
               (actor_type, actor_id, action, target_type, target_id, tenant_id, payload)
             VALUES ('platform_user', $1, 'blocklist.added', 'blocklist', NULL, NULL, $2)`,
            [session.user.userId, JSON.stringify({ count: added.length, domains: added.slice(0, 100) })],
          );
        }

        return added;
      },
    );

    if (result === null) {
      return reply.code(400).send({
        error: `הרשימה מוגבלת ל-${MAX_BLOCKLIST_DOMAINS} אתרים.`,
      });
    }

    const policyVersion = result.length > 0 ? await publish() : null;

    return reply.send({
      added: result.length,
      existing: wanted.size - result.length,
      rejected: rejected.slice(0, 50),
      policyVersion,
    });
  });

  /**
   * הסרה מהרשימה. לצוות הפלטפורמה בלבד, לתיקון טעות.
   *
   * השם מגיע בגוף ולא בנתיב: נקודות ומקפים בנתיב נשברים אצל חלק
   * מהשרתים שבדרך.
   */
  app.post("/api/portal/v1/blocklist/remove", { preHandler: base }, async (request, reply) => {
    const parsed = z.object({ domain: z.string().min(1).max(253) }).safeParse(request.body);

    if (!parsed.success) return reply.code(400).send({ error: "בקשה לא תקינה" });

    const session = request.portal!.session;
    const domain = parsed.data.domain.trim().toLowerCase();

    const removed = await withPlatform(
      pool,
      { userId: session.user.userId, reason: "הסרה מהרשימה השחורה" },
      async (tx) => {
        const r = await tx.query("DELETE FROM global_blocklist WHERE domain = $1", [domain]);

        if ((r.rowCount ?? 0) === 0) return false;

        await tx.query(
          `INSERT INTO audit_log
             (actor_type, actor_id, action, target_type, target_id, tenant_id, payload)
           VALUES ('platform_user', $1, 'blocklist.removed', 'blocklist', NULL, NULL, $2)`,
          [session.user.userId, JSON.stringify({ domain })],
        );

        return true;
      },
    );

    if (!removed) return reply.code(404).send({ error: "האתר אינו ברשימה" });

    return reply.send({ ok: true, policyVersion: await publish() });
  });
}

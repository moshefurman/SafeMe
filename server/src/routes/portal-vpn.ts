import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { z } from "zod";

import { withPlatform, withTenant } from "../db/client.ts";
import { createGuards } from "../auth/guards.ts";
import { isPlatformRole } from "../auth/rbac.ts";
import type { ActiveSession } from "../auth/session.ts";
import { trusteeGate } from "../auth/trustee.ts";
import type { Config } from "../config.ts";
import type { Signer } from "../crypto/signing.ts";
import { composeDeviceOverlay } from "../policy/device-overlay.ts";
import {
  MAX_VPN_GATEWAYS,
  MAX_VPN_NETWORKS,
  MAX_VPN_SUFFIXES,
  hasTenantVpn,
  loadTenantVpn,
  parseVpnInput,
} from "../policy/vpn.ts";

/**
 * VPN מאושר, לכל החשבון.
 *
 * מסך אחד, שמירה אחת: שלוש הרשימות נשמרות יחד, כי הן מתארות VPN
 * אחד ואין להן משמעות בנפרד. שמירה שמוסיפה משהו היא הקלה, ועוברת
 * דרך הנאמן. שמירה שרק מסירה אינה הקלה.
 */

const NOT_READY =
  "ההגדרה הזו עוד לא זמינה בשרת. יש להריץ את מיגרציה 0056.";

const NOTE = "המחשבים יקבלו את השינוי בפעימה הבאה, בדרך כלל תוך שלוש דקות.";

const list = z.array(z.string().max(300)).max(60).default([]);

const vpnBody = z.object({ gateways: list, networks: list, dnsSuffixes: list });

const SYSTEM = {
  userId: "00000000-0000-0000-0000-000000000000",
  reason: "רישום ביומן ביקורת",
};

async function audit(
  pool: pg.Pool,
  session: ActiveSession,
  tenantId: string,
  payload: unknown,
): Promise<void> {
  await withPlatform(pool, SYSTEM, async (tx) => {
    await tx.query(
      `INSERT INTO audit_log
         (actor_type, actor_id, action, target_type, target_id, tenant_id, payload)
       VALUES ($1, $2, 'account.vpn.saved', 'device', NULL, $3, $4)`,
      [
        isPlatformRole(session.user.role) ? "platform_user" : "tenant_user",
        session.user.userId,
        tenantId,
        JSON.stringify(payload),
      ],
    );
  });
}

interface Deps {
  pool: pg.Pool;
  config: Config;
  signer: Signer;
}

export async function registerVpnRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool, config, signer } = deps;
  const guards = createGuards(pool, config);
  const base = [guards.requireSession, guards.requirePlatformMfa];

  /** ההגדרה חלה על כל מחשבי החשבון, ולכן כולם מורכבים מחדש. */
  async function republishAll(tenantId: string, publishedBy: string): Promise<void> {
    const ids = await withTenant(pool, tenantId, async (tx) => {
      const r = await tx.query<{ id: string }>(
        "SELECT id FROM devices WHERE tenant_id = $1",
        [tenantId],
      );

      return r.rows.map((row) => row.id);
    });

    for (const deviceId of ids) {
      try {
        await composeDeviceOverlay(pool, signer, { tenantId, deviceId, publishedBy });
      } catch (error) {
        app.log.error({ err: error, deviceId }, "הרכבת מדיניות אחרי שינוי ב-VPN של החשבון נכשלה.");
      }
    }
  }

  app.get(
    "/api/portal/v1/account/vpn",
    { preHandler: [...base, guards.requirePermission("devices.viewOwn")] },
    async (request, reply) => {
      const tenantId = request.portal!.session.user.tenantId;

      const limits = {
        gateways: MAX_VPN_GATEWAYS,
        networks: MAX_VPN_NETWORKS,
        dnsSuffixes: MAX_VPN_SUFFIXES,
      };

      if (!tenantId) {
        return reply.send({ available: false, gateways: [], networks: [], dnsSuffixes: [], limits });
      }

      const view = await withTenant(pool, tenantId, async (tx) => ({
        available: await hasTenantVpn(tx),
        vpn: await loadTenantVpn(tx, tenantId),
      }));

      return reply.send({ available: view.available, ...view.vpn, limits });
    },
  );

  app.post(
    "/api/portal/v1/account/vpn",
    { preHandler: [...base, guards.requirePermission("networks.approve")] },
    async (request, reply) => {
      const session = request.portal!.session;
      const tenantId = session.user.tenantId;

      if (!tenantId) return reply.code(400).send({ error: "החשבון אינו משויך לדייר" });

      const parsed = vpnBody.safeParse(request.body);

      if (!parsed.success) return reply.code(400).send({ error: "בקשה לא תקינה" });

      const { settings, rejected } = parseVpnInput(parsed.data);

      /*
       * שורה אחת שנדחתה דוחה את השמירה כולה.
       *
       * כאן, בשונה מהרשימה הלבנה, חצי שמירה מסוכנת: VPN שהשרת שלו
       * נשמר והרשת הפנימית שלו נדחתה מתחבר ואינו מגיע לשום דבר,
       * ומי שהגדיר אותו יחפש את התקלה ב-VPN.
       */
      if (rejected.length > 0) {
        return reply.code(400).send({
          error: `${rejected[0]!.input}: ${rejected[0]!.reason}`,
          rejected,
        });
      }

      if (settings.gateways.length > MAX_VPN_GATEWAYS
        || settings.networks.length > MAX_VPN_NETWORKS
        || settings.dnsSuffixes.length > MAX_VPN_SUFFIXES) {
        return reply.code(400).send({
          error: `אפשר להגדיר עד ${MAX_VPN_GATEWAYS} שרתים, ${MAX_VPN_NETWORKS} רשתות ו-${MAX_VPN_SUFFIXES} סיומות.`,
        });
      }

      const before = await withTenant(pool, tenantId, async (tx) =>
        (await hasTenantVpn(tx)) ? loadTenantVpn(tx, tenantId) : null);

      if (before === null) return reply.code(503).send({ error: NOT_READY });

      // מה שנוסף בשמירה הזו. רק תוספת היא הקלה.
      const added = [
        ...settings.gateways.filter((x) => !before.gateways.includes(x)),
        ...settings.networks.filter((x) => !before.networks.includes(x)),
        ...settings.dnsSuffixes.filter((x) => !before.dnsSuffixes.includes(x)),
      ];

      if (added.length > 0) {
        const summary = `לאשר VPN לכל מחשבי החשבון: ${added.slice(0, 8).join(", ")}`
          + (added.length > 8 ? ` ועוד ${added.length - 8}` : "");

        if (await trusteeGate(request, reply, summary)) return reply;
      }

      await withTenant(pool, tenantId, (tx) =>
        tx.query(
          `INSERT INTO tenant_vpn (tenant_id, gateways, internal_cidrs, dns_suffixes, updated_by)
           VALUES ($1, $2::text[], $3::text[], $4::text[], $5)
           ON CONFLICT (tenant_id) DO UPDATE
              SET gateways = EXCLUDED.gateways,
                  internal_cidrs = EXCLUDED.internal_cidrs,
                  dns_suffixes = EXCLUDED.dns_suffixes,
                  updated_at = now(),
                  updated_by = EXCLUDED.updated_by`,
          [tenantId, settings.gateways, settings.networks, settings.dnsSuffixes, session.user.userId],
        ));

      await republishAll(tenantId, session.user.userId);

      await audit(pool, session, tenantId, { before, after: settings });

      return reply.send({ ok: true, ...settings, note: NOTE });
    },
  );
}

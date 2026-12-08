import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { z } from "zod";

import { withPlatform, withTenant, type TxClient } from "../db/client.ts";
import { createGuards } from "../auth/guards.ts";
import type { ActiveSession } from "../auth/session.ts";
import type { Config } from "../config.ts";

/**
 * בדיקת תמונות: שלב הניסוי של מנוע הצניעות.
 *
 * המנוע עוד אינו חלק מהסינון. כאן מעלים תמונה, רואים מה המנוע היה
 * עושה איתה ולמה, ומסמנים אם התוצאה נכונה. כל בדיקה נשמרת, עם
 * התמונה: הטעויות הן מה שהמנוע מאומן עליו לפני שהוא נכנס לסינון.
 *
 * המנוע עצמו הוא שירות נפרד (Python), והשרת הזה הוא היחיד שפונה
 * אליו. הדפדפן אינו מדבר איתו ישירות, ואינו רואה את המפתח.
 */

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** תמונה אחת לוקחת למנוע שנייה עד חמש; מעבר לזה משהו תקוע. */
const ENGINE_TIMEOUT_MS = 60 * 1000;

/** ניסוי, לא שירות: די והותר לבודק, ומעט מדי בשביל להעמיס על המנוע. */
const MAX_CHECKS_PER_DAY = 300;

const NOT_READY = "בדיקת התמונות עוד לא זמינה בשרת. יש להריץ את מיגרציה 0062.";
const NOT_CONFIGURED = "בדיקת התמונות אינה מופעלת בשרת הזה.";

function missingTable(error: unknown): boolean {
  return (error as { code?: string }).code === "42P01";
}

/** סוג התמונה לפי הבתים הראשונים, ולא לפי מה שהדפדפן הצהיר. */
function sniffImage(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }

  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";

  if (bytes.length >= 6) {
    const head = bytes.subarray(0, 6).toString("latin1");

    if (head === "GIF87a" || head === "GIF89a") return "image/gif";
  }

  if (bytes.length >= 12
    && bytes.subarray(0, 4).toString("latin1") === "RIFF"
    && bytes.subarray(8, 12).toString("latin1") === "WEBP") {
    return "image/webp";
  }

  return null;
}

/** מה שהמנוע מחזיר. נבדק, כי הוא נשמר במסד ומוצג בפורטל. */
const engineResult = z.object({
  verdict: z.enum(["pass", "review", "block"]),
  score: z.number(),
  reasons: z.array(z.object({
    category: z.string(),
    score: z.number(),
    action: z.string(),
    person: z.number().nullable().optional(),
  }).passthrough()),
  persons: z.array(z.record(z.unknown())),
  timings_ms: z.record(z.number()).optional(),
});

type EngineResult = z.infer<typeof engineResult>;

const feedbackBody = z.object({
  feedback: z.enum(["correct", "wrong"]),
  note: z.string().max(1000).optional(),
});

const uuid = z.string().uuid();

interface Deps {
  pool: pg.Pool;
  config: Config;
  /** להחלפה בבדיקות. */
  fetch?: typeof fetch;
}

export async function registerModestyRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool, config } = deps;
  const doFetch = deps.fetch ?? fetch;
  const guards = createGuards(pool, config);
  const base = [guards.requireSession, guards.requirePlatformMfa, guards.requirePermission("devices.viewOwn")];

  const engineUrl = config.MODESTY_ENGINE_URL?.replace(/\/+$/, "") ?? null;
  const engineKey = config.MODESTY_ENGINE_KEY ?? null;
  const configured = engineUrl !== null && engineKey !== null;

  /** איש צוות אינו שייך לדייר, והבדיקה שלו נשמרת בלי דייר. */
  function scoped<T>(session: ActiveSession, fn: (tx: TxClient) => Promise<T>): Promise<T> {
    const tenantId = session.user.tenantId;

    return tenantId !== null
      ? withTenant(pool, tenantId, fn)
      : withPlatform(pool, { userId: session.user.userId, reason: "בדיקת תמונה במנוע הצניעות" }, fn);
  }

  app.get("/api/portal/v1/modesty/status", { preHandler: base }, async (_request, reply) =>
    reply.send({ available: configured, maxBytes: MAX_IMAGE_BYTES }));

  app.post(
    "/api/portal/v1/modesty/checks",
    { preHandler: base, bodyLimit: MAX_IMAGE_BYTES },
    async (request, reply) => {
      if (!configured) return reply.code(503).send({ error: NOT_CONFIGURED });

      const session = request.portal!.session;
      const body = request.body;

      if (!Buffer.isBuffer(body) || body.length === 0) {
        return reply.code(400).send({ error: "לא התקבלה תמונה." });
      }

      const mime = sniffImage(body);

      if (mime === null) {
        return reply.code(415).send({ error: "אפשר לבדוק רק תמונה: JPEG, PNG, WebP או GIF." });
      }

      try {
        const used = await scoped(session, async (tx) => {
          const r = await tx.query<{ n: string }>(
            `SELECT count(*) AS n FROM modesty_checks
              WHERE user_id = $1 AND created_at > now() - interval '1 day'`,
            [session.user.userId],
          );

          return Number(r.rows[0]!.n);
        });

        if (used >= MAX_CHECKS_PER_DAY) {
          return reply.code(429).send({ error: `אפשר לבדוק עד ${MAX_CHECKS_PER_DAY} תמונות ביממה.` });
        }
      } catch (error) {
        if (missingTable(error)) return reply.code(503).send({ error: NOT_READY });

        throw error;
      }

      let result: EngineResult;
      const started = Date.now();

      try {
        const response = await doFetch(`${engineUrl}/analyze`, {
          method: "POST",
          headers: { "content-type": "application/octet-stream", "x-engine-key": engineKey },
          body,
          signal: AbortSignal.timeout(ENGINE_TIMEOUT_MS),
        });

        if (response.status === 422) {
          return reply.code(415).send({ error: "לא הצלחנו לקרוא את התמונה. נסו קובץ אחר." });
        }

        if (!response.ok) throw new Error(`המנוע החזיר ${response.status}`);

        result = engineResult.parse(await response.json());
      } catch (error) {
        request.log.error({ err: error }, "בדיקת תמונה במנוע הצניעות נכשלה");

        return reply.code(502).send({ error: "מנוע הבדיקה אינו זמין כרגע. נסו שוב בעוד דקה." });
      }

      const engineMs = Date.now() - started;

      const id = await scoped(session, async (tx) => {
        const r = await tx.query<{ id: string }>(
          `INSERT INTO modesty_checks
             (tenant_id, user_id, mime, size_bytes, content, verdict, score, analysis, engine_ms)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id`,
          [
            session.user.tenantId,
            session.user.userId,
            mime,
            body.length,
            body,
            result.verdict,
            result.score,
            JSON.stringify({ reasons: result.reasons, persons: result.persons, timings_ms: result.timings_ms ?? {} }),
            engineMs,
          ],
        );

        return r.rows[0]!.id;
      });

      return reply.code(201).send({
        id,
        verdict: result.verdict,
        score: result.score,
        reasons: result.reasons.map((r) => ({
          category: r.category,
          score: r.score,
          action: r.action,
          person: r.person ?? null,
        })),
        persons: result.persons.length,
        ms: engineMs,
      });
    },
  );

  app.post(
    "/api/portal/v1/modesty/checks/:id/feedback",
    { preHandler: base },
    async (request, reply) => {
      const session = request.portal!.session;
      const id = uuid.safeParse((request.params as { id?: string }).id);
      const parsed = feedbackBody.safeParse(request.body);

      if (!id.success) return reply.code(404).send({ error: "הבדיקה לא נמצאה" });
      if (!parsed.success) return reply.code(400).send({ error: "בקשה לא תקינה" });

      const note = parsed.data.note?.trim() ?? "";

      // רק מי שהעלה את התמונה מסמן אותה
      const updated = await scoped(session, async (tx) => {
        const r = await tx.query(
          `UPDATE modesty_checks
              SET feedback = $1, feedback_note = $2, feedback_at = now()
            WHERE id = $3 AND user_id = $4`,
          [parsed.data.feedback, note === "" ? null : note, id.data, session.user.userId],
        );

        return r.rowCount ?? 0;
      });

      if (updated === 0) return reply.code(404).send({ error: "הבדיקה לא נמצאה" });

      return reply.send({ ok: true });
    },
  );
}

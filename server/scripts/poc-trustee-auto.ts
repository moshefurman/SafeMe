/**
 * נאמן שמאשר: האישור מבצע את הפעולה, ובקשה מדף החסימה מגיעה אליו ישר.
 *
 * מה שנבדק כאן הוא המסלול כולו, מהמחשב ועד הרשימה, מול מסד אמיתי:
 *
 *   · בקשה מדף החסימה יוצרת בקשה אצל הנאמן, בלי שבעל החשבון נגע.
 *   · אישור בקישור מוסיף את האתר. אין צעד נוסף.
 *   · דחייה בקישור מוחקת את הבקשה, וקישור משמש פעם אחת.
 *   · הקלה שבעל החשבון מבקש: סיסמה, נאמן, ואז מתבצעת מעצמה.
 *   · בלי נאמן, דבר לא השתנה.
 *   · הכותרת שמאפשרת לשרת לבצע בשם בעל החשבון אינה פותחת דבר מבחוץ.
 *
 * דורש מסד מקומי (server/.env). הרצה: npm run poc:trustee-auto
 */

import { randomBytes, randomUUID } from "node:crypto";

import { buildApp } from "../src/app.ts";
import { createPool, withPlatform } from "../src/db/client.ts";
import { hashEnrollToken } from "../src/auth/device-token.ts";
import { hashPassword } from "../src/auth/password.ts";
import { REPLAY_HEADER } from "../src/auth/replay.ts";
import { createSession, SESSION_COOKIE } from "../src/auth/session.ts";
import { LocalSigner } from "../src/crypto/signing.ts";
import { loadConfig } from "../src/config.ts";
import type { Mailer, Message } from "../src/notify/mailer.ts";

const SYSTEM = { userId: "00000000-0000-0000-0000-000000000000", reason: "הרצת POC" };
const PASSWORD = `poc-${randomBytes(9).toString("hex")}`;

let passed = 0;
let failed = 0;

function check(ok: boolean, name: string, detail = ""): void {
  if (ok) passed++;
  else failed++;

  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? `\n      ${detail}` : ""}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
  console.log("─".repeat(64));
}

/** אוסף את הדואר, כדי לקרוא ממנו את הקישור שהנאמן מקבל. */
class CapturingMailer implements Mailer {
  readonly name = "capture";
  readonly sent: Message[] = [];

  async send(message: Message): Promise<void> {
    this.sent.push(message);
  }
}

/** Cloudflare מבוים: הכול נקי. בדיקת התוכן עצמה נבדקת ב-poc-whitelist. */
const cleanFetch = (async (): Promise<Response> =>
  new Response(
    JSON.stringify({ Status: 0, Answer: [{ name: "x", type: 1, TTL: 60, data: "93.184.216.34" }] }),
    { status: 200, headers: { "content-type": "application/dns-json" } },
  )) as typeof fetch;

async function main(): Promise<void> {
  const config = loadConfig({
    ...process.env,
    NODE_ENV: "test",
    DEVICE_TOKEN_SECRET: process.env["DEVICE_TOKEN_SECRET"] ?? randomBytes(32).toString("hex"),
    PORTAL_URL: "https://portal.safeme-poc.example",
  });

  const pool = createPool({ connectionString: config.DATABASE_URL_APP });
  const mailer = new CapturingMailer();

  const app = await buildApp({
    config,
    pool,
    mailer,
    signer: LocalSigner.ephemeral(`poc-policy-${randomUUID().slice(0, 8)}`),
    looseningSigner: LocalSigner.ephemeral(`poc-loosening-${randomUUID().slice(0, 8)}`),
    uninstallSigner: LocalSigner.ephemeral(`poc-uninstall-${randomUUID().slice(0, 8)}`),
    updateSigner: LocalSigner.ephemeral(`poc-update-${randomUUID().slice(0, 8)}`),
    whitelistFetch: cleanFetch,
    logger: false,
  });

  const passwordHash = await hashPassword(PASSWORD);

  async function makeTenant(name: string, withTrustee: boolean) {
    const enrollToken = `ENR-${randomUUID().toUpperCase()}`;
    const ownerEmail = `owner-${randomUUID().slice(0, 8)}@example.test`;
    const trusteeEmail = `trustee-${randomUUID().slice(0, 8)}@example.test`;

    const ids = await withPlatform(pool, SYSTEM, async (tx) => {
      const t = await tx.query<{ id: string }>(
        `INSERT INTO tenants (type, name, trial_started_at, trial_ends_at)
         VALUES ('family', $1, now(), now() + interval '30 days') RETURNING id`,
        [name],
      );
      const tenantId = t.rows[0]!.id;

      const owner = await tx.query<{ id: string }>(
        `INSERT INTO users (tenant_id, email, display_name, role, password_hash)
         VALUES ($1, $2, 'הורה', 'tenant_owner', $3) RETURNING id`,
        [tenantId, ownerEmail, passwordHash],
      );

      await tx.query(
        `INSERT INTO enroll_tokens
           (tenant_id, token_hash, install_profile, enforcement_mode, policy_floor, max_uses, expires_at)
         VALUES ($1, $2, 'family_child', 'enforce', $3, 5, now() + interval '7 days')`,
        [tenantId, hashEnrollToken(enrollToken),
          JSON.stringify({ mode: "enforce", onRedAction: "lockout", minScoreForGreen: 85 })],
      );

      if (withTrustee) {
        await tx.query(
          `INSERT INTO trustees (tenant_id, name, email, verified_at, created_by)
           VALUES ($1, 'הרב כהן', $2, now(), $3)`,
          [tenantId, trusteeEmail, owner.rows[0]!.id],
        );
      }

      return { tenantId, ownerId: owner.rows[0]!.id };
    });

    return { ...ids, enrollToken, ownerEmail, trusteeEmail };
  }

  type Headers = Record<string, string>;

  async function actor(userId: string, tenantId: string): Promise<Headers> {
    const s = await createSession(pool, { id: userId, tenantId }, { mfaVerified: true });

    return { cookie: `${SESSION_COOKIE}=${s.token}`, "x-filterplus-csrf": s.csrfToken };
  }

  async function call(headers: Headers, method: "GET" | "POST" | "DELETE", url: string, payload?: unknown) {
    const r = await app.fastify.inject({
      method,
      url,
      headers,
      ...(payload === undefined ? {} : { payload: payload as object }),
    });

    let json: Record<string, unknown> = {};
    try { json = r.json() as Record<string, unknown>; } catch { /* גוף ריק */ }

    return { status: r.statusCode, json };
  }

  async function enroll(token: string, machine: string) {
    const hwid = `HWID${randomBytes(10).toString("hex").toUpperCase()}`;
    const r = await app.fastify.inject({
      method: "POST",
      url: "/api/v1/enroll",
      payload: { enrollToken: token, hwid, machineName: machine, agentVersion: "1.0.0" },
    });

    if (r.statusCode !== 200) throw new Error(`רישום נכשל: ${r.statusCode} ${r.body}`);

    const body = r.json() as { deviceId: string; deviceToken: string };

    return {
      deviceId: body.deviceId,
      auth: { authorization: `Bearer ${body.deviceToken}`, "x-filterplus-hwid": hwid } as Headers,
    };
  }

  interface View {
    domains: Array<{ domain: string }>;
    requests: Array<{ domain: string; pending?: boolean }>;
    requestsViaTrustee?: boolean;
  }

  async function view(headers: Headers, deviceId: string): Promise<View> {
    const r = await call(headers, "GET", `/api/portal/v1/devices/${deviceId}/whitelist`);

    if (r.status !== 200) throw new Error(`תצוגת הרשימה נכשלה: ${r.status} ${JSON.stringify(r.json)}`);

    return r.json as unknown as View;
  }

  const listed = (v: View, domain: string) => v.domains.some((d) => d.domain === domain);
  const asked = (v: View, domain: string) => v.requests.find((q) => q.domain === domain);

  /** הקישור שנשלח לכתובת, על אתר מסוים. הדואר האחרון קובע. */
  function linkFor(to: string, mention: string): { token: string; by?: string } | null {
    const mail = [...mailer.sent].reverse().find((m) => m.to === to && m.body.includes(mention));
    const match = mail?.body.match(/\/trustee\?token=([A-Za-z0-9_-]+)(?:&by=([0-9a-f-]{36}))?/);

    if (!match) return null;

    return match[2] ? { token: match[1]!, by: match[2] } : { token: match[1]! };
  }

  const decide = (link: { token: string; by?: string }, action: "approve" | "deny") =>
    call({}, "POST", "/api/portal/v1/trustee/link", { ...link, action });

  async function requestStatus(tenantId: string): Promise<string[]> {
    const r = await withPlatform(pool, SYSTEM, (tx) =>
      tx.query<{ status: string }>(
        "SELECT status FROM trustee_requests WHERE tenant_id = $1 ORDER BY created_at", [tenantId]));

    return r.rows.map((x) => x.status);
  }

  // ─────────────────────────────────────── מדף החסימה, ישר לנאמן
  section("1 · בקשה מדף החסימה מגיעה לנאמן");

  const a = await makeTenant("משפחה עם נאמן", true);
  const aOwner = await actor(a.ownerId, a.tenantId);
  const aDevice = await enroll(a.enrollToken, "LAPTOP-A");

  const sent = await call(aDevice.auth, "POST", "/api/v1/whitelist/requests",
    { domains: ["mail.example.org", "news.example.net"] });

  check(sent.status === 200 && sent.json["accepted"] === 2, "המחשב שלח שתי בקשות", JSON.stringify(sent.json));

  const toTrustee = mailer.sent.filter((m) => m.to === a.trusteeEmail);
  const toOwner = mailer.sent.filter((m) => m.to === a.ownerEmail);

  check(toTrustee.length === 2, "הנאמן קיבל דואר על כל אתר", `${toTrustee.length} הודעות`);
  check(toOwner.length === 0, "בעל החשבון לא קיבל דואר על הבקשה", `${toOwner.length} הודעות`);

  let v = await view(aOwner, aDevice.deviceId);

  check(v.requestsViaTrustee === true, "הפורטל יודע שהבקשות אצל הנאמן");
  check(asked(v, "mail.example.org")?.pending === true && asked(v, "news.example.net")?.pending === true,
    "ושתיהן מסומנות כממתינות לו", JSON.stringify(v.requests));
  check(!listed(v, "mail.example.org"), "האתר עדיין לא ברשימה");

  const again = await call(aDevice.auth, "POST", "/api/v1/whitelist/requests", { domains: ["mail.example.org"] });

  check(again.status === 200 && mailer.sent.filter((m) => m.to === a.trusteeEmail).length === 2,
    "בקשה חוזרת על אותו אתר אינה שולחת דואר נוסף");
  check((await requestStatus(a.tenantId)).length === 2, "ואינה יוצרת בקשה נוספת אצל הנאמן",
    (await requestStatus(a.tenantId)).join(", "));

  // ─────────────────────────────────────── אישור
  section("2 · הנאמן מאשר, והאתר נכנס מעצמו");

  const mailLink = linkFor(a.trusteeEmail, "mail.example.org");

  check(mailLink !== null, "בדואר של הנאמן יש קישור");

  const approved = await decide(mailLink!, "approve");

  check(approved.status === 200, "האישור התקבל", JSON.stringify(approved.json));
  check(String(approved.json["note"] ?? "").includes("בוצעה"), "והנאמן רואה שהפעולה בוצעה",
    String(approved.json["note"] ?? ""));

  v = await view(aOwner, aDevice.deviceId);

  check(listed(v, "mail.example.org"), "האתר ברשימה הלבנה, בלי שבעל החשבון נגע");
  check(asked(v, "mail.example.org") === undefined, "והבקשה ירדה מהמסך");
  check(asked(v, "news.example.net")?.pending === true, "הבקשה השנייה עדיין ממתינה");
  check((await requestStatus(a.tenantId)).includes("executed"), "הבקשה נרשמה כמבוצעת",
    (await requestStatus(a.tenantId)).join(", "));
  check(mailer.sent.some((m) => m.to === a.ownerEmail), "בעל החשבון קיבל דואר שהפעולה בוצעה");

  const reused = await decide(mailLink!, "approve");

  check(reused.status !== 200 || !String(reused.json["note"] ?? "").includes("בוצעה"),
    "אותו קישור אינו פועל פעם שנייה", `${reused.status} ${JSON.stringify(reused.json)}`);

  // ─────────────────────────────────────── דחייה
  section("3 · הנאמן דוחה");

  const newsLink = linkFor(a.trusteeEmail, "news.example.net");
  const denied = await decide(newsLink!, "deny");

  check(denied.status === 200, "הדחייה התקבלה", JSON.stringify(denied.json));

  v = await view(aOwner, aDevice.deviceId);

  check(!listed(v, "news.example.net"), "האתר לא נוסף");
  check(asked(v, "news.example.net") === undefined, "והבקשה ירדה מהמסך");

  // ─────────────────────────────────────── בעל החשבון דוחה בעצמו
  section("4 · בעל החשבון דוחה בקשה שכבר אצל הנאמן");

  await call(aDevice.auth, "POST", "/api/v1/whitelist/requests", { domains: ["shop.example.com"] });

  const shopLink = linkFor(a.trusteeEmail, "shop.example.com");
  const dismissed = await call(aOwner, "POST",
    `/api/portal/v1/devices/${aDevice.deviceId}/whitelist/requests/dismiss`, { domains: ["shop.example.com"] });

  check(dismissed.status === 200, "הדחייה מהפורטל התקבלה", JSON.stringify(dismissed.json));

  const late = await decide(shopLink!, "approve");

  v = await view(aOwner, aDevice.deviceId);

  check(!listed(v, "shop.example.com"), "אישור מאוחר של הנאמן כבר אינו מוסיף את האתר",
    `${late.status} ${JSON.stringify(late.json)}`);

  // ─────────────────────────────────────── הקלה שבעל החשבון מבקש
  section("5 · בעל החשבון מבקש: סיסמה, נאמן, ומתבצע מעצמו");

  const addUrl = `/api/portal/v1/devices/${aDevice.deviceId}/whitelist/domains`;
  const addBody = { domains: ["bank.example.org"], source: "manual" };

  const first = await call(aOwner, "POST", addUrl, addBody);

  check(first.status === 403 && first.json["passwordRequired"] === true, "קודם נדרשת סיסמה",
    `${first.status} ${JSON.stringify(first.json)}`);

  const wrong = await call(aOwner, "POST", "/api/portal/v1/auth/unlock", { password: "not-the-password" });

  check(wrong.status !== 200, "סיסמה שגויה נדחית", String(wrong.status));

  const unlocked = await call(aOwner, "POST", "/api/portal/v1/auth/unlock", { password: PASSWORD });

  check(unlocked.status === 200, "הסיסמה הנכונה מתקבלת", JSON.stringify(unlocked.json));

  const second = await call(aOwner, "POST", addUrl, addBody);

  check(second.status === 409 && second.json["trusteePending"] === true, "אחריה הבקשה נשלחת לנאמן",
    `${second.status} ${JSON.stringify(second.json)}`);
  check(!listed(await view(aOwner, aDevice.deviceId), "bank.example.org"), "והאתר עדיין לא ברשימה");

  const bankLink = linkFor(a.trusteeEmail, "bank.example.org");

  check(bankLink !== null, "הנאמן קיבל קישור");

  const ok = await decide(bankLink!, "approve");

  check(ok.status === 200 && String(ok.json["note"] ?? "").includes("בוצעה"), "הנאמן אישר",
    JSON.stringify(ok.json));
  check(listed(await view(aOwner, aDevice.deviceId), "bank.example.org"),
    "האתר ברשימה, בלי שבעל החשבון חזר על הפעולה");

  // פעולה אחרת, שאינה רשימה לבנה, כדי לוודא שהביצוע אינו מיוחד לה
  const toggle = await call(aOwner, "POST", `/api/portal/v1/devices/${aDevice.deviceId}/whitelist`, { enabled: true });
  const on = await call(aOwner, "POST", `/api/portal/v1/devices/${aDevice.deviceId}/whitelist`, { enabled: false });

  console.log(`      הפעלה: ${toggle.status} · כיבוי: ${on.status} ${JSON.stringify(on.json).slice(0, 120)}`);

  if (on.status === 409) {
    const offMail = [...mailer.sent].reverse().find((m) => m.to === a.trusteeEmail);
    const m = offMail?.body.match(/\/trustee\?token=([A-Za-z0-9_-]+)(?:&by=([0-9a-f-]{36}))?/);
    const off = await decide(m![2] ? { token: m![1]!, by: m![2] } : { token: m![1]! }, "approve");
    const state = await call(aOwner, "GET", `/api/portal/v1/devices/${aDevice.deviceId}/whitelist`);

    check(off.status === 200 && state.json["enabled"] === false,
      "גם כיבוי הרשימה מתבצע מעצמו אחרי האישור", `${off.status} ${JSON.stringify(off.json)}`);
  }

  // ─────────────────────────────────────── בלי נאמן
  section("6 · חשבון בלי נאמן נשאר כפי שהיה");

  const b = await makeTenant("משפחה בלי נאמן", false);
  const bOwner = await actor(b.ownerId, b.tenantId);
  const bDevice = await enroll(b.enrollToken, "LAPTOP-B");
  const before = mailer.sent.length;

  await call(bDevice.auth, "POST", "/api/v1/whitelist/requests", { domains: ["wiki.example.org"] });

  v = await view(bOwner, bDevice.deviceId);

  check(v.requestsViaTrustee !== true && asked(v, "wiki.example.org")?.pending !== true,
    "הבקשה מחכה לבעל החשבון", JSON.stringify(v.requests));
  check((await requestStatus(b.tenantId)).length === 0, "ולא נוצרה בקשה לנאמן");
  console.log(`      דואר שנשלח על הבקשה: ${mailer.sent.length - before}`);

  await call(bOwner, "POST", "/api/portal/v1/auth/unlock", { password: PASSWORD });

  const direct = await call(bOwner, "POST",
    `/api/portal/v1/devices/${bDevice.deviceId}/whitelist/domains`, { domains: ["wiki.example.org"], source: "manual" });

  check(direct.status === 200 && listed(await view(bOwner, bDevice.deviceId), "wiki.example.org"),
    "אישור שלו מוסיף את האתר מיד", `${direct.status} ${JSON.stringify(direct.json).slice(0, 160)}`);

  // ─────────────────────────────────────── הכותרת מבחוץ
  section("7 · הכותרת הפנימית אינה פותחת דבר מבחוץ");

  for (const value of ["", "x", randomBytes(32).toString("base64url"), a.ownerId]) {
    const r = await call({ [REPLAY_HEADER]: value }, "POST", addUrl, { domains: ["evil.example.org"], source: "manual" });

    check(r.status === 401, `ערך מומצא (${value.length} תווים) נדחה`, String(r.status));
  }

  check(!listed(await view(aOwner, aDevice.deviceId), "evil.example.org"), "ושום אתר לא נוסף");

  await app.close();
  await pool.end();
}

main()
  .then(() => {
    console.log("");
    console.log("═".repeat(64));
    console.log(`עברו ${passed} · נכשלו ${failed}`);
    console.log("═".repeat(64));
    process.exit(failed === 0 ? 0 : 1);
  })
  .catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });

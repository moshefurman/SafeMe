import type pg from "pg";

/**
 * VPN מאושר לחשבון.
 *
 * שלושה דברים שמנהל החשבון מגדיר, ושהמדיניות פותחת: שרתי ה-VPN,
 * הרשתות הפנימיות שמאחוריהם, וסיומות השמות הפנימיים.
 *
 * הם נכנסים למדיניות דרך alwaysAllow, שהסוכן כבר מכיר:
 *
 *   שרת VPN (שם או כתובת) ורשת פנימית — כתובות שתמיד פתוחות, בכל
 *   פורט ובכל פרוטוקול, מעל חסימות הפורטים והתוכנות. כך נפתח גם
 *   OpenVPN או IPsec, שחסומים בדרך כלל לפי תוכנה ולפי פורט, אבל רק
 *   אל השרת שאושר.
 *
 *   סיומת שמות — שם שהסוכן פותר דרך שרתי ה-DNS של המחשב, ובהם זה
 *   של ה-VPN, במקום דרך שרת השמות של הרשימה הלבנה. פתרון השם אינו
 *   פותח שום כתובת; הכתובת הפנימית נפתחת משום שהיא ברשת שאושרה.
 *
 * הרשימה הלבנה ממשיכה לחול על כל השאר, גם כשכל הגלישה עוברת בתוך
 * ה-VPN: היא חוסמת לפי כתובת היעד, ולא לפי המתאם.
 */

export interface VpnSettings {
  gateways: string[];
  networks: string[];
  dnsSuffixes: string[];
}

export const NO_VPN: VpnSettings = { gateways: [], networks: [], dnsSuffixes: [] };

export const MAX_VPN_GATEWAYS = 10;
export const MAX_VPN_NETWORKS = 20;
export const MAX_VPN_SUFFIXES = 20;

let ready = false;
let checkedAt = 0;

/** האם טבלת ה-VPN (0056) קיימת. "קיימת" נשמר לתמיד, "חסרה" נבדק שוב אחרי חצי דקה. */
export async function hasTenantVpn(tx: { query: pg.ClientBase["query"] }): Promise<boolean> {
  if (ready) return true;
  if (Date.now() - checkedAt < 30_000) return false;

  const r = await tx.query("SELECT 1 WHERE to_regclass('tenant_vpn') IS NOT NULL");

  ready = r.rows.length > 0;
  checkedAt = Date.now();

  return ready;
}

/** ההגדרות של החשבון. ריקות גם כשהטבלה עוד אינה קיימת. */
export async function loadTenantVpn(
  tx: { query: pg.ClientBase["query"] },
  tenantId: string,
): Promise<VpnSettings> {
  if (!(await hasTenantVpn(tx))) return NO_VPN;

  const r = await tx.query<{
    gateways: string[];
    internal_cidrs: string[];
    dns_suffixes: string[];
  }>(
    "SELECT gateways, internal_cidrs, dns_suffixes FROM tenant_vpn WHERE tenant_id = $1",
    [tenantId],
  );

  const row = r.rows[0];

  if (!row) return NO_VPN;

  return { gateways: row.gateways, networks: row.internal_cidrs, dnsSuffixes: row.dns_suffixes };
}

export function vpnIsEmpty(vpn: VpnSettings): boolean {
  return vpn.gateways.length === 0 && vpn.networks.length === 0 && vpn.dnsSuffixes.length === 0;
}

// ---------------------------------------------------------------- נרמול

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

function parseIpv4(text: string): number | null {
  const parts = text.split(".");

  if (parts.length !== 4) return null;

  let value = 0;

  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;

    const n = Number(part);

    if (n > 255) return null;

    value = value * 256 + n;
  }

  return value;
}

function formatIpv4(value: number): string {
  return [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");
}

/**
 * שרת VPN: שם מארח או כתובת IPv4.
 *
 * מה שמדביקים הוא בדרך כלל מה שכתוב בתוכנת ה-VPN, כולל פורט
 * ולפעמים כולל https://. הפורט והנתיב מוסרים: ההיתר הוא לכתובת
 * כולה, כי VPN אחד משתמש בכמה פורטים ופרוטוקולים.
 */
export function normalizeGateway(raw: string): string | null {
  let text = raw.trim().toLowerCase();

  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  text = text.split(/[/?#]/)[0] ?? "";
  text = text.replace(/:\d{1,5}$/, "");
  text = text.replace(/\.+$/, "");

  if (text === "") return null;

  const ip = parseIpv4(text);

  if (ip !== null) {
    // 0.0.0.0, לולאה מקומית ושידור אינם שרת.
    if (ip === 0 || Math.floor(ip / 2 ** 24) === 127 || ip === 0xffffffff) return null;

    return formatIpv4(ip);
  }

  // מה שנראה כמו כתובת ואינו כתובת תקינה אינו שם מארח.
  if (/^[\d.]+$/.test(text)) return null;

  return text.length <= 253 && HOST.test(text) ? text : null;
}

/** הטווחים הפרטיים. רק בתוכם רשת פנימית יכולה לשבת. */
const PRIVATE: ReadonlyArray<{ base: number; prefix: number }> = [
  { base: parseIpv4("10.0.0.0")!, prefix: 8 },
  { base: parseIpv4("172.16.0.0")!, prefix: 12 },
  { base: parseIpv4("192.168.0.0")!, prefix: 16 },
  { base: parseIpv4("100.64.0.0")!, prefix: 10 }, // CGNAT: כתובות של Tailscale ודומיו
];

function networkOf(address: number, prefix: number): number {
  const size = 2 ** (32 - prefix);

  return Math.floor(address / size) * size;
}

/**
 * רשת פנימית, בכתיב CIDR. כתובת בלי אורך תחילית היא מחשב אחד.
 *
 * רק טווח פרטי, ורק כזה שמוכל כולו בטווח פרטי. זה מה שמונע מההגדרה
 * הזו להפוך לעקיפה: 0.0.0.0/0, או כל טווח ציבורי, היה פותח את
 * האינטרנט בכל פורט, מעל הרשימה הלבנה.
 *
 * הכתובת מעוגלת לתחילת הרשת: 10.1.2.3/8 נשמר כ-10.0.0.0/8.
 */
export function normalizeNetwork(raw: string): string | null {
  const text = raw.trim();
  const [addressText, prefixText, extra] = text.split("/");

  if (extra !== undefined || addressText === undefined) return null;

  const address = parseIpv4(addressText);

  if (address === null) return null;

  let prefix = 32;

  if (prefixText !== undefined) {
    if (!/^\d{1,2}$/.test(prefixText)) return null;

    prefix = Number(prefixText);

    if (prefix > 32) return null;
  }

  const network = networkOf(address, prefix);

  const inside = PRIVATE.some((range) =>
    prefix >= range.prefix && networkOf(network, range.prefix) === range.base);

  return inside ? `${formatIpv4(network)}/${prefix}` : null;
}

/** סיומת של שמות פנימיים: office.local, corp.example.co.il. לפחות שתי תוויות. */
export function normalizeSuffix(raw: string): string | null {
  const text = raw.trim().toLowerCase().replace(/^\*?\.+/, "").replace(/\.+$/, "");

  return text.length <= 253 && HOST.test(text) ? text : null;
}

export interface VpnInput {
  gateways: readonly string[];
  networks: readonly string[];
  dnsSuffixes: readonly string[];
}

export interface VpnParseResult {
  settings: VpnSettings;
  /** מה שנדחה, כפי שהוקלד, עם הסיבה. */
  rejected: Array<{ input: string; reason: string }>;
}

/** מנרמל את כל הקלט, מסיר כפילויות, ומפריד את מה שנדחה. */
export function parseVpnInput(input: VpnInput): VpnParseResult {
  const rejected: VpnParseResult["rejected"] = [];

  const collect = (
    values: readonly string[],
    normalize: (raw: string) => string | null,
    reason: string,
  ): string[] => {
    const out = new Set<string>();

    for (const raw of values) {
      if (raw.trim() === "") continue;

      const value = normalize(raw);

      if (value === null) rejected.push({ input: raw.trim(), reason });
      else out.add(value);
    }

    return [...out];
  };

  return {
    settings: {
      gateways: collect(input.gateways, normalizeGateway,
        "כתובת שרת לא תקינה. צריך שם מארח או כתובת IP."),
      networks: collect(input.networks, normalizeNetwork,
        "רק רשת פרטית מתקבלת: בתוך 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 או 100.64.0.0/10."),
      dnsSuffixes: collect(input.dnsSuffixes, normalizeSuffix,
        "סיומת לא תקינה. לדוגמה: office.local"),
    },
    rejected,
  };
}

/**
 * מה שנכנס ל-alwaysAllow במדיניות.
 *
 * hosts: שמות שהסוכן פותר בעצמו ופותח את כתובתם (שרת VPN בשם),
 * ושמות שהוא רק פותר דרך שרתי המחשב (סיומות פנימיות).
 * ips: כתובות וטווחים שפתוחים תמיד.
 */
export function vpnAlwaysAllow(vpn: VpnSettings): { hosts: string[]; ips: string[] } {
  const hosts: string[] = [];
  const ips: string[] = [];

  for (const gateway of vpn.gateways) {
    if (parseIpv4(gateway) !== null) ips.push(`${gateway}/32`);
    else hosts.push(gateway);
  }

  return {
    hosts: [...hosts, ...vpn.dnsSuffixes],
    ips: [...ips, ...vpn.networks],
  };
}

import type pg from "pg";
import { z } from "zod";

/**
 * הגדרות החיבור: לאילו רשתות המחשב רשאי להתחבר.
 *
 * ארבע רמות. שלוש הוותיקות (מחמיר, מאוזן, מקל) נשארות כמו שהן, ולצידן
 * "הגדרה ידנית" שבה בעל החשבון קובע בעצמו מה מותר:
 *
 *   לפי שם      רשת ששמה ברשימה
 *   לפי סינון   רשת שעוברת דרך ספק סינון שנבחר, וברמה שנבחרה
 *
 * רשת שעונה על אחד מהשניים מותרת. רשת שאינה עונה ממתינה לאישור,
 * בדיוק כמו ברמה המחמירה: ההגדרה הידנית אומרת מה מותר מראש, ואינה
 * מבטלת את האפשרות לאשר רשת מסוימת ביד.
 *
 * ההיקף: החשבון קובע את ברירת המחדל, וקבוצה או מחשב יכולים לחרוג
 * ממנה. הקובע הוא הספציפי ביותר: מחשב, אחריו הקבוצה, אחריה החשבון.
 *
 * ---
 *
 * מה ההגדרה הידנית אינה משנה, ובכוונה.
 *
 * חסימה ואישור מפורשים של רשת מסוימת עדיין גוברים על הכול. נקודה
 * חמה ודאית מטלפון עדיין נחסמת כשלא זוהה בה סינון, והרשימה השחורה
 * עדיין חלה. ההגדרה הידנית מחליפה רק את השלב האחרון, "מה עושים עם
 * רשת חדשה שאף אחד לא אמר עליה דבר".
 *
 * ושם רשת אינו זהות. כל אחד יכול לקרוא לנקודה החמה בטלפון שלו בשם
 * של הרשת במשרד. היתר לפי שם מתאים לרשת שסומכים על מי שנמצא
 * בטווח שלה; מי שצריך ודאות מאשר את הרשת עצמה, שמזוהה לפי הנתב.
 */

export type RuleMode = "strict" | "balanced" | "lenient" | "custom";

export interface FilterPermit {
  /** מפתח הספק, כפי שהסוכן מדווח אותו: netfree, rimon, etrog. */
  provider: string;

  /**
   * הרמות המותרות, בשמות שהספק מציג. null: כל רמה, כולל רמה שלא
   * נקראה.
   */
  levels: string[] | null;
}

export interface CustomRules {
  names: string[];
  filters: FilterPermit[];
}

export interface EffectiveRule {
  mode: RuleMode;

  /** מלא רק כש-mode הוא custom. */
  custom: CustomRules | null;

  /** מאיפה ההגדרה הגיעה. */
  source: "device" | "group" | "account";
}

export const filterPermitSchema = z.object({
  provider: z.string().trim().min(1).max(40).regex(/^[a-z0-9_-]+$/),
  levels: z.array(z.string().trim().min(1).max(64)).max(30).nullable(),
});

export const customRulesSchema = z.object({
  names: z.array(z.string().trim().min(1).max(64)).max(100),
  filters: z.array(filterPermitSchema).max(40),
});

/** מחמיר 1, ידני ומאוזן 2, מקל 3. מספר גבוה יותר מתיר יותר. */
export const MODE_RANK: Record<RuleMode, number> = {
  strict: 1,

  /*
   * ידני מדורג כמאוזן, לצורך הרצפה.
   *
   * בשמות הוא מתיר יותר ממחמיר, ולכן אינו מדורג כמחמיר: חשבון
   * שהתחייב בהתקנה ל"כל רשת חדשה נחסמת" אינו יכול לעבור להגדרה
   * ידנית בלי המוקד.
   *
   * פתוח: הדירוג נקבע כשמאוזן התיר כל ספק סינון, וידני רק את מי
   * שנבחר, כך שידני מעולם לא התיר יותר ממאוזן. מאז מאוזן דורש אותו
   * ספק ואותה רמה כמו רשת שכבר אושרה (ראו sameFiltering), ולכן
   * ידני יכול להתיר רשת שמאוזן היה משאיר בהמתנה. המעבר ממאוזן
   * לידני עדיין אינו נחשב הקלה.
   */
  custom: 2,
  balanced: 2,
  lenient: 3,
};

export const MODE_LABEL: Record<RuleMode, string> = {
  strict: "מחמיר",
  balanced: "מאוזן",
  lenient: "מקל",
  custom: "הגדרה ידנית",
};

/** השוואת שמות רשת: בלי רווחים בקצוות ובלי הבדלי רישיות. */
function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export interface CustomMatch {
  by: "name" | "filter";
  reason: string;
}

/**
 * האם הרשת עונה על ההגדרה הידנית.
 *
 * רמה שלא נקראה אינה עונה על היתר שמגביל רמות. הסוכן קורא את
 * הרמה מדף החסימה של הספק, והקריאה לא תמיד מצליחה; "לא ידוע"
 * אינו "גבוהה". מי שרוצה שהרשת תעבור גם כשהרמה לא נקראה בוחר את
 * הספק בלי להגביל רמות.
 */
export function matchCustom(
  rules: CustomRules,
  network: { ssid: string | null; provider: string | null; level: string | null },
): CustomMatch | null {
  const ssid = network.ssid?.trim() ?? "";

  if (ssid !== "" && rules.names.some((name) => sameName(name, ssid))) {
    return { by: "name", reason: `הרשת "${ssid}" מותרת לפי שמה.` };
  }

  const provider = network.provider?.trim().toLowerCase() ?? "";

  if (provider === "") return null;

  for (const permit of rules.filters) {
    if (permit.provider.toLowerCase() !== provider) continue;

    if (permit.levels === null) {
      return { by: "filter", reason: `רשת מסוננת דרך ${provider}, מותרת לפי הגדרות החיבור.` };
    }

    const level = network.level?.trim() ?? "";

    if (level !== "" && permit.levels.some((l) => sameName(l, level))) {
      return {
        by: "filter",
        reason: `רשת מסוננת דרך ${provider} ברמה "${level}", מותרת לפי הגדרות החיבור.`,
      };
    }
  }

  return null;
}

interface RuleRow {
  mode: RuleMode;
  names: string[];
  filters: FilterPermit[];
  group_id: string | null;
  device_id: string | null;
}

function toEffective(row: RuleRow, source: EffectiveRule["source"]): EffectiveRule {
  return {
    mode: row.mode,
    custom: row.mode === "custom" ? { names: row.names, filters: row.filters } : null,
    source,
  };
}

/**
 * ההגדרה שחלה על מחשב: שלו, של הקבוצה שלו, או של החשבון.
 *
 * tenantPolicy היא אחת משלוש הרמות הוותיקות, מ-tenants.network_policy.
 * היא ברירת המחדל כשאין שורה שגוברת עליה.
 *
 * טבלה חסרה (שרת שעלה לפני 0049) מחזירה את ברירת המחדל, ואינה
 * מפילה את הפעימה: ההכרעה על הרשת היא חלק מכל פעימה של כל מחשב.
 */
export async function effectiveRule(
  tx: { query: pg.ClientBase["query"] },
  tenantId: string,
  deviceId: string,
  tenantPolicy: Exclude<RuleMode, "custom">,
): Promise<EffectiveRule> {
  const fallback: EffectiveRule = { mode: tenantPolicy, custom: null, source: "account" };

  let rows: RuleRow[];

  try {
    await tx.query("SAVEPOINT connection_rules");

    const r = await tx.query<RuleRow>(
      `SELECT c.mode, c.names, c.filters, c.group_id, c.device_id
         FROM connection_rules c
        WHERE c.tenant_id = $1
          AND (c.device_id = $2
               OR c.group_id = (SELECT d.group_id FROM devices d WHERE d.id = $2)
               OR (c.device_id IS NULL AND c.group_id IS NULL))`,
      [tenantId, deviceId],
    );

    await tx.query("RELEASE SAVEPOINT connection_rules");

    rows = r.rows;
  } catch (error) {
    await tx.query("ROLLBACK TO SAVEPOINT connection_rules").catch(() => undefined);

    if ((error as { code?: string }).code === "42P01") return fallback;

    throw error;
  }

  const device = rows.find((row) => row.device_id !== null);

  if (device) return toEffective(device, "device");

  const group = rows.find((row) => row.group_id !== null);

  if (group) return toEffective(group, "group");

  const account = rows.find((row) => row.device_id === null && row.group_id === null);

  return account ? toEffective(account, "account") : fallback;
}

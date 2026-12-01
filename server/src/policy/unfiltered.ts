import type pg from "pg";

import type { TxClient } from "../db/client.ts";

import { withTenant } from "../db/client.ts";

/**
 * חסימת חיבור לא מסונן: מה שבעל החשבון בחר למחשב.
 *
 * דרישות המינימום (policy_floor) נחתמות בהתקנה, וברירת המחדל שלהן
 * היא תצפית: חיבור לא מסונן מדווח ואינו נחסם. ההגדרה הזו מחמירה
 * מעליהן. כשהיא דלוקה, המדיניות שמורכבת למחשב נושאת מצב אכיפה
 * ונעילה במצב אדום, והסוכן מקבל אותה משום שהיא מחמירה מהרצפה.
 *
 * הכלל כמו בשאר ההגדרות: למחשב שיש לו בחירה משלו היא הקובעת,
 * ובלעדיה חלה בחירת הקבוצה.
 */
export interface UnfilteredBlock {
  /** הבחירה של המחשב עצמו. null = לפי הקבוצה. */
  own: boolean | null;

  /** הבחירה של הקבוצה. null = המחשב אינו בקבוצה. */
  group: boolean | null;

  /** מה שחל בפועל. */
  effective: boolean;

  /** false כשמיגרציה 0058 עוד לא הורצה. */
  available: boolean;
}

export const NO_UNFILTERED_BLOCK: UnfilteredBlock = {
  own: null,
  group: null,
  effective: false,
  available: false,
};

export function effectiveBlock(own: boolean | null, group: boolean | null): boolean {
  return own ?? group ?? false;
}

export async function loadUnfilteredBlock(
  tx: TxClient,
  deviceId: string,
): Promise<UnfilteredBlock | null> {
  const r = await tx.query<{ own: boolean | null; grp: boolean | null }>(
    `SELECT d.block_unfiltered AS own, g.block_unfiltered AS grp
       FROM devices d
       LEFT JOIN device_groups g ON g.id = d.group_id
      WHERE d.id = $1`,
    [deviceId],
  );

  const row = r.rows[0];

  if (!row) return null;

  return {
    own: row.own,
    group: row.grp,
    effective: effectiveBlock(row.own, row.grp),
    available: true,
  };
}

/**
 * כמו loadUnfilteredBlock, ובלי ליפול כשהעמודות עוד אינן קיימות.
 *
 * המיגרציות מורצות ביד, ולכן הקוד עלול לעלות לפני 0058. בלי הענף
 * הזה כל הרכבת מדיניות הייתה נכשלת עד שהמיגרציה תורץ. בטרנזקציה
 * משלו, כי שאילתה שנכשלה מבטלת את כל מה שסביבה.
 */
export async function loadUnfilteredBlockTolerant(
  pool: pg.Pool,
  tenantId: string,
  deviceId: string,
): Promise<UnfilteredBlock> {
  try {
    return (await withTenant(pool, tenantId, (tx) => loadUnfilteredBlock(tx, deviceId)))
      ?? NO_UNFILTERED_BLOCK;
  } catch (error) {
    if ((error as { code?: string }).code !== "42703") throw error;

    return NO_UNFILTERED_BLOCK;
  }
}

/**
 * חלונות זמן שבהם המחשב חסום.
 *
 * המנגנון קיים בסוכן מזמן — ScheduleRule עם ימים ושעות, ובודק
 * האכיפה שמכריע לפיו. מה שלא היה הוא דרך להגדיר אותו.
 *
 * החלונות נשמרים בטבלה, והמדיניות החתומה **נגזרת** מהם ומתפרסמת
 * מחדש בכל שינוי. כלומר הטבלה היא הכוונה של ההורה, והמדיניות היא
 * תוצר שאפשר לבנות מחדש ממנה בכל רגע.
 */

import type pg from "pg";

/** יום בשבוע לפי DayOfWeek של .NET: 0 ראשון עד 6 שבת. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface ScheduleRow {
  id: string;
  days: number[];
  from_time: string;
  to_time: string;
  label: string | null;
  enabled: boolean;
}

/** הצורה שהסוכן מצפה לה ב-PolicyBundle.Enforcement.Schedules. */
export interface ScheduleRule {
  id: string;
  days: number[];
  from: string;
  to: string;
  action: "BlockAll";
}

/**
 * חותך שניות מהשעה.
 *
 * PostgreSQL מחזיר time כ-"22:00:00", והסוכן מפרש HH:mm. השניות
 * אינן מזיקות ל-TimeSpan.TryParse, אבל הן מופיעות בכל מקום שבו
 * הכלל מוצג — ושעה שכתובה אחרת בשני מסכים נראית כמו שתי שעות.
 */
export function toHourMinute(value: string): string {
  return value.slice(0, 5);
}

/**
 * ממיר שורות לכללים שהסוכן מבין.
 *
 * חלונות מושבתים אינם מומרים כלל. השארתם עם דגל הייתה מחייבת את
 * הסוכן להכיר מושג נוסף, וסוכן ישן היה מתעלם מהדגל וחוסם.
 */
export function toRules(rows: readonly ScheduleRow[]): ScheduleRule[] {
  return rows
    .filter((row) => row.enabled)
    .map((row) => ({
      id: row.id,
      days: row.days,
      from: toHourMinute(row.from_time),
      to: toHourMinute(row.to_time),
      action: "BlockAll" as const,
    }));
}

export async function loadSchedules(
  tx: { query: pg.ClientBase["query"] },
  deviceId: string,
): Promise<ScheduleRow[]> {
  const r = await tx.query<ScheduleRow>(
    `SELECT id, days, from_time::text, to_time::text, label, enabled
       FROM device_schedules
      WHERE device_id = $1
      ORDER BY from_time`,
    [deviceId],
  );

  return r.rows;
}

export async function loadGroupSchedules(
  tx: { query: pg.ClientBase["query"] },
  groupId: string,
): Promise<ScheduleRow[]> {
  const r = await tx.query<ScheduleRow>(
    `SELECT id, days, from_time::text, to_time::text, label, enabled
       FROM group_schedules
      WHERE group_id = $1
      ORDER BY from_time`,
    [groupId],
  );

  return r.rows;
}

/*
 * שעות החסימה של כל החשבון (מיגרציה 0054).
 *
 * המיגרציות מורצות ביד, ולכן הקוד עשוי לעלות לפני הטבלה. הבדיקה
 * היא שאילתה שאינה נכשלת, כי שאילתה שנכשלה מבטלת את כל הטרנזקציה
 * שסביבה. "קיימת" נשמר לתמיד; "חסרה" נבדק שוב אחרי חצי דקה.
 */
let tenantReady = false;
let tenantCheckedAt = 0;

export async function hasTenantSchedules(
  tx: { query: pg.ClientBase["query"] },
): Promise<boolean> {
  if (tenantReady) return true;
  if (Date.now() - tenantCheckedAt < 30_000) return false;

  const r = await tx.query("SELECT 1 WHERE to_regclass('tenant_schedules') IS NOT NULL");

  tenantReady = r.rows.length > 0;
  tenantCheckedAt = Date.now();

  return tenantReady;
}

/** שעות החסימה של כל החשבון. ריק גם כשהטבלה עוד אינה קיימת. */
export async function loadTenantSchedules(
  tx: { query: pg.ClientBase["query"] },
  tenantId: string,
): Promise<ScheduleRow[]> {
  if (!(await hasTenantSchedules(tx))) return [];

  const r = await tx.query<ScheduleRow>(
    `SELECT id, days, from_time::text, to_time::text, label, enabled
       FROM tenant_schedules
      WHERE tenant_id = $1
      ORDER BY from_time`,
    [tenantId],
  );

  return r.rows;
}

const DAY_NAMES = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

/**
 * מנסח חלון בשפה שהורה קורא.
 *
 * החלון עשוי לחצות חצות — "22:00 עד 06:00" — וזה מבלבל כשקוראים
 * אותו כטווח רגיל. הניסוח אומר זאת במפורש במקום להשאיר את הקורא
 * להסיק.
 */
export function describeSchedule(row: ScheduleRow): string {
  const days = row.days.length === 0
    ? "כל יום"
    : row.days.length === 7
      ? "כל יום"
      : row.days.map((d) => DAY_NAMES[d] ?? "?").join(", ");

  const from = toHourMinute(row.from_time);
  const to = toHourMinute(row.to_time);

  const crosses = from > to;

  return crosses
    ? `${days}, מ-${from} עד ${to} למחרת`
    : `${days}, מ-${from} עד ${to}`;
}

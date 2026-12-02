import type pg from "pg";

import { withPlatform } from "../db/client.ts";
import { isPublicSuffix, whitelistSystemDomains } from "./whitelist.ts";

/**
 * הרשימה השחורה של הפלטפורמה.
 *
 * רשימה אחת לכל המערכת: שמות שחסומים תמיד, בכל מחשב שהסוכן מותקן
 * בו ובכל מצב, כולל רשימה לבנה שהשם נמצא בה. היא אינה שייכת לחשבון:
 * לקוח אינו רואה אותה, אינו מוסיף לה ואינו מסיר ממנה. רק צוות
 * הפלטפורמה עורך אותה.
 *
 * היא נחתמת לתוך מדיניות הבסיס (baseline.ts), ולכן מגיעה לכל מחשב
 * במשיכת המדיניות הרגילה, ולכל דייר ומחשב דרך ההרכבה מעל הבסיס.
 */

/** תקרה. הרשימה נכנסת לכל חבילת מדיניות, ולכן היא אינה מאגר סיווג. */
export const MAX_BLOCKLIST_DOMAINS = 5000;

const SYSTEM = { userId: "system", reason: "קריאת הרשימה השחורה" };

/**
 * שמות שהסוכן עצמו תלוי בהם, ולכן אסור לחסום אותם.
 *
 * חסימה של אחד מהם אינה חוסמת אתר, היא מנתקת את המחשב מהשרת או
 * שוברת את הבדיקות שלו: הוא לא היה מקבל עוד מדיניות, כולל זו
 * שמסירה את הטעות. המארחים של ספקי הסינון אינם כאן, כי הם משתנים
 * במאגר; הסוכן פותר אותם דרך היתר משלו.
 */
const AGENT_DOMAINS = [
  "api.ipify.org", "checkip.amazonaws.com", "ifconfig.me", "ipinfo.io",
  "github.com", "githubusercontent.com",
];

export interface BlocklistRow {
  domain: string;
  note: string | null;
  created_at: Date;
}

let warnedMissing = false;

/**
 * הרשימה, ממוינת. ריקה כשהטבלה (0060) עוד לא קיימת.
 *
 * המיגרציות מורצות ביד והקוד עולה לפניהן. בלי הענף הזה פרסום
 * הבסיס היה נכשל בעליית השרת, ואיתו כל שאר המדיניות.
 */
export async function loadBlocklist(pool: pg.Pool): Promise<BlocklistRow[]> {
  try {
    return await withPlatform(pool, SYSTEM, async (tx) => {
      const r = await tx.query<BlocklistRow>(
        "SELECT domain, note, created_at FROM global_blocklist ORDER BY domain",
      );

      return r.rows;
    });
  } catch (error) {
    if ((error as { code?: string }).code !== "42P01") throw error;

    if (!warnedMissing) {
      warnedMissing = true;
      console.error(
        "  ✗ טבלת הרשימה השחורה חסרה. יש להריץ את מיגרציה 0060.\n" +
        "    עד אז המדיניות מתפרסמת בלי רשימה שחורה.",
      );
    }

    return [];
  }
}

export async function loadBlocklistDomains(pool: pg.Pool): Promise<string[]> {
  return (await loadBlocklist(pool)).map((r) => r.domain);
}

/**
 * למה אסור לחסום את השם, או null כשמותר.
 *
 * רשומה חוסמת את עצמה ואת כל מה שמתחתיה. לכן נדחית גם רשומה שהיא
 * אב של שם מוגן ("co.il" הייתה חוסמת את filterplus.co.il), וגם
 * סיומת ציבורית, שהייתה חוסמת מדינה שלמה בהקלדה אחת.
 */
export function blockProblem(domain: string): string | null {
  if (isPublicSuffix(domain)) {
    return `"${domain}" היא סיומת של מדינה או תחום שלם, ולא אתר.`;
  }

  const guarded = [...whitelistSystemDomains(), ...AGENT_DOMAINS];

  for (const name of guarded) {
    if (name === domain || name.endsWith(`.${domain}`) || domain.endsWith(`.${name}`)) {
      return `אי אפשר לחסום את "${domain}": Filter+‎ עצמו תלוי ב-${name}.`;
    }
  }

  return null;
}

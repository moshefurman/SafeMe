import { createHash } from "node:crypto";

import { findBlock, type BlockMatch, type BlockRule } from "./blocklist.ts";
import { matchCustom, type CustomRules } from "./rules.ts";
import {
  classifyHotspot,
  normalizeMac,
  type HotspotVerdict,
  type NetworkFingerprint,
} from "./hotspot.ts";

/**
 * מה לעשות עם הרשת שהמחשב מחובר אליה.
 *
 * העיקרון זהה לשאר המוצר: רשת חדשה אינה מאושרת, ולהתיר צריך פעולה
 * מפורשת. מה שמייחד את הרשתות הוא דרגת ביניים שהגיונית — רשת חדשה
 * שכבר עוברת דרך ספק סינון מאושר אינה סיכון, וחסימתה רק מרגילה את
 * ההורה לאשר בלי לקרוא.
 */

export type NetworkPolicy = "strict" | "balanced" | "lenient";
export type NetworkApproval = "pending" | "approved" | "blocked";

export type NetworkAction = "allow" | "block" | "await_approval";

export interface NetworkDecision {
  action: NetworkAction;
  /** האם לרשום את הרשת כמאושרת אוטומטית. */
  autoApprove: boolean;
  /** האם ההורה צריך לקבל התראה. */
  notify: boolean;
  reason: string;
  hotspot: HotspotVerdict;

  /** הכלל שגרם לחסימה, אם כלל גרם לה. */
  blockedBy?: BlockMatch | null;
}

export interface NetworkContext extends NetworkFingerprint {
  policy: NetworkPolicy;
  /** מה שידוע על הרשת מקודם. null אם היא חדשה. */
  approval: NetworkApproval | null;
  /** ספק הסינון שזוהה, אם זוהה. */
  detectedProvider?: string | null;

  /** כללי החסימה של הדייר. */
  blockRules?: readonly BlockRule[];

  /** האם הרשת פתוחה, בלי הצפנה. */
  isOpen?: boolean | null;

  /**
   * ספק האינטרנט שנצפה כרגע — מזהה ASN, לא שם.
   *
   * null פירושו שלא הצלחנו לקרוא, ולא שאין ספק. ההבחנה קריטית:
   * הקריאה יוצאת לרשת ונכשלת בדיוק כשהרשת חסומה.
   */
  isp?: string | null;

  /** הספק שעבורו ניתן האישור. null ברשת שלא אושרה, או שאושרה לפני שהשדה היה קיים. */
  approvedIsp?: string | null;

  /**
   * הגדרה ידנית של רשתות מותרות, כשהיא חלה על המחשב. ראו rules.ts.
   *
   * כשהיא קיימת היא מחליפה את שלב המדיניות: רשת חדשה שעונה עליה
   * מותרת, ורשת שאינה עונה ממתינה לאישור.
   */
  custom?: CustomRules | null;

  /** רמת הסינון כפי שהספק מדווח, כשהסוכן קרא אותה. */
  filterLevel?: string | null;
}

/**
 * טביעת אצבע יציבה לרשת.
 *
 * כתובת החומרה של השער היא הבסיס: היא מזהה את הנתב הפיזי, ואינה
 * משתנה כשמישהו משנה את שם הרשת. כשהיא אינה זמינה — או כשהיא
 * מוגרלת ולכן חסרת ערך לזיהוי — נופלים לשם ולשער.
 *
 * הערך מגובב כדי שיהיה באורך קבוע ושלא יחשוף את מבנה הרשת בכתובת
 * או ביומן.
 */
export function fingerprintOf(network: NetworkFingerprint): string {
  const mac = network.gatewayMac ? normalizeMac(network.gatewayMac) : null;

  const material = mac !== null
    ? `mac:${mac}`
    : `net:${(network.ssid ?? "").trim().toLowerCase()}|${(network.gatewayIp ?? "").trim()}`;

  return createHash("sha256").update(material, "utf8").digest("hex").slice(0, 32);
}

/**
 * מכריע מה לעשות.
 *
 * סדר הבדיקות הוא הכלל, והוא מסודר מהספציפי לכללי:
 *
 *   1. חסימה מפורשת של ההורה — גוברת על הכול
 *   2. אישור מפורש של ההורה — גובר על כל היסק
 *   3. נקודה חמה ודאית — לרשת שלא הוכרעה במפורש
 *   4. הרשימה השחורה
 *   5. המדיניות
 *
 * שתי ההחלטות המפורשות ראשונות, כי הן נאמרו על רשת מסוימת בידי מי
 * שמוסמך לומר. כל השאר הוא ניחוש טוב יותר או פחות.
 */
export function decideNetwork(context: NetworkContext): NetworkDecision {
  const hotspot = classifyHotspot(context);

  // ---- 1. חסימה מפורשת ----
  //
  // ההורה חסם את הרשת הזו במפורש. שום שיקול אחר לא גובר על זה.
  if (context.approval === "blocked") {
    return {
      action: "block",
      autoApprove: false,
      notify: false,
      reason: "הרשת נחסמה על ידי מנהל החשבון.",
      hotspot,
    };
  }

  /*
   * ---- 3. רשת מאושרת ----
   *
   * לפני כללי הרשימה השחורה, ובכוונה.
   *
   * אישור מפורש של רשת מסוימת הוא פעולה ספציפית יותר מכלל
   * שנכתב על קטגוריה. הורה שאישר את הרשת בבית סבתא אחרי שכלל
   * "כל רשת לא מסוננת" חסם אותה — התכוון לחריג, ולא לכך שהכלל
   * יבטל את האישור שלו בפעימה הבאה.
   *
   * מה שההורה כן צריך לדעת הוא שהאישור סותר כלל קיים, וזה נאמר
   * לו במסך האישור.
   */
  if (context.approval === "approved") {
    /*
     * האישור ניתן לצירוף: הרשת והספק שמאחוריה.
     *
     * הנתב הוא אותו נתב, השם אותו שם, וכתובת החומרה זהה — ולכן
     * טביעת האצבע אינה משתנה כשמחליפים את הקו שמאחוריו. מי שהחליף
     * קו מסונן בקו פתוח לא נגע בשום דבר שהמערכת ידעה להסתכל עליו,
     * והאישור הישן היה ממשיך לכסות אותו.
     *
     * הספק אינו נכנס לטביעת האצבע עצמה בכוונה. טביעת האצבע היא
     * זהות הנתב הפיזי, וההיסטוריה שלו נשמרת סביבה; קריאת הספק
     * יוצאת לרשת ונכשלת לפעמים, ומזהה שמשתנה עם כל כישלון קריאה
     * היה מפצל את ההיסטוריה ומייצר רשתות רפאים.
     *
     * ולכן גם התנאי כאן דורש ידיעה חיובית. ספק לא ידוע משאיר את
     * האישור בתוקף: אחרת מחשב שנחסם היה מאבד את אישור הרשת
     * בדיוק כשאין לו דרך לקרוא, וננעל בלי מוצא.
     */
    const approvedIsp = context.approvedIsp?.trim();
    const currentIsp = context.isp?.trim();

    if (approvedIsp && currentIsp && approvedIsp !== currentIsp) {
      return {
        action: "await_approval",
        autoApprove: false,
        notify: true,
        reason: "הרשת מאושרת, אך ספק האינטרנט שמאחוריה התחלף. ממתינה לאישור מחדש.",
        hotspot,
      };
    }

    return {
      action: "allow",
      autoApprove: false,
      notify: false,
      reason: "רשת מאושרת.",
      hotspot,
    };
  }

  /*
   * ---- נקודה חמה ודאית ----
   *
   * אחרי בדיקת האישור, ולא לפניה.
   *
   * קודם היא נחסמה "בכל המדיניות, גם אם אושרה בעבר" — וזה הפך את
   * כפתור האישור לשקר. ההורה אישר את הרשת, ראה אותה ממשיכה להופיע
   * כחסומה, ולא הייתה לו שום דרך לצאת מהמצב.
   *
   * הסיווג הוא ניחוש שמבוסס על שם רשת, טווח כתובות וקידומת חומרה —
   * ושלושתם ניתנים לשינוי ומייצרים טעויות. אישור מפורש הוא החלטה
   * מאומתת של ההורה על רשת מסוימת, והוא ספציפי יותר מכל היסק.
   * מערכת שמבטלת החלטה מפורשת בגלל היסק מלמדת שאין טעם להחליט.
   *
   * ותנאי שני: רק כשלא זוהה ספק סינון.
   *
   * כל הסיבה לחסום נקודה חמה היא ההנחה שהיא עוקפת את הסינון. כשהסוכן
   * זיהה בפועל שהתעבורה עוברת דרך ספק מאושר, ההנחה הופרכה על הרשת
   * הזו — והחסימה נשארה בלי נימוק. זה בדיוק מה שקרה: רשת שזוהתה
   * כרימון נחסמה כאילו היא לא מסוננת.
   *
   * מה שנשמר: נקודה חמה שלא הוכח לגביה סינון עדיין נחסמת בכל
   * מדיניות, וההורה מקבל התראה גם כשהיא מסוננת.
   */
  if (hotspot.confidence === "certain" && !isFiltered(context.detectedProvider)) {
    return {
      action: "block",
      autoApprove: false,
      notify: true,
      reason: hotspot.summary,
      hotspot,
    };
  }

  // ---- 4. הרשימה השחורה ----
  //
  // חלה גם על רשת שטרם נראתה. זה כל מה שהיא מוסיפה מעל חסימה
  // ידנית, וזה מה שמאפשר לחסום לפני החיבור ולא אחריו.
  const blocked = findBlock(
    {
      ssid: context.ssid ?? null,
      gatewayIp: context.gatewayIp ?? null,
      hotspot: hotspot.confidence,
      detectedProvider: context.detectedProvider ?? null,
      isOpen: context.isOpen ?? null,
    },
    context.blockRules ?? [],
  );

  if (blocked !== null) {
    return {
      action: "block",
      autoApprove: false,
      notify: true,
      reason: blocked.reason,
      hotspot,
      blockedBy: blocked,
    };
  }

  /*
   * ---- 5א. הגדרה ידנית ----
   *
   * במקום המדיניות, ולא לפניה: כל מה שלמעלה (חסימה ואישור מפורשים,
   * נקודה חמה, הרשימה השחורה) חל באותה מידה, וההגדרה הידנית עונה
   * רק על השאלה שהמדיניות עונה עליה. מה עושים עם רשת חדשה.
   *
   * רשת שעונה נרשמת כמאושרת, כמו ברמה המאוזנת. מכאן והלאה היא
   * רשת מוכרת, והחלפת ספק האינטרנט שמאחוריה שוללת את האישור כמו
   * בכל רשת מאושרת.
   */
  if (context.custom) {
    const match = matchCustom(context.custom, {
      ssid: context.ssid ?? null,
      provider: context.detectedProvider ?? null,
      level: context.filterLevel ?? null,
    });

    if (match !== null) {
      return {
        action: "allow",
        autoApprove: true,
        notify: true,
        reason: match.reason,
        hotspot,
      };
    }

    return {
      action: "await_approval",
      autoApprove: false,
      notify: true,
      reason: "רשת חדשה שאינה עומדת בהגדרות החיבור של החשבון. ממתינה לאישור.",
      hotspot,
    };
  }

  // ---- 5. רשת חדשה, לפי המדיניות ----

  const filtered = isFiltered(context.detectedProvider);

  if (context.policy === "lenient") {
    return {
      action: "allow",
      autoApprove: false,
      notify: true,
      reason: filtered
        ? `רשת חדשה, מסוננת דרך ${context.detectedProvider}. מותרת לפי ההגדרה.`
        : "רשת חדשה שאינה מסוננת. מותרת לפי ההגדרה, ונשלחה התראה.",
      hotspot,
    };
  }

  if (context.policy === "balanced" && filtered) {
    return {
      action: "allow",
      autoApprove: true,
      notify: true,
      reason: `רשת חדשה, מסוננת דרך ${context.detectedProvider}. אושרה אוטומטית.`,
      hotspot,
    };
  }

  // strict, או balanced עם רשת שאינה מסוננת
  return {
    action: "await_approval",
    autoApprove: false,
    notify: true,
    reason: filtered
      ? "רשת חדשה. ממתינה לאישור מנהל החשבון."
      : "רשת חדשה שאינה עוברת דרך ספק סינון מאושר. ממתינה לאישור.",
    hotspot,
  };
}

/**
 * האם הרשת עוברת דרך ספק סינון.
 *
 * הערך מגיע מהסוכן, שקבע אותו מארבעה וקטורי זיהוי בלתי תלויים.
 * ריק פירושו שלא זוהה ספק — ולא שאין ספק.
 */
function isFiltered(provider: string | null | undefined): boolean {
  return typeof provider === "string" && provider.trim() !== "";
}

/** נוסח לתצוגה ולהתראה. */
export function describeDecision(decision: NetworkDecision, ssid?: string | null): string {
  const name = ssid?.trim() ? `"${ssid.trim()}"` : "רשת ללא שם";

  switch (decision.action) {
    case "block":
      return `${name} נחסמה. ${decision.reason}`;

    case "await_approval":
      return `${name} ממתינה לאישורך. ${decision.reason}`;

    default:
      return `${name}: ${decision.reason}`;
  }
}

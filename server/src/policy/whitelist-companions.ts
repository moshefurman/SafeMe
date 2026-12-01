/**
 * כתובות נלוות של אתרים מוכרים.
 *
 * אתר גדול נטען מכמה שמות מתחם: הדף מאחד, והתוכן עצמו מאחרים.
 * מי שמוסיף youtube.com לרשימה הלבנה מצפה שיוטיוב יעבוד, ומקבל דף
 * שנפתח ואינו מנגן דבר, כי השמע והווידאו מגיעים מ-googlevideo.com.
 * נמדד בשטח, והמסקנה של מי שרואה את זה היא שהמוצר שבור.
 *
 * כאן רשומים האתרים הנפוצים והשמות שבלעדיהם הם אינם עובדים. כשאחד
 * מהם נוסף לרשימה, השמות הנלווים נוספים איתו, והתשובה אומרת אילו
 * ולמה. הם עוברים את אותה בדיקת תוכן כמו כל שם אחר.
 *
 * הרשימה אינה מתיימרת להיות שלמה. היא מכסה את מה שנדרש כדי שהאתר
 * ייטען ויעבוד; שירותים צדדיים (פרסום, מדידה, הטמעות) אינם כאן,
 * והדרך לאסוף אותם נשארת הלמידה.
 *
 * שם נלווה נשאר ברשימה גם כשהאתר הראשי מוסר: הוא עשוי לשרת אתר
 * אחר שעדיין מאושר, ואין דרך לדעת שלא.
 */

export interface SiteBundle {
  /** השם שמוצג בהודעה. */
  name: string;
  /** שמות המתחם שמפעילים את החבילה: הם עצמם, וכל מה שתחתיהם. */
  sites: readonly string[];
  /** מה שנוסף איתם. */
  companions: readonly string[];
}

const GOOGLE_COMMON = ["gstatic.com", "googleusercontent.com"] as const;

export const SITE_BUNDLES: readonly SiteBundle[] = [
  {
    name: "יוטיוב",
    sites: ["youtube.com", "youtu.be"],
    companions: [
      "youtube.com", "googlevideo.com", "ytimg.com", "ggpht.com",
      "youtubei.googleapis.com", "gstatic.com",
    ],
  },
  {
    name: "Gmail",
    sites: ["gmail.com", "mail.google.com"],
    companions: ["mail.google.com", "accounts.google.com", ...GOOGLE_COMMON],
  },
  {
    name: "Google",
    sites: ["google.com", "google.co.il"],
    companions: [...GOOGLE_COMMON],
  },
  {
    name: "WhatsApp",
    sites: ["whatsapp.com"],
    companions: ["whatsapp.net"],
  },
  {
    name: "Microsoft 365",
    sites: ["office.com", "outlook.com", "office365.com", "sharepoint.com", "live.com"],
    companions: [
      "office.com", "office.net", "office365.com", "microsoftonline.com",
      "live.com", "msauth.net", "msftauth.net",
    ],
  },
  {
    name: "ChatGPT",
    sites: ["chatgpt.com"],
    companions: ["openai.com", "oaistatic.com", "oaiusercontent.com"],
  },
  {
    name: "Claude",
    sites: ["claude.ai"],
    companions: ["anthropic.com"],
  },
  {
    name: "ויקיפדיה",
    sites: ["wikipedia.org"],
    companions: ["wikimedia.org"],
  },
  {
    name: "Facebook",
    sites: ["facebook.com"],
    companions: ["fbcdn.net", "fbsbx.com"],
  },
  {
    name: "Instagram",
    sites: ["instagram.com"],
    companions: ["cdninstagram.com", "fbcdn.net"],
  },
  {
    name: "X (טוויטר)",
    sites: ["x.com", "twitter.com"],
    companions: ["x.com", "twitter.com", "twimg.com"],
  },
  {
    name: "LinkedIn",
    sites: ["linkedin.com"],
    companions: ["licdn.com"],
  },
  {
    name: "GitHub",
    sites: ["github.com"],
    companions: ["githubusercontent.com", "githubassets.com"],
  },
  {
    name: "Dropbox",
    sites: ["dropbox.com"],
    companions: ["dropboxstatic.com", "dropboxusercontent.com"],
  },
  {
    name: "Spotify",
    sites: ["spotify.com"],
    companions: ["scdn.co", "spotifycdn.com"],
  },
  {
    name: "Amazon",
    sites: ["amazon.com"],
    companions: ["media-amazon.com", "ssl-images-amazon.com"],
  },
  {
    name: "ynet",
    sites: ["ynet.co.il"],
    companions: ["yit.co.il"],
  },
];

function under(domain: string, parent: string): boolean {
  return domain === parent || domain.endsWith(`.${parent}`);
}

/** האם שם מכוסה באחת הקבוצות: הוא עצמו רשום בה, או אב שלו. */
export function coveredByAny(domain: string, ...sets: ReadonlySet<string>[]): boolean {
  const labels = domain.split(".");

  for (let i = 0; i < labels.length - 1; i++) {
    const candidate = labels.slice(i).join(".");

    if (sets.some((set) => set.has(candidate))) return true;
  }

  return false;
}

export interface CompanionPlan {
  /** השם הנלווה שיתווסף. */
  domain: string;
  /** שם האתר שבגללו הוא נוסף, כפי שיוצג. */
  site: string;
}

/**
 * אילו שמות נלווים להוסיף, בהינתן מה שמתווסף עכשיו.
 *
 * `adding` הוא כל מה שהבקשה מזכירה, גם שם שכבר ברשימה: מי שמוסיף
 * שוב את youtube.com אחרי שגילה שהוא אינו מנגן צריך לקבל את השמות
 * החסרים. `covered` אומר אם שם כבר מכוסה, ברשימה או בבקשה עצמה;
 * שם מכוסה אינו נוסף שוב.
 */
export function planCompanions(
  adding: readonly string[],
  covered: (domain: string) => boolean,
): CompanionPlan[] {
  const plan: CompanionPlan[] = [];
  const taken = new Set<string>();

  for (const bundle of SITE_BUNDLES) {
    if (!adding.some((d) => bundle.sites.some((site) => under(d, site)))) continue;

    for (const companion of bundle.companions) {
      if (taken.has(companion) || covered(companion)) continue;

      taken.add(companion);
      plan.push({ domain: companion, site: bundle.name });
    }
  }

  return plan;
}

export interface CompanionReport {
  site: string;
  added: string[];
}

/** מקבץ את מה שנוסף בפועל לפי האתר, להצגה. */
export function reportCompanions(
  plan: readonly CompanionPlan[],
  added: ReadonlySet<string>,
): CompanionReport[] {
  const bySite = new Map<string, string[]>();

  for (const item of plan) {
    if (!added.has(item.domain)) continue;

    const list = bySite.get(item.site) ?? [];

    list.push(item.domain);
    bySite.set(item.site, list);
  }

  return [...bySite.entries()].map(([site, list]) => ({ site, added: list }));
}

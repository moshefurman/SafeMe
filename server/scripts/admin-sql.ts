/**
 * מדפיס פקודת SQL שיוצרת מנהל מערכת, להרצה ישירה במסד.
 *
 * למי שמעדיף להריץ ב-SQL Editor ולא לחבר את המחשב למסד. הסקריפט
 * הזה אינו מתחבר לשום דבר: הוא מגריל סיסמה, מגבב אותה באותו אופן
 * שהשרת מגבב, ומדפיס את הסיסמה ואת הפקודה.
 *
 * הגיבוב חייב להיעשות כאן ולא ב-SQL. הסיסמה נשמרת כ-scrypt
 * בפרמטרים שהשרת מצפה להם, ואין במסד פונקציה שמייצרת אותו.
 *
 * שימוש:
 *   node scripts/admin-sql.ts --email you@example.com --name "השם שלך"
 *   node scripts/admin-sql.ts --email you@example.com --reset-password
 *
 * החשבון נוצר במצב invited, כמו ב-create-admin.ts: המסד אינו מרשה
 * חשבון צוות פעיל בלי אימות דו-שלבי, והוא נרשם בכניסה הראשונה.
 */

import { randomBytes } from "node:crypto";

import { hashPassword } from "../src/auth/password.ts";

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);

  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1]! : null;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** מחרוזת בתוך SQL: גרש בודד מוכפל. */
const quote = (value: string): string => `'${value.replace(/'/g, "''")}'`;

async function main(): Promise<void> {
  const email = (arg("email") ?? fail("חסר --email")).trim().toLowerCase();

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(`כתובת לא תקינה: ${email}`);

  const name = arg("name") ?? "מנהל מערכת";
  const password = randomBytes(15).toString("base64url");
  const hash = await hashPassword(password);
  const reset = process.argv.includes("--reset-password");

  const sql = reset
    ? [
        "-- איפוס סיסמה של מנהל מערכת. האימות הדו-שלבי אינו משתנה.",
        "UPDATE users",
        `   SET password_hash = ${quote(hash)}`,
        ` WHERE email = ${quote(email)}`,
        "   AND role = 'platform_admin';",
        "",
        "-- מנתק הפעלות פתוחות, כדי שסיסמה ישנה לא תמשיך לעבוד בדפדפן אחר.",
        "UPDATE sessions SET revoked_at = now()",
        ` WHERE user_id = (SELECT id FROM users WHERE email = ${quote(email)})`,
        "   AND revoked_at IS NULL;",
      ]
    : [
        "-- יצירת מנהל מערכת. נכשל אם הכתובת כבר רשומה, כלקוח או כצוות.",
        "INSERT INTO users (tenant_id, email, password_hash, display_name, role, status)",
        `VALUES (NULL, ${quote(email)}, ${quote(hash)}, ${quote(name)}, 'platform_admin', 'invited');`,
        "",
        "-- בדיקה: אמורה לחזור שורה אחת.",
        `SELECT email, role, status FROM users WHERE email = ${quote(email)};`,
      ];

  console.log("");
  console.log(`  אימייל : ${email}`);
  console.log(`  סיסמה  : ${password}`);
  console.log("");
  console.log("  הסיסמה מוצגת פעם אחת בלבד. יש להעתיק אותה עכשיו.");
  console.log("  להדביק ולהריץ ב-SQL Editor את מה שבין הקווים:");
  console.log("");
  console.log("-".repeat(72));
  console.log(sql.join("\n"));
  console.log("-".repeat(72));
  console.log("");
}

await main();

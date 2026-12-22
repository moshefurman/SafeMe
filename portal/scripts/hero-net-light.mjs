/*
 * גוזר את תמונת הרקע של המסך הראשי לתצוגה הבהירה.
 *
 * public/hero-net.svg צויר לרקע כהה: קווים ונקודות בתכלת בהיר, שעל
 * רקע בהיר כמעט אינם נראים. כאן אותו ציור בדיוק, עם הגוונים מוחלפים
 * בכהים יותר. הגאומטריה אינה משתנה, ולכן הפעימות של HeroPulse יושבות
 * על הקווים בשתי התצוגות.
 *
 * להריץ מחדש אחרי כל שינוי ב-hero-net.svg:  node scripts/hero-net-light.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";

const SWAP = {
  // נקודות וקווי הרשת
  "#bfe3ff": "#2f6fb2",
  "#7fc0f5": "#3a7cc0",
  "#6fb2ee": "#2a6cb0",
  "#9ccdf7": "#4a8acb",
  // הטורקיז של הלוגו, מוכהה כמו --brand בתצוגה הבהירה
  "#72d3da": "#0b7780",
  // העיגול שמאחורי כל סמל: צבע הרקע של הדף
  "#0b1626": "#f2f4f7",
  // ההילה הכחולה שמאחורי הגלובוס
  "#2e78d6": "#1c64a8",
  "#16407a": "#5c97d1",
};

const source = readFileSync(new URL("../public/hero-net.svg", import.meta.url), "utf8");

const light = source.replace(/#[0-9a-f]{6}\b/gi, (hex) => SWAP[hex.toLowerCase()] ?? hex);

writeFileSync(new URL("../public/hero-net-light.svg", import.meta.url), light);
console.log("public/hero-net-light.svg");

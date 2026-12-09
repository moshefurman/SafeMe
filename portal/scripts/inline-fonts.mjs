/**
 * מטמיע את הגדרות הגופנים בתוך כל דף HTML שב-dist.
 *
 * fonts.css הוא קובץ קטן שחוסם את הציור הראשון ודורש בקשה משלו.
 * המקור נשאר public/fonts/fonts.css, ובפיתוח הדפים טוענים אותו
 * כרגיל; רק בבנייה התגית מוחלפת בתוכן עצמו.
 *
 * נכשל בקול: דף שהתגית לא נמצאה בו מפיל את הבנייה.
 */
import { readFile, writeFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";

const DIST = resolve("dist");
const LINK = '<link rel="stylesheet" href="/fonts/fonts.css" />';

const css = (await readFile(resolve(DIST, "fonts/fonts.css"), "utf8"))
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\s+/g, " ")
  .replace(/\s*([{};:,])\s*/g, "$1")
  .trim();

if (!css.includes("@font-face")) throw new Error("inline-fonts: fonts.css ריק");

const pages = (await readdir(DIST)).filter((name) => name.endsWith(".html"));

for (const name of pages) {
  const path = resolve(DIST, name);
  const html = await readFile(path, "utf8");

  if (!html.includes(LINK)) throw new Error(`inline-fonts: התגית לא נמצאה ב-${name}`);

  await writeFile(path, html.replace(LINK, () => `<style>${css}</style>`));
}

console.log(`inline-fonts: הוטמע ב-${pages.length} דפים`);

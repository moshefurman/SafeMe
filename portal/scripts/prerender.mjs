/**
 * שותל את דף הבית המרונדר בתוך dist/index.html.
 *
 * רץ בסוף `npm run build`, אחרי שתי בניות של Vite: הרגילה (dist),
 * ובניית SSR של src/prerender.tsx אל node_modules/.prerender.
 *
 * נכשל בקול ולא בשקט: אם הסימון חסר או שהתוצאה ריקה, הבנייה נופלת.
 * דף בית שחזר להיות שלד ריק לא נראה בדפדפן, ורק סורקים מרגישים בו.
 */
import { readFile, writeFile, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const SSR_DIR = resolve("node_modules/.prerender");
const INDEX = resolve("dist/index.html");
const MARKER = '<div id="root"></div>';

const { renderLanding } = await import(pathToFileURL(resolve(SSR_DIR, "prerender.js")).href);

const markup = renderLanding();
const html = await readFile(INDEX, "utf8");

if (!html.includes(MARKER)) {
  throw new Error(`prerender: ${MARKER} לא נמצא ב-dist/index.html`);
}

if (!markup.includes("lp-hero") || markup.length < 5000) {
  throw new Error("prerender: דף הבית יצא ריק או חלקי");
}

await writeFile(
  INDEX,
  html.replace(MARKER, () => `<div id="root"><div id="prerendered">${markup}</div></div>`),
);

await rm(SSR_DIR, { recursive: true, force: true });

console.log(`prerender: ${markup.length} תווים נשתלו ב-dist/index.html`);

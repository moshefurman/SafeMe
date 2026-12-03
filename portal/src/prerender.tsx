import { renderToStaticMarkup } from "react-dom/server";
import { Landing } from "./screens/Landing";

/**
 * דף הבית כ-HTML, לזמן הבנייה.
 *
 * בלי זה index.html הוא שלד ריק, וכל הטקסט השיווקי נוצר רק בדפדפן.
 * Google מריץ JavaScript ומסתדר, אבל סורקים של כלי בינה מלאכותית
 * (ChatGPT ודומיו) קוראים את ה-HTML כמו שהוא, ומצאו בדף הבית רק
 * כותרת. את המוצר הם תיארו מתוך חנות Chrome וממדיניות הפרטיות.
 *
 * scripts/prerender.mjs קורא לפונקציה הזו אחרי הבנייה ושותל את
 * התוצאה בתוך ‎#root. בדפדפן React מחליף אותה בציור הראשון; היא
 * נראית זהה, כי זה אותו רכיב ואותו CSS.
 */
export function renderLanding(): string {
  const noop = () => undefined;

  return renderToStaticMarkup(
    <>
      <a className="skip-link" href="#main">דילוג לתוכן</a>
      <Landing onStart={noop} onLogin={noop} />
    </>,
  );
}

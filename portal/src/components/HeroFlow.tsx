import { useEffect, useRef } from "react";

import { motionReduced } from "./A11yMenu";

/**
 * הרקע של המסך הראשי: האינטרנט מימין, המחשב משמאל, והסינון באמצע.
 *
 * מימין מסתובב לאט גלובוס של קווים דקים, הרשת. משמאל עומד מחשב
 * נייד. ביניהם שני מסלולים קשתיים, אחד מעל התוכן ואחד מתחתיו, ובראש
 * כל קשת, באמצע המסך, יושב המגן של הלוגו. לאורך הקשתות נעים אתרים:
 * חלונות דפדפן קטנים, ובכל אחד שם של סוג אתר. "הימורים", "VPN"
 * ו"פרסומות" נעצרים לפני המגן, נמחקים בקו ונמוגים. "חדשות", "בנק"
 * ו"לימודים" עוברים דרכו, מחליפים גוון, וממשיכים אל המחשב. אתר
 * שהגיע נפתח על מסך המחשב במלואו, ונשאר שם עד שמגיע הבא אחריו.
 * התוויות הן סוגים ולא שמות של אתרים אמיתיים.
 *
 * המסלולים קשתיים כי אמצע המסך תפוס: שם הכותרת והכרטיסים, וחלון
 * שעובר מאחורי טקסט מפריע לקרוא אותו. הקשת עוברת ברצועה הפנויה
 * שמעל הכותרת וברצועה שמתחת לכפתור, והמיקום שלה נמדד מהתוכן עצמו.
 *
 * כשאין בצדדים מקום לגלובוס ולמחשב (מסך צר, טלפון) נשארות רק
 * הנקודות השקטות שברקע.
 *
 * מצויר על canvas ולא כקובץ הנפשה: קובץ היה שוקל הרבה, נמתח לא טוב
 * בין מסך רחב לצר, ואי אפשר לעצור אותו. כאן הציור נעצר כשהמסך
 * הראשי אינו נראה, וכשהתנועה כבויה (בהעדפת המערכת או בתפריט
 * הנגישות) מוצגת תמונה אחת עומדת.
 *
 * קישוט בלבד: אין בו מידע, ולכן הוא מוסתר מקורא מסך.
 */

/** נקודת רקע שקטה, שנעה לאט מימין לשמאל. */
interface Dot {
  x: number;
  y: number;
  speed: number;
  size: number;
  glow: number;
}

/** אתר שנע לאורך קשת, מהגלובוס אל המחשב. */
interface Site {
  label: string;
  blocked: boolean;
  /** 0 בגלובוס, חצי במגן, 1 במחשב. */
  t: number;
  /** 0 עד 1: כמה נמוג אחרי שנעצר. */
  gone: number;
}

interface Lane {
  /** הגובה של ראש הקשת. */
  apex: number;
  sites: Site[];
}

const PASSING = [
  "חדשות", "בנק", "דואר", "מפות", "מסמכים", "לימודים", "קניות", "שירותי ממשל", "מזג אוויר",
  "בריאות", "תחבורה", "ספרים", "עבודה", "מוזיקה", "ספורט",
];

const STOPPED = ["הימורים", "VPN", "פרוקסי", "פרסומות", "תוכן פוגעני"];

/** המגן של הלוגו, בתיבה של 24 על 24. */
const SHIELD_PATH = "M12 1 21 5v6c0 5.5-3.8 10.5-9 12-5.2-1.5-9-6.5-9-12V5Z";

const BLUE = "150, 196, 240";
const AQUA = "114, 211, 218";
const GREY = "160, 172, 190";

/** המרחק בין אתר לאתר באותה קשת, ביחידות של המסלול. */
const SPACING = 0.15;

/** כמה מהמסלול עוברים בשנייה. */
const SPEED = 0.034;

export function HeroFlow(): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");

    if (!canvas || !ctx) return;

    const shield = new Path2D(SHIELD_PATH);
    const family = getComputedStyle(canvas).fontFamily;
    const font = `500 12.5px ${family}`;

    // צבע הרקע של הדף, כדי שהמגן והמחשב יסתירו את הקו שמאחוריהם
    const ground = getComputedStyle(canvas.closest(".lp") ?? document.body).backgroundColor;

    let width = 0;
    let height = 0;
    let dots: Dot[] = [];
    let lanes: Lane[] = [];

    // הגלובוס, המחשב ומרכז הגובה של התוכן. scene כבוי כשאין מקום בצדדים.
    let scene = false;
    let globeX = 0;
    let laptopX = 0;
    let midY = 0;
    let radius = 0;

    // האתר שפתוח עכשיו על מסך המחשב, ומתי נפתח
    let shown = "חדשות";
    let shownAt = -10_000;
    let clock = 0;

    let frame = 0;
    let last = 0;
    let visible = true;

    /** המקום של נקודה t על הקשת. */
    const along = (lane: Lane, t: number): { x: number; y: number } => {
      // החזקה הנמוכה משטחת את ראש הקשת, כך שהיא נשארת ברצועה הפנויה לאורך כל התוכן
      const lift = Math.pow(Math.sin(Math.PI * Math.min(Math.max(t, 0), 1)), 0.4);

      return {
        x: globeX + (laptopX - globeX) * t,
        y: midY + (lane.apex - midY) * lift,
      };
    };

    const pick = (site: Site): void => {
      site.blocked = Math.random() < 0.36;

      // שם שאינו על המסך כרגע, כדי שאותה מילה לא תופיע פעמיים
      const all = site.blocked ? STOPPED : PASSING;
      const used = lanes.flatMap((lane) => lane.sites).filter((other) => other !== site);
      const free = all.filter((label) => label !== shown && !used.some((other) => other.label === label));
      const pool = free.length > 0 ? free : all;

      site.label = pool[Math.floor(Math.random() * pool.length)]!;
      site.gone = 0;
    };

    const resize = (): void => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);

      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

      const count = Math.min(Math.round((width * height) / 9000), 150);

      dots = Array.from({ length: count }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        speed: 4 + Math.random() * 9,
        size: 0.6 + Math.random() * 0.8,
        glow: 0.12 + Math.random() * 0.3,
      }));

      // איפה יושב התוכן: מהכותרת ועד הכפתור לגובה, והכרטיסים לרוחב
      const box = canvas.getBoundingClientRect();
      const inner = canvas.parentElement?.querySelector(".lp-inner");
      const grid = inner?.querySelector(".lp-open-grid")?.getBoundingClientRect();
      const first = inner?.firstElementChild?.getBoundingClientRect();
      const end = inner?.lastElementChild?.getBoundingClientRect();

      lanes = [];
      scene = false;

      if (!grid || !first || !end) return;

      const top = first.top - box.top;
      const bottom = end.bottom - box.top;
      const side = grid.left - box.left;

      // בצדדים צריך מקום לגלובוס ולמחשב, ומעל ומתחת לתוכן מקום לחלון
      if (side < 150 || top < 70 || height - bottom < 70) return;

      scene = true;
      radius = Math.min(side * 0.36, height * 0.17, 120);
      globeX = width - side / 2;
      laptopX = side / 2;
      midY = (grid.top + grid.bottom) / 2 - box.top;

      for (const dir of [-1, 1]) {
        const lane: Lane = {
          // ראש הקשת מוזז מעט אל התוכן, כדי להשאיר מקום לשם שמעל המגן ומתחתיו
          apex: dir === -1 ? Math.max(top / 2 + 6, 46) : Math.min((bottom + height) / 2 - 6, height - 46),
          sites: [],
        };

        lanes.push(lane);

        // פרושים לאורך כל הקשת כבר מההתחלה. מי שכבר עבר את המגן אינו חסום.
        const offset = Math.random() * SPACING;

        for (let t = offset; t < 1; t += SPACING) {
          const site = { t } as Site;

          lane.sites.push(site);
          pick(site);

          if (t > 0.42 && site.blocked) {
            site.blocked = false;
            site.label = PASSING[Math.floor(Math.random() * PASSING.length)]!;
          }
        }
      }
    };

    // ------------------------------------------------------------ ציור

    /** הרשת: גלובוס של קווים דקים, שמסתובב לאט. */
    const drawGlobe = (): void => {
      const turn = clock * 0.00012;

      ctx.lineWidth = 0.9;
      ctx.strokeStyle = "rgba(106, 170, 236, 0.34)";

      ctx.fillStyle = ground;
      ctx.beginPath();
      ctx.arc(globeX, midY, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(106, 170, 236, 0.05)";
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = "rgba(106, 170, 236, 0.2)";

      // קווי אורך: אליפסות שרוחבן משתנה עם הסיבוב
      for (let i = 0; i < 6; i += 1) {
        const rx = Math.abs(Math.cos(turn + (i * Math.PI) / 6)) * radius;

        ctx.beginPath();
        ctx.ellipse(globeX, midY, Math.max(rx, 0.5), radius, 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      // קווי רוחב
      for (const lat of [-0.66, -0.33, 0, 0.33, 0.66]) {
        const rx = radius * Math.sqrt(1 - lat * lat);

        ctx.beginPath();
        ctx.ellipse(globeX, midY + lat * radius, rx, rx * 0.12, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    };

    /**
     * המחשב הנייד, והאתר שפתוח עליו.
     *
     * האתר האחרון שעבר את הסינון ממלא את המסך כולו: פס דפדפן למעלה,
     * שם האתר ככותרת, ושורות תוכן מתחתיו. כשמגיע אתר חדש הוא נפתח
     * מהמרכז ומחליף את הקודם.
     */
    const drawLaptop = (): void => {
      const w = Math.max(radius * 1.9, 150);
      const h = w * 0.62;
      const left = laptopX - w / 2;
      const top = midY - h / 2 - 6;
      const bar = 12;

      ctx.lineWidth = 1.1;
      ctx.lineJoin = "round";
      ctx.strokeStyle = `rgba(${AQUA}, 0.6)`;

      // המסך
      ctx.fillStyle = ground;
      ctx.beginPath();
      ctx.roundRect(left, top, w, h, 7);
      ctx.fill();
      ctx.fillStyle = `rgba(${AQUA}, 0.05)`;
      ctx.fill();
      ctx.stroke();

      // האתר הפתוח: נפתח מהמרכז בשליש שנייה
      const opening = Math.min(Math.max((clock - shownAt) / 350, 0), 1);
      const ease = 1 - Math.pow(1 - opening, 3);

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(left + 1, top + 1, w - 2, h - 2, 6);
      ctx.clip();

      ctx.translate(laptopX, top + h / 2);
      ctx.scale(0.55 + 0.45 * ease, 0.55 + 0.45 * ease);
      ctx.translate(-laptopX, -(top + h / 2));
      ctx.globalAlpha = ease;

      // פס הדפדפן, לכל רוחב המסך
      ctx.fillStyle = `rgba(${AQUA}, 0.12)`;
      ctx.fillRect(left, top, w, bar);

      ctx.fillStyle = `rgba(${AQUA}, 0.7)`;

      for (let d = 0; d < 3; d += 1) {
        ctx.beginPath();
        ctx.arc(left + 9 + d * 5.5, top + bar / 2, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = `rgba(${AQUA}, 0.22)`;
      ctx.beginPath();
      ctx.roundRect(left + 28, top + 3.4, w - 38, 5.2, 2.6);
      ctx.fill();

      // שם האתר ככותרת הדף
      ctx.font = `700 ${Math.round(Math.min(Math.max(w * 0.1, 14), 20))}px ${family}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = `rgba(${AQUA}, 0.95)`;
      ctx.fillText(shown, laptopX, top + bar + (h - bar) * 0.32);

      // שורות התוכן שמתחת לכותרת
      ctx.fillStyle = `rgba(${AQUA}, 0.2)`;

      for (let i = 0; i < 3; i += 1) {
        const lineW = w * (i === 2 ? 0.42 : 0.7);

        ctx.beginPath();
        ctx.roundRect(laptopX - lineW / 2, top + bar + (h - bar) * (0.58 + i * 0.13), lineW, 3, 1.5);
        ctx.fill();
      }

      ctx.restore();

      // הבסיס
      const baseY = top + h + 4;

      ctx.fillStyle = ground;
      ctx.beginPath();
      ctx.moveTo(left - w * 0.1, baseY);
      ctx.lineTo(left + w * 1.1, baseY);
      ctx.lineTo(left + w * 1.04, baseY + 8);
      ctx.lineTo(left - w * 0.04, baseY + 8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    };

    /** המסלול עצמו: כחול עד המגן, תכלת אחריו. */
    const drawLane = (lane: Lane): void => {
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 7]);

      for (const [from, to, tone] of [[0, 0.5, BLUE], [0.5, 1, AQUA]] as const) {
        ctx.strokeStyle = `rgba(${tone}, 0.2)`;
        ctx.beginPath();

        for (let i = 0; i <= 50; i += 1) {
          const p = along(lane, from + ((to - from) * i) / 50);

          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }

        ctx.stroke();
      }

      ctx.setLineDash([]);
    };

    const drawShield = (lane: Lane): void => {
      const p = along(lane, 0.5);
      const size = 46;

      ctx.save();
      ctx.translate(p.x - size / 2, p.y - size / 2);
      ctx.scale(size / 24, size / 24);
      ctx.fillStyle = ground;
      ctx.fill(shield);
      ctx.fillStyle = `rgba(${AQUA}, 0.12)`;
      ctx.fill(shield);
      ctx.strokeStyle = `rgba(${AQUA}, 0.9)`;
      ctx.lineWidth = 0.8;
      ctx.lineJoin = "round";
      ctx.stroke(shield);
      ctx.restore();

      // השם כתוב ליד המגן, בצד שרחוק מהתוכן: המגן לבדו אינו אומר מי מסנן
      ctx.save();
      ctx.direction = "ltr";
      ctx.font = `700 14px ${family}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = `rgba(${AQUA}, 0.95)`;
      ctx.fillText("Filter+", p.x, p.y + (p.y < midY ? -(size / 2 + 12) : size / 2 + 13));
      ctx.restore();
    };

    /** חלון דפדפן קטן: מסגרת, פס עליון עם שלוש נקודות ושורת כתובת, ובתוכו שם האתר. */
    const drawSite = (lane: Lane, site: Site, dt: number): void => {
      ctx.font = font;

      const textWidth = ctx.measureText(site.label).width;
      const w = Math.max(textWidth + 26, 66);
      const h = 37;
      const bar = 11;

      // אתר חסום נעצר כשהקצה שלו מגיע אל המגן
      const stopAt = 0.5 - (w / 2 + 30) / Math.max(globeX - laptopX, 1);
      const stopped = site.blocked && site.t >= stopAt;

      if (stopped) {
        site.t = stopAt;
        site.gone += dt * 0.5;
      } else {
        site.t += SPEED * dt;
      }

      // הגיע אל המחשב: נפתח על המסך שלו
      if (site.t >= 1) {
        shown = site.label;
        shownAt = clock;
      }

      if (site.gone >= 1 || site.t >= 1) {
        // חוזר לגלובוס, מאחורי האחרון שיצא ממנו
        const behind = lane.sites.reduce((min, other) => (other === site ? min : Math.min(min, other.t)), 1);

        site.t = Math.min(behind - SPACING, 0);
        pick(site);

        return;
      }

      if (site.t < 0) return;

      const p = along(lane, site.t);
      const passed = site.t > 0.5;

      // יוצא מהגלובוס וגדל, ונכנס אל המחשב וקטן
      const edge = Math.min(site.t / 0.1, (1 - site.t) / 0.1, 1);
      const fade = edge * (1 - site.gone);
      const scale = 0.55 + 0.45 * edge;
      const tone = site.blocked ? GREY : passed ? AQUA : BLUE;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(scale, scale);

      const left = -w / 2;
      const top = -h / 2;
      const textY = bar / 2 + 1;

      ctx.lineWidth = 1;
      ctx.strokeStyle = `rgba(${tone}, ${0.55 * fade})`;
      ctx.fillStyle = ground;
      ctx.globalAlpha = fade;
      ctx.beginPath();
      ctx.roundRect(left, top, w, h, 6);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = `rgba(${tone}, ${0.08 * fade})`;
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = `rgba(${tone}, ${0.32 * fade})`;
      ctx.beginPath();
      ctx.moveTo(left + 1, top + bar);
      ctx.lineTo(left + w - 1, top + bar);
      ctx.stroke();

      ctx.fillStyle = `rgba(${tone}, ${0.6 * fade})`;

      for (let d = 0; d < 3; d += 1) {
        ctx.beginPath();
        ctx.arc(left + 8 + d * 5, top + bar / 2, 1.2, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = `rgba(${tone}, ${0.2 * fade})`;
      ctx.beginPath();
      ctx.roundRect(left + 24, top + 3.2, w - 31, 4.6, 2.3);
      ctx.fill();

      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      ctx.fillStyle = `rgba(${tone}, ${0.9 * fade})`;
      ctx.fillText(site.label, 0, textY);

      // אתר שנעצר נמחק בקו
      if (stopped) {
        const drawn = Math.min(site.gone * 4, 1);

        ctx.strokeStyle = `rgba(${tone}, ${0.9 * fade})`;
        ctx.beginPath();
        ctx.moveTo(textWidth / 2 + 3, textY);
        ctx.lineTo(textWidth / 2 + 3 - (textWidth + 6) * drawn, textY);
        ctx.stroke();
      }

      ctx.restore();
    };

    const draw = (dt: number): void => {
      ctx.clearRect(0, 0, width, height);

      // נקודות הרקע: כחולות מימין, תכלת משמאל
      for (const dot of dots) {
        dot.x -= dot.speed * dt;

        if (dot.x < -4) {
          dot.x = width + 4;
          dot.y = Math.random() * height;
        }

        ctx.fillStyle = `rgba(${dot.x > width / 2 ? "106, 170, 236" : AQUA}, ${dot.glow})`;
        ctx.beginPath();
        ctx.arc(dot.x, dot.y, dot.size, 0, Math.PI * 2);
        ctx.fill();
      }

      if (!scene) return;

      for (const lane of lanes) drawLane(lane);

      drawGlobe();

      for (const lane of lanes) {
        drawShield(lane);

        for (const site of lane.sites) drawSite(lane, site, dt);
      }

      // אחרון, כדי שאתר שנכנס אל המחשב ייעלם מאחורי המסך
      drawLaptop();
    };

    // ------------------------------------------------------------ הרצה

    const tick = (now: number): void => {
      // אחרי הפסקה ארוכה (לשונית שחזרה) לא מדלגים קדימה בבת אחת
      const dt = Math.min((now - last) / 1000, 0.05);

      last = now;
      clock += dt * 1000;
      draw(dt);

      frame = window.requestAnimationFrame(tick);
    };

    const start = (): void => {
      window.cancelAnimationFrame(frame);

      if (motionReduced()) {
        // תמונה עומדת: ציור אחד, בלי להזיז דבר
        draw(0);

        return;
      }

      if (!visible || document.hidden) return;

      last = performance.now();
      frame = window.requestAnimationFrame(tick);
    };

    resize();
    start();

    const onResize = (): void => { resize(); start(); };

    const sizes = new ResizeObserver(onResize);

    sizes.observe(canvas);

    // מצויר רק כשהמסך הראשי נראה
    const seen = new IntersectionObserver((entries) => {
      visible = entries[0]?.isIntersecting ?? true;
      start();
    });

    seen.observe(canvas);

    document.addEventListener("visibilitychange", start);

    // שינוי בתפריט הנגישות מחליף מחלקה על <html>
    const prefs = new MutationObserver(start);

    prefs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

    return () => {
      window.cancelAnimationFrame(frame);
      sizes.disconnect();
      seen.disconnect();
      prefs.disconnect();
      document.removeEventListener("visibilitychange", start);
    };
  }, []);

  return <canvas ref={ref} className="lp-hero-flow" aria-hidden="true" />;
}

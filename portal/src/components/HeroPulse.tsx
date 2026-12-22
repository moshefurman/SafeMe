import { useEffect, useRef } from "react";

import { NET_EDGES, NET_HEIGHT, NET_MARKS, NET_NODES, NET_WIDTH } from "../data/heroNet";
import { motionReduced } from "./A11yMenu";

/**
 * מידע שעובר בקווי הרשת שברקע המסך הראשי, ו-Filter+ שמסנן אותו.
 *
 * התמונה עצמה (public/hero-net.svg) עומדת. מעליה מצוירות פעימות אור
 * קטנות שנעות לאורך אותם קווים, מצומת לצומת. פעימה שמגיעה לסמל של
 * Filter+ נבדקת: רוב הפעמים היא עוברת, מחליפה גוון לתכלת וממשיכה;
 * מדי פעם היא נחסמת, הסמל מהבהב, טבעת נפתחת סביבו והפעימה נעלמת.
 *
 * הפעימות יושבות בדיוק על הקווים כי שני הדברים באים מאותם נתונים:
 * data/heroNet.ts נוצר יחד עם התמונה, והמיקום כאן מחושב באותה דרך
 * שבה הדפדפן ממקם את התמונה (מילוי מלא, מעוגן לפינה הימנית התחתונה).
 *
 * כמו התמונה, הפעימות דוהות לכיוון שמאל. כשהתנועה כבויה (בהעדפת
 * המערכת או בתפריט הנגישות) לא מצויר דבר ונשארת התמונה לבדה, והציור
 * נעצר כשהמסך הראשי אינו נראה.
 *
 * קישוט בלבד: אין בו מידע, ולכן הוא מוסתר מקורא מסך.
 */

interface Pulse {
  from: number;
  to: number;
  /** 0 עד 1 לאורך הקו. */
  along: number;
  speed: number;
  /** עברה כבר סמל של Filter+, ולכן היא בגוון הנקי. */
  clean: boolean;
  hops: number;
  /** שניות עד שהיא יוצאת לדרך. */
  wait: number;
}

/** הבהוב סביב סמל: חסימה או מעבר. */
interface Flash {
  node: number;
  radius: number;
  blocked: boolean;
  age: number;
}

const PULSES = 16;
const MAX_HOPS = 7;

/** חלק הפעימות שנחסמות כשהן מגיעות לסמל. */
const BLOCK_RATE = 0.4;

/*
 * גוני הפעימות. בתצוגה הכהה הן אור בהיר על רקע כהה; בתצוגה הבהירה
 * אותם גוונים היו נעלמים, ולכן הם מוכהים. נקראים מחדש בכל ציור,
 * כך שהחלפת תצוגה באמצע ההנפשה נקלטת מיד.
 */
const TONES = {
  dark: { blue: "170, 214, 255", aqua: "114, 211, 218", grey: "190, 200, 214" },
  light: { blue: "28, 100, 168", aqua: "11, 119, 128", grey: "92, 107, 124" },
} as const;

let BLUE: string = TONES.dark.blue;
let AQUA: string = TONES.dark.aqua;
let GREY: string = TONES.dark.grey;

// לכל צומת, השכנים שלו
const NEIGHBOURS: number[][] = NET_NODES.map(() => []);

for (const [a, b] of NET_EDGES) {
  NEIGHBOURS[a]!.push(b);
  NEIGHBOURS[b]!.push(a);
}

const MARK_RADIUS = new Map<number, number>(NET_MARKS.map(([node, radius]) => [node, radius]));

// צמתים שמהם אפשר להגיע לסמל בצעד אחד: משם יוצאות חלק מהפעימות, כדי שהסינון ייראה
const BESIDE_MARK = NET_MARKS.flatMap(([node]) => NEIGHBOURS[node]!.map((n) => [n, node] as const));

export function HeroPulse(): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");

    if (!canvas || !ctx) return;

    let width = 0;
    let height = 0;

    // ההמרה מיחידות התמונה למסך: מילוי מלא, מעוגן לימין ולמטה
    let scale = 1;
    let offsetX = 0;
    let offsetY = 0;

    let frame = 0;
    let last = 0;
    let visible = true;

    const pulses: Pulse[] = [];
    const flashes: Flash[] = [];

    const sx = (node: number): number => offsetX + NET_NODES[node]![0] * scale;
    const sy = (node: number): number => offsetY + NET_NODES[node]![1] * scale;

    /** האם הצומת בתוך המסך, ובצד שבו התמונה עוד נראית. */
    const onScreen = (node: number): boolean => {
      const x = sx(node);
      const y = sy(node);

      return x > width * 0.12 && x < width + 20 && y > -20 && y < height + 20;
    };

    const launch = (pulse: Pulse): void => {
      pulse.along = 0;
      pulse.clean = false;
      pulse.hops = 0;
      pulse.speed = 70 + Math.random() * 60;
      pulse.wait = Math.random() * 2.5;

      // חלק יוצאות ממש ליד סמל, אליו; השאר מצומת אקראי שעל המסך
      const beside = BESIDE_MARK.filter(([from, to]) => onScreen(from) && onScreen(to));

      if (beside.length > 0 && Math.random() < 0.45) {
        const [from, to] = beside[Math.floor(Math.random() * beside.length)]!;

        pulse.from = from;
        pulse.to = to;

        return;
      }

      for (let attempt = 0; attempt < 30; attempt += 1) {
        const from = Math.floor(Math.random() * NET_NODES.length);
        const next = NEIGHBOURS[from]!;

        if (next.length === 0 || !onScreen(from)) continue;

        pulse.from = from;
        pulse.to = next[Math.floor(Math.random() * next.length)]!;

        return;
      }

      pulse.from = 0;
      pulse.to = NEIGHBOURS[0]![0] ?? 0;
    };

    const resize = (): void => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);

      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

      scale = Math.max(width / NET_WIDTH, height / NET_HEIGHT);
      offsetX = width - NET_WIDTH * scale;
      offsetY = height - NET_HEIGHT * scale;

      pulses.length = 0;
      flashes.length = 0;

      for (let i = 0; i < PULSES; i += 1) {
        const pulse = {} as Pulse;

        launch(pulse);
        pulses.push(pulse);
      }
    };

    /** הפעימה הגיעה לצומת: נבדקת אם יש שם סמל, ובוחרת לאן להמשיך. */
    const arrive = (pulse: Pulse): void => {
      const here = pulse.to;
      const radius = MARK_RADIUS.get(here);

      if (radius !== undefined) {
        const blocked = Math.random() < BLOCK_RATE;

        flashes.push({ node: here, radius: radius * scale, blocked, age: 0 });

        if (blocked) {
          launch(pulse);

          return;
        }

        pulse.clean = true;
      }

      const next = NEIGHBOURS[here]!.filter((n) => n !== pulse.from);

      pulse.hops += 1;

      if (next.length === 0 || pulse.hops >= MAX_HOPS || !onScreen(here)) {
        launch(pulse);

        return;
      }

      // נמשכת אל סמל סמוך, כדי שהסינון ייראה לעתים קרובות
      const marks = next.filter((n) => MARK_RADIUS.has(n));

      pulse.from = here;
      pulse.to = marks.length > 0 && Math.random() < 0.7
        ? marks[Math.floor(Math.random() * marks.length)]!
        : next[Math.floor(Math.random() * next.length)]!;
      pulse.along = 0;
    };

    const draw = (dt: number): void => {
      const tones = TONES[document.documentElement.dataset.theme === "light" ? "light" : "dark"];

      BLUE = tones.blue;
      AQUA = tones.aqua;
      GREY = tones.grey;

      ctx.clearRect(0, 0, width, height);
      ctx.lineCap = "round";

      for (const pulse of pulses) {
        if (pulse.wait > 0) {
          pulse.wait -= dt;
          continue;
        }

        const ax = sx(pulse.from);
        const ay = sy(pulse.from);
        const bx = sx(pulse.to);
        const by = sy(pulse.to);
        const length = Math.max(Math.hypot(bx - ax, by - ay), 1);

        pulse.along += (pulse.speed * scale * dt) / length;

        if (pulse.along >= 1) {
          arrive(pulse);
          continue;
        }

        const x = ax + (bx - ax) * pulse.along;
        const y = ay + (by - ay) * pulse.along;

        // דוהה לכיוון שמאל, כמו התמונה שמתחת
        const fade = Math.min(Math.max((x - offsetX) / (NET_WIDTH * scale), 0), 1);
        const tone = pulse.clean ? AQUA : BLUE;

        // שובל קצר מאחורי הפעימה, לאורך הקו
        const tail = Math.min(26 * scale, pulse.along * length);
        const tx = x - ((bx - ax) / length) * tail;
        const ty = y - ((by - ay) / length) * tail;
        const trail = ctx.createLinearGradient(tx, ty, x, y);

        trail.addColorStop(0, `rgba(${tone}, 0)`);
        trail.addColorStop(1, `rgba(${tone}, ${0.75 * fade})`);

        ctx.strokeStyle = trail;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(x, y);
        ctx.stroke();

        ctx.fillStyle = `rgba(${tone}, ${0.22 * fade})`;
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = `rgba(${tone}, ${fade})`;
        ctx.beginPath();
        ctx.arc(x, y, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }

      // ההבהובים סביב הסמלים
      for (let i = flashes.length - 1; i >= 0; i -= 1) {
        const flash = flashes[i]!;
        const life = flash.blocked ? 0.9 : 0.5;

        flash.age += dt;

        if (flash.age >= life) {
          flashes.splice(i, 1);
          continue;
        }

        const t = flash.age / life;
        const x = sx(flash.node);
        const y = sy(flash.node);

        if (flash.blocked) {
          // חסימה: הסמל נדלק, וטבעת נפתחת ממנו ונמוגה
          ctx.strokeStyle = `rgba(${GREY}, ${0.85 * (1 - t)})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(x, y, flash.radius + t * 18, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = `rgba(${AQUA}, ${0.9 * (1 - t)})`;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(x, y, flash.radius, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = `rgba(${AQUA}, ${0.16 * (1 - t)})`;
          ctx.fill();
        } else {
          // מעבר: הבהוב תכלת קצר ועדין
          ctx.strokeStyle = `rgba(${AQUA}, ${0.55 * (1 - t)})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(x, y, flash.radius + t * 4, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    };

    const tick = (now: number): void => {
      // אחרי הפסקה ארוכה (לשונית שחזרה) לא מדלגים קדימה בבת אחת
      const dt = Math.min((now - last) / 1000, 0.05);

      last = now;
      draw(dt);

      frame = window.requestAnimationFrame(tick);
    };

    const start = (): void => {
      window.cancelAnimationFrame(frame);

      if (motionReduced()) {
        // בלי תנועה נשארת התמונה לבדה
        ctx.clearRect(0, 0, width, height);

        return;
      }

      if (!visible || document.hidden) return;

      last = performance.now();
      frame = window.requestAnimationFrame(tick);
    };

    resize();
    start();

    const sizes = new ResizeObserver(() => { resize(); start(); });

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

  return <canvas ref={ref} className="lp-hero-pulse" aria-hidden="true" />;
}

import { useEffect, useRef, useState } from "react";

import { ApiError, api } from "../api";

/**
 * בדיקת תמונות: ניסוי של מנוע הצניעות, לפני שהוא נכנס לסינון.
 *
 * מעלים תמונות, ולכל אחת רואים מה המנוע היה עושה איתה ולמה. הבודק
 * מסמן אם התוצאה נכונה, והסימון הזה הוא מטרת המסך: לפיו מכווננים
 * את המנוע.
 */

export type Verdict = "pass" | "review" | "block";

export interface Reason {
  category: string;
  score: number;
  action: string;
  person: number | null;
}

interface CheckResult {
  id: string;
  verdict: Verdict;
  score: number;
  reasons: Reason[];
  persons: number;
  ms: number;
}

interface Item {
  key: number;
  name: string;
  preview: string;
  state: "waiting" | "checking" | "done" | "failed";
  result: CheckResult | null;
  error: string | null;
  feedback: "correct" | "wrong" | null;
  note: string;
  noteSaved: boolean;
}

export const VERDICT: Record<Verdict, { title: string; detail: string; tone: string }> = {
  pass: { title: "התמונה תוצג", detail: "המנוע לא מצא בה סיבה לחסימה.", tone: "var(--safe-text)" },
  block: { title: "התמונה תיחסם", detail: "", tone: "var(--bad-text)" },
  review: {
    title: "גבולית",
    detail: "המנוע מצא סימנים, אבל לא מספיק כדי לחסום.",
    tone: "var(--low-text)",
  },
};

const CATEGORY: Record<string, string> = {
  sleeves: "שרוול קצר או זרועות חשופות",
  skirt_length: "חצאית קצרה או רגליים חשופות",
  neckline: "מחשוף",
  tight_clothing: "לבוש צמוד",
  pants: "מכנסיים אצל אישה",
  swimwear_underwear: "בגד ים או הלבשה תחתונה",
  suggestive: "תמונה מרמזת",
  male_exposed: "גבר בלי חולצה",
  woman_present: "אישה בתמונה",
  probe: "הערכה כללית של המסווג",
  "body:ARMPITS_EXPOSED": "בית שחי חשוף",
  "body:BELLY_EXPOSED": "בטן חשופה",
  "body:FEMALE_BREAST_COVERED": "אזור החזה מובלט",
  "body:BUTTOCKS_COVERED": "אזור הישבן מובלט",
  "body:MALE_BREAST_EXPOSED": "חזה גברי חשוף",
};

function categoryLabel(category: string): string {
  if (category.startsWith("nudity:")) return "עירום";

  return CATEGORY[category] ?? category;
}

/** סיבה אחת לכל סוג: בתמונה עם כמה אנשים אותו סוג חוזר לכל אחד מהם. */
export function topReasons(reasons: Reason[]): Array<{ label: string; score: number; blocks: boolean }> {
  const best = new Map<string, { label: string; score: number; blocks: boolean }>();

  for (const r of reasons) {
    const label = categoryLabel(r.category);
    const seen = best.get(label);
    const blocks = r.action === "block";

    if (seen === undefined) best.set(label, { label, score: r.score, blocks });
    else best.set(label, { label, score: Math.max(seen.score, r.score), blocks: seen.blocks || blocks });
  }

  return [...best.values()].sort((a, b) => b.score - a.score);
}

const MAX_SIDE = 1600;

/**
 * מקטין את התמונה לפני ההעלאה.
 *
 * צילום ממצלמה שוקל חמישה מגה ויותר, והמנוע ממילא מקטין אותו
 * הרבה מתחת לזה. ההקטנה כאן חוסכת את ההעלאה, לא משנה את התוצאה.
 */
async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");

  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));

  const ctx = canvas.getContext("2d");

  if (ctx === null) throw new Error("no canvas");

  // PNG שקוף על רקע לבן, ולא שחור
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("encode"))), "image/jpeg", 0.9);
  });
}

export function ImageCheck(): JSX.Element {
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const nextKey = useRef(1);
  const running = useRef(false);
  const queue = useRef<Array<{ key: number; file: File }>>([]);

  // כתובות התצוגה המקדימה משוחררות כשעוזבים את המסך
  const previews = useRef<string[]>([]);

  useEffect(() => () => { previews.current.forEach((url) => URL.revokeObjectURL(url)); }, []);

  function patch(key: number, change: Partial<Item>) {
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...change } : item)));
  }

  async function drain() {
    if (running.current) return;

    running.current = true;

    // אחת אחרי השנייה: המנוע בודק תמונה אחת בכל פעם
    for (let next = queue.current.shift(); next !== undefined; next = queue.current.shift()) {
      patch(next.key, { state: "checking" });

      try {
        const result = await api.upload<CheckResult>("/api/portal/v1/modesty/checks", await shrink(next.file));

        patch(next.key, { state: "done", result });
      } catch (e) {
        patch(next.key, {
          state: "failed",
          error: e instanceof ApiError ? e.message : "לא הצלחנו לקרוא את הקובץ הזה כתמונה.",
        });
      }
    }

    running.current = false;
  }

  function add(files: FileList | null) {
    if (files === null) return;

    const fresh: Item[] = [];

    for (const file of Array.from(files)) {
      if (!file.type.startsWith("image/")) continue;

      const key = nextKey.current++;
      const preview = URL.createObjectURL(file);

      previews.current.push(preview);
      queue.current.push({ key, file });
      fresh.push({
        key, name: file.name, preview, state: "waiting", result: null, error: null,
        feedback: null, note: "", noteSaved: false,
      });
    }

    if (fresh.length === 0) return;

    // החדשות למעלה: התוצאה מופיעה במקום שבו מסתכלים
    setItems((list) => [...fresh.reverse(), ...list]);
    void drain();
  }

  async function mark(item: Item, feedback: "correct" | "wrong", note?: string) {
    if (item.result === null) return;

    const before = item.feedback;

    patch(item.key, { feedback, noteSaved: note !== undefined });

    try {
      await api.post(`/api/portal/v1/modesty/checks/${item.result.id}/feedback`, {
        feedback,
        ...(note !== undefined && note.trim() !== "" ? { note: note.trim() } : {}),
      });
    } catch {
      patch(item.key, { feedback: before, noteSaved: false, error: "הסימון לא נשמר. נסו שוב." });
    }
  }

  const done = items.filter((i) => i.state === "done");
  const marked = done.filter((i) => i.feedback !== null).length;

  return (
    <>
      <div className="page-head">
        <h1>בדיקת תמונות</h1>
      </div>

      <div className="panel">
        <div className="panel-body">
          <p>
            כאן אפשר לראות איך הסינון החדש מתייחס לתמונות, לפני שהוא מופעל במחשבים.
            העלו תמונות, ובדקו אם כל אחת הייתה מוצגת או נחסמת.
          </p>

          <p className="muted small">
            סמנו ליד כל תוצאה אם היא נכונה. הסימונים שלכם הם מה שמשפר את הסינון.
            התמונות שתעלו נשמרות אצלנו לצורך זה.
          </p>

          <div
            className={dragging ? "imgcheck-drop over" : "imgcheck-drop"}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); add(e.dataTransfer.files); }}
          >
            <button className="primary" onClick={() => input.current?.click()}>בחירת תמונות</button>
            <span className="muted small">או גררו אותן לכאן. אפשר כמה בבת אחת.</span>

            <input
              ref={input}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              hidden
              onChange={(e) => { add(e.target.files); e.target.value = ""; }}
            />
          </div>
        </div>
      </div>

      {done.length > 0 && (
        <p className="muted small imgcheck-count" role="status">
          נבדקו {done.length} תמונות, וסומנו {marked} מהן.
        </p>
      )}

      {items.map((item) => {
        const verdict = item.result !== null ? VERDICT[item.result.verdict] : null;
        const reasons = item.result !== null ? topReasons(item.result.reasons) : [];

        return (
          <div className="panel imgcheck-item" key={item.key}>
            <img className="imgcheck-thumb" src={item.preview} alt={item.name} />

            <div className="imgcheck-main">
              {item.state === "waiting" && <p className="muted">ממתינה בתור…</p>}
              {item.state === "checking" && <p className="muted" role="status">בבדיקה…</p>}
              {item.state === "failed" && <p className="error" role="alert">{item.error}</p>}

              {item.result !== null && verdict !== null && (
                <>
                  <h2 className="imgcheck-verdict" style={{ color: verdict.tone }}>{verdict.title}</h2>

                  {verdict.detail !== "" && <p className="muted small">{verdict.detail}</p>}

                  {reasons.length > 0 && (
                    <ul className="imgcheck-reasons">
                      {reasons.map((r) => (
                        <li key={r.label}>
                          <span>{r.label}</span>
                          <span className="imgcheck-bar" aria-hidden="true">
                            <span
                              style={{
                                width: `${Math.round(r.score * 100)}%`,
                                background: r.blocks ? "var(--bad)" : "var(--low)",
                              }}
                            />
                          </span>
                          <span className="imgcheck-pct" dir="ltr">{Math.round(r.score * 100)}%</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  <p className="muted small">
                    {item.result.persons === 0
                      ? "לא זוהו אנשים בתמונה."
                      : item.result.persons === 1
                        ? "זוהה אדם אחד בתמונה."
                        : `זוהו ${item.result.persons} אנשים בתמונה.`}
                    {" "}הבדיקה ארכה {(item.result.ms / 1000).toFixed(1)} שניות.
                  </p>

                  <div className="imgcheck-feedback">
                    <span className="small">התוצאה נכונה?</span>

                    <button
                      className={item.feedback === "correct" ? "imgcheck-pick on" : "imgcheck-pick"}
                      aria-pressed={item.feedback === "correct"}
                      onClick={() => void mark(item, "correct")}
                    >
                      נכונה
                    </button>

                    <button
                      className={item.feedback === "wrong" ? "imgcheck-pick on wrong" : "imgcheck-pick"}
                      aria-pressed={item.feedback === "wrong"}
                      onClick={() => void mark(item, "wrong")}
                    >
                      שגויה
                    </button>
                  </div>

                  {item.feedback === "wrong" && (
                    <div className="imgcheck-note">
                      <input
                        type="text"
                        maxLength={1000}
                        value={item.note}
                        placeholder="מה לא נכון? (לא חובה)"
                        aria-label="מה לא נכון בתוצאה"
                        onChange={(e) => patch(item.key, { note: e.target.value, noteSaved: false })}
                      />

                      <button
                        disabled={item.note.trim() === "" || item.noteSaved}
                        onClick={() => void mark(item, "wrong", item.note)}
                      >
                        {item.noteSaved ? "נשמר" : "שמירת ההערה"}
                      </button>
                    </div>
                  )}

                  {item.error !== null && <p className="error" role="alert">{item.error}</p>}
                </>
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}

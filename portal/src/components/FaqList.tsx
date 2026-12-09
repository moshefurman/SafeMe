import { useState } from "react";
import type { FaqItem } from "../data/faq";
import "../landing.css";

/**
 * רשימת שאלות נפתחות. משמשת בדף הבית (שאלות נבחרות) ובאזור האישי
 * (הרשימה המלאה). רק שאלה אחת פתוחה בכל פעם.
 */
export function FaqList({
  items,
  idPrefix,
  level = "h4",
}: {
  items: FaqItem[];
  idPrefix: string;
  /** רמת הכותרת של כל שאלה: אחת מתחת לכותרת שמעל הרשימה, בלי לדלג */
  level?: "h3" | "h4";
}): JSX.Element {
  const Heading = level;

  const [open, setOpen] = useState<string | null>(null);

  return (
    <div className="lp-faq-list">
      {items.map((item, i) => {
        const id = `${idPrefix}-${i}`;
        const isOpen = open === id;

        return (
          <div className={isOpen ? "lp-q open" : "lp-q"} key={item.q}>
            <Heading>
              <button
                aria-expanded={isOpen}
                aria-controls={id}
                onClick={() => setOpen(isOpen ? null : id)}
              >
                <span>{item.q}</span>

                <svg
                  className="lp-q-mark"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
            </Heading>

            {
              /*
               * התשובה תמיד ב-DOM, ורק מוסתרת כשהיא סגורה. כך הטקסט
               * שלה נמצא ב-HTML שנבנה מראש, וסורק שאינו מריץ
               * JavaScript קורא אותה.
               *
               * לחיצה על התשובה סוגרת אותה. מי שגורר לסמן טקסט
               * להעתקה לא רוצה שהיא תיסגר לו, ולכן בחירה פעילה
               * עוצרת את הסגירה. במקלדת הכפתור שבשאלה עושה זאת.
               */
              <div
                className="lp-a"
                id={id}
                role="region"
                aria-label={item.q}
                hidden={!isOpen}
                onClick={() => {
                  if (window.getSelection()?.toString()) return;
                  setOpen(null);
                }}
              >
                {item.a.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
              </div>
            }
          </div>
        );
      })}
    </div>
  );
}

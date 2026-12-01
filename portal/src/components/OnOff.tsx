import { useId } from "react";

/**
 * הגדרה שיש לה שני מצבים, מוצגת כשתי בחירות מפורשות.
 *
 * תיבת סימון אחת לא הייתה ברורה: ה-V שליד "כבוי" נקרא כאילו ההגדרה
 * מסומנת, ומי שרצה לכבות לא ידע אם לסמן או להסיר סימון. כאן שני
 * המצבים כתובים, כל אחד עם מה שהוא עושה, והנבחר מודגש.
 *
 * נבנה קודם לרשימה הלבנה, ומשמש עכשיו בכל הגדרה מהסוג הזה.
 */
export function OnOff({
  title,
  value,
  onChange,
  disabled = false,
  on,
  off,
  onLabel = "פעיל",
  offLabel = "כבוי",
}: {
  /** שם ההגדרה. */
  title: string;
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  /** מה קורה כשההגדרה פעילה. */
  on: string;
  /** מה קורה כשהיא כבויה. */
  off: string;
  onLabel?: string;
  offLabel?: string;
}): JSX.Element {
  const name = useId();

  return (
    <div className="onoff">
      <b className="onoff-title">{title}</b>

      <div className="setup-choices onoff-choices" role="radiogroup" aria-label={title}>
        <label className={value ? "on" : undefined}>
          <input
            type="radio"
            name={name}
            checked={value}
            disabled={disabled}
            onChange={() => onChange(true)}
          />
          <span>
            <b>{onLabel}</b>
            <span>{on}</span>
          </span>
        </label>

        <label className={!value ? "on" : undefined}>
          <input
            type="radio"
            name={name}
            checked={!value}
            disabled={disabled}
            onChange={() => onChange(false)}
          />
          <span>
            <b>{offLabel}</b>
            <span>{off}</span>
          </span>
        </label>
      </div>
    </div>
  );
}

import { isValidIdNumber, isValidPhone } from "../idNumber";

/**
 * פרטי הלקוח: אדם פרטי או עסק, המספר המזהה, וטלפון.
 *
 * אותו רכיב בהרשמה בסיסמה ובהשלמת ההרשמה דרך Google. שני טפסים
 * שאוספים את אותם פרטים בשני ניסוחים הם שתי גרסאות של אותה שאלה,
 * ואחת מהן תמיד נשארת מאחור.
 *
 * ההבחנה בין אדם לעסק החליפה את סוגי החשבון. היא קובעת דבר אחד:
 * מספר של עסק נשמר כדי להופיע בחשבונית, ומספר זהות של אדם פרטי
 * נשמר רק כגיבוב, להשוואה.
 */

export type LegalKind = "person" | "business";

export interface CustomerDetails {
  legalKind: LegalKind;
  /** שם העסק. באדם פרטי השדה מוסתר, ושם החשבון הוא שמו. */
  accountName: string;
  idNumber: string;
  phone: string;
}

export const EMPTY_CUSTOMER: CustomerDetails = {
  legalKind: "business",
  accountName: "",
  idNumber: "",
  phone: "",
};

/** כל מה שהרכיב אוסף תקין, ואפשר לשלוח. */
export function customerReady(c: CustomerDetails): boolean {
  return (c.legalKind === "person" || c.accountName.trim().length >= 2)
    && isValidIdNumber(c.idNumber)
    && isValidPhone(c.phone);
}

export function CustomerFields({
  value,
  onChange,
  disabled = false,
}: {
  value: CustomerDetails;
  onChange: (next: CustomerDetails) => void;
  disabled?: boolean;
}): JSX.Element {
  const business = value.legalKind === "business";

  // שגיאה מוצגת רק אחרי שהוקלדו תשע ספרות. לפני כן המספר פשוט לא גמור.
  const idDigits = value.idNumber.replace(/\D/g, "");
  const idBad = idDigits.length === 9 && !isValidIdNumber(value.idNumber);
  const idGood = isValidIdNumber(value.idNumber);

  return (
    <>
      <div className="field">
        <label id="legal-kind-label">החשבון על שם</label>

        <div className="kind-toggle" role="radiogroup" aria-labelledby="legal-kind-label">
          {([["business", "עסק או ארגון"], ["person", "אדם פרטי"]] as const).map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              role="radio"
              aria-checked={value.legalKind === kind}
              disabled={disabled}
              onClick={() => onChange({ ...value, legalKind: kind })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {business && (
        <div className="field">
          <label htmlFor="accountName">שם העסק או הארגון</label>
          <input
            id="accountName"
            value={value.accountName}
            disabled={disabled}
            maxLength={80}
            autoComplete="organization"
            onChange={(e) => onChange({ ...value, accountName: e.target.value })}
            required
          />
        </div>
      )}

      <div className="field">
        <label htmlFor="idNumber">
          {business ? "ח.פ. או מספר עוסק" : "מספר תעודת זהות"}
        </label>
        <input
          id="idNumber"
          inputMode="numeric"
          dir="ltr"
          maxLength={9}
          className="id-number"
          value={value.idNumber}
          disabled={disabled}
          aria-invalid={idBad}
          aria-describedby="idNumber-note"
          onChange={(e) => onChange({ ...value, idNumber: e.target.value.replace(/\D/g, "") })}
          required
        />

        <div id="idNumber-note" className={idBad ? "field-note bad" : "field-note"}>
          {idBad
            ? "המספר אינו תקין. בדקו שלא התחלפה ספרה."
            : idGood
              ? "המספר תקין."
              : business
                ? "9 ספרות. המספר יופיע בחשבונית, והמוקד יבקש אותו כדי לאמת בקשת הסרה."
                : "9 ספרות, כולל ספרת הביקורת. המוקד יבקש אותו כדי לאמת בקשת הסרה. הוא נשמר מגובב ואי אפשר לשחזר אותו."}
        </div>
      </div>

      <div className="field">
        <label htmlFor="phone">טלפון</label>
        <input
          id="phone"
          type="tel"
          dir="ltr"
          value={value.phone}
          disabled={disabled}
          autoComplete="tel"
          onChange={(e) => onChange({ ...value, phone: e.target.value })}
          required
        />
      </div>
    </>
  );
}

import { useCallback, useState } from "react";

import { api, ApiError } from "../api";
import { ActiveLinks } from "./ActiveLinks";

/**
 * הוספת מחשב.
 *
 * המסך פותח בשאלה אחת: איפה המחשב. אם הוא המחשב שמולו יושבים,
 * קובץ ההתקנה יורד מיד. אם הוא מחשב אחר, קישור להורדה נשלח אליו
 * בדוא"ל, או מועתק ונשלח בדרך אחרת. שלוש הדרכים יוצרות אותו קישור
 * בדיוק; ההבדל הוא רק לאן הוא הולך.
 *
 * כל מה שההורה צריך לעשות הוא להוריד קובץ ולהריץ אותו. אין קוד
 * להקליד ואין הגדרה למלא — האסימון יושב בשם הקובץ, והמתקין קורא
 * אותו משם.
 *
 * זה גם למה הכפתור מוריד ולא מציג קוד: ברגע שמישהו מעתיק קוד
 * ומדביק אותו, נפתחת דרך לטעות שאי אפשר לאבחן מרחוק.
 *
 * ובכל זאת יש כאן גם קוד, כי המצב שבו הוא נדרש קיים: מתקין שכבר
 * הורד, קובץ שהדפדפן שינה את שמו, או התקנה במחשב שאין בו גישה
 * לחשבון. בלי כפתור, מי שנזקק לקוד חילץ אותו ידנית מתוך הקישור
 * המלא — וזה בדיוק המקום שבו נופלת טעות.
 */
interface Issued {
  fileName: string;
  downloadPath: string;
  expiresAt: string;
  maxUses: number;
  emailedTo?: string | null;
  emailFailed?: boolean;
}

/**
 * איך הקישור נוצר, וזה מה שקובע מה מוצג אחריו.
 *
 * here: המחשב שמולו יושבים. הקובץ יורד מיד.
 * mail: מחשב אחר, והקישור נשלח אליו בדוא"ל.
 * link: מחשב אחר, והמשתמש שולח את הקישור בעצמו.
 */
type Way = "here" | "mail" | "link";

export function AddDevice(): JSX.Element {
  const [issued, setIssued] = useState<(Issued & { way: Way }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Way | null>(null);
  const [email, setEmail] = useState("");
  const [copied, setCopied] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const issue = useCallback(async (way: Way, emailTo?: string) => {
    setBusy(way);
    setError(null);

    try {
      const created = await api.post<Issued>("/api/portal/v1/enroll-tokens", {
        maxUses: 3,
        expiresInDays: 30,
        ...(way === "mail" ? { emailTo } : {}),
      });

      setIssued({ ...created, way });

      /*
       * במחשב הזה הקובץ יורד מיד, באותה לחיצה.
       *
       * קודם היו שתי פעולות: "הכן מתקין", ואחריה "הורדת המתקין". השנייה
       * לא הוסיפה החלטה, רק לחיצה. הקישור נשאר במסך למי שההורדה לא
       * התחילה אצלו, או שרוצה להוריד שוב.
       *
       * למחשב אחר הקובץ אינו יורד: הוא היה נוחת במחשב הלא נכון.
       */
      if (way === "here") {
        const link = document.createElement("a");

        link.href = created.downloadPath;
        link.download = created.fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    } catch (e) {
      setError(e instanceof ApiError
        ? e.message
        : way === "here" ? "יצירת קובץ ההתקנה נכשלה" : "יצירת הקישור נכשלה");
    } finally {
      setBusy(null);
    }
  }, []);

  /*
   * הקוד יושב בשם הקובץ, ומשם מחלצים אותו.
   *
   * לא שדה נפרד מהשרת: שני מקורות לאותו ערך מתפצלים, וקוד שאינו
   * תואם לשם הקובץ הוא בדיוק סוג התקלה שאי אפשר לאבחן בטלפון.
   */
  const code = issued === null
    ? null
    : /ENR-[0-9A-Fa-f]{24}/.exec(issued.fileName)?.[0].toUpperCase() ?? null;

  const copyCode = useCallback(async () => {
    if (code === null) return;

    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      setError("הדפדפן חסם את ההעתקה. הקוד מוצג למטה וניתן לסימון ידני.");
    }
  }, [code]);

  const copy = useCallback(async () => {
    if (issued === null) return;

    try {
      await navigator.clipboard.writeText(
        new URL(issued.downloadPath, window.location.origin).toString());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // דפדפן שחוסם גישה ללוח. הקישור גלוי ממילא וניתן להעתקה ידנית.
      setError("הדפדפן חסם את ההעתקה. אפשר לסמן את הקישור ולהעתיק ידנית.");
    }
  }, [issued]);

  const url = issued === null
    ? ""
    : new URL(issued.downloadPath, window.location.origin).toString();

  const startOver = () => {
    setIssued(null);
    setError(null);
    setCopied(false);
  };

  const sent = issued !== null && issued.way === "mail" && !issued.emailFailed;

  return (
    <section className="add-device">
      <h3>הוספת מחשב</h3>

      {error !== null && <p className="error">{error}</p>}

      {issued === null ? (
        <>
          {/*
            שאלה אחת, ושתי תשובות.

            הגרסה הקודמת פתחה בכפתור "צור קובץ התקנה", והקישור למחשב
            אחר הופיע רק אחריו, בתוך סעיף סגור. מי שרצה להוסיף מחשב
            שאינו מולו לא ידע שהכפתור הזה הוא גם הדרך שלו, וקיבל הורדה
            שלא ביקש. עכשיו בוחרים קודם איפה המחשב, וכל תשובה מובילה
            לפעולה אחת.
          */}
          <p className="add-ask">על איזה מחשב מתקינים?</p>

          <div className="add-ways">
            <div className="add-way">
              <b>התקנה במחשב הזה</b>

              <span>
                קובץ ההתקנה יורד לכאן, ומריצים אותו. הוא כבר מקושר לחשבון, ואין
                מה להקליד בהתקנה.
              </span>

              <div className="add-act">
                <button
                  className="primary"
                  disabled={busy !== null}
                  onClick={() => void issue("here")}
                >
                  {busy === "here" ? "מוריד…" : "הורדת קובץ ההתקנה"}
                </button>
              </div>
            </div>

            <div className="add-way">
              <b>התקנה במחשב אחר</b>

              <span>
                שולחים קישור בדוא"ל. פותחים את ההודעה במחשב שרוצים להוסיף,
                לוחצים על הקישור, וקובץ ההתקנה יורד שם.
              </span>

              <form
                className="add-act add-mail"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (email.trim() !== "") void issue("mail", email.trim());
                }}
              >
                <input
                  type="email"
                  dir="ltr"
                  required
                  maxLength={254}
                  autoComplete="email"
                  placeholder="name@example.com"
                  aria-label={'כתובת הדוא"ל שאליה יישלח הקישור'}
                  value={email}
                  disabled={busy !== null}
                  onChange={(e) => setEmail(e.target.value)}
                />

                <button className="primary" type="submit" disabled={busy !== null}>
                  {busy === "mail" ? "שולח…" : "שליחת הקישור"}
                </button>
              </form>

              <button
                className="link muted-link add-alt"
                disabled={busy !== null}
                onClick={() => void issue("link")}
              >
                {busy === "link" ? "יוצר קישור…" : "או קישור להעתקה, בלי דוא\"ל"}
              </button>
            </div>
          </div>
        </>
      ) : (
        <>
          {issued.way === "here" ? (
            <ol className="steps">
              <li>
                <b>קובץ ההתקנה יורד עכשיו.</b> אם ההורדה לא התחילה, או שצריך אותו שוב:{" "}
                <a href={issued.downloadPath} download={issued.fileName}>הורדה חוזרת</a>.
              </li>
              <li>
                <b>מריצים את הקובץ שירד</b> ומאשרים את ההתקנה. המחשב מתחבר לחשבון
                לבד.
              </li>
              <li>
                <b>המחשב מופיע כאן</b> תוך דקה או שתיים, ומקבל מיד את הגדרות
                החשבון. נשאר לתת לו כינוי. אם רוצים שיהיו לו הגדרות שונות משל
                החשבון, אפשר לשייך אותו לקבוצה או לקבוע לו הגדרות משלו.
              </li>
            </ol>
          ) : (
            <>
              {sent && (
                <p className="add-sent">
                  הקישור נשלח אל <bdi dir="ltr">{issued.emailedTo}</bdi>
                </p>
              )}

              {issued.way === "mail" && issued.emailFailed && (
                <p className="error">
                  הקישור נוצר, אבל שליחת הדוא"ל נכשלה. אפשר להעתיק אותו מכאן
                  ולשלוח בעצמכם.
                </p>
              )}

              {!sent && (
                <>
                  <a dir="ltr" className="dl-url" href={issued.downloadPath}>{url}</a>

                  <div className="dl-row">
                    <button className="primary" onClick={() => void copy()}>
                      {copied ? "הועתק ✓" : "העתקת הקישור"}
                    </button>
                  </div>
                </>
              )}

              <ol className="steps add-next">
                <li>
                  {sent
                    ? <><b>פותחים את ההודעה במחשב שרוצים להוסיף</b> ולוחצים על הקישור. אם היא לא בתיבה, כדאי לבדוק גם בדואר הזבל.</>
                    : <><b>שולחים את הקישור למחשב שרוצים להוסיף</b>, בהודעה או בכל דרך אחרת, ופותחים אותו שם.</>}
                </li>
                <li>
                  <b>קובץ ההתקנה יורד שם.</b> מריצים אותו ומאשרים את ההתקנה. המחשב
                  מתחבר לחשבון לבד.
                </li>
                <li>
                  <b>המחשב מופיע כאן</b> תוך דקה או שתיים, ומקבל מיד את הגדרות
                  החשבון. נשאר לתת לו כינוי.
                </li>
              </ol>
            </>
          )}

          <p className="muted small dl-note">
            {describeLimits(issued)}
          </p>

          {sent && (
            <details className="dl-more">
              <summary>ההודעה לא הגיעה?</summary>

              <p className="muted small">
                זה אותו קישור שנשלח. אפשר להעתיק אותו ולשלוח בדרך אחרת:
              </p>

              <a dir="ltr" className="dl-url" href={issued.downloadPath}>{url}</a>

              <div className="dl-row">
                <button className="ghost" onClick={() => void copy()}>
                  {copied ? "הועתק ✓" : "העתקת הקישור"}
                </button>
              </div>
            </details>
          )}

          {code !== null && (
            <details className="dl-more">
              <summary>המתקין ביקש "קוד התקנה"?</summary>

              <p className="muted small">
                ברוב ההתקנות זה לא קורה, ואין צורך בקוד. המתקין מזהה את החשבון
                לפי שם הקובץ שירד. רק אם שם הקובץ השתנה בדרך (למשל נשלח בתוכנה
                שמשנה שמות קבצים), המתקין יבקש את הקוד הזה במקום:
              </p>

              <code dir="ltr" className="dl-url">{code}</code>

              <div className="dl-row">
                <button className="ghost" onClick={() => void copyCode()}>
                  {copiedCode ? "הועתק ✓" : "העתקת הקוד"}
                </button>
              </div>
            </details>
          )}

          <button className="link muted-link" onClick={startOver}>
            הוספת מחשב נוסף
          </button>
        </>
      )}

      <ActiveLinks reload={issued} />
    </section>
  );
}

/**
 * מה מגביל את הקישור.
 *
 * שני המספרים נאמרים מראש ולא כשהם נגמרים: הורה שגילה שהקישור
 * מוצה באמצע התקנה על המחשב השלישי אינו יודע אם זו תקלה או כוונה.
 */
function describeLimits(issued: Issued): string {
  const date = new Date(issued.expiresAt);

  const until = Number.isNaN(date.getTime())
    ? ""
    : ` · בתוקף עד ${date.toLocaleDateString("he-IL", { day: "numeric", month: "long" })}`;

  return `תקף ל-${issued.maxUses} התקנות${until}`;
}

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, api } from "../api";
import { VERDICT, topReasons, type Reason, type Verdict } from "./ImageCheck";

/**
 * כל בדיקות התמונות, של כל הבודקים.
 *
 * הלקוחות מעלים תמונות במסך "בדיקת תמונות" ומסמנים אם התוצאה נכונה.
 * כאן רואים את הכול במקום אחד: התמונה, מה המנוע החליט ולמה, מי בדק,
 * ומה הבודק סימן. הבדיקות שסומנו כשגויות הן הסיבה שהמסך קיים, ולכן
 * אפשר לסנן אליהן בלחיצה.
 */

type Feedback = "correct" | "wrong";

interface Check {
  id: string;
  at: string;
  verdict: Verdict;
  score: number;
  ms: number | null;
  reasons: Reason[];
  persons: number;
  feedback: Feedback | null;
  note: string | null;
  feedbackAt: string | null;
  userEmail: string | null;
  tenantName: string | null;
}

interface Totals {
  total: number;
  testers: number;
  block: number;
  review: number;
  pass: number;
  correct: number;
  wrong: number;
  wrong_block: number;
  wrong_review: number;
  wrong_pass: number;
}

interface Page {
  checks: Check[];
  next: string | null;
  totals: Totals;
}

type VerdictFilter = "" | Verdict;
type FeedbackFilter = "" | Feedback | "none";

const BASE = "/api/portal/v1/platform/modesty/checks";

const VERDICT_FILTERS: Array<{ key: VerdictFilter; label: string }> = [
  { key: "", label: "הכול" },
  { key: "block", label: "נחסמו" },
  { key: "review", label: "גבוליות" },
  { key: "pass", label: "הוצגו" },
];

const FEEDBACK_FILTERS: Array<{ key: FeedbackFilter; label: string }> = [
  { key: "", label: "הכול" },
  { key: "wrong", label: "סומנו שגויות" },
  { key: "correct", label: "סומנו נכונות" },
  { key: "none", label: "לא סומנו" },
];

/** מה הבודק אמר, במילים של מה שהיה צריך לקרות לתמונה. */
function markText(check: Check): string {
  if (check.feedback === "correct") return "הבודק סימן: התוצאה נכונה.";

  if (check.verdict === "block") return "הבודק סימן: שגויה. התמונה לא הייתה צריכה להיחסם.";
  if (check.verdict === "pass") return "הבודק סימן: שגויה. התמונה הייתה צריכה להיחסם.";

  return "הבודק סימן: התוצאה שגויה.";
}

function when(at: string): string {
  return new Date(at).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" });
}

export function ImageChecks(): JSX.Element {
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [verdict, setVerdict] = useState<VerdictFilter>("");
  const [feedback, setFeedback] = useState<FeedbackFilter>("");
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState("");

  // תשובה של סינון שכבר הוחלף אינה דורסת את הסינון הנוכחי
  const round = useRef(0);

  const load = useCallback(async (before: string | null) => {
    const mine = ++round.current;
    const params = new URLSearchParams();

    if (verdict !== "") params.set("verdict", verdict);
    if (feedback !== "") params.set("feedback", feedback);
    if (searched !== "") params.set("q", searched);
    if (before !== null) params.set("before", before);

    setBusy(true);

    try {
      const text = params.toString();
      const page = await api.get<Page>(text === "" ? BASE : `${BASE}?${text}`);

      if (mine !== round.current) return;

      setChecks((list) => (before === null || list === null ? page.checks : [...list, ...page.checks]));
      setNext(page.next);
      setTotals(page.totals);
      setError(null);
    } catch (e) {
      if (mine !== round.current) return;

      setError(e instanceof ApiError ? e.message : "טעינת הבדיקות נכשלה");
    } finally {
      if (mine === round.current) setBusy(false);
    }
  }, [verdict, feedback, searched]);

  useEffect(() => { void load(null); }, [load]);

  const marked = totals !== null ? totals.correct + totals.wrong : 0;
  const filtered = verdict !== "" || feedback !== "" || searched !== "";

  return (
    <>
      <div className="page-head">
        <h1>בדיקות תמונות</h1>
        <div className="spacer" />

        <form
          className="audit-search"
          role="search"
          onSubmit={(e) => { e.preventDefault(); setSearched(query.trim()); }}
        >
          <input
            type="search"
            value={query}
            placeholder="לקוח או דוא&quot;ל של בודק"
            aria-label="חיפוש לפי לקוח או בודק"
            onChange={(e) => setQuery(e.target.value)}
          />
          <button disabled={busy}>חפש</button>
        </form>
      </div>

      {error !== null && <p className="error" role="alert">{error}</p>}

      {totals !== null && totals.total > 0 && (
        <div className="panel">
          <div className="panel-body imgrev-sum">
            <p>
              נבדקו {totals.total} תמונות בידי {totals.testers === 1 ? "בודק אחד" : `${totals.testers} בודקים`}:
              {" "}{totals.block} נחסמו, {totals.review} גבוליות, {totals.pass} הוצגו.
            </p>

            <p className="muted">
              {marked === 0
                ? "אף תמונה עוד לא סומנה."
                : `סומנו ${marked}: ${totals.correct} נכונות ו-${totals.wrong} שגויות.`}
              {totals.wrong > 0 && (
                <>
                  {" "}מהשגויות, {totals.wrong_block} נחסמו בלי סיבה ו-{totals.wrong_pass} הוצגו
                  למרות שהיו צריכות להיחסם
                  {totals.wrong_review > 0 ? `, ועוד ${totals.wrong_review} גבוליות` : ""}.
                </>
              )}
            </p>
          </div>
        </div>
      )}

      <div className="imgrev-filters">
        <div className="imgrev-group" role="group" aria-label="סינון לפי תוצאת המנוע">
          <span>תוצאה</span>
          {VERDICT_FILTERS.map((f) => (
            <button
              key={f.key}
              className={verdict === f.key ? "chip on" : "chip"}
              aria-pressed={verdict === f.key}
              onClick={() => setVerdict(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="imgrev-group" role="group" aria-label="סינון לפי סימון הבודק">
          <span>סימון</span>
          {FEEDBACK_FILTERS.map((f) => (
            <button
              key={f.key}
              className={feedback === f.key ? "chip on" : "chip"}
              aria-pressed={feedback === f.key}
              onClick={() => setFeedback(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {checks === null && error === null && <p className="muted">טוען…</p>}

      {checks !== null && checks.length === 0 && (
        <div className="panel">
          <p className="panel-body muted">
            {filtered
              ? "אין בדיקות שמתאימות לסינון הזה."
              : "עוד לא נבדקה אף תמונה. הבדיקות יופיעו כאן ברגע שלקוח יעלה תמונה במסך \"בדיקת תמונות\"."}
          </p>
        </div>
      )}

      {checks?.map((check) => {
        const verdictText = VERDICT[check.verdict];
        const reasons = topReasons(check.reasons);

        return (
          <div className="panel imgcheck-item imgrev-item" key={check.id}>
            <a href={`${BASE}/${check.id}/image`} target="_blank" rel="noreferrer">
              <img
                className="imgcheck-thumb"
                src={`${BASE}/${check.id}/image`}
                alt="התמונה שנבדקה. לחיצה פותחת בגודל מלא."
                loading="lazy"
              />
            </a>

            <div className="imgcheck-main">
              <div className="imgrev-who">
                <b>{check.tenantName ?? (check.userEmail !== null ? "צוות" : "חשבון שנמחק")}</b>
                {check.userEmail !== null && <span dir="ltr">{check.userEmail}</span>}
                <span>{when(check.at)}</span>
              </div>

              <h2 className="imgcheck-verdict" style={{ color: verdictText.tone }}>{verdictText.title}</h2>

              {reasons.length > 0 ? (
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
              ) : (
                <p className="muted small">המנוע לא מצא סיבה לחסימה.</p>
              )}

              <p className="muted small">
                {check.persons === 0
                  ? "לא זוהו אנשים."
                  : check.persons === 1 ? "זוהה אדם אחד." : `זוהו ${check.persons} אנשים.`}
                {check.ms !== null && ` הבדיקה ארכה ${(check.ms / 1000).toFixed(1)} שניות.`}
              </p>

              {check.feedback === null ? (
                <p className="imgrev-mark muted">הבודק לא סימן אם התוצאה נכונה.</p>
              ) : (
                <p className={`imgrev-mark ${check.feedback}`}>
                  <b>{markText(check)}</b>
                  {check.note !== null && <q dir="auto">{check.note}</q>}
                </p>
              )}
            </div>
          </div>
        );
      })}

      {next !== null && (
        <p className="imgrev-more">
          <button disabled={busy} onClick={() => void load(next)}>
            {busy ? "טוען…" : "הצג עוד"}
          </button>
        </p>
      )}
    </>
  );
}

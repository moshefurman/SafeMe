import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api, ApiError } from "../api";

/**
 * רשימה לבנה: המחשב גולש רק לאתרים שאושרו.
 *
 * זו ההגדרה המחמירה ביותר במוצר, והיא גם הקשה ביותר להגדיר. אתר
 * אחד נטען מעשרות שמות — תמונות משם אחד, גופנים משני, כניסה
 * משלישי — והורה שיאשר רק את מה שכתוב בשורת הכתובת יקבל דף שבור
 * ויסיק שהמוצר לא עובד.
 *
 * לכן המסך בנוי סביב הלמידה: מפעילים אותה לזמן קצוב, גולשים במחשב
 * לאתרים הרצויים, והמסך מציג את כל מה שהמחשב ביקש — מקובץ לפי
 * האתר שכל שם שייך לו. ההורה מסמן ומאשר.
 *
 * דבר אחד שהמסך חייב לומר בקול: המחשב אינו מקבל דחיפות מהשרת.
 * הוא שואל אחת לשלוש דקות, ולכן כל שינוי כאן — ובעיקר תחילת
 * הלמידה — מגיע אליו באיחור. הורה שלוחץ "התחל" ומיד גולש יגלה
 * אחר כך רשימה ריקה.
 */

interface ApprovedDomain {
  id: string;
  domain: string;
  source: "manual" | "learned";
  createdAt: string;
}

interface ObservedDomain {
  domain: string;
  registrable: string;
  hits: number;
  lastSeenAt: string;
  blocked: boolean;
  reason?: string;
  approved: boolean;
}

/** אתר שביקשו לאשר מדף החסימה שבמחשב. */
interface SiteRequest {
  domain: string;
  hits: number;
  requestedAt: string;
  /** הבקשה כבר אצל הנאמן, ומחכה לתשובה שלו. */
  pending?: boolean;
}

interface WhitelistView {
  enabled: boolean;
  learningUntil: string | null;
  serverTime: string;
  domains: ApprovedDomain[];
  observed: ObservedDomain[];
  /** חסר בשרת שעוד לא עודכן. */
  requests?: SiteRequest[];
  /** בחשבון יש נאמן שמאשר, ולכן הבקשות מאושרות אצלו ולא כאן. */
  requestsViaTrustee?: boolean;
  systemDomains: string[];
  maxDomains: number;
}

interface AddResult {
  input: string;
  domain: string;
  ok: boolean;
  reason?: string;
  already?: boolean;
}

interface AddResponse {
  added: number;
  results: AddResult[];
  companions?: Companion[];
  note?: string;
}

/** אתר מוכר שנוסף, והכתובות הנלוות שנוספו איתו. */
interface Companion {
  site: string;
  added: string[];
}

/** ההסבר על כתובות שנוספו מעצמן, בשורה לכל אתר. */
function companionNote(companions: Companion[] | undefined): string {
  if (!companions || companions.length === 0) return "";

  return " " + companions
    .map((c) => `יחד עם ${c.site} נוספו גם ${c.added.join(", ")}: האתר נטען מהן, ובלעדיהן אינו עובד.`)
    .join(" ");
}

interface Group {
  registrable: string;
  hits: number;
  rows: ObservedDomain[];
  /** שמות שעוד אפשר לסמן: לא חסומים ולא מאושרים. */
  open: string[];
  blocked: boolean;
}

/**
 * הלמידה נפתחת בלחיצה ונסגרת בלחיצה. התקרה קיימת רק כדי שלמידה
 * שנשכחה פתוחה לא תשאיר את המחשב פתוח לכל אתר עד אין קץ; זה
 * המרב שהשרת מקבל.
 */
const LEARN_CAP_MINUTES = 120;

/** בזמן למידה הרשימה מתרעננת לבד, כדי שההורה יראה אותה מתמלאת. */
const REFRESH_MS = 15_000;

/** מחוץ ללמידה הרענון איטי יותר: הוא מביא רק בקשות חדשות מדף החסימה. */
const IDLE_REFRESH_MS = 30_000;

/** מתחת לזה הרשימה נראית כולה, ושדה חיפוש רק מוסיף רעש. */
const SEARCH_FROM = 8;

/** רווחים, פסיקים, נקודה־פסיק ושורות. הורה מדביק רשימה כמו שהיא. */
function splitInput(text: string): string[] {
  return text.split(/[\s,;]+/).map((s) => s.trim()).filter((s) => s !== "");
}

function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * מקבץ את מה שנצפה לפי האתר, והנפוץ ביותר ראשון.
 *
 * מה שכבר אושר אינו מוצג כאן. הוא מופיע ב"אתרים מאושרים", והצגתו
 * פעמיים נראתה כמו שתי רשימות של אותו דבר.
 */
function groupObserved(observed: ObservedDomain[]): Group[] {
  const map = new Map<string, Group>();

  for (const row of observed) {
    if (row.approved) continue;

    let group = map.get(row.registrable);

    if (group === undefined) {
      group = { registrable: row.registrable, hits: 0, rows: [], open: [], blocked: false };
      map.set(row.registrable, group);
    }

    group.rows.push(row);
    group.hits += row.hits;

    if (!row.blocked && !row.approved) group.open.push(row.domain);
  }

  for (const group of map.values()) {
    // קבוצה חסומה היא קבוצה שכל מה שבה חסום. שם חסום אחד בין
    // תמימים אינו פוסל את השאר — כל שם נבדק בעצמו ברגע האישור.
    group.blocked = group.rows.every((r) => r.blocked);
  }

  return [...map.values()].sort((a, b) => b.hits - a.hits || a.registrable.localeCompare(b.registrable));
}

export function DeviceWhitelist({ deviceId }: { deviceId: string }): JSX.Element {
  const base = `/api/portal/v1/devices/${deviceId}/whitelist`;

  const [view, setView] = useState<WhitelistView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [draft, setDraft] = useState("");
  const [rejected, setRejected] = useState<AddResult[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [approvedQuery, setApprovedQuery] = useState("");
  const [observedQuery, setObservedQuery] = useState("");

  /*
   * ההפרש בין שעון השרת לשעון הדפדפן, לספירה לאחור.
   *
   * סוף הלמידה נקבע בשרת. דפדפן ששעונו סוטה בחמש דקות היה מציג
   * "נותרו 20 דקות" כשנותרו 15 — או מכריז שהלמידה נגמרה בזמן
   * שהיא עוד רצה.
   */
  const skew = useRef(0);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async (quiet = false) => {
    try {
      const r = await api.get<WhitelistView>(base);

      skew.current = Date.parse(r.serverTime) - Date.now();
      setView(r);
      setNow(Date.now());

      // מה שסומן ונעלם מהרשימה בינתיים — אושר, הוסר — יורד מהסימון.
      const still = new Set(r.observed.filter((o) => !o.blocked && !o.approved).map((o) => o.domain));
      setSelected((prev) => new Set([...prev].filter((d) => still.has(d))));

      if (!quiet) setError(null);
    } catch (e) {
      // רענון שקט שנכשל אינו מחליף את המסך בשגיאה: הבא ינסה שוב.
      if (!quiet) setError(e instanceof ApiError ? e.message : "טעינת הרשימה הלבנה נכשלה");
    }
  }, [base]);

  useEffect(() => void load(), [load]);

  const remaining = view?.learningUntil
    ? Date.parse(view.learningUntil) - (now + skew.current)
    : 0;

  const learning = remaining > 0;

  // שעון הספירה לאחור. רץ רק כשיש מה לספור.
  useEffect(() => {
    if (!learning) return;

    const timer = window.setInterval(() => setNow(Date.now()), 1000);

    return () => window.clearInterval(timer);
  }, [learning]);

  // רענון הנצפים בזמן למידה, ועוד רענון אחד כשהיא נגמרת — המנה
  // האחרונה מהמחשב מגיעה אחרי סוף החלון.
  useEffect(() => {
    if (!learning) return;

    const timer = window.setInterval(() => void load(true), REFRESH_MS);

    return () => {
      window.clearInterval(timer);
      void load(true);
    };
  }, [learning, load]);

  /*
   * רענון שקט גם מחוץ ללמידה.
   *
   * בקשה מדף החסימה מגיעה עם הפעימה של המחשב, דקות אחרי שהמסך כבר
   * פתוח. בלי הרענון היא הופיעה רק אחרי פעולה שטוענת את המסך מחדש,
   * ולכן מי שחיכה לכמה בקשות ראה אחת, והבאה "הגיעה" רק כשאישר או
   * דחה את הראשונה.
   *
   * רק כשהלשונית גלויה: מסך שנשכח פתוח אינו צריך לשאול את השרת.
   */
  useEffect(() => {
    if (learning) return;

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, IDLE_REFRESH_MS);

    return () => window.clearInterval(timer);
  }, [learning, load]);

  /** עוטף פעולה: נעילת הכפתורים, ניקוי הודעות, טעינה מחדש, ושגיאה. */
  const run = useCallback(async (action: () => Promise<string | null | undefined>, failure: string) => {
    setBusy(true);
    setError(null);
    setNote(null);

    try {
      const message = await action();

      if (message) setNote(message);

      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : failure);
    } finally {
      setBusy(false);
    }
  }, [load]);

  const setEnabled = (enabled: boolean) =>
    void run(async () => (await api.post<{ note: string }>(base, { enabled })).note, "השינוי נכשל");

  /**
   * שולח אתרים לאישור, ומפריד בין מה שנוסף למה שנדחה.
   *
   * בקשה של עשרים שמות שאחד מהם נדחה אינה כישלון. התשעה־עשר
   * נוספו, והאחד מוצג בשמו עם הסיבה — לא הודעת שגיאה אחת שמשאירה
   * את ההורה לנחש מי.
   */
  const submit = useCallback(async (domains: string[], source: "manual" | "learned") => {
    const r = await api.post<AddResponse>(`${base}/domains`, { domains, source });
    const refused = r.results.filter((x) => !x.ok);

    setRejected(refused);

    if (source === "manual") {
      // מה שנדחה נשאר בתיבה, כדי שאפשר יהיה לתקן ולנסות שוב.
      setDraft(refused.map((x) => x.input).join("\n"));
    }

    if (r.added === 0) return refused.length === 0 ? "האתרים האלה כבר ברשימה." : null;

    return `${r.added === 1 ? "אתר אחד נוסף" : `${r.added} אתרים נוספו`}.${companionNote(r.companions)} ${r.note ?? ""}`;
  }, [base]);

  const addManual = () => {
    const domains = splitInput(draft);

    if (domains.length === 0) return;

    void run(() => submit(domains, "manual"), "ההוספה נכשלה");
  };

  const approve = (domains: string[]) => {
    if (domains.length === 0) return;

    void run(() => submit(domains, "learned"), "האישור נכשל");
  };

  /** מאשר בקשות מדף החסימה. עובר את אותה בדיקת תוכן כמו כל הוספה. */
  const approveRequests = (domains: string[]) => {
    if (domains.length === 0) return;

    void run(async () => {
      const r = await api.post<AddResponse>(`${base}/domains`, { domains, source: "manual" });

      setRejected(r.results.filter((x) => !x.ok));

      if (r.added === 0) return null;

      return `${r.added === 1 ? "אתר אחד נוסף" : `${r.added} אתרים נוספו`}.${companionNote(r.companions)} ${r.note ?? ""}`;
    }, "האישור נכשל");
  };

  const dismissRequests = (domains: string[]) => {
    if (domains.length === 0) return;

    void run(async () => {
      await api.post(`${base}/requests/dismiss`, { domains });
      return null;
    }, "הדחייה נכשלה");
  };

  const removeDomain = (id: string) =>
    void run(async () => (await api.del<{ note: string }>(`${base}/domains/${id}`)).note, "ההסרה נכשלה");

  const removeAll = (enabled: boolean) => {
    const warning = enabled
      ? "להסיר את כל האתרים המאושרים? הרשימה הלבנה פעילה, ולכן המחשב לא יפתח שום אתר עד שיתווספו אתרים."
      : "להסיר את כל האתרים המאושרים?";

    if (!window.confirm(warning)) return;

    void run(
      async () => (await api.del<{ note?: string }>(`${base}/domains`)).note ?? null,
      "ההסרה נכשלה",
    );
  };

  const startLearning = () =>
    void run(
      async () =>
        (await api.post<{ note: string }>(`${base}/learning`, { minutes: LEARN_CAP_MINUTES })).note,
      "התחלת הלמידה נכשלה",
    );

  const stopLearning = () =>
    void run(async () => {
      await api.del(`${base}/learning`);
      return "הלמידה נעצרה. מה שהמחשב צבר עוד יגיע בדקות הקרובות.";
    }, "עצירת הלמידה נכשלה");

  const dismiss = (domains: string[]) => {
    if (domains.length === 0) return;

    void run(async () => {
      await api.post(`${base}/observed/dismiss`, { domains });
      return null;
    }, "ההסרה נכשלה");
  };

  const clearObserved = () => {
    if (!window.confirm("למחוק את כל מה שנצפה? האתרים שכבר אושרו אינם נמחקים.")) return;

    void run(async () => {
      await api.post(`${base}/observed/clear`);
      return null;
    }, "הניקוי נכשל");
  };

  const allGroups = useMemo(() => groupObserved(view?.observed ?? []), [view]);

  // חיפוש במה שנצפה: לפי שם האתר, או לפי אחת הכתובות שתחתיו.
  const groups = useMemo(() => {
    const q = observedQuery.trim().toLowerCase();

    if (q === "") return allGroups;

    return allGroups.filter((g) =>
      g.registrable.includes(q) || g.rows.some((r) => r.domain.includes(q)));
  }, [allGroups, observedQuery]);

  const toggle = (domains: string[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);

      for (const d of domains) {
        if (on) next.add(d);
        else next.delete(d);
      }

      return next;
    });

  if (view === null && error === null) return <p className="muted panel-body">טוען…</p>;

  if (view === null) {
    return (
      <div className="panel-body">
        <p className="error">{error}</p>
      </div>
    );
  }

  const requests = view.requests ?? [];
  const viaTrustee = view.requestsViaTrustee === true;
  const chosen = [...selected];

  // כל מה שעוד אפשר לסמן, בקבוצות שמוצגות כרגע. בזמן חיפוש "בחר
  // הכול" בוחר רק את מה שנמצא.
  const selectable = groups.flatMap((g) => g.open);
  const allChosen = selectable.length > 0 && selectable.every((d) => selected.has(d));

  const approvedShown = view.domains.filter((d) =>
    d.domain.includes(approvedQuery.trim().toLowerCase()));
  const draftCount = splitInput(draft).length;

  return (
    <div className="panel-body wl">
      {error !== null && <p className="error">{error}</p>}
      {note !== null && <p className="ok-note">{note}</p>}

      {/* ─────────────────────────────── המתג */}

      <div className="setup-choices wl-state" role="radiogroup" aria-label="מצב הרשימה הלבנה">
        <label className={view.enabled ? "on" : undefined}>
          <input
            type="radio"
            name={`wl-state-${deviceId}`}
            checked={view.enabled}
            disabled={busy}
            onChange={() => setEnabled(true)}
          />
          <span>
            <b>פעילה: רק האתרים שברשימה נפתחים</b>
            <span>כל אתר שאינו ברשימה שלמטה אינו נפתח במחשב הזה. אתרים למבוגרים אינם נפתחים גם אם נוספו.</span>
          </span>
        </label>

        <label className={!view.enabled ? "on" : undefined}>
          <input
            type="radio"
            name={`wl-state-${deviceId}`}
            checked={!view.enabled}
            disabled={busy}
            onChange={() => setEnabled(false)}
          />
          <span>
            <b>כבויה</b>
            <span>המחשב גולש כרגיל, לפי הסינון של הרשת.</span>
          </span>
        </label>
      </div>

      {view.enabled && view.domains.length === 0 && (
        <p className="warn-text">
          הרשימה ריקה, ולכן המחשב אינו פותח כרגע שום אתר מלבד מרכז הניהול של Filter+‎.
          הוסיפו אתרים למטה, או הפעילו למידה.
        </p>
      )}

      {/* ─────────────────────────────── בקשות מדף החסימה */}

      {requests.length > 0 && (
        <section className="wl-section wl-requests">
          <h3>
            בקשות מהמחשב
            <span className="muted small"> · {requests.length}</span>
          </h3>

          {/*
            כשיש נאמן שמאשר, ההחלטה אצלו. כפתור "אשר" כאן רק היה שולח
            אליו את אותה בקשה אחרי הקלדת סיסמה, ולכן הוא אינו מוצג למה
            שכבר נשלח.
          */}
          <p className="muted small">
            {viaTrustee
              ? "אתרים שביקשו לאשר מדף החסימה שבמחשב. הבקשה נשלחת לנאמן, וכשהוא מאשר האתר נפתח מעצמו."
              : "אתרים שביקשו לאשר מדף החסימה שבמחשב. הם חסומים עד שתאשרו."}
          </p>

          {requests.length > 1 && (
            <div className="wl-actions wl-bar">
              {!viaTrustee && (
                <button disabled={busy} onClick={() => approveRequests(requests.map((q) => q.domain))}>
                  אשר הכול
                </button>
              )}
              <button
                className="ghost"
                disabled={busy}
                onClick={() => dismissRequests(requests.map((q) => q.domain))}
              >
                דחה הכול
              </button>
            </div>
          )}

          <ul className="wl-list">
            {requests.map((q) => (
              <li key={q.domain}>
                <span className="wl-domain" dir="ltr">{q.domain}</span>
                <span className="muted small">
                  {new Date(q.requestedAt).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" })}
                  {q.hits > 1 ? ` · ${q.hits} בקשות` : ""}
                </span>
                {!viaTrustee ? (
                  <button disabled={busy} onClick={() => approveRequests([q.domain])}>אשר</button>
                ) : q.pending === true ? (
                  <span className="tag warn">ממתינה לנאמן</span>
                ) : (
                  // בקשה שלא הגיעה לנאמן, למשל מלפני שמונה. שליחה מכאן דורשת סיסמה, כמו כל הקלה.
                  <button disabled={busy} onClick={() => approveRequests([q.domain])}>שלח לנאמן</button>
                )}
                <button className="ghost" disabled={busy} onClick={() => dismissRequests([q.domain])}>
                  דחה
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* ─────────────────────────────── מצב למידה */}

      {/*
        הלמידה ומה שנאסף בה הם מקטע אחד. קודם הם היו שניים, "למידה"
        ו"מה שהמחשב ביקש", והכפתור ישב במקטע אחד והתוצאה שלו בשני
        בלי שום דבר שקושר ביניהם. עכשיו הסדר כתוב כשלבים, והרשימה
        מופיעה מתחתם.

        המקטע יושב מעל "אתרים מאושרים": הלמידה היא הדרך לבנות את
        הרשימה, ומי שגלל דרך רשימה ארוכה של מאושרים לא מצא את הכפתור.
      */}
      <section className="wl-section">
        <h3>
          הדרך המומלצת ליצירת רשימה לבנה (מצב למידה)
          {allGroups.length > 0 && <span className="muted small"> · {allGroups.length} אתרים ממתינים</span>}
        </h3>

        <p className="muted small">
          אתרים רבים מורכבים מעשרות כתובות רקע נסתרות (לתמונות, קבצים והתחברות), ולכן
          הוספה ידנית של כתובת אחת לרוב אינה מספיקה. מצב הלמידה מזהה עבורכם את כל הכתובות
          שהאתר צריך בזמן אמת, ומאפשר להוסיף אותן לרשימה בלחיצה אחת.
        </p>

        <p className="small"><b>איך יוצרים רשימה לבנה בעזרת למידה?</b></p>

        <ol className="wl-steps small">
          <li>לוחצים כאן על <b>"התחל למידה"</b>.</li>
          <li>
            במחשב המנוהל, לוחצים על סמל <span dir="ltr">Filter+</span> שליד השעון ← <b>"רענן עכשיו"</b>.
          </li>
          <li>
            נכנסים לאתרים שתרצו לפתוח ומשתמשים בהם כרגיל (מתחברים, עוברים בין דפים וכו').
          </li>
          <li>
            חוזרים לכאן: ברשימה שתיפתח למטה, מסמנים את הכתובות הרצויות ולוחצים על{" "}
            <b>"אשר נבחרים"</b>.
          </li>
          <li>לסיום, לוחצים על <b>"הפסק למידה"</b>.</li>
        </ol>

        {learning ? (
          <div className="wl-learning on">
            <div className="wl-clock">
              <b dir="ltr">{countdown(remaining)}</b>
              <span className="muted small">הלמידה פועלת. אם לא תופסק, תיעצר מעצמה בתום הזמן</span>
            </div>

            <div className="wl-actions">
              <button disabled={busy} onClick={stopLearning}>הפסק למידה</button>
            </div>

            {view.enabled && (
              <p className="small">
                בזמן הלמידה נפתחים במחשב גם אתרים שאינם ברשימה, חוץ מאתרים למבוגרים.
              </p>
            )}
          </div>
        ) : (
          <div className="wl-learning">
            <div className="wl-actions">
              <button className="primary" disabled={busy} onClick={startLearning}>התחל למידה</button>
              <span className="muted small">
                הלמידה פעילה עד שתעצרו אותה (או למשך שעתיים לכל היותר).
              </span>
            </div>
          </div>
        )}

        {allGroups.length > 0 && (
          <p className="muted small">
            כתובות שהמחשב ביקש ועוד לא אושרו. מה שמאשרים עובר מכאן ל"אתרים מאושרים".
          </p>
        )}

        {allGroups.length >= SEARCH_FROM && (
          <input
            className="wl-search"
            type="search"
            dir="ltr"
            value={observedQuery}
            onChange={(e) => setObservedQuery(e.target.value)}
            placeholder="חיפוש במה שהמחשב ביקש"
            aria-label="חיפוש במה שהמחשב ביקש"
          />
        )}

        {allGroups.length === 0 ? (
          // בלי למידה ובלי דבר שנאסף אין מה לומר: השלבים שלמעלה כבר אומרים מה לעשות
          learning ? (
            <p className="muted small">
              עוד לא הגיע דבר. הרשימה מתעדכנת לבד, והשמות הראשונים מגיעים כמה דקות אחרי
              שהמחשב מתחיל ללמוד.
            </p>
          ) : view.observed.length > 0 ? (
            <p className="muted small">כל מה שהמחשב ביקש כבר אושר.</p>
          ) : null
        ) : groups.length === 0 ? (
          <p className="muted small">אין כתובת שמתאימה לחיפוש.</p>
        ) : (
          <>
            <div className="wl-actions wl-bar">
              <button
                className="ghost"
                disabled={busy || selectable.length === 0}
                onClick={() => toggle(selectable, !allChosen)}
              >
                {allChosen ? "בטל בחירה" : "בחר הכול"}
              </button>
              <button disabled={busy || chosen.length === 0} onClick={() => approve(chosen)}>
                אשר נבחרים{chosen.length > 0 ? ` (${chosen.length})` : ""}
              </button>
              <button className="ghost" disabled={busy || chosen.length === 0} onClick={() => dismiss(chosen)}>
                הסר מהרשימה
              </button>
              <button className="ghost" disabled={busy} onClick={clearObserved}>
                נקה הכול
              </button>
            </div>

            <div className="wl-groups">
              {groups.map((group) => {
                const picked = group.open.filter((d) => selected.has(d)).length;
                const all = group.open.length > 0 && picked === group.open.length;

                return (
                  <details key={group.registrable} className={group.blocked ? "wl-group blocked" : "wl-group"}>
                    <summary>
                      <input
                        type="checkbox"
                        checked={all}
                        disabled={busy || group.open.length === 0}
                        aria-label={`בחר את כל הכתובות של ${group.registrable}`}
                        // לחיצה על התיבה מסמנת; היא אינה אמורה גם לפתוח או לסגור את הקבוצה.
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => toggle(group.open, e.target.checked)}
                        ref={(el) => { if (el) el.indeterminate = picked > 0 && !all; }}
                      />
                      <span className="wl-domain" dir="ltr">{group.registrable}</span>
                      <span className="muted small">
                        {group.rows.length === 1 ? "כתובת אחת" : `${group.rows.length} כתובות`}
                        {" · "}{group.hits.toLocaleString("he-IL")} בקשות
                      </span>
                      {group.blocked && <span className="tag wl-blocked-tag">חסום</span>}
                    </summary>

                    {group.blocked && (
                      <p className="wl-reason small">
                        {group.rows[0]?.reason ?? "אתר זה אינו ניתן לאישור"}
                      </p>
                    )}

                    <ul>
                      {group.rows.map((row) => (
                        <li key={row.domain}>
                          <label className="check">
                            <input
                              type="checkbox"
                              checked={selected.has(row.domain)}
                              disabled={busy || row.blocked || row.approved}
                              onChange={(e) => toggle([row.domain], e.target.checked)}
                            />
                            <span className="wl-domain" dir="ltr">{row.domain}</span>
                          </label>
                          <span className="muted small">{row.hits.toLocaleString("he-IL")}</span>
                          {row.blocked && !group.blocked && (
                            <span className="tag wl-blocked-tag" title={row.reason}>חסום</span>
                          )}
                        </li>
                      ))}
                    </ul>

                    {/*
                      אישור האתר כולו, ולא כתובת־כתובת.

                      זה מה שרוב ההורים רוצים עבור האתר שבשבילו התחילו
                      ללמוד: כל מה שתחתיו, כולל כתובות שעוד לא נצפו.
                      לשירותי צד שלישי — גופנים, תמונות — עדיף לאשר רק
                      את הכתובות שנצפו, ולכן שתי האפשרויות קיימות.
                    */}
                    {!group.blocked && group.open.length > 0 && (
                      <button
                        className="ghost"
                        disabled={busy}
                        onClick={() => approve([group.registrable])}
                      >
                        אשר את כל <span dir="ltr">{group.registrable}</span>
                      </button>
                    )}
                  </details>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* ─────────────────────────────── האתרים המאושרים */}

      <section className="wl-section">
        <h3>
          אתרים מאושרים
          {view.domains.length > 0 && <span className="muted small"> ({view.domains.length})</span>}
        </h3>

        {view.domains.length > 1 && (
          <div className="wl-actions wl-bar">
            <button className="ghost" disabled={busy} onClick={() => removeAll(view.enabled)}>
              הסר הכול
            </button>
          </div>
        )}

        {view.domains.length >= SEARCH_FROM && (
          <input
            className="wl-search"
            type="search"
            dir="ltr"
            value={approvedQuery}
            onChange={(e) => setApprovedQuery(e.target.value)}
            placeholder="חיפוש באתרים המאושרים"
            aria-label="חיפוש באתרים המאושרים"
          />
        )}

        {view.domains.length === 0 ? (
          <p className="muted small">עוד לא אושרו אתרים.</p>
        ) : approvedShown.length === 0 ? (
          <p className="muted small">אין אתר מאושר שמתאים לחיפוש.</p>
        ) : (
          <ul className="wl-list">
            {approvedShown.map((d) => (
              <li key={d.id}>
                {/* שם מתחם נקרא משמאל לימין גם במסך עברי, כמו כתובת או מספר. */}
                <span className="wl-domain" dir="ltr">{d.domain}</span>
                {/* מאיפה האתר הגיע לרשימה: סומן מתוך מה שנאסף בלמידה, או הוקלד. */}
                <span className="tag">{d.source === "learned" ? "נוסף בלמידה" : "נוסף ידנית"}</span>
                <button className="ghost" disabled={busy} onClick={() => removeDomain(d.id)}>
                  הסר
                </button>
              </li>
            ))}
          </ul>
        )}

        <p className="small">
          <b>הוספה ידנית לרשימה:</b>
          <br />
          <span className="muted">
            אישור כתובת ראשית פותח אוטומטית גם את כל תתי-הדומיינים שלה (לדוגמה: אישור של{" "}
            <span dir="ltr">example.co.il</span> יפתח גם את{" "}
            <span dir="ltr">images.example.co.il</span>).
          </span>
        </p>

        <div className="wl-add">
          <textarea
            dir="ltr"
            rows={3}
            value={draft}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="‫להוספה ידנית: הקלידו או הדביקו כאן כתובות (לדוגמה: wikipedia.org), מופרדות בפסיק או בשורה חדשה."
            aria-label="אתרים להוספה"
          />
          <div className="wl-actions">
            <button disabled={busy || draftCount === 0} onClick={addManual}>
              {draftCount > 1 ? `הוסף ${draftCount} אתרים` : "הוסף"}
            </button>
          </div>
        </div>

        {rejected.length > 0 && (
          <ul className="wl-rejected" role="status">
            {rejected.map((r) => (
              <li key={`${r.input}|${r.domain}`}>
                <span className="wl-domain" dir="ltr">{r.domain || r.input}</span>
                <span>{r.reason ?? "אתר זה אינו ניתן לאישור"}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

    </div>
  );
}

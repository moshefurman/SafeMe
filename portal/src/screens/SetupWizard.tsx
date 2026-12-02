import { useCallback, useEffect, useRef, useState } from "react";

import { api, ApiError } from "../api";
import { PASSWORD_RULE, passwordProblem } from "../passwordPolicy";
import { AddDevice } from "../components/AddDevice";
import { Egress } from "./Egress";
import { Networks } from "./Networks";
import { Trustees } from "./Trustees";

/**
 * אשף הגדרת החשבון.
 *
 * ההרשמה פותחת חשבון, והאשף מגדיר אותו. שבעה שלבים, בסדר שבו
 * ההחלטות נשענות זו על זו: קודם מי רשאי לשנות, אחר כך מה מוגדר,
 * ובסוף ההתקנה עצמה.
 *
 * רוב השלבים מארחים מסך שכבר קיים בפורטל (נאמנים, רשתות, יוטיוב
 * ומנועי AI). האשף אינו עותק שני שלהם אלא הסדר שבו עוברים עליהם,
 * ומה שנשמר בו נשמר באותו מקום שבו המסך הרגיל שומר.
 *
 * שלב יכול להסתיים באחד משלושה מצבים, והם מוצגים ברצועת השלבים:
 * הושלם, דולג, או ממתין. "ממתין" הוא שלב שנבחר בו משהו שתלוי במה
 * שעוד לא קרה: נאמן שעוד לא אישר, רשימה לבנה שאי אפשר להקליט
 * לפני שיש מחשב. כך בעל החשבון יודע אם האשף נגמר, ואם החשבון
 * באמת מוגדר.
 */

export type StepKey =
  | "password" | "key" | "networks" | "whitelist" | "extras" | "plan" | "install";

type StepState = "todo" | "done" | "skipped" | "waiting";

export interface SetupState {
  applies: boolean;
  steps: Array<{ key: StepKey; state: StepState; at: string | null }>;
  completedAt: string | null;
  status: "open" | "waiting" | "complete";
  waiting: number;
  untouched: number;
  hasPassword: boolean;
  googleLinked: boolean;
  deviceCount: number;
  billingEmail: string | null;
  contactEmail: string | null;
}

const TITLES: Record<StepKey, string> = {
  password: "סיסמה לשינויים",
  key: "מי מחזיק את המפתח",
  networks: "רשתות",
  whitelist: "רשימה לבנה",
  extras: "יוטיוב ומנועי AI",
  plan: "תוכנית ותשלום",
  install: "התקנה",
};

/** מה מחכה בכל שלב, לרצועת המצב שמחוץ לאשף. */
export const WAITING_NOTE: Record<StepKey, string> = {
  password: "סיסמה לשינויים",
  key: "הנאמן עוד לא אישר את התפקיד",
  networks: "רשתות",
  whitelist: "רשימה לבנה: מחכה להקלטה במחשב",
  extras: "יוטיוב ומנועי AI",
  plan: "תוכנית",
  install: "עוד לא הותקן מחשב",
};

const STATE_LABEL: Record<StepState, string> = {
  todo: "",
  done: "הושלם",
  skipped: "דולג",
  waiting: "ממתין",
};

export async function loadSetup(): Promise<SetupState | null> {
  try {
    const state = await api.get<SetupState>("/api/portal/v1/setup");

    return state.applies ? state : null;
  } catch {
    // שרת שעוד לא מכיר את האשף, או תקלה. בלי אשף עדיף על פורטל שלא נטען.
    return null;
  }
}

export function SetupWizard({
  initial,
  onClose,
}: {
  initial: SetupState;
  /** נסגר. finished אומר שהאשף הושלם, ולא רק נדחה להמשך. */
  onClose: (finished: boolean) => void;
}): JSX.Element {
  const [setup, setSetup] = useState<SetupState>(initial);

  // נפתח בשלב הראשון שעוד לא נגעו בו. מי שחוזר לאשף ממשיך מאיפה שעצר.
  const [index, setIndex] = useState(() => {
    const first = initial.steps.findIndex((s) => s.state === "todo");

    return first === -1 ? 0 : first;
  });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const step = setup.steps[index]!;
  const last = index === setup.steps.length - 1;

  const refresh = useCallback(async () => {
    const next = await loadSetup();

    if (next !== null) setSetup(next);

    return next;
  }, []);

  /*
   * שלב שמילאו ולא לחצו בו "המשך".
   *
   * רוב השלבים שומרים במקום: רשת שאושרה, נאמן שהוזמן ותוכנית שנבחרה
   * נשמרים ברגע הלחיצה. מצב השלב עצמו נרשם רק ב"המשך", ולכן מי
   * שמילא הכול ועבר לשלב אחר דרך הרצועה, או סגר את האשף, נשאר עם
   * שלב שאינו מסומן "הושלם" אף שהוא מוגדר.
   *
   * לכן ביציאה משלב שעוד לא סומן, הוא נרשם לפי מה שנעשה בו. שלב
   * שיודע לומר זאת בעצמו רושם פונקציה ב-leave; לשאר, מספיק שנגעו
   * בו. שלב שלא נגעו בו נשאר כמו שהוא.
   */
  const touched = useRef(false);
  const leave = useRef<LeaveCheck | null>(null);

  useEffect(() => { touched.current = false; }, [index]);

  const settle = useCallback(async () => {
    if (step.state !== "todo") return;

    try {
      const state = leave.current !== null
        ? await leave.current(touched.current)
        : touched.current ? "done" : null;

      if (state === null) return;

      await api.post(`/api/portal/v1/setup/steps/${step.key}`, { state });
      await refresh();
    } catch {
      // היציאה מהשלב אינה נעצרת בגלל רישום שנכשל. השלב יישאר לא מסומן.
    }
  }, [step.key, step.state, refresh]);

  const registerLeave = useCallback((check: LeaveCheck | null) => { leave.current = check; }, []);

  /** רושם את מצב השלב הנוכחי ומתקדם. בשלב האחרון סוגר את האשף. */
  const advance = useCallback(async (state: Exclude<StepState, "todo">) => {
    setBusy(true);
    setError(null);

    try {
      await api.post(`/api/portal/v1/setup/steps/${step.key}`, { state });

      if (last) {
        await api.post("/api/portal/v1/setup/complete");
        onClose(true);

        return;
      }

      await refresh();
      setIndex(index + 1);
      window.scrollTo({ top: 0 });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "השמירה נכשלה");
    } finally {
      setBusy(false);
    }
  }, [step.key, last, index, refresh, onClose]);

  return (
    <div className="setup">
      <div className="page-head">
        <h1>הגדרת החשבון</h1>
        <div className="spacer" />
        <button
          className="ghost"
          disabled={busy}
          onClick={() => void settle().then(() => onClose(false))}
        >
          סגור והמשך אחר כך
        </button>
      </div>

      <ol className="setup-steps" aria-label="שלבי הגדרת החשבון">
        {setup.steps.map((s, i) => (
          <li
            key={s.key}
            className={i === index ? "on" : s.state !== "todo" ? "past" : undefined}
            aria-current={i === index ? "step" : undefined}
          >
            <button
              disabled={busy}
              onClick={() => {
                if (i === index) return;

                setError(null);
                void settle().then(() => setIndex(i));
              }}
            >
              <span className="setup-n">{i + 1}</span>
              {TITLES[s.key]}
              {s.state !== "todo" && i !== index && (
                <span className={`setup-state ${s.state}`}>{STATE_LABEL[s.state]}</span>
              )}
            </button>
          </li>
        ))}
      </ol>

      {error !== null && <p className="error">{error}</p>}

      {/* כל שינוי או לחיצה בתוך השלב נחשבים נגיעה בו. ראה settle. */}
      <div
        onChangeCapture={() => { touched.current = true; }}
        onClickCapture={(e) => {
          if ((e.target as HTMLElement).closest("button, a, input, select, textarea, label")) {
            touched.current = true;
          }
        }}
      >

      {step.key === "password" && (
        <PasswordStep setup={setup} busy={busy} onRefresh={refresh} onNext={advance} onLeave={registerLeave} />
      )}

      {step.key === "key" && <KeyStep busy={busy} onNext={advance} onLeave={registerLeave} />}

      {step.key === "networks" && (
        <>
          <Intro title="לאילו רשתות המחשבים רשאים להתחבר?">
            כאן קובעים מה קורה כשמחשב מתחבר לרשת שהחשבון עוד לא מכיר. מי שרוצה
            שהמחשב יגלוש רק ברשת אחת, למשל ה-Wi-Fi של המשרד, בוחר שכל רשת חדשה
            נחסמת עד אישור: הרשת הראשונה שהמחשב יתחבר אליה אחרי ההתקנה תופיע כאן
            לאישור, וכל רשת אחרת תישאר חסומה.
          </Intro>

          <Networks />

          <Footer busy={busy} onNext={() => void advance("done")} onSkip={() => void advance("skipped")} />
        </>
      )}

      {step.key === "whitelist" && (
        <WhitelistStep setup={setup} state={step.state} busy={busy} onNext={advance} onLeave={registerLeave} />
      )}

      {step.key === "extras" && (
        <>
          <Intro
            title="סינון יוטיוב ומנועי AI"
            note={'זמני גלישה אינם חלק מהשלב הזה. הם נקבעים אחרי ההתקנה, לכל מחשב או קבוצה, בלשונית "הגדרות גלישה" תחת "זמני גלישה".'}
          >
            ההגדרות כאן חלות על כל המחשבים בחשבון.
          </Intro>

          <Egress section="content" />

          <Footer busy={busy} onNext={() => void advance("done")} onSkip={() => void advance("skipped")} />
        </>
      )}

      {step.key === "plan" && (
        <PlanStep setup={setup} busy={busy} onRefresh={refresh} onNext={advance} onLeave={registerLeave} />
      )}

      {step.key === "install" && (
        <InstallStep busy={busy} onRefresh={refresh} onNext={advance} onLeave={registerLeave} />
      )}

      </div>
    </div>
  );
}

// ---------------------------------------------------------------- חלקים משותפים

function Intro({
  title,
  note,
  children,
}: {
  title: string;
  /** שורה נפרדת מתחת להסבר, למה שאינו חלק מהשלב. */
  note?: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <div className="panel" style={{ marginBottom: 16 }}>
      <div className="panel-head"><h2>{title}</h2></div>
      <div className="panel-body">
        <p className="muted">{children}</p>
        {note !== undefined && <p className="muted" style={{ marginTop: 10 }}>{note}</p>}
      </div>
    </div>
  );
}

function Footer({
  busy,
  onNext,
  onSkip,
  nextLabel = "המשך",
  nextDisabled = false,
}: {
  busy: boolean;
  onNext: () => void;
  onSkip?: () => void;
  nextLabel?: string;
  nextDisabled?: boolean;
}): JSX.Element {
  return (
    <div className="setup-foot">
      <button className="primary" disabled={busy || nextDisabled} onClick={onNext}>
        {busy ? "שומר…" : nextLabel}
      </button>

      {onSkip && (
        <button className="ghost" disabled={busy} onClick={onSkip}>דלג בינתיים</button>
      )}
    </div>
  );
}

type Next = (state: "done" | "skipped" | "waiting") => Promise<void>;

/**
 * מה לרשום לשלב שיוצאים ממנו בלי "המשך". null משאיר אותו לא מסומן.
 * touched אומר אם נגעו במשהו בשלב.
 */
type LeaveCheck = (touched: boolean) => Promise<"done" | "waiting" | null>;

type RegisterLeave = (check: LeaveCheck | null) => void;

/** רושם את בדיקת היציאה של השלב, ומסיר אותה כשהשלב יורד מהמסך. */
function useLeave(register: RegisterLeave, check: LeaveCheck): void {
  const latest = useRef(check);

  latest.current = check;

  useEffect(() => {
    register((touched) => latest.current(touched));

    return () => register(null);
  }, [register]);
}

// ---------------------------------------------------------------- 1. סיסמה

function PasswordStep({
  setup,
  busy,
  onRefresh,
  onNext,
  onLeave,
}: {
  setup: SetupState;
  busy: boolean;
  onRefresh: () => Promise<SetupState | null>;
  onNext: Next;
  onLeave: RegisterLeave;
}): JSX.Element {
  // סיסמה שכבר קיימת היא שלב שהושלם, גם בלי לחיצה
  useLeave(onLeave, async () => (setup.hasPassword ? "done" : null));

  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const explain = (
    <>
      מי שמחובר לחשבון נשאר מחובר, וכל מי שמתיישב מול המחשב שלך רואה את אותו
      מסך. לכן פעולה שמקלה על ההגנה דורשת סיסמה: כיבוי רשימה לבנה, אישור רשת,
      הוספת אתר מאושר, שינוי נאמן, או מחיקת כתובת שמקבלת התראות. פעולה שמחמירה
      אינה דורשת אותה.
    </>
  );

  if (setup.hasPassword) {
    return (
      <>
        <Intro title="סיסמה לשינויים">{explain}</Intro>

        <div className="panel">
          <div className="panel-body">
            <p>
              <span className="tag ok">מוגדרת</span>{" "}
              לחשבון יש סיסמה, והיא תידרש לפני כל פעולה מקלה. אחרי הקלדה היא אינה
              נדרשת שוב במשך רבע שעה.
            </p>
          </div>
        </div>

        <Footer busy={busy} onNext={() => void onNext("done")} />
      </>
    );
  }

  const weak = next.length > 0 ? passwordProblem(next) : null;
  const ready = next.length > 0 && weak === null && next === again;

  async function save() {
    setSaving(true);
    setError(null);

    try {
      await api.post("/api/portal/v1/auth/password/set", { next });
      await onRefresh();
      await onNext("done");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "השמירה נכשלה");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Intro title="סיסמה לשינויים">
        {explain} נכנסת דרך Google, ולכן לחשבון עדיין אין סיסמה. בלי סיסמה, כל מי
        שיושב מול המחשב שלך יכול להקל על ההגנה.
      </Intro>

      <div className="panel">
        <div className="panel-body" style={{ maxWidth: 420 }}>
          {error !== null && <p className="error">{error}</p>}

          <div className="field">
            <label htmlFor="setup-password">סיסמה חדשה</label>
            <input
              id="setup-password"
              type="password"
              value={next}
              autoComplete="new-password"
              disabled={saving}
              onChange={(e) => setNext(e.target.value)}
            />
            {weak !== null && <div className="field-note bad">{weak}</div>}
            <div className="field-note">{PASSWORD_RULE}. הכניסה דרך Google ממשיכה לעבוד כרגיל.</div>
          </div>

          <div className="field">
            <label htmlFor="setup-password-again">שוב, לאימות</label>
            <input
              id="setup-password-again"
              type="password"
              value={again}
              autoComplete="new-password"
              disabled={saving}
              onChange={(e) => setAgain(e.target.value)}
            />
            {again.length > 0 && next !== again && (
              <div className="field-note bad">שתי הסיסמאות אינן זהות.</div>
            )}
          </div>
        </div>
      </div>

      <Footer
        busy={busy || saving}
        nextLabel="שמור סיסמה והמשך"
        nextDisabled={!ready}
        onNext={() => void save()}
        onSkip={() => void onNext("skipped")}
      />
    </>
  );
}

// ---------------------------------------------------------------- 2. המפתח

interface TrusteeView {
  available: boolean;
  trustees: Array<{ id: string; verified: boolean }>;
}

function KeyStep({
  busy,
  onNext,
  onLeave,
}: {
  busy: boolean;
  onNext: Next;
  onLeave: RegisterLeave;
}): JSX.Element {
  const [holder, setHolder] = useState<"self" | "trustee" | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // אותה הכרעה כמו ב"המשך": נאמן שעוד לא אישר משאיר את השלב ממתין
  useLeave(onLeave, async () => {
    if (holder === "self") return "done";
    if (holder !== "trustee") return null;

    const view = await api.get<TrusteeView>("/api/portal/v1/trustees");

    if (view.trustees.length === 0) return null;

    return view.trustees.every((t) => t.verified) ? "done" : "waiting";
  });

  // מי שכבר מינה נאמן רואה את הבחירה שלו, ולא שאלה ריקה
  useEffect(() => {
    void api.get<TrusteeView>("/api/portal/v1/trustees")
      .then((view) => setHolder((current) => current ?? (view.trustees.length > 0 ? "trustee" : null)))
      .catch(() => undefined);
  }, []);

  async function next() {
    if (holder === "self") {
      await onNext("done");

      return;
    }

    setChecking(true);
    setError(null);

    try {
      const view = await api.get<TrusteeView>("/api/portal/v1/trustees");

      if (view.trustees.length === 0) {
        setError("עוד לא הוזמן נאמן. הזמינו נאמן למטה, או בחרו \"אני בעצמי\".");

        return;
      }

      // נאמן שעוד לא אישר את התפקיד אינו מחזיק בינתיים במפתח
      await onNext(view.trustees.every((t) => t.verified) ? "done" : "waiting");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "הבדיקה נכשלה");
    } finally {
      setChecking(false);
    }
  }

  return (
    <>
      <Intro title="מי מחזיק את המפתח?">
        המפתח הוא הרשות להקל על ההגנה ולהסיר את התוכנה. אפשר להחזיק בו לבד, עם
        הסיסמה מהשלב הקודם, או למסור אותו לנאמן: אדם אחר שסומכים עליו. נאמן
        מתאים במיוחד למי שמגן גם על המחשב של עצמו.
      </Intro>

      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-body">
          <div className="setup-choices" role="radiogroup" aria-label="מי מחזיק את המפתח">
            <label className={holder === "self" ? "on" : undefined}>
              <input
                type="radio"
                name="key-holder"
                checked={holder === "self"}
                onChange={() => setHolder("self")}
              />
              <span>
                <b>אני בעצמי, עם הסיסמה</b>
                <span>כל הקלה והסרה דורשות את סיסמת החשבון. אין אדם נוסף בתמונה.</span>
              </span>
            </label>

            <label className={holder === "trustee" ? "on" : undefined}>
              <input
                type="radio"
                name="key-holder"
                checked={holder === "trustee"}
                onChange={() => setHolder("trustee")}
              />
              <span>
                <b>נאמן</b>
                <span>
                  אדם אחר מקבל זימון בדוא"ל. בוחרים אם הוא רק מקבל הודעה על כל הקלה,
                  או שכל הקלה מחכה לאישור שלו.
                </span>
              </span>
            </label>
          </div>
        </div>
      </div>

      {error !== null && <p className="error">{error}</p>}

      {/*
        המסך הרגיל של הנאמנים, כמו שהוא: הזמנה, בחירה בין "מאשר" ל"רק
        מקבל הודעות", ומצב כל נאמן (הוזמן, אישר). מה שנשמר כאן הוא
        מה שיופיע אחר כך בהגדרות, תחת "נאמן".
      */}
      {holder === "trustee" && <Trustees />}

      <Footer
        busy={busy || checking}
        nextDisabled={holder === null}
        onNext={() => void next()}
        onSkip={() => void onNext("skipped")}
      />
    </>
  );
}

// ---------------------------------------------------------------- 4. רשימה לבנה

function WhitelistStep({
  setup,
  state,
  busy,
  onNext,
  onLeave,
}: {
  setup: SetupState;
  state: StepState;
  busy: boolean;
  onNext: Next;
  onLeave: RegisterLeave;
}): JSX.Element {
  // מי שחוזר לשלב שממתין כבר ענה "כן"
  const [want, setWant] = useState<boolean | null>(state === "waiting" ? true : null);
  const [recorded, setRecorded] = useState(false);

  const hasDevice = setup.deviceCount > 0;

  useLeave(onLeave, async () => {
    if (want === null) return null;

    return want === false || (hasDevice && recorded) ? "done" : "waiting";
  });

  return (
    <>
      <Intro title="לאפשר גלישה רק לאתרים מאושרים?">
        ברשימה לבנה נפתחים רק האתרים שאישרתם, וכל השאר חסום. זו ההגנה החזקה
        ביותר במוצר, והיא מתאימה למחשב שצריך לעבוד מול מספר קטן של אתרים. בלי
        רשימה לבנה המחשב גולש לפי שאר ההגדרות: רשתות, יוטיוב ומנועי AI.
      </Intro>

      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-body">
          <div className="setup-choices" role="radiogroup" aria-label="רשימה לבנה">
            <label className={want === true ? "on" : undefined}>
              <input type="radio" name="want-whitelist" checked={want === true} onChange={() => setWant(true)} />
              <span>
                <b>כן, רק אתרים מאושרים</b>
                <span>הרשימה נבנית לכל מחשב או קבוצה, אחרי ההתקנה.</span>
              </span>
            </label>

            <label className={want === false ? "on" : undefined}>
              <input type="radio" name="want-whitelist" checked={want === false} onChange={() => setWant(false)} />
              <span>
                <b>לא עכשיו</b>
                <span>אפשר להפעיל בכל עת, בלשונית "הגדרות גלישה".</span>
              </span>
            </label>
          </div>
        </div>
      </div>

      {want === true && (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head"><h2>איך בונים את הרשימה</h2></div>

          <div className="panel-body">
            <ol className="setup-how">
              <li>
                <b>מתקינים מחשב.</b> הרשימה שייכת למחשב או לקבוצה, ולכן אין מה
                להגדיר לפני שיש מחשב בחשבון.
              </li>
              <li>
                <b>מפעילים הקלטה.</b> בלשונית "הגדרות גלישה", תחת "רשימה לבנה",
                בוחרים את המחשב ומפעילים "למידה". בזמן ההקלטה הגלישה במחשב
                פתוחה, והמערכת רושמת לאילו אתרים הוא פונה.
              </li>
              <li>
                <b>גולשים במחשב לאתרים הנחוצים.</b> נכנסים לכל אתר שהמחשב צריך
                לעבודה: דוא"ל, מערכות המשרד, בנק.
              </li>
              <li>
                <b>מאשרים ומפעילים.</b> חוזרים לאותו מסך, מסמנים מה לאשר מתוך מה
                שנאסף, עוצרים את ההקלטה ומפעילים את הרשימה.
              </li>
            </ol>

            {hasDevice ? (
              <label className="setup-check">
                <input type="checkbox" checked={recorded} onChange={(e) => setRecorded(e.target.checked)} />
                <span>ההקלטה בוצעה והרשימה פעילה</span>
              </label>
            ) : (
              <p className="muted small">
                <span className="tag warn">ממתין</span>{" "}
                עוד אין מחשב בחשבון. השלב יסומן "ממתין", ותוכלו לחזור אליו אחרי
                ההתקנה ולסמן שההקלטה בוצעה.
              </p>
            )}
          </div>
        </div>
      )}

      <Footer
        busy={busy}
        nextDisabled={want === null}
        onNext={() => void onNext(want === false || (hasDevice && recorded) ? "done" : "waiting")}
        onSkip={() => void onNext("skipped")}
      />
    </>
  );
}

// ---------------------------------------------------------------- 6. תוכנית

interface Plan {
  id: string;
  name: string;
  deviceLimit: number;
  monthly: number;
  yearly: number;
  yearlyDiscountPercent: number | null;
}

interface SubscriptionView {
  used: number;
  subscription: {
    planName: string;
    status: string;
    interval: "monthly" | "yearly";
    price: number;
    deviceLimit: number;
    currentPeriodEnd: string | null;
  } | null;
}

const shekel = (n: number): string =>
  `${n.toLocaleString("he-IL", { maximumFractionDigits: 2 })} ₪`;

function PlanStep({
  setup,
  busy,
  onRefresh,
  onNext,
  onLeave,
}: {
  setup: SetupState;
  busy: boolean;
  onRefresh: () => Promise<SetupState | null>;
  onNext: Next;
  onLeave: RegisterLeave;
}): JSX.Element {
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [current, setCurrent] = useState<SubscriptionView | null>(null);
  const [interval, setIntervalUnit] = useState<"monthly" | "yearly">("monthly");
  const [separate, setSeparate] = useState(setup.billingEmail !== null);
  const [billingEmail, setBillingEmail] = useState(setup.billingEmail ?? "");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [p, s] = await Promise.all([
      api.get<{ plans: Plan[] }>("/api/portal/v1/plans"),
      api.get<SubscriptionView>("/api/portal/v1/subscription"),
    ]);

    // תוכנית בלי מחיר עוד לא נקבעה, ואינה מוצעת
    setPlans(p.plans.filter((plan) => plan.monthly > 0 || plan.yearly > 0));
    setCurrent(s);
  }, []);

  useEffect(() => { void load().catch(() => setPlans([])); }, [load]);

  async function choose(plan: Plan) {
    setWorking(true);
    setError(null);
    setNote(null);

    try {
      await api.post("/api/portal/v1/subscription/plan", { planId: plan.id, interval });
      await load();
      setNote(`נבחרה התוכנית "${plan.name}": ${plan.deviceLimit} מחשבים.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "הבחירה נכשלה");
    } finally {
      setWorking(false);
    }
  }

  const emailOk = !separate || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(billingEmail.trim());

  // כתובת החשבוניות נשמרת רק ב"המשך", ולכן גם ביציאה. כתובת שגויה אינה נשמרת.
  useLeave(onLeave, async (touched) => {
    if (!touched || !emailOk) return null;

    await api.put("/api/portal/v1/account/billing-email", {
      email: separate ? billingEmail.trim() : "",
    });

    return "done";
  });

  async function next() {
    setWorking(true);
    setError(null);

    try {
      await api.put("/api/portal/v1/account/billing-email", {
        email: separate ? billingEmail.trim() : "",
      });

      await onRefresh();
      await onNext("done");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "השמירה נכשלה");
    } finally {
      setWorking(false);
    }
  }

  const sub = current?.subscription ?? null;

  return (
    <>
      <Intro title="תוכנית ותשלום">
        התוכנית קובעת כמה מחשבים אפשר לרשום בחשבון. החשבון נפתח בניסיון: חמישה
        מחשבים למשך חודש, בלי תשלום ובלי כרטיס אשראי. אפשר להישאר בו, או לבחור
        כבר עכשיו תוכנית להמשך.
      </Intro>

      {error !== null && <p className="error">{error}</p>}
      {note !== null && <p className="ok-note">{note}</p>}

      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-head">
          <h2>התוכנית הנוכחית</h2>
        </div>

        <div className="panel-body">
          {sub === null ? (
            <p className="muted">טוען…</p>
          ) : (
            <p>
              <b>{sub.planName}</b>
              {" · "}
              {current!.used} מתוך {sub.deviceLimit} מחשבים רשומים
              {sub.status === "trialing" && sub.currentPeriodEnd !== null && (
                <>
                  {" · "}
                  ניסיון עד {new Date(sub.currentPeriodEnd).toLocaleDateString("he-IL")}
                </>
              )}
            </p>
          )}
        </div>
      </div>

      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-head">
          <h2>תוכניות להמשך</h2>
          <div className="spacer" />

          {plans !== null && plans.length > 0 && (
            <div className="kind-toggle" role="radiogroup" aria-label="תדירות החיוב">
              {(["monthly", "yearly"] as const).map((unit) => (
                <button
                  key={unit}
                  role="radio"
                  aria-checked={interval === unit}
                  onClick={() => setIntervalUnit(unit)}
                >
                  {unit === "monthly" ? "חודשי" : "שנתי"}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="panel-body">
          {plans === null && <p className="muted">טוען…</p>}

          {plans !== null && plans.length === 0 && (
            <p className="muted">
              המחירון עוד לא פורסם. החשבון ממשיך בניסיון, ונודיע בדוא"ל לפני
              שהוא מסתיים.
            </p>
          )}

          {plans !== null && plans.length > 0 && (
            <div className="setup-plans">
              {plans.map((plan) => {
                const chosen = sub !== null && sub.planName === plan.name && sub.interval === interval;

                return (
                  <div key={plan.id} className={chosen ? "setup-plan on" : "setup-plan"}>
                    <b>{plan.name}</b>
                    <span className="muted small">{plan.deviceLimit} מחשבים</span>

                    <span className="setup-price">
                      {shekel(interval === "monthly" ? plan.monthly : plan.yearly)}
                      <small>{interval === "monthly" ? " לחודש" : " לשנה"}</small>
                    </span>

                    <button
                      className={chosen ? undefined : "primary"}
                      disabled={working || chosen}
                      onClick={() => void choose(plan)}
                    >
                      {chosen ? "נבחרה" : "בחר"}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <p className="muted small" style={{ marginTop: 14 }}>
            הבחירה אינה מחייבת כרגע. עד סוף הניסיון לא נגבה דבר, ופרטי אשראי
            יתבקשו רק כשהתשלום המקוון ייפתח. המחירים כוללים מע"מ.
          </p>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head"><h2>לאן לשלוח חשבוניות</h2></div>

        <div className="panel-body" style={{ maxWidth: 460 }}>
          <div className="setup-choices">
            <label className={!separate ? "on" : undefined}>
              <input type="radio" name="billing-to" checked={!separate} onChange={() => setSeparate(false)} />
              <span>
                <b>לכתובת ההרשמה</b>
                <span dir="ltr" style={{ textAlign: "right" }}>{setup.contactEmail ?? ""}</span>
              </span>
            </label>

            <label className={separate ? "on" : undefined}>
              <input type="radio" name="billing-to" checked={separate} onChange={() => setSeparate(true)} />
              <span>
                <b>לכתובת אחרת</b>
                <span>למשל הנהלת החשבונות.</span>
              </span>
            </label>
          </div>

          {separate && (
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor="billing-email">כתובת לחשבוניות</label>
              <input
                id="billing-email"
                type="email"
                dir="ltr"
                value={billingEmail}
                onChange={(e) => setBillingEmail(e.target.value)}
              />
            </div>
          )}
        </div>
      </div>

      <Footer
        busy={busy || working}
        nextDisabled={!emailOk}
        onNext={() => void next()}
        onSkip={() => void onNext("skipped")}
      />
    </>
  );
}

// ---------------------------------------------------------------- 7. התקנה

interface Invites {
  seats: { limit: number | null; used: number; invited: number; free: number | null };
  invites: Array<{
    id: string;
    email: string;
    name: string | null;
    sentAt: string;
    status: "pending" | "installed" | "expired" | "canceled";
  }>;
}

const INVITE_STATUS: Record<Invites["invites"][number]["status"], { label: string; tone: string }> = {
  pending: { label: "נשלח, עוד לא הותקן", tone: "tag warn" },
  installed: { label: "הותקן", tone: "tag ok" },
  expired: { label: "פג תוקף", tone: "tag" },
  canceled: { label: "בוטל", tone: "tag" },
};

function InstallStep({
  busy,
  onRefresh,
  onNext,
  onLeave,
}: {
  busy: boolean;
  onRefresh: () => Promise<SetupState | null>;
  onNext: Next;
  onLeave: RegisterLeave;
}): JSX.Element {
  // מחשב מותקן משלים את השלב. קובץ שנוצר או זימון שנשלח משאירים אותו ממתין.
  useLeave(onLeave, async (touched) => {
    const fresh = await onRefresh();

    if ((fresh?.deviceCount ?? 0) > 0) return "done";

    return touched ? "waiting" : null;
  });

  const [data, setData] = useState<Invites | null>(null);
  const [emails, setEmails] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    setData(await api.get<Invites>("/api/portal/v1/install-invites"));
  }, []);

  useEffect(() => { void load().catch(() => undefined); }, [load]);

  // כתובת בשורה, או מופרדות בפסיק או ברווח
  const list = emails.split(/[\s,;]+/).map((e) => e.trim()).filter((e) => e.length > 0);
  const free = data?.seats.free ?? null;
  const tooMany = free !== null && list.length > free;

  async function send() {
    setSending(true);
    setError(null);
    setNote(null);

    try {
      const result = await api.post<{ sent: number; failed: string[] }>(
        "/api/portal/v1/install-invites",
        { invites: list.map((email) => ({ email })) },
      );

      setNote(result.failed.length === 0
        ? `נשלחו ${result.sent} זימונים.`
        : `נשלחו ${result.sent} זימונים. השליחה נכשלה לכתובות: ${result.failed.join(", ")}.`);

      setEmails("");
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "השליחה נכשלה");
      await load().catch(() => undefined);
    } finally {
      setSending(false);
    }
  }

  const [acting, setActing] = useState<string | null>(null);

  async function act(invite: Invites["invites"][number], what: "cancel" | "resend") {
    setActing(invite.id);
    setError(null);
    setNote(null);

    try {
      await api.post(`/api/portal/v1/install-invites/${invite.id}/${what}`);

      setNote(what === "cancel"
        ? `הזימון ל-${invite.email} בוטל. הקישור שנשלח אינו עובד עוד, והרישיון התפנה.`
        : `נשלח זימון חדש ל-${invite.email}. הקישור הקודם אינו עובד עוד.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "הפעולה נכשלה");
    } finally {
      await load().catch(() => undefined);
      setActing(null);
    }
  }

  async function finish() {
    const fresh = await onRefresh();

    // בלי מחשב מותקן האשף נסגר, והחשבון עוד לא מוגדר במלואו
    await onNext((fresh?.deviceCount ?? 0) > 0 ? "done" : "waiting");
  }

  return (
    <>
      <Intro title="התקנה במחשבים">
        מתקינים במחשב שמולו יושבים, או שולחים זימון בדוא"ל למי שיתקין במחשב שלו.
        כל מחשב שנרשם תופס רישיון אחד מתוך התוכנית.
      </Intro>

      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-head"><h2>מה זה קוד הרישום</h2></div>

        <div className="panel-body">
          <p className="muted">
            קוד הרישום מקשר את ההתקנה לחשבון שלך: הוא מה שאומר למתקין לאיזה חשבון
            המחשב שייך. הקוד נראה כך: <span dir="ltr" className="num">ENR-4F2A…</span>,
            והוא כבר נמצא בשם קובץ ההתקנה. לכן מספיק להוריד את הקובץ ולהריץ אותו,
            בלי להקליד דבר, ואסור לשנות את שם הקובץ.
          </p>

          <p className="muted">
            את הקוד מקלידים ביד רק במקרה אחד: כשהמתקין מבקש אותו, למשל אם הדפדפן
            שינה את שם הקובץ בהורדה. קוד שנשלח בזימון מתאים למחשב אחד. מי שמחזיק
            בקוד יכול לרשום מחשב בחשבון, ולכן לא מפרסמים אותו.
          </p>
        </div>
      </div>

      {data !== null && data.seats.limit !== null && (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-body">
            <p>
              <b>{data.seats.free}</b> רישיונות פנויים מתוך {data.seats.limit}
              <span className="muted">
                {" · "}{data.seats.used} מחשבים רשומים, {data.seats.invited} זימונים פתוחים
              </span>
            </p>

            {data.seats.free === 0 && (
              <p className="error" style={{ marginTop: 10 }}>
                אין רישיון פנוי. כדי להתקין מחשב נוסף צריך לבחור תוכנית גדולה יותר
                בשלב הקודם, או להסיר מחשב מהחשבון.
              </p>
            )}
          </div>
        </div>
      )}

      <AddDevice />

      <div className="panel" style={{ margin: "16px 0" }}>
        <div className="panel-head"><h2>זימון להתקנה בדוא"ל</h2></div>

        <div className="panel-body" style={{ maxWidth: 520 }}>
          <p className="muted small">
            כל נמען מקבל קישור הורדה אישי למחשב אחד, עם הוראות. הקישור תקף 14 ימים.
          </p>

          {error !== null && <p className="error">{error}</p>}
          {note !== null && <p className="ok-note">{note}</p>}

          <div className="field">
            <label htmlFor="invite-emails">כתובות דוא"ל, אחת בכל שורה</label>
            <textarea
              id="invite-emails"
              dir="ltr"
              rows={3}
              value={emails}
              disabled={sending}
              onChange={(e) => setEmails(e.target.value)}
            />

            {tooMany && (
              <div className="field-note bad">
                הוזנו {list.length} כתובות, ויש {free} רישיונות פנויים.
              </div>
            )}
          </div>

          <button
            className="primary"
            disabled={sending || list.length === 0 || tooMany}
            onClick={() => void send()}
          >
            {sending ? "שולח…" : list.length > 1 ? `שלח ${list.length} זימונים` : "שלח זימון"}
          </button>
        </div>

        {data !== null && data.invites.length > 0 && (
          <table className="setup-invites">
            <thead>
              <tr><th>נמען</th><th>נשלח</th><th>מצב</th><th></th></tr>
            </thead>
            <tbody>
              {data.invites.map((invite) => (
                <tr key={invite.id}>
                  <td dir="ltr" style={{ textAlign: "right" }}>{invite.email}</td>
                  <td>{new Date(invite.sentAt).toLocaleDateString("he-IL")}</td>
                  <td><span className={INVITE_STATUS[invite.status].tone}>{INVITE_STATUS[invite.status].label}</span></td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    {(invite.status === "pending" || invite.status === "expired") && (
                      <button
                        className="link"
                        disabled={acting !== null}
                        onClick={() => void act(invite, "resend")}
                      >
                        {acting === invite.id ? "רגע…" : "שלח שוב"}
                      </button>
                    )}
                    {invite.status === "pending" && (
                      <button
                        className="link"
                        style={{ marginInlineStart: 12 }}
                        disabled={acting !== null}
                        onClick={() => void act(invite, "cancel")}
                      >
                        בטל
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Footer busy={busy} nextLabel="סיום האשף" onNext={() => void finish()} />
    </>
  );
}

import { useCallback, useEffect, useState } from "react";

import { api, ApiError } from "../api";

/**
 * הגדרות החיבור: לאילו רשתות המחשב רשאי להתחבר.
 *
 * ארבע רמות. שלוש הוותיקות (מחמיר, מאוזן, מקל) הן תשובה מוכנה
 * לשאלה "מה עושים עם רשת חדשה". הרביעית, "הגדרה ידנית", נותנת
 * לבעל החשבון לענות בעצמו: רשתות לפי שם, ורשתות לפי סוג הסינון
 * ורמתו.
 *
 * אותו רכיב לשלושה היקפים. לחשבון הוא קובע את ברירת המחדל. לקבוצה
 * ולמחשב הוא קובע חריגה, ויש בו אפשרות נוספת בראש הרשימה: בלי
 * חריגה, כלומר לפי ההגדרה שמעל.
 *
 * רמה נשמרת בלחיצה, כמו עד היום. הגדרה ידנית נשמרת בכפתור: היא
 * מורכבת מכמה בחירות, ושמירה אחרי כל סימון הייתה שולחת לנאמן
 * בקשת אישור על כל תיבה.
 */

type Mode = "strict" | "balanced" | "lenient" | "custom";

interface FilterPermit {
  provider: string;
  /** null: כל רמה. */
  levels: string[] | null;
}

interface Rule {
  mode: Mode;
  names: string[];
  filters: FilterPermit[];
}

interface Provider {
  key: string;
  name: string;
  /** הרמות כפי שהספק מציג אותן, מהמקלה למחמירה. ריק: אין רמות. */
  levels: string[];
}

interface Response {
  account: Rule;
  floor: Mode;
  overrides: Array<Rule & { kind: "group" | "device"; id: string; label: string | null }>;
  providers: Provider[];
}

export type RuleScope =
  | { kind: "account" }
  | { kind: "group"; id: string }
  | { kind: "device"; id: string };

const RANK: Record<Mode, number> = { strict: 1, custom: 2, balanced: 2, lenient: 3 };

const MODES: Array<{ key: Mode; title: string; detail: string }> = [
  {
    key: "strict",
    title: "מחמיר",
    detail: "כל רשת חדשה נחסמת עד שתאושר כאן, גם אם היא מסוננת.",
  },
  {
    key: "balanced",
    title: "מאוזן",
    detail: "רשת חדשה בדרגת סינון מקבילה, כלומר אותו ספק סינון ואותה רמה כמו רשת שכבר אושרה, מותרת אוטומטית. כל השאר ממתין לאישור.",
  },
  {
    key: "lenient",
    title: "מקל",
    detail: "כל רשת חדשה מותרת, ונשלחת התראה. מתאים למעקב בלבד, לא לחסימה.",
  },
  {
    key: "custom",
    title: "הגדרה ידנית",
    detail: "בוחרים בעצמכם: רשתות לפי שם, ורשתות לפי סוג הסינון ורמתו. כל השאר ממתין לאישור.",
  },
];

const EMPTY: Rule = { mode: "custom", names: [], filters: [] };

export function ConnectionRules({ scope }: { scope: RuleScope }): JSX.Element {
  const [data, setData] = useState<Response | null>(null);
  const [draft, setDraft] = useState<Rule | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const scopeId = scope.kind === "account" ? null : scope.id;

  const load = useCallback(async () => {
    try {
      const next = await api.get<Response>("/api/portal/v1/connection-rules");

      setData(next);
      setError(null);

      return next;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "טעינת הגדרות החיבור נכשלה");

      return null;
    }
  }, []);

  // מעבר להיקף אחר מבטל טיוטה שנפתחה על הקודם
  useEffect(() => {
    setDraft(null);
    setNote(null);
    setNameInput("");
    void load();
  }, [load, scope.kind, scopeId]);

  if (data === null) {
    return error !== null ? <p className="error">{error}</p> : <p className="muted">טוען…</p>;
  }

  const override = scope.kind === "account"
    ? null
    : data.overrides.find((o) => o.kind === scope.kind && o.id === scope.id) ?? null;

  /** מה שמור עכשיו להיקף הזה. null בקבוצה או במחשב בלי חריגה. */
  const saved: Rule | null = scope.kind === "account" ? data.account : override;

  // מה שמוצג: טיוטה פתוחה של הגדרה ידנית, או מה ששמור
  const shown = draft ?? saved;
  const mode: Mode | "inherit" = shown?.mode ?? "inherit";

  async function save(rule: Rule): Promise<void> {
    setBusy(true);
    setError(null);
    setNote(null);

    try {
      await api.put("/api/portal/v1/connection-rules", {
        scope,
        mode: rule.mode,
        names: rule.names,
        filters: rule.filters,
      });

      setDraft(null);
      await load();
      setNote("ההגדרה נשמרה. המחשבים מקבלים אותה בדיווח הבא שלהם, בדרך כלל תוך שלוש דקות.");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "השמירה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  async function inherit(): Promise<void> {
    setDraft(null);

    if (override === null || scope.kind === "account") return;

    setBusy(true);
    setError(null);
    setNote(null);

    try {
      await api.del(`/api/portal/v1/connection-rules/${scope.kind}/${scope.id}`);
      await load();
      setNote("החריגה בוטלה.");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "הביטול נכשל");
    } finally {
      setBusy(false);
    }
  }

  function choose(next: Mode): void {
    setNote(null);
    setError(null);

    if (next === "custom") {
      // נפתחת טיוטה. ההגדרה הידנית נשמרת רק בכפתור.
      setDraft(saved?.mode === "custom" ? { ...saved } : { ...EMPTY });

      return;
    }

    void save({ mode: next, names: [], filters: [] });
  }

  // ---- עריכת הטיוטה ----

  const editing = draft ?? (saved?.mode === "custom" ? saved : null);

  function update(change: Partial<Rule>): void {
    setDraft({ ...(editing ?? EMPTY), ...change });
  }

  function addName(): void {
    const name = nameInput.trim();

    if (name === "" || editing === null) return;

    if (!editing.names.some((n) => n.toLowerCase() === name.toLowerCase())) {
      update({ names: [...editing.names, name] });
    }

    setNameInput("");
  }

  function permitFor(provider: string): FilterPermit | null {
    return editing?.filters.find((f) => f.provider === provider) ?? null;
  }

  function setPermit(provider: string, permit: FilterPermit | null): void {
    if (editing === null) return;

    const rest = editing.filters.filter((f) => f.provider !== provider);

    update({ filters: permit === null ? rest : [...rest, permit] });
  }

  function toggleLevel(provider: Provider, level: string): void {
    const current = permitFor(provider.key);

    // מ"כל רמה" לבחירה מפורשת: מתחילים מכל הרמות, ומורידים את זו שנלחצה
    const levels = current === null
      ? [level]
      : current.levels === null
        ? provider.levels.filter((l) => l !== level)
        : current.levels.includes(level)
          ? current.levels.filter((l) => l !== level)
          : [...current.levels, level];

    setPermit(provider.key, levels.length === 0 ? null : { provider: provider.key, levels });
  }

  const dirty = draft !== null;
  const emptyCustom = editing !== null && editing.names.length === 0 && editing.filters.length === 0;

  return (
    <section className="policy-block">
      <h3>
        {scope.kind === "account"
          ? "לאילו רשתות המחשבים רשאים להתחבר"
          : "הגדרות החיבור להיקף הזה"}
      </h3>

      {error !== null && <p className="error">{error}</p>}
      {note !== null && <p className="ok-note">{note}</p>}

      <div className="policy-options conn-modes">
        {scope.kind !== "account" && (
          <label className={`policy-option${mode === "inherit" ? " selected" : ""}`}>
            <input
              type="radio"
              name={`conn-mode-${scopeId}`}
              checked={mode === "inherit"}
              disabled={busy}
              onChange={() => void inherit()}
            />
            <span className="policy-title">בלי חריגה</span>
            <span className="policy-detail">
              {scope.kind === "device"
                ? "המחשב מתנהג לפי ההגדרה של הקבוצה שלו, ואם אין לה, לפי החשבון."
                : "הקבוצה מתנהגת לפי ההגדרה של החשבון."}
            </span>
          </label>
        )}

        {MODES.map((m) => {
          // הרצפה שנקבעה בהתקנה: מה שמתיר יותר ממנה אינו ניתן לבחירה
          const aboveFloor = RANK[m.key] > RANK[data.floor];

          return (
            <label
              key={m.key}
              className={`policy-option${mode === m.key ? " selected" : ""}${aboveFloor ? " off" : ""}`}
            >
              <input
                type="radio"
                name={`conn-mode-${scopeId}`}
                checked={mode === m.key}
                disabled={busy || aboveFloor}
                onChange={() => choose(m.key)}
              />
              <span className="policy-title">{m.title}</span>
              <span className="policy-detail">
                {aboveFloor ? "לא זמין: בהתקנה נקבע שהחשבון לא יקל עד כדי כך." : m.detail}
              </span>
            </label>
          );
        })}
      </div>

      {mode === "custom" && editing !== null && (
        <div className="conn-custom">
          <div className="conn-part">
            <h4>רשתות לפי שם</h4>

            <p className="muted small">
              רשת ששמה ברשימה מותרת, גם אם אינה מסוננת. שם רשת אפשר לזייף: מי
              שקורא לשיתוף האינטרנט בטלפון שלו בשם הזה יעבור. לרשת שחשוב לזהות
              בוודאות עדיף לאשר אותה עצמה, ברשימת הרשתות למטה.
            </p>

            {editing.names.length > 0 && (
              <ul className="conn-names">
                {editing.names.map((name) => (
                  <li key={name}>
                    <span dir="auto">{name}</span>
                    <button
                      className="ghost"
                      disabled={busy}
                      aria-label={`הסר את ${name}`}
                      onClick={() => update({ names: editing.names.filter((n) => n !== name) })}
                    >
                      הסר
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="conn-add">
              <input
                id={`conn-name-${scopeId}`}
                value={nameInput}
                disabled={busy}
                maxLength={64}
                dir="auto"
                placeholder="שם הרשת, בדיוק כפי שהוא מופיע במחשב"
                aria-label="שם רשת להוספה"
                onChange={(e) => setNameInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addName(); } }}
              />
              <button disabled={busy || nameInput.trim() === ""} onClick={addName}>הוסף</button>
            </div>
          </div>

          <div className="conn-part">
            <h4>רשתות לפי סינון</h4>

            <p className="muted small">
              רשת שעוברת דרך ספק שסומן מותרת. בספק שמדווח רמת סינון אפשר להגביל
              לרמות מסוימות; אז רשת שהרמה שלה לא נקראה אינה עוברת.
            </p>

            {data.providers.length === 0 ? (
              <p className="muted">אין ספקי סינון מוגדרים במערכת.</p>
            ) : (
              <ul className="conn-providers">
                {data.providers.map((provider) => {
                  const permit = permitFor(provider.key);
                  const on = permit !== null;

                  return (
                    <li key={provider.key} className={on ? "on" : undefined}>
                      <label className="conn-provider">
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={busy}
                          onChange={() => setPermit(
                            provider.key,
                            on ? null : { provider: provider.key, levels: null },
                          )}
                        />
                        <b>{provider.name}</b>

                        <span className="muted small">
                          {!on
                            ? "חסום"
                            : permit.levels === null
                              ? provider.levels.length > 0 ? "כל רמה" : "מותר"
                              : `רק: ${permit.levels.join(", ")}`}
                        </span>
                      </label>

                      {on && provider.levels.length > 0 && (
                        <div className="conn-levels" role="group" aria-label={`רמות הסינון של ${provider.name}`}>
                          <label>
                            <input
                              type="checkbox"
                              checked={permit.levels === null}
                              disabled={busy}
                              onChange={() => setPermit(provider.key, {
                                provider: provider.key,
                                levels: permit.levels === null ? [...provider.levels] : null,
                              })}
                            />
                            כל רמה
                          </label>

                          {provider.levels.map((level) => (
                            <label key={level}>
                              <input
                                type="checkbox"
                                checked={permit.levels === null || permit.levels.includes(level)}
                                disabled={busy}
                                onChange={() => toggleLevel(provider, level)}
                              />
                              {level}
                            </label>
                          ))}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="conn-save">
            <button
              className="primary"
              disabled={busy || !dirty || emptyCustom}
              onClick={() => { if (draft !== null) void save(draft); }}
            >
              {busy ? "שומר…" : "שמור הגדרה ידנית"}
            </button>

            {dirty && (
              <button className="ghost" disabled={busy} onClick={() => setDraft(null)}>בטל שינויים</button>
            )}

            {emptyCustom && (
              <span className="muted small">יש לבחור לפחות שם רשת אחד או סוג סינון אחד.</span>
            )}

            {dirty && !emptyCustom && <span className="muted small">יש שינויים שלא נשמרו.</span>}
          </div>
        </div>
      )}

      <p className="muted small">
        רשת שאושרה או נחסמה במפורש ברשימה למטה נשארת כך בכל הגדרה. שיתוף אינטרנט
        מטלפון שזוהה בוודאות נחסם כשלא זוהה בו סינון.
      </p>
    </section>
  );
}

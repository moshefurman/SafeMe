import { useCallback, useEffect, useState } from "react";
import { BrowserContentSettings, type SaveResult } from "../components/BrowserContentSettings";
import { OnOff } from "../components/OnOff";

import { api, ApiError } from "../api";
import { customKeywords, effectiveKeywords, missingDefaults } from "../data/default-blocked-keywords";
import type { BrowserRule, EgressMode, EgressResponse, EgressRule } from "../types";

/**
 * הגדרות הגלישה של כל החשבון, בשני חלקים: סינון תוכן (יוטיוב ומנועי
 * AI) וחסימת VPN ותוכנות עקיפה, שמוצגת בלשונית "חיבורים מרוחקים".
 *
 * שינוי מפרסם מדיניות חתומה חדשה, והמחשבים מקבלים אותה בפעימה הבאה.
 */

const MODES: Record<EgressMode, { title: string; detail: string; risk: string }> = {
  ispLevel: {
    title: "רגיל (מומלץ)",
    detail: "הגלישה עובדת כרגיל. הסינון של הספק ממשיך לעבוד, ורק תוכנות עקיפה נחסמות.",
    risk: "אתרים, דוא\"ל ווידאו עובדים. VPN ותוכנות עקיפה — נחסמים.",
  },
  proxyEndpoint: {
    title: "מחמיר: רק דרך שרתי הספק",
    detail: "כל הגלישה חייבת לעבור דרך שרתי הספק. הגנה מקסימלית, אבל דורשת הגדרה מדויקת.",
    risk:
      "אם הכתובות שגויות, כל המחשבים יישארו בלי אינטרנט. "
      + "לא לבחור בזה בלי לבדוק מול הספק.",
  },
};

/** מה שמוצג למנהל: הרשימה השמורה בלי ברירת המחדל הנסתרת. */
function shown(browser: BrowserRule): BrowserRule {
  return {
    ...browser,
    youtubeAllowedChannels: browser.youtubeAllowedChannels ?? [],
    aiSafeMode: browser.aiSafeMode ?? false,
    aiBlockedKeywords: customKeywords(browser.aiBlockedKeywords ?? []),
  };
}

const EGRESS_URL = "/api/portal/v1/settings/egress";

export function Egress({ section }: { section: "content" | "bypass" }): JSX.Element {
  // ברירת המחדל התעדכנה מאז השמירה האחרונה, והמחשבים עוד לא קיבלו אותה
  const [stale, setStale] = useState(false);
  const [data, setData] = useState<EgressResponse | null>(null);
  const [draft, setDraft] = useState<EgressRule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api.get<EgressResponse>(EGRESS_URL);

      setDraft(result.rule);
      setStale(result.browser.aiSafeMode === true
        && missingDefaults(result.browser.aiBlockedKeywords ?? []));
      setData({ ...result, browser: shown(result.browser) });
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "טעינת ההגדרה נכשלה");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /*
   * שמירת חסימת העקיפות. שדות הדפדפן אינם נשלחים, והשרת משאיר
   * אותם כמו שהם: הם נשמרים בנפרד, כל אחד בלחיצה שלו.
   */
  const save = useCallback(async () => {
    if (draft === null) return;

    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const result = await api.post<EgressResponse & { note: string }>(EGRESS_URL, ruleBody(draft));

      setNotice(`נשמר. ${result.note}`);
      setData({ ...result, browser: shown(result.browser) });
      setDraft(result.rule);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "השמירה נכשלה");
    } finally {
      setBusy(false);
    }
  }, [draft]);

  /*
   * שמירה של הגדרת דפדפן אחת. המסלול דורש את כלל היציאה בכל בקשה,
   * ולכן הוא נשלח כמו שהוא שמור. מהדפדפן נשלח רק מה שהשתנה.
   *
   * יוצא מהכלל: הפעלת הסינון במנועי AI שולחת גם את רשימת המילים.
   * בלעדיה מי שמפעיל בפעם הראשונה היה נשאר עם רשימה ריקה.
   */
  const saveContent = useCallback(async (patch: Partial<BrowserRule>, saved: BrowserRule): Promise<SaveResult> => {
    if (data === null) throw new Error("ההגדרה עוד לא נטענה");

    const keywords = patch.aiBlockedKeywords ?? (patch.aiSafeMode === true ? saved.aiBlockedKeywords : undefined);

    const result = await api.post<EgressResponse & { note: string }>(EGRESS_URL, {
      ...ruleBody(data.rule),
      ...patch,
      ...(keywords !== undefined && { aiBlockedKeywords: effectiveKeywords(keywords) }),
    });

    const next = shown(result.browser);

    setData({ ...result, browser: next });

    return { saved: next, note: result.note };
  }, [data]);

  if (error !== null && draft === null) return <p className="error">{error}</p>;
  if (draft === null || data === null) return <p className="muted">טוען…</p>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(data.rule);
  const update = (patch: Partial<EgressRule>) => setDraft({ ...draft, ...patch });

  return (
    <div className="egress">
      <p className="muted small">
        {section === "content"
          ? "חל על כל המחשבים בחשבון. קבוצה יכולה לקבל הגדרה משלה: בוחרים אותה בבורר שלמעלה."
          : "חל על כל המחשבים בחשבון."}
      </p>

      {error !== null && <p className="error">{error}</p>}
      {notice !== null && <p className="ok-note">{notice}</p>}

      {section === "content" && (
        <BrowserContentSettings initial={data.browser} initialStale={stale} save={saveContent} />
      )}

      {section === "bypass" && (<>
      {/* ─────────────────────────────── חסימת עקיפות */}

      <section className="eg-main">
        <p className="muted small">
          VPN ותוכנות עקיפה מאפשרים לגלוש בלי שהסינון רואה. ההגדרה הזו חוסמת אותם.
        </p>

        <OnOff
          title="חסימת VPN ותוכנות עקיפה"
          value={draft.enabled}
          disabled={busy}
          onChange={(next) => update({ enabled: next })}
          on="תוכנות עקיפה חסומות בכל המחשבים."
          off="אין חסימה של תוכנות עקיפה."
        />
      </section>

      {draft.enabled && (
        <details className="eg-advanced">
          <summary>הגדרות מתקדמות</summary>

          {/* ─────────────────────────────── רמת חסימה */}

          <section>
            <h3>רמת חסימה</h3>

            <div className="eg-modes">
              {(Object.keys(MODES) as EgressMode[]).map((key) => (
                <label
                  key={key}
                  className={`eg-mode${draft.mode === key ? " selected" : ""}${
                    key === "proxyEndpoint" ? " strict" : ""
                  }`}
                >
                  <input
                    type="radio"
                    name="egress-mode"
                    checked={draft.mode === key}
                    disabled={busy}
                    onChange={() => update({ mode: key })}
                  />
                  <span className="eg-mode-title">{MODES[key].title}</span>
                  <span className="eg-mode-detail">{MODES[key].detail}</span>
                  <span
                    className={key === "proxyEndpoint" ? "eg-mode-risk danger" : "eg-mode-risk"}
                  >
                    {MODES[key].risk}
                  </span>
                </label>
              ))}
            </div>
          </section>

          {/* ─────────────────────────────── כתובות */}

          {draft.mode === "proxyEndpoint" && (
            <section>
              <h3>כתובות שרתי הספק</h3>

              <CidrList
                values={draft.providerCidrs}
                disabled={busy}
                placeholder="192.0.2.0/24"
                onChange={(providerCidrs) => update({ providerCidrs })}
              />

              <p className="muted small">
                חובה. בקש את הרשימה מהספק — כתובת שגויה תנתק את כל המחשבים.
              </p>
            </section>
          )}

          <section>
            <h3>כתובות שרתי הסינון</h3>

            <CidrList
              values={draft.resolvers}
              disabled={busy}
              placeholder="198.51.100.5/32"
              onChange={(resolvers) => update({ resolvers })}
            />

            <p className="muted small">
              כתובות שרתי הסינון של הספק. כשהרשימה מלאה, רק הם יענו לבקשות גלישה.
              רשימה ריקה מאפשרת לעקוף את הסינון.
            </p>
          </section>

          {/* ─────────────────────────────── גלישה מהירה */}

          <section>
            <OnOff
              title="גלישה מהירה"
              value={draft.allowQuic}
              disabled={busy}
              onChange={(next) => update({ allowQuic: next })}
              onLabel="מופעלת"
              offLabel="כבויה"
              on="הגלישה מהירה יותר, אבל חלק מהסינון עלול לא לעבוד. כדאי לכבות אם הספק אומר שצריך."
              off="הסינון עובד על כל הגלישה. כדאי להפעיל רק אם אתרים לא נטענים כמו שצריך."
            />
          </section>

          {/* ─────────────────────────────── מה עוד נחסם */}

          <section>
            <h3>נחסם אוטומטית</h3>

            <p className="muted small">
              דברים שנחסמים תמיד, בלי קשר להגדרות. הרשימה מתעדכנת מהשרת.
            </p>

            <div className="eg-blocks">
              {draft.blockedPorts.map((b) => (
                <span key={`${b.port}/${b.protocol}`} className="eg-chip">
                  {b.label || `פורט ${b.port}`}
                </span>
              ))}
              {draft.blockedCidrs.length > 0 && (
                <span className="eg-chip">
                  שרתי DNS לא מסוננים ({draft.blockedCidrs.length})
                </span>
              )}
              {draft.blockInbound && <span className="eg-chip">חיבורים נכנסים</span>}
            </div>
          </section>
        </details>
      )}
      </>)}

      {/* ─────────────────────────────── שמירה */}

      {section === "bypass" && (
        <div className="eg-actions">
          <button disabled={!dirty || busy} onClick={() => void save()}>
            {busy ? "שומר…" : "שמור"}
          </button>

          {dirty && (
            <button className="ghost" disabled={busy} onClick={() => setDraft(data.rule)}>
              בטל שינויים
            </button>
          )}

          <span className="muted small">
            {dirty
              ? "השינויים יגיעו למחשבים תוך כמה דקות."
              : data.version === null
                ? "עוד לא שמרת הגדרות."
                : ""}
          </span>
        </div>
      )}
    </div>
  );
}

/** השדות של כלל היציאה, כפי שהמסלול מצפה להם. */
function ruleBody(rule: EgressRule) {
  return {
    enabled: rule.enabled,
    mode: rule.mode,
    allowQuic: rule.allowQuic,
    resolvers: rule.resolvers,
    providerCidrs: rule.providerCidrs,
  };
}

interface CidrListProps {
  values: string[];
  disabled: boolean;
  placeholder: string;
  onChange: (values: string[]) => void;
}

function CidrList({ values, disabled, placeholder, onChange }: CidrListProps): JSX.Element {
  return (
    <textarea
      className="eg-cidrs"
      dir="ltr"
      rows={Math.max(3, values.length + 1)}
      disabled={disabled}
      placeholder={placeholder}
      value={values.join("\n")}
      onChange={(e) =>
        onChange(
          e.target.value
            .split("\n")
            .map((x) => x.trim())
            .filter((x) => x.length > 0),
        )
      }
    />
  );
}

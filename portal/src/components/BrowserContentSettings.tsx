import { useState } from "react";

import { ApiError } from "../api";
import type { BrowserRule } from "../types";
import { OnOff } from "./OnOff";

/**
 * הגדרות יוטיוב ומנועי AI, לחשבון או לקבוצה.
 *
 * אין כאן כפתור שמירה כללי. מתג נשמר בלחיצה, כמו בשאר המסכים: מי
 * שבחר "פעיל" וראה אותו מודגש הניח שזה נשמר, והכפתור שבתחתית המסך
 * לא אמר לו אחרת. רק שתי הרשימות מוקלדות, ולכן לכל אחת שמירה משלה,
 * צמודה לשדה, שמופיעה כשיש בו שינוי.
 *
 * מה שמוצג הוא תמיד מה ששמור. שמירה שנכשלה, או שממתינה לאישור
 * הנאמן, מחזירה את המתג למצבו, וההודעה מופיעה מתחתיו.
 */

type Field = "audio" | "thumbnails" | "ai" | "channels" | "keywords";

export interface SaveResult {
  saved: BrowserRule;
  note: string;
}

function lines(text: string): string[] {
  return text.split("\n").map((l) => l.trim()).filter((l) => l !== "");
}

function same(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export function BrowserContentSettings({
  initial,
  initialStale = false,
  group = false,
  save,
}: {
  /** מה ששמור עכשיו. המילים החסומות בלי הרשימה המובנית. */
  initial: BrowserRule;
  /** הרשימה המובנית התעדכנה מאז השמירה האחרונה. */
  initialStale?: boolean;
  /** בתוך לוח של קבוצה: כותרות קטנות יותר. */
  group?: boolean;
  /** שולח את השינוי. מקבל גם את מה ששמור, למי שחייב לשלוח הכול. */
  save: (patch: Partial<BrowserRule>, saved: BrowserRule) => Promise<SaveResult>;
}): JSX.Element {
  const [saved, setSaved] = useState(initial);
  const [stale, setStale] = useState(initialStale);
  const [pending, setPending] = useState<Partial<BrowserRule> | null>(null);
  const [busy, setBusy] = useState<Field | null>(null);
  const [status, setStatus] = useState<{ field: Field; ok: boolean; text: string } | null>(null);
  const [channelsText, setChannelsText] = useState(initial.youtubeAllowedChannels.join("\n"));
  const [keywordsText, setKeywordsText] = useState(initial.aiBlockedKeywords.join("\n"));

  const apply = async (
    field: Field,
    patch: Partial<BrowserRule>,
    after?: (result: BrowserRule) => void,
  ): Promise<void> => {
    setBusy(field);
    setPending(patch);
    setStatus(null);

    try {
      const result = await save(patch, saved);

      setSaved(result.saved);
      after?.(result.saved);
      setStatus({ field, ok: true, text: `נשמר. ${result.note}` });
    } catch (e) {
      setStatus({ field, ok: false, text: e instanceof ApiError ? e.message : "השמירה נכשלה" });
    } finally {
      setBusy(null);
      setPending(null);
    }
  };

  const shown = { ...saved, ...pending };
  const locked = busy !== null;

  const channelsDirty = !same(lines(channelsText), saved.youtubeAllowedChannels);
  const keywordsDirty = !same(lines(keywordsText), saved.aiBlockedKeywords) || stale;

  const result = (field: Field): JSX.Element | null =>
    status?.field === field
      ? <p className={status.ok ? "ok small" : "error"} role="status">{status.text}</p>
      : null;

  const listActions = (field: Field, onSave: () => void, onCancel: (() => void) | null): JSX.Element => (
    <div style={{ display: "flex", gap: 10, marginTop: 8 }}>
      <button disabled={locked} onClick={onSave}>
        {busy === field ? "שומר…" : "שמור"}
      </button>

      {onCancel !== null && (
        <button className="ghost" disabled={locked} onClick={onCancel}>בטל</button>
      )}
    </div>
  );

  const youtube = (
    <>
      <OnOff
        title="יוטיוב בשמע בלבד"
        value={shown.youtubeAudioOnly}
        disabled={locked}
        onChange={(next) => void apply("audio", { youtubeAudioOnly: next })}
        on="אפשר לשמוע סרטונים אבל לא לצפות בהם. דפדפנים שאינם Chrome, Edge או Brave נחסמים."
        off="יוטיוב עובד כרגיל, בלי הגבלה."
      />
      {result("audio")}

      {shown.youtubeAudioOnly && (
        <div className="eg-channels" style={{ marginTop: 8 }}>
          <b>ערוצים שבהם רואים את הסרטונים</b>
          <span className="muted small">
            {" "}קישור לערוץ או שם הערוץ, אחד בכל שורה. למשל: youtube.com/@NatGeo
          </span>
          <textarea
            dir="ltr"
            rows={4}
            aria-label="ערוצים שבהם רואים את הסרטונים"
            value={channelsText}
            disabled={locked}
            placeholder={"@NatGeo\nhttps://www.youtube.com/@NASA"}
            onChange={(e) => setChannelsText(e.target.value)}
            style={{ width: "100%", marginTop: 6, fontFamily: "inherit" }}
          />

          {channelsDirty && listActions(
            "channels",
            () => void apply(
              "channels",
              { youtubeAllowedChannels: lines(channelsText) },
              // השרת מחזיר את הערוצים בצורה אחידה, וזה מה שמוצג מעכשיו
              (r) => setChannelsText(r.youtubeAllowedChannels.join("\n")),
            ),
            () => setChannelsText(saved.youtubeAllowedChannels.join("\n")),
          )}
          {result("channels")}
        </div>
      )}

      <OnOff
        title="הסתרת תמונות ממוזערות ביוטיוב"
        value={shown.youtubeHideThumbnails}
        disabled={locked}
        onChange={(next) => void apply("thumbnails", { youtubeHideThumbnails: next })}
        on="התמונות הממוזערות של הסרטונים מוסתרות."
        off="התמונות הממוזערות מוצגות כרגיל."
      />
      {result("thumbnails")}
    </>
  );

  const ai = (
    <>
      <OnOff
        title="סינון במנועי AI"
        value={shown.aiSafeMode}
        disabled={locked}
        onChange={(next) => void apply("ai", { aiSafeMode: next }, () => { if (next) setStale(false); })}
        on="תמונות בתשובות של מנועי AI (ChatGPT, Claude, Copilot, Gemini ועוד) מוסתרות, ופסקה עם מילה חסומה מטושטשת."
        off="אין סינון באתרי AI."
      />
      {result("ai")}

      {shown.aiSafeMode && (
        <div className="eg-channels" style={{ marginTop: 8 }}>
          <b>מילים חסומות</b>
          <span className="muted small">
            {" "}פסקה בתשובה של ה-AI שמופיעה בה מילה חסומה מטושטשת. רשימה מובנית של
            מילים חסומות חלה תמיד, ואין צורך להגדיר אותה. כאן אפשר להוסיף מילים
            משלך, אחת בכל שורה.
          </span>
          <textarea
            dir="auto"
            rows={3}
            aria-label="מילים חסומות נוספות"
            value={keywordsText}
            disabled={locked}
            placeholder={"מילה נוספת\nביטוי שלם"}
            onChange={(e) => setKeywordsText(e.target.value)}
            style={{ width: "100%", marginTop: 6, fontFamily: "inherit" }}
          />

          {stale && (
            <span className="muted small">
              הרשימה המובנית התעדכנה. לחיצה על "שמור" תחיל אותה על המחשבים.
            </span>
          )}

          {keywordsDirty && listActions(
            "keywords",
            () => void apply(
              "keywords",
              { aiBlockedKeywords: lines(keywordsText) },
              (r) => {
                setKeywordsText(r.aiBlockedKeywords.join("\n"));
                setStale(false);
              },
            ),
            same(lines(keywordsText), saved.aiBlockedKeywords)
              ? null
              : () => setKeywordsText(saved.aiBlockedKeywords.join("\n")),
          )}
          {result("keywords")}
        </div>
      )}
    </>
  );

  if (group) {
    return (
      <>
        <h4 style={{ marginTop: 0 }}>יוטיוב</h4>
        {youtube}

        <h4>מנועי AI</h4>
        {ai}
      </>
    );
  }

  return (
    <>
      <section className="eg-main">
        <h3>יוטיוב</h3>
        {youtube}
      </section>

      <section className="eg-main">
        <h3>מנועי AI</h3>
        {ai}
      </section>
    </>
  );
}

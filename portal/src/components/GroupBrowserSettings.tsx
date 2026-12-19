import { useCallback, useEffect, useState } from "react";

import { api, ApiError } from "../api";
import { customKeywords, effectiveKeywords } from "../data/default-blocked-keywords";
import type { BrowserRule } from "../types";
import { BrowserContentSettings, type SaveResult } from "./BrowserContentSettings";

/** מה שמוצג: הרשימה השמורה בלי ברירת המחדל הנסתרת. */
function shown(r: Partial<BrowserRule>): BrowserRule {
  return {
    youtubeAudioOnly: r.youtubeAudioOnly ?? false,
    youtubeHideThumbnails: r.youtubeHideThumbnails ?? false,
    youtubeAllowedChannels: r.youtubeAllowedChannels ?? [],
    aiSafeMode: r.aiSafeMode ?? false,
    aiBlockedKeywords: customKeywords(r.aiBlockedKeywords ?? []),
  };
}

export function GroupBrowserSettings({ groupId }: { groupId: string }): JSX.Element {
  const [loaded, setLoaded] = useState<BrowserRule | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLoaded(shown(await api.get<Partial<BrowserRule>>(`/api/portal/v1/groups/${groupId}/browser`)));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "טעינה נכשלה");
    }
  }, [groupId]);

  useEffect(() => { void load(); }, [load]);

  /*
   * המסלול של קבוצה מחליף את כל ההגדרות בכל שמירה, ולכן השינוי
   * נשלח יחד עם מה ששמור, ולא עם מה שמוקלד כרגע בשדה אחר.
   */
  const save = useCallback(async (patch: Partial<BrowserRule>, saved: BrowserRule): Promise<SaveResult> => {
    const next = { ...saved, ...patch };

    const r = await api.post<BrowserRule & { note: string }>(
      `/api/portal/v1/groups/${groupId}/browser`,
      { ...next, aiBlockedKeywords: effectiveKeywords(next.aiBlockedKeywords) },
    );

    return { saved: shown(r), note: r.note };
  }, [groupId]);

  return (
    <div className="panel-body">
      {error !== null && <p className="error">{error}</p>}

      <p className="muted small" style={{ marginBottom: 12 }}>
        הגדרות סינון עבור מחשבי הקבוצה. דורסות את ההגדרות הכלליות של החשבון.
      </p>

      {loaded === null
        ? error === null && <p className="muted">טוען…</p>
        : (
          // הלוח מצמיד את תוכנו לצד, והמתגים התכווצו לרוחב הטקסט שלהם
          <div style={{ alignSelf: "stretch" }}>
            <BrowserContentSettings group initial={loaded} save={save} />
          </div>
        )}
    </div>
  );
}

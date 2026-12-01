import { useCallback, useEffect, useState } from "react";

import { api, ApiError } from "../api";

/**
 * חסימת גלישה כשהחיבור אינו מסונן.
 *
 * כל מחשב נרשם במצב תצפית: חיבור שאינו עובר דרך ספק סינון מדווח
 * לחשבון, והגלישה נמשכת. כאן בעל החשבון בוחר לחסום אותה, למחשב אחד
 * או לקבוצה. זו החמרה מעל דרישות המינימום שנקבעו בהתקנה, ולכן
 * ההפעלה מיידית; הביטול הוא הקלה, ועובר דרך הנאמן כשיש כזה.
 *
 * המסך אינו מוצג כשהשרת עונה שההגדרה עוד אינה זמינה: שורה עם כפתור
 * שתמיד נכשל גרועה משורה שאינה קיימת.
 */

interface DeviceState {
  own: boolean | null;
  group: boolean | null;
  effective: boolean;
  available: boolean;
}

interface Callbacks {
  onError: (message: string | null) => void;
  onNotice: (message: string | null) => void;
}

const ON_TEXT = "חסימה: כשהחיבור אינו עובר דרך ספק סינון, הגלישה נחסמת עד לחזרה לחיבור מסונן";
const OFF_TEXT = "דיווח בלבד: חיבור לא מסונן אינו נחסם, ונשלחת עליו התראה";

/** שורה ברשימת ההגדרות של מחשב. */
export function DeviceUnfilteredRow({
  deviceId,
  floorBlocks,
  hasProvider,
  whitelistOn,
  onError,
  onNotice,
}: {
  deviceId: string;
  /** דרישות המינימום שנקבעו בהתקנה כבר חוסמות. אז אין מה לבחור. */
  floorBlocks: boolean;
  /** זוהה ספק סינון בחיבור הנוכחי של המחשב. */
  hasProvider: boolean;
  /** רשימה לבנה פעילה. מחשב כזה אינו נחסם בגלל חיבור לא מסונן. */
  whitelistOn: boolean;
} & Callbacks): JSX.Element | null {
  const [state, setState] = useState<DeviceState | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.get<DeviceState>(`/api/portal/v1/devices/${deviceId}/unfiltered`)
      .then(setState)
      .catch(() => setState(null));
  }, [deviceId]);

  useEffect(() => { load(); }, [load]);

  if (floorBlocks) {
    return (
      <li>
        <div>
          <b>חיבור לא מסונן</b>
          <span>{ON_TEXT}. נקבע בהתקנה.</span>
        </div>
      </li>
    );
  }

  if (state === null || !state.available) return null;

  async function save(block: boolean | null) {
    if (block === true) {
      /*
       * האזהרה נאמרת לפני, ולא אחרי.
       *
       * מחשב שאינו גולש דרך ספק סינון ייחסם תוך דקות מההפעלה, ומי
       * שלא ציפה לזה יחשוב שהמוצר שבר את האינטרנט. ברשימה לבנה
       * הסוכן אינו חוסם בגלל חיבור לא מסונן, ולכן שם אין אזהרה.
       */
      const warning = !hasProvider && !whitelistOn
        ? "במחשב הזה לא מזוהה כרגע ספק סינון, ולכן הגלישה בו תיחסם תוך דקות, עד שיתחבר דרך ספק סינון. מרכז הניהול נשאר פתוח מהמחשב. להפעיל?"
        : "כשהמחשב יתחבר שלא דרך ספק סינון, הגלישה בו תיחסם עד לחזרה לחיבור מסונן. להפעיל?";

      if (!window.confirm(warning)) return;
    }

    setBusy(true);
    onError(null);
    onNotice(null);

    try {
      const r = await api.post<DeviceState & { note: string }>(
        `/api/portal/v1/devices/${deviceId}/unfiltered`, { block });

      setState(r);
      onNotice(r.note);
    } catch (caught) {
      onError(caught instanceof ApiError ? caught.message : "השמירה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  const inherited = state.own === null && state.group !== null;

  return (
    <li>
      <div>
        <b>חיבור לא מסונן</b>
        <span>
          {state.effective ? ON_TEXT : OFF_TEXT}
          {inherited ? ". לפי הגדרת הקבוצה." : ""}
        </span>
      </div>

      {state.own !== null && state.group !== null && (
        <button className="ghost" disabled={busy} onClick={() => void save(null)}>
          לפי הקבוצה
        </button>
      )}

      <button disabled={busy} onClick={() => void save(!state.effective)}>
        {state.effective ? "בטל חסימה" : "הפעל חסימה"}
      </button>
    </li>
  );
}

/** אותה הגדרה לקבוצה: חלה על מחשבים שאין להם בחירה משלהם. */
export function GroupUnfiltered({
  groupId,
  onError,
  onNotice,
}: { groupId: string } & Callbacks): JSX.Element | null {
  const [state, setState] = useState<{ block: boolean; available: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<{ block: boolean; available: boolean }>(`/api/portal/v1/groups/${groupId}/unfiltered`)
      .then(setState)
      .catch(() => setState(null));
  }, [groupId]);

  if (state === null || !state.available) return null;

  async function save(block: boolean) {
    if (block && !window.confirm(
      "מחשב בקבוצה שיתחבר שלא דרך ספק סינון ייחסם לגלישה עד לחזרה לחיבור מסונן. מחשב עם רשימה לבנה פעילה אינו נחסם בגלל זה. להפעיל?")) {
      return;
    }

    setBusy(true);
    onError(null);
    onNotice(null);

    try {
      const r = await api.post<{ block: boolean; available: boolean; note: string }>(
        `/api/portal/v1/groups/${groupId}/unfiltered`, { block });

      setState(r);
      onNotice(r.note);
    } catch (caught) {
      onError(caught instanceof ApiError ? caught.message : "השמירה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ul className="settings-list">
      <li>
        <div>
          <b>חיבור לא מסונן</b>
          <span>
            {state.block ? ON_TEXT : OFF_TEXT}. חל על מחשבים בקבוצה שלא נקבעה להם
            הגדרה אישית.
          </span>
        </div>

        <button disabled={busy} onClick={() => void save(!state.block)}>
          {state.block ? "בטל חסימה" : "הפעל חסימה"}
        </button>
      </li>
    </ul>
  );
}

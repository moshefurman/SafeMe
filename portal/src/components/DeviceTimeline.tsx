import { useCallback, useEffect, useState } from "react";

import { ApiError, api } from "../api";
import { toPlain, type PlainEntry } from "../timeline-plain";
import {
  STATUS_LABEL,
  type SecurityStatus,
  type Timeline,
  type TimelineEntry,
} from "../types";
import { STATUS_COLOR } from "./Shield";

const COMMAND_LABEL: Record<string, string> = {
  lockout: "חסימת גלישה נדרשה",
  release_lockout: "ביטול חסימה נדרש",
  run_audit: "בדיקה נדרשה",
  refresh_policy: "רענון הגדרות",
};

const COMMAND_STATE: Record<string, string> = {
  pending: "ממתין לאיסוף",
  delivered: "נמסר למחשב",
  acked: "אושר",
  expired: "פג תוקף",
  cancelled: "בוטל",
};

function mergeTimeline(timeline: Timeline): TimelineEntry[] {
  return [...timeline.events, ...timeline.commands, ...timeline.heartbeats]
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });

const dayKey = (iso: string): string => new Date(iso).toDateString();

/** "היום", "אתמול", או תאריך מלא. */
function dayTitle(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);

  if (date.toDateString() === today.toDateString()) return "היום";
  if (date.toDateString() === yesterday.toDateString()) return "אתמול";

  return date.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" });
}

/** מתי: שעה אחת לאירוע, טווח למצב שנמשך. */
function when(entry: PlainEntry): string {
  if (entry.since === entry.at) return clock(entry.at);

  return dayKey(entry.since) === dayKey(entry.at)
    ? `${clock(entry.since)} עד ${clock(entry.at)}`
    : `מ-${new Date(entry.since).toLocaleDateString("he-IL", { day: "numeric", month: "numeric" })} ${clock(entry.since)} עד ${clock(entry.at)}`;
}

/**
 * מה קרה במחשב.
 *
 * שתי תצוגות. "עיקרי הדברים" מציגה רק שינויים: מצב שנמשך שלוש
 * שעות הוא שורה אחת עם טווח שעות, והאירועים מקובצים לפי יום. "יומן
 * מלא" הוא הגלם, שורה לכל דיווח, בשביל מי שמאבחן תקלה.
 *
 * התצוגה הפשוטה הקודמת הציגה מונה ("37 בדיקות ברצף") ותאריך מלא
 * בכל שורה, ונקראה כמו אותו יומן בניסוח אחר.
 *
 * מוצג בממשק הניהול בלבד, בכרטיס הלקוח. במסך ההיסטוריה של הלקוח
 * הוא לא אמר דבר למי שאינו מאבחן תקלות.
 */
export function DeviceTimeline({ deviceId }: { deviceId: string }): JSX.Element {
  const [timeline, setTimeline] = useState<TimelineEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailed, setDetailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setTimeline(mergeTimeline(
        await api.get<Timeline>(`/api/portal/v1/devices/${deviceId}/timeline`)));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "טעינת ההיסטוריה נכשלה");
    }
  }, [deviceId]);

  useEffect(() => { void load(); }, [load]);

  const plain = toPlain(timeline ?? []);

  return (
    <div className="panel" style={{ marginBottom: 18 }}>
      <div className="panel-head">
        <h2>מה קרה במחשב</h2>
        <div className="spacer" />

        <button
          className={detailed ? "link" : "link on"}
          aria-pressed={!detailed}
          onClick={() => setDetailed(false)}
        >
          עיקרי הדברים
        </button>
        <button
          className={detailed ? "link on" : "link"}
          aria-pressed={detailed}
          onClick={() => setDetailed(true)}
        >
          יומן מלא
        </button>
        <button className="link" onClick={() => void load()}>רענן</button>
      </div>

      {error !== null && <p className="panel-body error">{error}</p>}
      {timeline === null && error === null && <div className="empty">טוען...</div>}
      {timeline !== null && timeline.length === 0 && <div className="empty">עוד לא נרשמה פעילות</div>}

      {!detailed && plain.length > 0 && (
        <div className="timeline plain">
          {plain.map((entry, i) => {
            const previous = plain[i - 1];
            const newDay = previous === undefined || dayKey(previous.at) !== dayKey(entry.at);

            return (
              <div key={entry.id}>
                {newDay && <h3 className="day-head">{dayTitle(entry.at)}</h3>}

                <div className={`entry tone-${entry.tone}`}>
                  <span className="mark" />

                  <span className="what">
                    <b>{entry.title}</b>
                    {entry.why !== "" && <div className="muted small">{entry.why}</div>}
                  </span>

                  <span className="when">{when(entry)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {detailed && timeline !== null && (
        <div className="timeline">
          {timeline.map((entry) => {
            const color =
              entry.kind === "heartbeat"
                ? STATUS_COLOR[(entry.name as SecurityStatus) ?? "unknown"]
                : entry.kind === "command"
                  ? "#72d3da"
                  : "#d68e0c";

            return (
              <div className="entry" key={`${entry.kind}-${entry.id}`}>
                <span className="mark" style={{ background: color }} />

                <span className="what">
                  {entry.kind === "heartbeat" && (
                    <>
                      <b>דיווח</b>{" "}
                      <span>
                        {STATUS_LABEL[(entry.name as SecurityStatus) ?? "unknown"]}
                        {entry.score !== null && entry.score !== undefined
                          ? ` · ציון ${entry.score}`
                          : ""}
                      </span>
                    </>
                  )}

                  {entry.kind === "command" && (
                    <>
                      <b>{COMMAND_LABEL[entry.name] ?? entry.name}</b>{" "}
                      <span>
                        {COMMAND_STATE[entry.detail ?? ""] ?? entry.detail}
                        {entry.reason ? ` · ${entry.reason}` : ""}
                      </span>
                    </>
                  )}

                  {entry.kind === "event" && (
                    <>
                      <b>{entry.name}</b> <span>{entry.detail ?? ""}</span>
                    </>
                  )}
                </span>

                <span className="when">
                  {new Date(entry.at).toLocaleString("he-IL", {
                    day: "2-digit",
                    month: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

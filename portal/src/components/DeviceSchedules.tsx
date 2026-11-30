import { useCallback, useEffect, useState } from "react";

import { api, ApiError } from "../api";
import { ScheduleForm } from "./ScheduleForm";

/**
 * זמני גלישה: חלונות זמן שבהם הגלישה חסומה, למחשב או לקבוצה.
 *
 * החלון נשמר בשעון המקומי של המחשב ולא ב-UTC: מי שאומר "אין
 * אינטרנט אחרי עשר" מתכוון לעשר אצלו, ומחשב שנוסע לחו"ל צריך
 * להמשיך להיחסם בעשר המקומית שלו.
 */

interface Schedule {
  id: string;
  days: number[];
  from: string;
  to: string;
  label: string | null;
  enabled: boolean;
  description: string;
}

type Level = "device" | "group" | "account";

const INTRO: Record<Level, string> = {
  device: "בשעות האלה המחשב לא יוכל לגלוש. בשאר הזמן הגלישה פתוחה. הזמן הוא לפי השעון של המחשב עצמו. כשאין למחשב שעות משלו, חלות עליו שעות הקבוצה שלו, ואם אין לה, שעות החשבון.",
  group: "בשעות האלה מחשבי הקבוצה לא יוכלו לגלוש. מחשב שהוגדרו לו שעות משלו פועל לפי השעות שלו, ולא לפי הקבוצה. כשאין לקבוצה שעות, חלות עליה שעות החשבון.",
  account: "בשעות האלה כל מחשבי החשבון לא יוכלו לגלוש, כל מחשב לפי השעון שלו. קבוצה או מחשב שהוגדרו להם שעות משלהם פועלים לפיהן, ולא לפי החשבון.",
};

const EMPTY: Record<Level, string> = {
  device: "למחשב אין שעות משלו.",
  group: "לקבוצה אין שעות משלה.",
  account: "מחשבי החשבון יכולים לגלוש בכל שעה, חוץ ממי שהוגדרו לו שעות משלו.",
};

function Schedules({ base, level }: { base: string; level: Level }): JSX.Element {
  const [rows, setRows] = useState<Schedule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // שעות לכל החשבון דורשות טבלה שהשרת עשוי עוד לא להחזיק
  const [ready, setReady] = useState(true);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ schedules: Schedule[]; available?: boolean }>(base);

      setReady(r.available !== false);
      setRows(r.schedules);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "טעינת שעות החסימה נכשלה");
    }
  }, [base]);

  useEffect(() => {
    setRows(null);
    setNote(null);
    void load();
  }, [load]);

  const add = useCallback(async (window: { from: string; to: string; days: number[] }) => {
    setBusy(true);
    setError(null);
    setNote(null);

    try {
      const r = await api.post<{ note: string }>(base, window);

      setNote(r.note);
      await load();

      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "ההוספה נכשלה");

      return false;
    } finally {
      setBusy(false);
    }
  }, [base, load]);

  const remove = useCallback(async (id: string) => {
    setBusy(true);
    setError(null);

    try {
      await api.del(`${base}/${id}`);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "ההסרה נכשלה");
    } finally {
      setBusy(false);
    }
  }, [base, load]);

  if (rows === null && error === null) return <p className="muted panel-body">טוען…</p>;

  return (
    <div className="panel-body">
      {error !== null && <p className="error">{error}</p>}
      {note !== null && <p className="ok">{note}</p>}

      <p className="muted small">{INTRO[level]}</p>

      {!ready && (
        <p className="warn-text">שעות חסימה לכל החשבון עוד אינן זמינות בשרת.</p>
      )}

      {rows !== null && rows.length === 0 ? (
        <p className="state-line">
          <b>אין שעות חסימה.</b>{" "}
          {EMPTY[level]}
        </p>
      ) : (
        <table className="rows">
          <tbody>
            {(rows ?? []).map((row) => (
              <tr key={row.id}>
                <td>{row.description}</td>
                <td style={{ textAlign: "left" }}>
                  <button className="ghost" disabled={busy} onClick={() => void remove(row.id)}>
                    הסר
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {ready && <ScheduleForm busy={busy} onAdd={add} />}
    </div>
  );
}

export function DeviceSchedules({ deviceId }: { deviceId: string }): JSX.Element {
  return <Schedules base={`/api/portal/v1/devices/${deviceId}/schedules`} level="device" />;
}

export function GroupSchedules({ groupId }: { groupId: string }): JSX.Element {
  return <Schedules base={`/api/portal/v1/groups/${groupId}/schedules`} level="group" />;
}

export function AccountSchedules(): JSX.Element {
  return <Schedules base="/api/portal/v1/account/schedules" level="account" />;
}

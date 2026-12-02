import { useCallback, useEffect, useMemo, useState } from "react";

import { api, ApiError } from "../api";

/**
 * הרשימה השחורה של הפלטפורמה.
 *
 * רשימה אחת לכל המערכת, ולא של חשבון: אתר שנכנס לכאן חסום בכל מחשב
 * שהסוכן מותקן בו, בכל מצב, גם כשהלקוח אישר אותו ברשימה הלבנה שלו.
 * לקוח אינו רואה את המסך הזה ואינו יכול להסיר ממנו דבר.
 */

interface Row {
  domain: string;
  note: string | null;
  created_at: string;
}

interface AddResult {
  added: number;
  existing: number;
  rejected: Array<{ input: string; reason: string }>;
  policyVersion: number | null;
}

export function Blocklist(): JSX.Element {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [max, setMax] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [rejected, setRejected] = useState<AddResult["rejected"]>([]);
  const [busy, setBusy] = useState(false);

  const [text, setText] = useState("");
  const [filter, setFilter] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ domains: Row[]; max: number }>("/api/portal/v1/blocklist");

      setRows(r.domains);
      setMax(r.max);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "טעינת הרשימה נכשלה");
    }
  }, []);

  useEffect(() => void load(), [load]);

  const add = useCallback(async () => {
    if (!text.trim()) return;

    setBusy(true);
    setError(null);
    setNote(null);
    setRejected([]);

    try {
      const r = await api.post<AddResult>("/api/portal/v1/blocklist", { domains: text });

      setNote(
        `נוספו ${r.added} אתרים.` +
        (r.existing > 0 ? ` ${r.existing} כבר היו ברשימה.` : "") +
        (r.policyVersion !== null ? ` פורסמה מדיניות ${r.policyVersion}.` : ""),
      );
      setRejected(r.rejected);
      setText("");
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "ההוספה נכשלה");
    } finally {
      setBusy(false);
    }
  }, [text, load]);

  const remove = useCallback(async (domain: string) => {
    if (!window.confirm(`להסיר את ${domain} מהרשימה השחורה? האתר ייפתח שוב בכל המחשבים.`)) return;

    setBusy(true);
    setError(null);
    setNote(null);

    try {
      await api.post("/api/portal/v1/blocklist/remove", { domain });
      setNote(`${domain} הוסר מהרשימה.`);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "ההסרה נכשלה");
    } finally {
      setBusy(false);
    }
  }, [load]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();

    return (rows ?? []).filter((r) => q === "" || r.domain.includes(q));
  }, [rows, filter]);

  return (
    <>
      <h2>רשימה שחורה</h2>

      <p className="muted small">
        אתר ברשימה הזו חסום תמיד, בכל מחשב שהסוכן מותקן בו ובכל חשבון, גם אם הלקוח
        אישר אותו ברשימה הלבנה שלו. כל רשומה חוסמת גם את כל מה שמתחתיה:{" "}
        <span dir="ltr">example.com</span> חוסם גם את <span dir="ltr">www.example.com</span>.
        שינוי כאן מפרסם מדיניות חדשה, והמחשבים מקבלים אותה בפעימה הבאה שלהם.
      </p>

      {error !== null && <p className="error">{error}</p>}
      {note !== null && <p className="ok">{note}</p>}

      {rejected.length > 0 && (
        <div className="panel" style={{ marginTop: 12 }}>
          <div className="panel-head"><h2>לא נוספו ({rejected.length})</h2></div>

          <div className="panel-body">
            <table className="rows">
              <tbody>
                {rejected.map((r) => (
                  <tr key={r.input}>
                    <td dir="ltr" style={{ textAlign: "right" }}>{r.input}</td>
                    <td className="muted small">{r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <section className="panel" style={{ marginTop: 16 }}>
        <div className="panel-head"><h2>הוספת אתרים</h2></div>

        <div className="panel-body">
          <p className="muted small">
            אתר אחד או רשימה מודבקת. רווחים, פסיקים ושורות מפרידים בין אתרים, ואפשר
            להדביק גם כתובות מלאות.
          </p>

          <textarea
            dir="ltr"
            rows={5}
            style={{ width: "100%" }}
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
            placeholder="example.com"
          />

          <div style={{ marginTop: 8 }}>
            <button disabled={busy || !text.trim()} onClick={() => void add()}>
              {busy ? "מפרסם…" : "הוסף וחסום"}
            </button>
          </div>
        </div>
      </section>

      <section className="panel" style={{ marginTop: 16 }}>
        <div className="panel-head">
          <h2>
            חסומים ({rows?.length ?? 0}
            {max > 0 ? ` מתוך ${max}` : ""})
          </h2>
          <div className="spacer" />
          <input
            type="search"
            dir="ltr"
            placeholder="חיפוש"
            aria-label="חיפוש ברשימה"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>

        <div className="panel-body">
          {rows === null && error === null && <p className="muted">טוען…</p>}

          {rows !== null && rows.length === 0 && (
            <p className="muted small">
              הרשימה ריקה. כל עוד היא ריקה, שום דבר אינו משתנה במחשבים.
            </p>
          )}

          {shown.length > 0 && (
            <table className="rows">
              <tbody>
                {shown.slice(0, 500).map((r) => (
                  <tr key={r.domain}>
                    <td dir="ltr" style={{ textAlign: "right" }}>{r.domain}</td>
                    <td className="muted small">
                      {new Date(r.created_at).toLocaleDateString("he-IL")}
                    </td>
                    <td style={{ textAlign: "left" }}>
                      <button className="ghost" disabled={busy} onClick={() => void remove(r.domain)}>
                        הסר
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {shown.length > 500 && (
            <p className="muted small">מוצגים 500 הראשונים. השתמשו בחיפוש כדי לצמצם.</p>
          )}
        </div>
      </section>
    </>
  );
}

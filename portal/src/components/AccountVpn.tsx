import { useCallback, useEffect, useState } from "react";

import { api, ApiError } from "../api";
import { OnOff } from "./OnOff";

/**
 * VPN מאושר, לכל החשבון.
 *
 * מי שעובד מהבית מתחבר למשרד דרך VPN, ומחשב ברשימה לבנה או בחסימת
 * עקיפות אינו מצליח: שרת ה-VPN אינו אתר, והרשת הפנימית אינה ברשימה.
 * כאן מגדירים את שלושת הדברים שצריך לפתוח, והם נפתחים בכל מחשבי
 * החשבון.
 *
 * שלוש תיבות ושמירה אחת. הן מתארות VPN אחד, ושמירה של חלק מהן
 * הייתה משאירה VPN שמתחבר ואינו מגיע לשום דבר.
 */

interface VpnView {
  available: boolean;
  gateways: string[];
  networks: string[];
  dnsSuffixes: string[];
}

function lines(text: string): string[] {
  return text.split(/[\s,;]+/).map((s) => s.trim()).filter((s) => s !== "");
}

export function AccountVpn(): JSX.Element {
  const base = "/api/portal/v1/account/vpn";

  const [view, setView] = useState<VpnView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [gateways, setGateways] = useState("");
  const [networks, setNetworks] = useState("");
  const [suffixes, setSuffixes] = useState("");

  /*
   * האם התיבות פתוחות.
   *
   * "כן" אינו נשמר בשרת כדגל נפרד: חיבור מרוחק מאושר כשיש כתובות,
   * ואינו מאושר כשאין. לכן "לא" מוחק את הכתובות, אחרי אישור, ו"כן"
   * רק פותח את התיבות עד שנשמר בהן משהו.
   */
  const [open, setOpen] = useState(false);

  const fill = (v: VpnView) => {
    setView(v);
    setOpen(v.gateways.length > 0 || v.networks.length > 0 || v.dnsSuffixes.length > 0);
    setGateways(v.gateways.join("\n"));
    setNetworks(v.networks.join("\n"));
    setSuffixes(v.dnsSuffixes.join("\n"));
  };

  const load = useCallback(async () => {
    try {
      fill(await api.get<VpnView>(base));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "טעינת הגדרות החיבורים המרוחקים נכשלה");
    }
  }, []);

  useEffect(() => void load(), [load]);

  const save = async (clear = false) => {
    setBusy(true);
    setError(null);
    setNote(null);

    try {
      const r = await api.post<VpnView & { note?: string }>(base, {
        gateways: clear ? [] : lines(gateways),
        networks: clear ? [] : lines(networks),
        dnsSuffixes: clear ? [] : lines(suffixes),
      });

      fill({ available: true, gateways: r.gateways, networks: r.networks, dnsSuffixes: r.dnsSuffixes });
      setNote(`נשמר. ${r.note ?? ""}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "השמירה נכשלה");
    } finally {
      setBusy(false);
    }
  };

  if (view === null && error === null) return <p className="muted panel-body">טוען…</p>;

  if (view === null) {
    return <div className="panel-body"><p className="error">{error}</p></div>;
  }

  if (!view.available) {
    return (
      <p className="panel-body muted">
        ההגדרה הזו עוד לא זמינה בשרת.
      </p>
    );
  }

  const saved = [view.gateways, view.networks, view.dnsSuffixes].map((x) => x.join("\n"));
  const dirty = saved[0] !== lines(gateways).join("\n")
    || saved[1] !== lines(networks).join("\n")
    || saved[2] !== lines(suffixes).join("\n");

  const hasSaved = view.gateways.length > 0 || view.networks.length > 0 || view.dnsSuffixes.length > 0;

  const choose = (next: boolean) => {
    if (next) {
      setOpen(true);
      return;
    }

    if (!hasSaved) {
      fill(view);
      setOpen(false);
      return;
    }

    if (!window.confirm("לבטל את החיבורים המרוחקים? הכתובות שהוגדרו יימחקו, והחיבור ייחסם במחשבים עם רשימה לבנה או חסימת עקיפות.")) return;

    void save(true);
  };

  return (
    <div className="panel-body wl">
      {error !== null && <p className="error">{error}</p>}
      {note !== null && <p className="ok-note">{note}</p>}

      <OnOff
        title="לאפשר חיבורים מרוחקים"
        value={open}
        disabled={busy}
        onChange={choose}
        onLabel="כן"
        offLabel="לא"
        on="המחשבים יכולים להתחבר לכתובות שמוגדרות כאן, למשל ל-VPN של המשרד או לשולחן עבודה מרוחק, גם כשרשימה לבנה או חסימת עקיפות פעילות."
        off="אין חיבור מרוחק מאושר. במחשב עם רשימה לבנה או חסימת עקיפות, תוכנת VPN ושולחן עבודה מרוחק אינם מצליחים להתחבר."
      />

      {open && (<>
      <section className="wl-section">
        <h3>כתובות פתוחות</h3>
        <p className="muted small">
          הכתובות שהמחשב מתחבר אליהן מרחוק: שרת ה-VPN של המשרד, או מחשב שמתחברים אליו
          בשולחן עבודה מרוחק. כל כתובת שרשומה כאן פתוחה בכל פורט. רושמים שם או כתובת IP,
          ואפשר להדביק עם הפורט, למשל <span dir="ltr">vpn.example.co.il:10443</span>.
          שורה לכל כתובת.
        </p>
        <textarea
          dir="ltr" rows={2} value={gateways} disabled={busy}
          onChange={(e) => setGateways(e.target.value)}
          aria-label="כתובות פתוחות"
        />
      </section>

      <section className="wl-section">
        <h3>הרשתות הפנימיות</h3>
        <p className="muted small">
          טווחי הכתובות של המשרד שמגיעים אליהם דרך ה-VPN, למשל{" "}
          <span dir="ltr">10.0.0.0/8</span> או <span dir="ltr">192.168.10.0/24</span>.
          מתקבלות רק רשתות פרטיות. מי שמנהל את הרשת במשרד יודע מה הטווח.
        </p>
        <textarea
          dir="ltr" rows={3} value={networks} disabled={busy}
          onChange={(e) => setNetworks(e.target.value)}
          aria-label="רשתות פנימיות"
        />
      </section>

      <section className="wl-section">
        <h3>שמות פנימיים</h3>
        <p className="muted small">
          אם במשרד פונים לשרתים לפי שם, למשל <span dir="ltr">files.office.local</span>,
          יש לרשום כאן את הסיומת: <span dir="ltr">office.local</span>. אם פונים רק לפי
          כתובת IP, אפשר להשאיר ריק.
        </p>
        <textarea
          dir="ltr" rows={2} value={suffixes} disabled={busy}
          onChange={(e) => setSuffixes(e.target.value)}
          aria-label="סיומות של שמות פנימיים"
        />
      </section>

      <div className="wl-actions">
        <button disabled={busy || !dirty} onClick={() => void save()}>שמור</button>
        {dirty && (
          <button className="ghost" disabled={busy} onClick={() => fill(view)}>בטל שינויים</button>
        )}
      </div>

      <p className="wl-hint small">
        <b>שימו לב:</b> אישור חיבור מרוחק פותח גישה לכל מה שנמצא ברשת הפנימית שהוגדרה.
        הרשימה הלבנה ממשיכה לחול על שאר האינטרנט, גם כשהגלישה עוברת דרך ה-VPN.
      </p>
      </>)}
    </div>
  );
}

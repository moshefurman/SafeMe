import { useCallback, useEffect, useState } from "react";

import { api, ApiError } from "../api";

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

  const fill = (v: VpnView) => {
    setView(v);
    setGateways(v.gateways.join("\n"));
    setNetworks(v.networks.join("\n"));
    setSuffixes(v.dnsSuffixes.join("\n"));
  };

  const load = useCallback(async () => {
    try {
      fill(await api.get<VpnView>(base));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "טעינת הגדרות ה-VPN נכשלה");
    }
  }, []);

  useEffect(() => void load(), [load]);

  const save = async () => {
    setBusy(true);
    setError(null);
    setNote(null);

    try {
      const r = await api.post<VpnView & { note?: string }>(base, {
        gateways: lines(gateways),
        networks: lines(networks),
        dnsSuffixes: lines(suffixes),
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

  const active = view.gateways.length > 0 || view.networks.length > 0;

  return (
    <div className="panel-body wl">
      {error !== null && <p className="error">{error}</p>}
      {note !== null && <p className="ok-note">{note}</p>}

      <p className="muted small">
        {active
          ? "יש VPN מאושר לחשבון. הוא פתוח בכל המחשבים, גם כשרשימה לבנה או חסימת עקיפות פעילות."
          : "לא הוגדר VPN. במחשב עם רשימה לבנה או חסימת עקיפות, תוכנת VPN אינה מצליחה להתחבר."}
      </p>

      <section className="wl-section">
        <h3>חיבורים מרוחקים</h3>
        <p className="muted small">
          הכתובות שהמחשב מתחבר אליהן מרחוק: שרת ה-VPN של המשרד, או מחשב שמתחברים אליו
          בשולחן עבודה מרוחק. כל כתובת שרשומה כאן פתוחה בכל פורט. רושמים שם או כתובת IP,
          ואפשר להדביק עם הפורט, למשל <span dir="ltr">vpn.example.co.il:10443</span>.
          שורה לכל כתובת.
        </p>
        <textarea
          dir="ltr" rows={2} value={gateways} disabled={busy}
          onChange={(e) => setGateways(e.target.value)}
          aria-label="חיבורים מרוחקים"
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
        <b>שימו לב:</b> אישור VPN פותח גישה לכל מה שנמצא ברשת הפנימית שהוגדרה. הרשימה
        הלבנה ממשיכה לחול על שאר האינטרנט, גם כשהגלישה עוברת דרך ה-VPN.
      </p>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "../api";
import { Logo } from "../components/Logo";
import { StepUpMfa } from "../components/StepUpMfa";
import { ROLE_LABEL, type Me } from "../types";
import { CustomerCard } from "./CustomerCard";
import { AuditLog } from "./AuditLog";
import { Customers } from "./Customers";
import { ImageChecks } from "./ImageChecks";
import { Mail } from "./Mail";
import { Plans } from "./Plans";
import { Providers } from "./Providers";
import { Blocklist } from "./Blocklist";
import { Security } from "./Security";
import { Staff } from "./Staff";
import { Tickets } from "./Tickets";
import { UninstallDesk } from "./UninstallDesk";
import { ThemeToggle } from "../components/ThemeToggle";

/**
 * פורטל הניהול של הצוות.
 *
 * נפרד מהפורטל של הלקוחות, ולא חמש לשוניות נוספות בתוכו. מי
 * שמנהל את כל הלקוחות אינו לקוח: אין לו מחשבים, אין לו מנוי,
 * והלשוניות "ראשי" ו"הגדרות גלישה" היו מציגות לו מסכים ריקים.
 * ומהצד השני, לקוח אינו אמור לראות אפילו את קיומו של הניהול.
 *
 * מה שמוצג נגזר מהתפקיד, אבל ההסתרה כאן היא נימוס ולא הגנה: השרת
 * בודק כל בקשה מול ההרשאה, בלי קשר למה שהמסך הציג.
 */

type View =
  | "customers" | "uninstall" | "plans" | "providers" | "blocklist" | "mail" | "audit" | "images" | "staff" | "tickets"
  | "security";

/** ההודעה האחרונה שעוד לא נקראה בפניות הצוות, כפי שהשרת מתאר אותה. */
interface UnreadLatest {
  id: string;
  kind: "message" | "closed" | "reopened";
  preview: string;
  hasImage: boolean;
  author: string | null;
  ticketId: string;
  number: number;
  title: string;
}

const UNREAD_EVERY_MS = 15_000;
const TOAST_FOR_MS = 12_000;

export function AdminPortal({ me, onSignOut }: { me: Me; onSignOut: () => void }): JSX.Element {
  /*
   * מה שמוצג נגזר מההרשאות שהשרת שלח. שרת ישן אינו שולח אותן, ואז
   * מנהל מערכת רואה הכול ואיש צוות אחר רואה את מה שהיה לו תמיד.
   */
  const has = (permission: string): boolean =>
    me.permissions !== undefined
      ? me.permissions.includes(permission)
      : me.role === "platform_admin" || permission === "admin.customers.view";

  const tabs: Array<{ key: View; label: string; show: boolean }> = [
    // לקוחות ראשונים: זה המסך שנפתח כשרוצים לדעת מה מצב העסק
    { key: "customers", label: "לקוחות", show: has("admin.customers.view") },
    { key: "uninstall", label: "קוד הסרה", show: has("admin.uninstall") },
    { key: "plans", label: "מחירון", show: has("admin.plans") },
    { key: "providers", label: "ספקי סינון", show: has("admin.providers") },
    // אותה הרשאה כמו הספקים: שתיהן קובעות מה חל על כל מחשב בכל חשבון
    { key: "blocklist", label: "רשימה שחורה", show: has("admin.providers") },
    { key: "mail", label: "דואר יוצא", show: has("admin.mail") },
    { key: "audit", label: "יומן פעולות", show: has("admin.audit") },
    { key: "images", label: "בדיקות תמונות", show: has("admin.modesty") },
    { key: "staff", label: "צוות", show: has("admin.staff") },
    // של כל הצוות, בלי תחום שמעניקים: פנייה שרק חלק רואים אינה מקום לדבר בו
    { key: "tickets", label: "פניות", show: true },
    { key: "security", label: "האבטחה שלי", show: true },
  ];

  const first = tabs.find((t) => t.show)?.key ?? "security";

  const [view, setView] = useState<View>(first);
  const [tenantId, setTenantId] = useState<string | null>(null);

  /*
   * הודעות חדשות בפניות הצוות.
   *
   * נבדק מכאן ולא ממסך הפניות, כי כל העניין הוא לדעת על הודעה
   * כשנמצאים במסך אחר. כשההודעה האחרונה שלא נקראה מתחלפת, קופצת
   * התראה למעלה.
   *
   * המספר שליד הלשונית הוא כמה פניות מחכות לתגובה שלי: פניות פתוחות
   * שההודעה האחרונה בהן אינה שלי. הוא אינו נעלם כשפותחים את הפנייה,
   * אלא רק כשעונים בה או סוגרים אותה, כך שגם אחרי שההתראה נעלמה
   * ברור מה עוד מחכה.
   */
  const [ticketId, setTicketId] = useState<string | null>(null);
  const [awaiting, setAwaiting] = useState(0);
  const [toast, setToast] = useState<{ latest: UnreadLatest; count: number } | null>(null);

  const announced = useRef<string | null>(null);
  const watching = useRef<string | null>(null);

  // הפנייה שפתוחה עכשיו על המסך: הודעה שמגיעה אליה נראית ממילא, בלי התראה
  watching.current = view === "tickets" ? ticketId : null;

  const checkUnread = useCallback(async () => {
    try {
      const r = await api.get<{ count: number; latest: UnreadLatest | null; awaiting?: number }>(
        "/api/portal/v1/platform/tickets/unread");

      const latest = r.latest;

      // שרת ישן אינו שולח את הספירה, ואז מוצג מה שלא נקרא, כמו קודם
      setAwaiting(r.awaiting ?? r.count);

      if (latest !== null && latest.ticketId === watching.current) {
        // נקראת ברגע זה, ולכן אינה מוכרזת
        announced.current = latest.id;
        return;
      }

      if (latest !== null && latest.id !== announced.current) {
        announced.current = latest.id;
        setToast({ latest, count: r.count });
      }

      if (latest === null) setToast(null);
    } catch {
      // בדיקת רקע: כשל בה אינו עניין של מי שעובד במסך אחר
    }
  }, []);

  useEffect(() => {
    void checkUnread();

    const timer = window.setInterval(() => { if (!document.hidden) void checkUnread(); }, UNREAD_EVERY_MS);

    return () => window.clearInterval(timer);
  }, [checkUnread]);

  // פתיחת פנייה היא הקריאה שלה, ולכן המספר מתעדכן מיד אחריה
  useEffect(() => {
    const timer = window.setTimeout(() => { void checkUnread(); }, 1200);

    return () => window.clearTimeout(timer);
  }, [view, ticketId, checkUnread]);

  useEffect(() => {
    if (toast === null) return;

    const timer = window.setTimeout(() => setToast(null), TOAST_FOR_MS);

    return () => window.clearTimeout(timer);
  }, [toast]);

  // גם בלשונית הדפדפן, למי שעובד בחלון אחר
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\) /, "");

    document.title = awaiting > 0 ? `(${awaiting}) ${base}` : base;
  }, [awaiting]);

  function openTicket(id: string): void {
    setToast(null);
    setTenantId(null);
    setTicketId(id);
    setView("tickets");
    window.scrollTo({ top: 0 });
  }

  return (
    <>
      <header className="topbar admin-bar">
        <div className="topbar-inner">
          <div className="brand">
            <Logo size={26} />
            Filter+‎
            <span className="admin-mark">ניהול</span>
          </div>

          <nav className="tabs" aria-label="ניווט ראשי">
            {tabs.filter((t) => t.show).map((t) => (
              <button
                key={t.key}
                className={view === t.key ? "tab on" : "tab"}
                aria-current={view === t.key ? "page" : undefined}
                onClick={() => {
                  setView(t.key);
                  setTenantId(null);
                  setTicketId(null);
                  window.scrollTo({ top: 0 });
                }}
              >
                {t.label}
                {t.key === "tickets" && awaiting > 0 && (
                  <span
                    className="tab-count"
                    title="פניות שמחכות לתגובה שלך"
                    aria-label={awaiting === 1 ? "פנייה אחת מחכה לתגובה שלך" : `${awaiting} פניות מחכות לתגובה שלך`}
                  >
                    {awaiting}
                  </span>
                )}
              </button>
            ))}
          </nav>

          <div className="spacer" />

          <div className="who">
            <b>{me.displayName ?? me.email}</b>
            {ROLE_LABEL[me.role]}
          </div>

          <ThemeToggle />

          <button onClick={onSignOut}>יציאה</button>
        </div>
      </header>

      {/* מסך האימות החוזר יושב במעטפת, כי כל בקשה עשויה לדרוש אותו. */}
      <StepUpMfa />

      {toast !== null && (
        <div className="tk-toast" role="status">
          <div>
            <b>
              {toast.latest.kind === "message"
                ? `הודעה חדשה מ${toast.latest.author ?? "איש צוות"}`
                : toast.latest.kind === "closed"
                  ? `פנייה נסגרה בידי ${toast.latest.author ?? "איש צוות"}`
                  : `פנייה נפתחה מחדש בידי ${toast.latest.author ?? "איש צוות"}`}
            </b>
            <span>
              <bdi dir="ltr">#{toast.latest.number}</bdi> {toast.latest.title}
            </span>
            {toast.latest.kind === "message" && (
              <span className="tk-toast-text" dir="auto">
                {toast.latest.preview !== "" ? toast.latest.preview : toast.latest.hasImage ? "צילום מסך" : ""}
              </span>
            )}
            {toast.count > 1 && <span className="muted">ועוד {toast.count - 1} שלא נקראו.</span>}
          </div>

          <button className="primary" onClick={() => openTicket(toast.latest.ticketId)}>פתח</button>
          <button className="ghost" aria-label="סגור את ההתראה" onClick={() => setToast(null)}>×</button>
        </div>
      )}

      {view === "customers" && tenantId !== null ? (
        <CustomerCard id={tenantId} can={has} onBack={() => setTenantId(null)} />
      ) : view === "customers" ? (
        <Customers can={has} onOpen={(id) => { setTenantId(id); window.scrollTo({ top: 0 }); }} />
      ) : view === "plans" ? (
        <Plans />
      ) : (
        <main className="shell" id="main" tabIndex={-1}>
          {view === "uninstall" && <UninstallDesk />}
          {view === "mail" && <Mail />}
          {view === "providers" && <Providers />}
          {view === "blocklist" && <Blocklist />}
          {view === "audit" && <AuditLog />}
          {view === "images" && <ImageChecks />}
          {view === "staff" && <Staff />}
          {view === "tickets" && <Tickets openId={ticketId} onOpen={setTicketId} onChanged={() => void checkUnread()} />}

          {view === "security" && (
            <>
              <div className="page-head"><h1>האבטחה שלי</h1></div>
              <Security />
            </>
          )}
        </main>
      )}
    </>
  );
}

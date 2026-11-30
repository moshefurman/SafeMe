import { useState } from "react";

import { Logo } from "../components/Logo";
import { StepUpMfa } from "../components/StepUpMfa";
import { ROLE_LABEL, type Me } from "../types";
import { CustomerCard } from "./CustomerCard";
import { AuditLog } from "./AuditLog";
import { Customers } from "./Customers";
import { Mail } from "./Mail";
import { Plans } from "./Plans";
import { Providers } from "./Providers";
import { Security } from "./Security";
import { Staff } from "./Staff";
import { Tickets } from "./Tickets";
import { UninstallDesk } from "./UninstallDesk";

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
  | "customers" | "uninstall" | "plans" | "providers" | "mail" | "audit" | "staff" | "tickets"
  | "security";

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
    { key: "mail", label: "דואר יוצא", show: has("admin.mail") },
    { key: "audit", label: "יומן פעולות", show: has("admin.audit") },
    { key: "staff", label: "צוות", show: has("admin.staff") },
    // של כל הצוות, בלי תחום שמעניקים: פנייה שרק חלק רואים אינה מקום לדבר בו
    { key: "tickets", label: "פניות", show: true },
    { key: "security", label: "האבטחה שלי", show: true },
  ];

  const first = tabs.find((t) => t.show)?.key ?? "security";

  const [view, setView] = useState<View>(first);
  const [tenantId, setTenantId] = useState<string | null>(null);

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
                onClick={() => { setView(t.key); setTenantId(null); window.scrollTo({ top: 0 }); }}
              >
                {t.label}
              </button>
            ))}
          </nav>

          <div className="spacer" />

          <div className="who">
            <b>{me.displayName ?? me.email}</b>
            {ROLE_LABEL[me.role]}
          </div>

          <button onClick={onSignOut}>יציאה</button>
        </div>
      </header>

      {/* מסך האימות החוזר יושב במעטפת, כי כל בקשה עשויה לדרוש אותו. */}
      <StepUpMfa />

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
          {view === "audit" && <AuditLog />}
          {view === "staff" && <Staff />}
          {view === "tickets" && <Tickets />}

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

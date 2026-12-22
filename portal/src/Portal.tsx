import { useEffect, useState } from "react";
import { api } from "./api";
import { Logo } from "./components/Logo";
import { Dashboard } from "./screens/Dashboard";
import { DeviceDetail } from "./screens/DeviceDetail";
import { GroupDetail } from "./screens/GroupDetail";
import { Browsing, type BrowsingTopic } from "./screens/Browsing";
import { History } from "./screens/History";
import { Settings, type SettingsTopic } from "./screens/Settings";
import { Contact } from "./screens/Contact";
import { Faq } from "./screens/Faq";
import { ImageCheck } from "./screens/ImageCheck";
import { Subscription } from "./screens/Subscription";
import { StepUpMfa } from "./components/StepUpMfa";
import { StepUpPassword } from "./components/StepUpPassword";
import { SetupWizard, WAITING_NOTE, loadSetup, type SetupState } from "./screens/SetupWizard";
import { TrialBanner } from "./components/TrialBanner";
import { useFleet, type Scope } from "./fleet";
import { ROLE_LABEL, type Me } from "./types";
import { ThemeToggle } from "./components/ThemeToggle";

type View = "computers" | "browsing" | "history" | "billing" | "settings" | "images" | "faq" | "contact";

/**
 * מרכז הניהול, אחרי כניסה.
 *
 * חמש לשוניות, אחת לכל נושא: המחשבים, מה מותר להם לגלוש, מה קרה
 * בהם, המנוי, והגדרות החשבון. עד עכשיו כל הגדרה ישבה בתוך המסך של
 * המחשב שהיא חלה עליו, וכדי למצוא אותה היה צריך לדעת מראש שהיא שם.
 *
 * הבחירה במחשב או בקבוצה משותפת לכל הלשוניות. מי שפתח את לוח
 * הבקרה של מחשב ולחץ "שנה" ליד זמני הגלישה מגיע ללשונית ההגדרות
 * כשאותו מחשב כבר נבחר.
 */
export function Portal({
  me,
  onSignOut,
}: {
  me: Me;
  onSignOut: () => void;
}) {
  const [view, setView] = useState<View>("computers");
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [setupId, setSetupId] = useState<string | null>(null);
  const [scope, setScope] = useState<Scope>({ kind: "account" });
  const [browsing, setBrowsing] = useState<BrowsingTopic>("networks");
  const [settings, setSettings] = useState<SettingsTopic>("notifications");

  const fleet = useFleet();
  const { reload } = fleet;

  // בדיקת התמונות מוצגת רק כשהשרת מחובר למנוע. שרת בלי המסלול עונה 404, והלשונית נשארת מוסתרת.
  const [imageCheck, setImageCheck] = useState(false);

  useEffect(() => {
    void api.get<{ available: boolean }>("/api/portal/v1/modesty/status")
      .then((status) => setImageCheck(status.available))
      .catch(() => undefined);
  }, []);

  /*
   * אשף הגדרת החשבון.
   *
   * חשבון שהאשף שלו עוד פתוח נכנס ישר אליו: זה מה שיש לעשות בחשבון
   * חדש, ולוח בקרה ריק אינו אומר זאת. מי שסגר אותו באמצע רואה
   * רצועה שמזכירה כמה נשאר, ואינו נזרק אליו שוב באותו ביקור.
   */
  const [setup, setSetup] = useState<SetupState | null>(null);
  const [wizard, setWizard] = useState(false);

  useEffect(() => {
    void loadSetup().then((state) => {
      setSetup(state);

      if (state !== null && state.status === "open") setWizard(true);
    });
  }, []);

  // מעבר בין לשוניות מרענן את הרשימה: כינוי ששונה במסך אחד צריך להופיע בבורר של הבא
  useEffect(() => { void reload(); }, [view, reload]);

  function go(next: View) {
    setView(next);
    setDeviceId(null);
    setGroupId(null);
    setSetupId(null);
    window.scrollTo({ top: 0 });
  }

  const tabs: Array<{ key: View; label: string; show: boolean }> = [
    { key: "computers", label: "ראשי", show: true },
    { key: "browsing", label: "הגדרות גלישה", show: true },
    { key: "history", label: "היסטוריה והתראות", show: true },
    { key: "billing", label: "מנוי ותשלומים", show: me.tenantId !== null },
    { key: "settings", label: "הגדרות", show: true },
    { key: "images", label: "בדיקת תמונות", show: imageCheck },
    { key: "faq", label: "שאלות ותשובות", show: true },
    { key: "contact", label: "יצירת קשר", show: me.tenantId !== null },
  ];

  const focusDevice = scope.kind === "device" ? scope.id : null;

  return (
    <>
      {/*
        הסרגל נשאר בראש המסך בזמן גלילה. הלשוניות הן הדרך היחידה
        לעבור בין נושאים, ומסך ארוך לא אמור להעלים אותן.
      */}
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <Logo size={26} />
            Filter+‎
          </div>

          <nav className="tabs" aria-label="ניווט ראשי">
            {tabs.filter((t) => t.show).map((t) => (
              <button
                key={t.key}
                className={view === t.key ? "tab on" : "tab"}
                aria-current={view === t.key ? "page" : undefined}
                onClick={() => go(t.key)}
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

          <ThemeToggle />

          <button onClick={onSignOut}>יציאה</button>
        </div>
      </header>

      {me.trial && (
        <div className="shell" style={{ paddingBottom: 0 }}>
          <TrialBanner trial={me.trial} billing={me.billing ?? null} />
        </div>
      )}

      {setup !== null && setup.status !== "complete" && !wizard && (
        <div className="shell" style={{ paddingBottom: 0 }}>
          <div className={setup.status === "open" ? "setup-strip open" : "setup-strip"} role="status">
            {setup.status === "open" ? (
              <span>
                <b>הגדרת החשבון לא הושלמה.</b>{" "}
                {setup.untouched === 1 ? "נשאר שלב אחד." : `נשארו ${setup.untouched} שלבים.`}
              </span>
            ) : (
              <span>
                <b>האשף הושלם, והחשבון עוד לא מוגדר במלואו.</b>{" "}
                מחכה: {setup.steps.filter((s) => s.state === "waiting").map((s) => WAITING_NOTE[s.key]).join("; ")}.
              </span>
            )}

            <button onClick={() => { setWizard(true); window.scrollTo({ top: 0 }); }}>
              {setup.status === "open" ? "המשך בהגדרה" : "פתח את האשף"}
            </button>
          </div>
        </div>
      )}

      {/* מסכי האימות החוזר יושבים במעטפת, כי כל בקשה עשויה לדרוש אותם. */}
      <StepUpMfa />
      <StepUpPassword />

      {wizard && setup !== null ? (
        <main className="shell" id="main" tabIndex={-1}>
          <SetupWizard
            initial={setup}
            onClose={() => {
              setWizard(false);
              void loadSetup().then(setSetup);
              void reload();
            }}
          />
        </main>
      ) : view === "billing" ? (
        <Subscription />
      ) : (
        <main className="shell" id="main" tabIndex={-1}>
          {view === "computers" && deviceId !== null && (
            <DeviceDetail
              id={deviceId}
              onBack={() => setDeviceId(null)}
              onSetup={() => { setSetupId(deviceId); setDeviceId(null); window.scrollTo({ top: 0 }); }}
              onBrowse={(topic) => {
                setScope({ kind: "device", id: deviceId });
                setBrowsing(topic);
                go("browsing");
              }}
              onHistory={() => {
                setScope({ kind: "device", id: deviceId });
                go("history");
              }}
              onSettings={(topic) => {
                setScope({ kind: "device", id: deviceId });
                setSettings(topic);
                go("settings");
              }}
            />
          )}

          {view === "computers" && deviceId === null && groupId !== null && (
            <GroupDetail
              id={groupId}
              onBack={() => setGroupId(null)}
              onOpenDevice={(did) => { setGroupId(null); setDeviceId(did); }}
              onSettings={(topic) => {
                setScope({ kind: "group", id: groupId });
                setBrowsing(topic);
                go("browsing");
              }}
            />
          )}

          {view === "computers" && deviceId === null && groupId === null && (
            <Dashboard
              trial={me.trial}
              showBilling={me.tenantId !== null}
              onAlerts={() => go("history")}
              onBilling={() => go("billing")}
              setupId={setupId}
              onSetup={(id) => { setSetupId(id); window.scrollTo({ top: 0 }); }}
              onOpenDevice={(id) => { setDeviceId(id); window.scrollTo({ top: 0 }); }}
              onOpenGroup={(id) => { setGroupId(id); window.scrollTo({ top: 0 }); }}
            />
          )}

          {view === "browsing" && (
            <Browsing
              fleet={fleet}
              topic={browsing}
              onTopic={setBrowsing}
              scope={scope}
              onScope={setScope}
            />
          )}

          {view === "history" && (
            <History
              fleet={fleet}
              deviceId={focusDevice}
              onDevice={(id) => setScope({ kind: "device", id })}
            />
          )}

          {view === "settings" && (
            <Settings
              me={me}
              fleet={fleet}
              topic={settings}
              onTopic={setSettings}
              deviceId={focusDevice}
              onDevice={(id) => setScope({ kind: "device", id })}
            />
          )}

          {view === "images" && <ImageCheck />}

          {view === "faq" && <Faq />}

          {view === "contact" && <Contact fleet={fleet} deviceId={focusDevice} />}

        </main>
      )}
    </>
  );
}

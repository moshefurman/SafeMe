import { useCallback, useEffect, useRef, useState } from "react";
import {
  MfaRequiredError,
  UnauthorizedError,
  api,
  restoreCsrfToken,
  setCsrfToken,
  setSessionExpiredHandler,
} from "./api";
import { Logo } from "./components/Logo";
import { Landing } from "./screens/Landing";
import { Login } from "./screens/Login";
import { PasswordReset } from "./screens/PasswordReset";
import { Signup } from "./screens/Signup";
import { Dashboard } from "./screens/Dashboard";
import { DeviceDetail } from "./screens/DeviceDetail";
import { GroupDetail } from "./screens/GroupDetail";
import { Browsing, type BrowsingTopic } from "./screens/Browsing";
import { History } from "./screens/History";
import { Settings, type SettingsTopic } from "./screens/Settings";
import { Contact } from "./screens/Contact";
import { Faq } from "./screens/Faq";
import { ImageCheck } from "./screens/ImageCheck";
import { TrusteeLink } from "./screens/TrusteeLink";
import { AdminPortal } from "./screens/AdminPortal";
import { GoogleComplete } from "./screens/GoogleComplete";
import { Subscription } from "./screens/Subscription";
import { StepUpMfa } from "./components/StepUpMfa";
import { StepUpPassword } from "./components/StepUpPassword";
import { SetupWizard, WAITING_NOTE, loadSetup, type SetupState } from "./screens/SetupWizard";
import { TrialBanner } from "./components/TrialBanner";
import { useFleet, type Scope } from "./fleet";
import { ROLE_LABEL, type Me } from "./types";

/*
 * פורטל הניהול יושב בכתובת משלו, admin.filterplus.co.il.
 *
 * אותו קוד ואותו שרת, אבל כתובת אחרת פירושה עוגיית הפעלה אחרת:
 * מי שמחובר כלקוח באתר הרגיל אינו מחובר לניהול, ולהפך. בכתובת
 * הזו אין דף בית שיווקי, אין הרשמה ואין כניסה דרך Google.
 */
const ADMIN_HOST = window.location.hostname.startsWith("admin.");

/**
 * דף הבית כבר על המסך לפני ש-React עלה: הוא נשתל ב-HTML בזמן
 * הבנייה. ההחלטה מתי לא להציג אותו מתקבלת בתסריט שב-index.html,
 * שמסמן no-prerender; כאן רק קוראים אותה.
 *
 * כשהוא מוצג, אין טעם להחליף אותו בלוגו בזמן בדיקת ההפעלה ואז
 * להחזיר אותו: מבקר שאינו מחובר רואה דף בית רצוף.
 */
const LANDING_FIRST = !document.documentElement.classList.contains("no-prerender");

/**
 * שורש הפורטל.
 *
 * הניווט מנוהל במצב מקומי ולא בספריית ניתוב: יש שני מסכים בלבד,
 * וספרייה נוספת כאן הייתה תלות בלי תמורה.
 */
export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(true);
  /**
   * מבקר שאינו מחובר רואה קודם את דף הנחיתה, ולא טופס התחברות.
   * הרוב המכריע של מי שמגיע לכתובת הזו עדיין לא לקוח.
   */
  const [gate, setGate] = useState<"landing" | "login" | "signup" | "google" | "reset">(
    ADMIN_HOST ? "login" : "landing");

  /*
   * האסימון מהקישור במייל.
   *
   * נקרא פעם אחת ומנוקה מהכתובת מיד, כמו אסימון ה-CSRF של Google:
   * הוא שווה ערך לסיסמה עד שנוצל, ואין סיבה שיישאר בהיסטוריית
   * הדפדפן או בכותרת Referer של הבקשה הבאה.
   */
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [googleError, setGoogleError] = useState<string | null>(null);

  /*
   * קישור של נאמן.
   *
   * הנאמן אינו משתמש במערכת, ולכן הדף שלו מוצג בלי קשר לשאלה אם
   * מישהו מחובר בדפדפן הזה. האסימון נשאר בזיכרון בלבד ומנוקה
   * מהכתובת, כמו אסימון איפוס הסיסמה.
   */
  const [trustee, setTrustee] = useState<{ token: string; by: string | null } | null>(null);

  /*
   * ההפעלה נותקה באמצע העבודה: עשר דקות בלי פעילות, או שעה
   * מאז הכניסה. חוזרים למסך הכניסה עם הסבר, במקום להשאיר את
   * המשתמש מול פורטל שכל כפתור בו נכשל.
   *
   * רק כשמישהו היה מחובר. 401 בטעינה הראשונה פירושו "עוד לא
   * התחבר", והוא מטופל ב-loadMe בלי הודעה.
   */
  const [expiredNotice, setExpiredNotice] = useState<string | null>(null);
  const signedIn = useRef(false);

  useEffect(() => { signedIn.current = me !== null; }, [me]);

  useEffect(() => {
    setSessionExpiredHandler(() => {
      if (!signedIn.current) return;

      signedIn.current = false;
      setCsrfToken(null);
      setMe(null);
      setGate("login");
      setExpiredNotice("החיבור נותק: עברו עשר דקות בלי פעילות, או שעה מאז הכניסה. יש להתחבר שוב.");
    });

    return () => setSessionExpiredHandler(null);
  }, []);

  const loadMe = useCallback(async () => {
    try {
      const profile = await api.get<Me>("/api/portal/v1/auth/me");

      // השרת מנפיק אסימון חדש כשהוא רואה שאין לנו. בלי השורה הזו
      // המשתמש נשאר מחובר וכל פעולת כתיבה שלו נדחית.
      if (profile.csrfToken) setCsrfToken(profile.csrfToken);

      setMe(profile);
    } catch (caught) {
      // שתי התשובות האלה משמעותן "עדיין לא מחובר", ולא תקלה
      if (caught instanceof UnauthorizedError || caught instanceof MfaRequiredError) {
        setMe(null);
      } else {
        setMe(null);
      }
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    restoreCsrfToken();

    /*
     * חזרה מ-Google.
     *
     * התוצאה מגיעה בכתובת, כי זו הפניה ולא בקשת רקע. הכתובת מנוקה
     * מיד: אסימון ה-CSRF אינו אמור להישאר בהיסטוריה, וגם רענון של
     * הדף לא צריך לחזור על הטיפול.
     */
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("google");

    if (outcome !== null) {
      const csrf = params.get("csrf");

      if (outcome === "ok" && csrf !== null) setCsrfToken(csrf);
      if (outcome === "complete") setGate("google");

      if (outcome === "failed") setGoogleError("הכניסה דרך Google נכשלה. נסה שוב.");
      if (outcome === "expired") {
        setGoogleError("הכניסה ארכה זמן רב מדי. נסה שוב.");
      }

      window.history.replaceState({}, "", window.location.pathname);
    }

    /*
     * קישור איפוס סיסמה.
     *
     * הנתיב הוא /reset והאסימון בשאילתה. שניהם מנוקים מיד אחרי
     * הקריאה, מאותה סיבה בדיוק.
     */
    const token = params.get("token");

    if (token !== null && window.location.pathname.startsWith("/trustee")) {
      setTrustee({ token, by: params.get("by") });

      window.history.replaceState({}, "", "/");
    }

    if (token !== null && window.location.pathname.startsWith("/reset")) {
      setResetToken(token);
      setGate("reset");

      window.history.replaceState({}, "", "/");
    }

    // קישור ישיר למסך הכניסה, למי שהופנה מכתובת הניהול
    if (window.location.pathname.startsWith("/login")) {
      setGate("login");

      window.history.replaceState({}, "", "/");
    }

    void loadMe();
  }, [loadMe]);

  async function signOut() {
    try {
      await api.post("/api/portal/v1/auth/logout");
    } catch {
      // גם אם הבקשה נכשלה, מנקים את המצב המקומי
    }

    setCsrfToken(null);
    setMe(null);
    setGate(ADMIN_HOST ? "login" : "landing");
  }

  if (trustee !== null) {
    return (
      <TrusteeLink
        token={trustee.token}
        by={trustee.by}
        onHome={() => setTrustee(null)}
      />
    );
  }

  /*
   * קישור איפוס מהמייל גובר על חיבור פתוח.
   *
   * המסך הוצג רק למי שאינו מחובר, ולכן מי שלחץ על הקישור בדפדפן שבו
   * הוא כבר באזור האישי קיבל את האזור האישי, כאילו הקישור לא עשה
   * דבר. זה המצב הרגיל ולא החריג: מי שמבקש איפוס מהמוקד או מההגדרות
   * בדרך כלל מחובר. רק אחרי התנתקות המסך הופיע.
   *
   * מי שמחזיק קישור תקף רשאי להחליף סיסמה בכל מקרה, והשרת אינו בודק
   * חיבור. לכן אין כאן הקלה, רק מסך שמופיע כשמבקשים אותו.
   */
  if (resetToken !== null && !checking) {
    return (
      <PasswordReset
        token={resetToken}
        backLabel={me !== null ? "← חזרה לאזור האישי" : undefined}
        onChanged={() => {
          /*
           * השרת ניתק את כל החיבורים לחשבון, כולל זה.
           *
           * המצב המקומי מנוקה כאן ולא בבקשה הבאה שתיכשל: היא הייתה
           * מציגה "החיבור נותק: עברו עשר דקות בלי פעילות", הסבר
           * שגוי למי שהרגע החליף סיסמה.
           */
          signedIn.current = false;
          setCsrfToken(null);
          setMe(null);
        }}
        onDone={() => {
          setResetToken(null);
          setGate("login");
        }}
      />
    );
  }

  if (checking && !(LANDING_FIRST && gate === "landing")) {
    return (
      <div className="auth-wrap" id="main" role="main" tabIndex={-1}>
        <Logo size={40} />
      </div>
    );
  }

  if (!me) {
    if (gate === "google") {
      return (
        <GoogleComplete
          onDone={() => void loadMe()}
          onCancel={() => setGate("landing")}
        />
      );
    }

    if (gate === "landing") {
      return (
        <>
          {googleError !== null && <p className="banner-error">{googleError}</p>}

          <Landing
            onStart={() => setGate("signup")}
            onLogin={() => setGate("login")}
          />
        </>
      );
    }

    if (gate === "reset") {
      return (
        <PasswordReset
          token={resetToken}
          onDone={() => {
            setResetToken(null);
            setGate("login");
          }}
        />
      );
    }

    if (gate === "signup") {
      return (
        <Signup
          onSignedIn={() => void loadMe()}
          onBackToLogin={() => setGate("login")}
          onBackToSite={() => setGate("landing")}
        />
      );
    }

    return (
      <Login
        staff={ADMIN_HOST}
        notice={expiredNotice}
        onSignedIn={() => { setExpiredNotice(null); void loadMe(); }}
        onSignup={() => setGate("signup")}
        onBackToSite={() => setGate("landing")}
        onForgot={() => { setResetToken(null); setGate("reset"); }}
      />
    );
  }

  const staff = me.role === "platform_admin" || me.role === "support_operator";

  /*
   * איש צוות מקבל את פורטל הניהול בכל כתובת שממנה נכנס.
   *
   * עד שהכתובת הנפרדת מחוברת, זו הדרך היחידה להגיע לניהול. לקוח
   * אינו רואה ממנו דבר בשום כתובת.
   */
  if (staff) return <AdminPortal me={me} onSignOut={() => void signOut()} />;

  // לקוח שהגיע לכתובת של הצוות: אין לו כאן מה לעשות
  if (ADMIN_HOST) {
    return (
      <div className="auth-wrap" id="main" role="main" tabIndex={-1}>
        <div className="auth-card">
          <Logo size={40} />
          <h1>הכתובת הזו מיועדת לצוות</h1>
          <p className="sub">
            מרכז הניהול של החשבון שלך נמצא בכתובת{" "}
            <a className="link" href="https://www.filterplus.co.il" dir="ltr">www.filterplus.co.il</a>.
          </p>
          <button onClick={() => void signOut()}>יציאה</button>
        </div>
      </div>
    );
  }

  return <Portal me={me} onSignOut={() => void signOut()} />;
}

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
function Portal({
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

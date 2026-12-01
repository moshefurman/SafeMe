-- ============================================================================
--  FilterPlus · 0056 · VPN מאושר לחשבון
--
--  מי שעובד מהבית מתחבר למשרד דרך VPN. מחשב ברשימה לבנה, או בחסימת
--  יציאה, אינו מצליח: שרת ה-VPN הוא כתובת ולא אתר, והרשת הפנימית
--  של המשרד אינה ברשימה. נמדד בשטח: FortiClient לא התחבר, ו-Tailscale
--  שהיה מחובר התנתק כשהרשימה הופעלה.
--
--  כאן מנהל החשבון מגדיר שלושה דברים, והמדיניות פותחת בדיוק אותם:
--
--    gateways        שרתי ה-VPN: שם מארח או כתובת IP.
--    internal_cidrs  הרשתות הפנימיות שמגיעים אליהן דרך ה-VPN.
--                    טווחים פרטיים בלבד; השרת דוחה כל טווח אחר, כדי
--                    שאי אפשר יהיה לפתוח כך את האינטרנט כולו.
--    dns_suffixes    סיומות של שמות פנימיים. הם נפתרים דרך שרתי
--                    ה-DNS של המחשב, כולל זה של ה-VPN.
--
--  שורה אחת לחשבון. למשרד יש בדרך כלל VPN אחד.
-- ============================================================================

CREATE TABLE IF NOT EXISTS tenant_vpn (
  tenant_id      uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,

  gateways       text[] NOT NULL DEFAULT '{}',
  internal_cidrs text[] NOT NULL DEFAULT '{}',
  dns_suffixes   text[] NOT NULL DEFAULT '{}',

  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,

  CONSTRAINT tenant_vpn_sizes CHECK (
    cardinality(gateways) <= 10
    AND cardinality(internal_cidrs) <= 20
    AND cardinality(dns_suffixes) <= 20
  )
);

COMMENT ON TABLE tenant_vpn IS
  'VPN מאושר לחשבון: שרתים, רשתות פנימיות וסיומות שמות. נכנס למדיניות של כל מחשב בחשבון.';

GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_vpn TO safeme_app;

ALTER TABLE tenant_vpn ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_vpn_isolation ON tenant_vpn;

CREATE POLICY tenant_vpn_isolation ON tenant_vpn
  USING (app.is_platform() OR tenant_id = app.current_tenant())
  WITH CHECK (app.is_platform() OR tenant_id = app.current_tenant());

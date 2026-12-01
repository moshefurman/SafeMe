-- ============================================================================
--  FilterPlus · 0055 · בקשות לאישור אתר, מדף החסימה
--
--  מחשב ברשימה לבנה מציג דף חסימה כשמנסים לפתוח אתר שאינו ברשימה.
--  בדף יש כפתור "בקש אישור". הלחיצה מגיעה לכאן, דרך הסוכן.
--
--  שורה כאן אינה מאשרת דבר. היא חומר גלם, כמו device_whitelist_observed:
--  מי שמנהל את החשבון רואה אותה בפורטל ומחליט. האישור עצמו עובר
--  באותו מסלול כמו כל הוספה לרשימה, כולל בדיקת התוכן והנאמן.
--
--  טבלה נפרדת מ"נצפה" ולא עמודה בה: נצפה נאסף בשקט בזמן למידה,
--  ובקשה היא פעולה של מי שיושב מול המחשב. הן מוצגות בנפרד,
--  נמחקות בנפרד, ורק על בקשה יוצא דואר.
-- ============================================================================

CREATE TABLE IF NOT EXISTS device_whitelist_requests (
  device_id  uuid NOT NULL,
  tenant_id  uuid NOT NULL,
  domain     text NOT NULL,

  hits               bigint NOT NULL DEFAULT 1,
  first_requested_at timestamptz NOT NULL DEFAULT now(),
  last_requested_at  timestamptz NOT NULL DEFAULT now(),

  /* מתי יצא דואר על השורה הזו. לחיצה חוזרת אינה שולחת שוב באותה יממה. */
  notified_at timestamptz,

  PRIMARY KEY (device_id, domain),
  FOREIGN KEY (device_id, tenant_id) REFERENCES devices (id, tenant_id) ON DELETE CASCADE,

  CONSTRAINT whitelist_request_shape CHECK (
    domain = lower(domain) AND length(domain) BETWEEN 1 AND 253
  )
);

COMMENT ON TABLE device_whitelist_requests IS
  'אתרים שביקשו לאשר מדף החסימה של המחשב. חומר גלם להחלטה, לא רשימת היתר.';

GRANT SELECT, INSERT, UPDATE, DELETE ON device_whitelist_requests TO safeme_app;

ALTER TABLE device_whitelist_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS device_whitelist_requests_isolation ON device_whitelist_requests;

CREATE POLICY device_whitelist_requests_isolation ON device_whitelist_requests
  USING (app.is_platform() OR tenant_id = app.current_tenant())
  WITH CHECK (app.is_platform() OR tenant_id = app.current_tenant());

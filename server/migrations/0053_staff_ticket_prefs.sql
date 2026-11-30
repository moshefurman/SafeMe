-- ============================================================================
--  FilterPlus · 0053 · פניות הצוות: כיבוי הדוא"ל לכל איש צוות
--
--  מאז 0052 הודעה חדשה בפניות יוצאת בדוא"ל לכל הצוות. מי שיושב מול
--  הפורטל כל היום אינו צריך אותו, ועד כאן לא הייתה לו דרך לכבות.
--
--  שורה לכל איש צוות ששינה את ברירת המחדל. חסר שורה פירושו "שולחים".
--  כל אחד קובע רק לעצמו. users אינה משתנה: ההעדפה יושבת בטבלה משלה.
-- ============================================================================

CREATE TABLE IF NOT EXISTS staff_ticket_prefs (
  user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mail_enabled boolean NOT NULL DEFAULT true,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON staff_ticket_prefs TO safeme_app;

ALTER TABLE staff_ticket_prefs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS staff_ticket_prefs_platform_only ON staff_ticket_prefs;
CREATE POLICY staff_ticket_prefs_platform_only ON staff_ticket_prefs
  USING (app.is_platform())
  WITH CHECK (app.is_platform());

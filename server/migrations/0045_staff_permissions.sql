-- ============================================================================
--  FilterPlus · 0045 · הרשאות אישיות לאנשי הצוות
--
--  עד כאן היו לצוות שני תפקידים קבועים: מנהל מערכת, שרשאי הכול,
--  ומוקד תמיכה, עם רשימה קבועה בקוד. לא הייתה דרך לתת לאדם אחד
--  את המחירון בלי לתת לו גם את הלקוחות.
--
--  מעכשיו כל איש צוות שאינו מנהל מערכת מחזיק בדיוק בתחומים
--  שהוענקו לו, שורה לכל תחום. מנהל מערכת אינו מופיע כאן: הוא
--  מחזיק בכולם מעצם התפקיד, והוא היחיד שיוצר ומנהל אנשי צוות.
--
--  users אינה משתנה: ההרשאות יושבות בטבלה משלהן (ראו 0044).
-- ============================================================================

CREATE TABLE staff_permissions (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission text NOT NULL,

  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by uuid REFERENCES users(id) ON DELETE SET NULL,

  PRIMARY KEY (user_id, permission),

  -- רק תחומי ניהול. הרשימה המדויקת מוחזקת בקוד, והשרת דוחה ערך שאינו בה.
  CONSTRAINT staff_permission_shape CHECK (permission ~ '^admin\.[a-z.]+$')
);

COMMENT ON TABLE staff_permissions IS
  'התחומים שהוענקו לאיש צוות שאינו מנהל מערכת. חסר שורה פירושו שאין הרשאה.';

GRANT SELECT, INSERT, UPDATE, DELETE ON staff_permissions TO safeme_app;

ALTER TABLE staff_permissions ENABLE ROW LEVEL SECURITY;

-- אין כאן דייר: הטבלה נגישה רק בהקשר פלטפורמה, ולעולם לא מהקשר של לקוח.
CREATE POLICY staff_permissions_platform_only ON staff_permissions
  USING (app.is_platform())
  WITH CHECK (app.is_platform());

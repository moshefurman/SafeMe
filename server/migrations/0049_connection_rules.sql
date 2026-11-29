-- ============================================================================
--  FilterPlus · 0049 · הגדרות חיבור: לאילו רשתות המחשב רשאי להתחבר
--
--  עד כאן היו שלוש רמות, לחשבון כולו: מחמיר, מאוזן, מקל. הן נשארות.
--  נוספת רביעית, "הגדרה ידנית", ובה שני סוגי היתר:
--
--    לפי שם      רשתות ששמן ברשימה
--    לפי סינון   רשתות שעוברות דרך ספק סינון מסוים, ואם הספק מדווח
--                רמה, דרך רמות מסוימות שלו
--
--  רשת שעונה על אחד מהם מותרת. רשת שאינה עונה ממתינה לאישור, כמו
--  ברמה המחמירה.
--
--  ונוסף היקף. ההגדרה של החשבון היא ברירת המחדל, ואפשר לחרוג ממנה
--  בקבוצה ובמחשב בודד. הקובע הוא הספציפי ביותר: מחשב, אחריו
--  הקבוצה שלו, אחריה החשבון.
--
--  שלוש הרמות של החשבון ממשיכות לשבת ב-tenants.network_policy, עם
--  הרצפה מ-0036. השורה של החשבון בטבלה הזו קיימת רק כשהחשבון עבר
--  להגדרה ידנית, והיא גוברת על העמודה.
-- ============================================================================

CREATE TABLE connection_rules (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,

  -- שניהם ריקים: ההגדרה של החשבון. לכל היותר אחד מהם מלא.
  group_id   uuid REFERENCES device_groups(id) ON DELETE CASCADE,
  device_id  uuid REFERENCES devices(id) ON DELETE CASCADE,

  mode       text NOT NULL
    CONSTRAINT connection_rule_mode CHECK (mode IN ('strict', 'balanced', 'lenient', 'custom')),

  -- שמות רשת מותרים. רלוונטי רק ב-custom.
  names      text[] NOT NULL DEFAULT '{}',

  /*
   * היתרים לפי סינון. רלוונטי רק ב-custom.
   *
   *   [{ "provider": "rimon", "levels": ["גבוהה", "הרמטית"] },
   *    { "provider": "netfree", "levels": null }]
   *
   * levels ריק (null) פירושו כל רמה, כולל רמה שלא נקראה. רשימה
   * פירושה רק הרמות האלה, בשמות שהספק עצמו מציג.
   */
  filters    jsonb NOT NULL DEFAULT '[]'::jsonb,

  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,

  CONSTRAINT connection_rule_one_scope CHECK (group_id IS NULL OR device_id IS NULL)
);

-- שורה אחת לכל היקף: אחת לחשבון, אחת לכל קבוצה, אחת לכל מחשב
CREATE UNIQUE INDEX connection_rules_scope_idx ON connection_rules (
  tenant_id,
  COALESCE(group_id,  '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE(device_id, '00000000-0000-0000-0000-000000000000'::uuid)
);

COMMENT ON TABLE connection_rules IS
  'לאילו רשתות מותר להתחבר: לחשבון (בהגדרה ידנית בלבד), ולחריגות של קבוצה ושל מחשב.';

GRANT SELECT, INSERT, UPDATE, DELETE ON connection_rules TO safeme_app;

ALTER TABLE connection_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY connection_rules_isolation ON connection_rules
  USING (app.is_platform() OR tenant_id = app.current_tenant())
  WITH CHECK (app.is_platform() OR tenant_id = app.current_tenant());

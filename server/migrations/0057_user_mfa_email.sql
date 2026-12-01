-- ============================================================================
--  FilterPlus · 0057 · אימות דו-שלבי בקוד שנשלח בדואר, לאיש צוות
--
--  האימות הדו-שלבי של הצוות היה באפליקציית אימות בלבד. לאיש צוות
--  שהאפליקציה מורכבת עבורו לא הייתה דרך לעבוד, ומנהל המערכת נאלץ
--  לבחור בין להשאיר אותו בחוץ לבין לוותר על האימות.
--
--  שורה כאן אומרת שלאיש הצוות הזה הקוד נשלח בדואר. מי שמפעיל את זה
--  הוא מנהל מערכת, לאיש צוות מסוים, ולא המשתמש לעצמו: קוד בדואר
--  חלש מאפליקציה, כי מי שהשתלט על תיבת הדואר עובר גם את הסיסמה וגם
--  את הקוד. זו החלטה שמקבלים על אדם, לא ברירת מחדל.
--
--  הקוד עצמו נשמר כאן מגובב, לעשר דקות, עם מונה ניסיונות. שורה אחת
--  למשתמש: קוד חדש מחליף את הקודם.
-- ============================================================================

CREATE TABLE IF NOT EXISTS user_mfa_email (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,

  enabled_at timestamptz NOT NULL DEFAULT now(),
  enabled_by uuid REFERENCES users(id) ON DELETE SET NULL,

  code_hash       text,
  code_expires_at timestamptz,
  attempts        integer NOT NULL DEFAULT 0,
  last_sent_at    timestamptz
);

COMMENT ON TABLE user_mfa_email IS
  'אנשי צוות שהאימות הדו-שלבי שלהם הוא קוד בדואר, והקוד התלוי ועומד של כל אחד.';

GRANT SELECT, INSERT, UPDATE, DELETE ON user_mfa_email TO safeme_app;

ALTER TABLE user_mfa_email ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_mfa_email_platform ON user_mfa_email;

CREATE POLICY user_mfa_email_platform ON user_mfa_email
  USING (app.is_platform())
  WITH CHECK (app.is_platform());

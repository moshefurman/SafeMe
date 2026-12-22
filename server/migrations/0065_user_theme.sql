-- ============================================================================
--  FilterPlus · 0065 · התצוגה שהמשתמש בחר: כהה או בהירה
--
--  לאתר נוספה תצוגה בהירה לצד הכהה. מבקר שאינו מחובר זוכר את הבחירה
--  בעוגייה; משתמש רשום צריך לקבל אותה בכל מחשב שממנו הוא נכנס, ולכן
--  היא נשמרת גם כאן.
--
--  NULL פירושו "עוד לא בחר", והאתר מציג אז את מה ששמור בדפדפן, או את
--  הכהה. עמודה ולא טבלה נפרדת: ערך אחד, לכל משתמש, שנקרא בכל כניסה.
-- ============================================================================

ALTER TABLE users ADD COLUMN IF NOT EXISTS theme text;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_theme_check;

ALTER TABLE users
  ADD CONSTRAINT users_theme_check CHECK (theme IN ('dark', 'light'));

COMMENT ON COLUMN users.theme IS
  'התצוגה שהמשתמש בחר בפורטל: dark או light. NULL כשעוד לא בחר.';

-- ============================================================================
--  FilterPlus · 0046 · פרטי לקוח מלאים, ומצב הגדרת החשבון
--
--  שלושה דברים, כולם נובעים מאותה החלטה: ההרשמה אוספת את כל פרטי
--  הלקוח, ואחריה בא אשף שמגדיר את החשבון.
--
--  1. סוגי החשבון (משפחה, אישי, ארגון) בוטלו. העמודה tenants.type
--     נשארת, כי היא NOT NULL ומחיקתה נוגעת ב-RLS ובסקריפטים, אבל
--     מעכשיו כל חשבון חדש מקבל בה ערך קבוע ואיש אינו קורא אותה.
--     במקומה באה הבחנה אחת שיש לה משמעות: אדם פרטי או עסק.
--
--  2. מספר הזהות או הח.פ. נאסף במלואו, ולא רק ארבע ספרות.
--
--     זו סטייה מודעת מהאיסור שנכתב ב-0003. ההחלטה של בעל המוצר
--     (29.11.2026): אימות לפי ארבע ספרות חלש מדי, ומספר מלא הוא
--     חובה ברישום. כדי לא לפתוח את מה שהאיסור בא למנוע:
--
--       * ת"ז של אדם פרטי אינה נשמרת בשום מקום כטקסט. נשמר רק
--         גיבוב scrypt שלה, עם salt, בדיוק כמו סיסמה. אפשר לבדוק
--         מולו מספר שהלקוח אומר בטלפון, ואי אפשר לשחזר ממנו את
--         המספר.
--
--       * מספר של עסק (ח.פ., עוסק מורשה, עמותה) נשמר גם כטקסט,
--         ב-tenants.business_number, כי הוא חייב להופיע בחשבונית.
--         לעוסק מורשה זה מספר הזהות שלו; הוא מוסר אותו כמזהה
--         עסקי, ביודעין, כדי לקבל חשבונית.
--
--  3. מצב האשף. אילו שלבים הושלמו, ומתי האשף כולו נסגר.
-- ============================================================================

ALTER TABLE tenants
  ADD COLUMN legal_kind text
    CONSTRAINT tenants_legal_kind_known CHECK (legal_kind IN ('person', 'business')),

  -- רק לעסק. תשע ספרות, אחרי ריפוד באפסים.
  ADD COLUMN business_number text
    CONSTRAINT tenants_business_number_shape CHECK (business_number ~ '^[0-9]{9}$'),

  -- ספרות בלבד, בפורמט מקומי (05XXXXXXXX)
  ADD COLUMN contact_phone text
    CONSTRAINT tenants_contact_phone_shape CHECK (contact_phone ~ '^0[0-9]{8,9}$'),

  /*
   * לאן נשלחות חשבוניות, כשזו אינה כתובת ההרשמה.
   *
   * במשרד מי שפותח את החשבון הוא איש המחשבים, ומי שצריך את
   * החשבונית היא הנהלת החשבונות. ריק פירושו כתובת ההרשמה.
   */
  ADD COLUMN billing_email citext,

  /*
   * מצב אשף ההגדרה: מפתח לכל שלב, והערך הוא מתי הושלם או דולג.
   *
   *   { "password": {"at": "...", "state": "done"}, "networks": {...} }
   *
   * jsonb ולא עמודה לכל שלב: רשימת השלבים תשתנה, ומיגרציה על כל
   * שינוי בסדר האשף היא מחיר שאין בו תועלת.
   */
  ADD COLUMN setup jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- מתי בעל החשבון סיים את האשף. ריק פירושו שהוא עדיין פתוח.
  ADD COLUMN setup_completed_at timestamptz,

  ADD CONSTRAINT tenants_business_has_number CHECK (
    legal_kind IS DISTINCT FROM 'business' OR business_number IS NOT NULL
  ),
  ADD CONSTRAINT tenants_person_has_no_number CHECK (
    legal_kind IS DISTINCT FROM 'person' OR business_number IS NULL
  );

COMMENT ON COLUMN tenants.type IS
  'לא בשימוש מאז 0046. סוגי החשבון בוטלו, וכל חשבון חדש מקבל כאן organization.';

COMMENT ON COLUMN tenants.business_number IS
  'ח.פ. או מספר עוסק, לחשבונית. רק כש-legal_kind הוא business. ת"ז של אדם פרטי אינה נשמרת כטקסט.';

/*
 * חשבונות שנפתחו לפני האשף אינם אמורים לראות אותו.
 *
 * בלי זה כל לקוח קיים היה נכנס מחר ומוצא חשבון "לא מוגדר".
 */
UPDATE tenants SET setup_completed_at = created_at WHERE setup_completed_at IS NULL;

ALTER TABLE verification_profiles
  -- scrypt של המספר המלא, באותו פורמט כמו users.password_hash
  ADD COLUMN id_number_hash text,
  ADD COLUMN id_number_set_at timestamptz;

COMMENT ON TABLE verification_profiles IS
  'אימות להנפקת קוד הסרה. אין כאן PAN או CVV. מספר זהות מלא נשמר רק כגיבוב scrypt (ראו 0046).';

COMMENT ON COLUMN verification_profiles.id_number_hash IS
  'scrypt של ת"ז או ח.פ. מלאים (9 ספרות). להשוואה בלבד; אי אפשר לשחזר ממנו את המספר.';

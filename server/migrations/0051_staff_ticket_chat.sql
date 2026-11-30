-- ============================================================================
--  FilterPlus · 0051 · פניות הצוות: שאלות, תשובה להודעה, ומה שלא נקרא
--
--  הפניות נפתחו כרשימת תקלות ושדרוגים. בפועל הצוות רוצה גם לשאול
--  ולענות, ולדעת כשמישהו כתב. שלושה דברים:
--
--  1. סוג שלישי, "שאלה": דבר שרוצים לברר או לדון בו, ואינו תקלה או שדרוג.
--  2. reply_to: הודעה יכולה להשיב להודעה מסוימת, כך שבשיחה ארוכה
--     ברור על מה עונים.
--  3. staff_ticket_reads: מתי כל איש צוות פתח כל פנייה לאחרונה. הודעה
--     של מישהו אחר שנכתבה אחרי כן היא "חדשה", והפורטל מתריע עליה.
--
--  הקוד בודק שהמיגרציה רצה לפני שהוא נשען עליה, ולכן הפריסה אינה
--  תלויה בסדר: עד אז הפניות עובדות כמו ב-0050.
-- ============================================================================

ALTER TABLE staff_tickets DROP CONSTRAINT IF EXISTS staff_ticket_kind;

ALTER TABLE staff_tickets
  ADD CONSTRAINT staff_ticket_kind CHECK (kind IN ('bug', 'upgrade', 'question'));

ALTER TABLE staff_ticket_messages
  ADD COLUMN IF NOT EXISTS reply_to uuid REFERENCES staff_ticket_messages(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS staff_ticket_reads (
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ticket_id uuid NOT NULL REFERENCES staff_tickets(id) ON DELETE CASCADE,
  read_at   timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (user_id, ticket_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON staff_ticket_reads TO safeme_app;

ALTER TABLE staff_ticket_reads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS staff_ticket_reads_platform_only ON staff_ticket_reads;
CREATE POLICY staff_ticket_reads_platform_only ON staff_ticket_reads
  USING (app.is_platform())
  WITH CHECK (app.is_platform());

-- ============================================================================
--  FilterPlus · 0050 · פניות הצוות: תקלות ושדרוגים
--
--  עד כאן תקלה שאיש צוות נתקל בה, או רעיון לשיפור, נשארו בשיחה
--  בטלפון או בהודעה שאיש לא מצא אחר כך. כאן יש להן מקום: פנייה
--  נפתחת, מדברים עליה, מצרפים צילומי מסך, וסוגרים אותה כשטופלה.
--
--  staff_tickets              פנייה אחת. מספר רץ, סוג, כותרת, פתוחה או סגורה.
--  staff_ticket_messages      השיחה שבתוך הפנייה. גם פתיחה מחדש וסגירה
--                             נרשמות כשורה, כדי שהשיחה תספר את מה שקרה.
--  staff_ticket_attachments   צילומי המסך. התמונה עצמה נשמרת במסד: אין
--                             לשרת אחסון קבצים, והכמות היא של צוות קטן.
--
--  צילום עולה לפני שההודעה נשלחת, ולכן message_id ריק עד שההודעה
--  שמצרפת אותו נשמרת. צילום שנשאר בלי הודעה נמחק אחרי יממה.
--
--  הכול של הצוות בלבד. אין כאן דייר: שלוש הטבלאות נגישות רק בהקשר
--  פלטפורמה, ולעולם לא מהקשר של לקוח.
-- ============================================================================

CREATE TABLE IF NOT EXISTS staff_tickets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number           integer GENERATED ALWAYS AS IDENTITY UNIQUE,

  kind             text NOT NULL,
  title            text NOT NULL,
  status           text NOT NULL DEFAULT 'open',

  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),

  closed_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  closed_at        timestamptz,

  CONSTRAINT staff_ticket_kind   CHECK (kind IN ('bug', 'upgrade')),
  CONSTRAINT staff_ticket_status CHECK (status IN ('open', 'closed')),
  CONSTRAINT staff_ticket_title  CHECK (char_length(title) BETWEEN 1 AND 160)
);

CREATE INDEX IF NOT EXISTS staff_tickets_activity_idx
  ON staff_tickets (status, last_activity_at DESC);

CREATE TABLE IF NOT EXISTS staff_ticket_messages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id  uuid NOT NULL REFERENCES staff_tickets(id) ON DELETE CASCADE,
  author_id  uuid REFERENCES users(id) ON DELETE SET NULL,

  kind       text NOT NULL DEFAULT 'message',
  body       text NOT NULL DEFAULT '',

  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT staff_ticket_message_kind CHECK (kind IN ('message', 'closed', 'reopened')),
  CONSTRAINT staff_ticket_message_body CHECK (char_length(body) <= 8000)
);

CREATE INDEX IF NOT EXISTS staff_ticket_messages_ticket_idx
  ON staff_ticket_messages (ticket_id, created_at);

CREATE TABLE IF NOT EXISTS staff_ticket_attachments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id  uuid REFERENCES staff_ticket_messages(id) ON DELETE CASCADE,
  uploaded_by uuid REFERENCES users(id) ON DELETE SET NULL,

  mime        text NOT NULL,
  size_bytes  integer NOT NULL,
  content     bytea NOT NULL,

  created_at  timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT staff_ticket_attachment_mime
    CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  CONSTRAINT staff_ticket_attachment_size
    CHECK (size_bytes > 0 AND size_bytes <= 5242880)
);

CREATE INDEX IF NOT EXISTS staff_ticket_attachments_message_idx
  ON staff_ticket_attachments (message_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON staff_tickets            TO safeme_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON staff_ticket_messages    TO safeme_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON staff_ticket_attachments TO safeme_app;

ALTER TABLE staff_tickets            ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_ticket_messages    ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_ticket_attachments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS staff_tickets_platform_only ON staff_tickets;
CREATE POLICY staff_tickets_platform_only ON staff_tickets
  USING (app.is_platform())
  WITH CHECK (app.is_platform());

DROP POLICY IF EXISTS staff_ticket_messages_platform_only ON staff_ticket_messages;
CREATE POLICY staff_ticket_messages_platform_only ON staff_ticket_messages
  USING (app.is_platform())
  WITH CHECK (app.is_platform());

DROP POLICY IF EXISTS staff_ticket_attachments_platform_only ON staff_ticket_attachments;
CREATE POLICY staff_ticket_attachments_platform_only ON staff_ticket_attachments
  USING (app.is_platform())
  WITH CHECK (app.is_platform());

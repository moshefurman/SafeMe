-- ============================================================================
--  FilterPlus · 0054 · שעות חסימה לכל החשבון
--
--  שעות חסימה אפשר היה לקבוע למחשב (0024) או לקבוצה (0042), אבל לא
--  לחשבון כולו. מי שרצה אותן שעות לכל המחשבים נאלץ לפתוח קבוצה
--  ולצרף אליה את כולם.
--
--  הכלל נשאר דריסה ולא מיזוג, והספציפי גובר: מחשב שיש לו שעות משלו
--  פועל לפיהן, אחריו הקבוצה שלו, ורק אחריה החשבון.
--
--  המבנה זהה ל-device_schedules ול-group_schedules.
-- ============================================================================

CREATE TABLE IF NOT EXISTS tenant_schedules (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,

  days       smallint[] NOT NULL DEFAULT '{}',
  from_time  time NOT NULL,
  to_time    time NOT NULL,
  label      text,
  enabled    boolean NOT NULL DEFAULT true,

  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,

  CONSTRAINT tenant_schedule_has_length CHECK (from_time <> to_time),
  CONSTRAINT tenant_schedule_days_valid CHECK (
    days <@ ARRAY[0,1,2,3,4,5,6]::smallint[]
  )
);

CREATE INDEX IF NOT EXISTS tenant_schedules_tenant_idx ON tenant_schedules (tenant_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_schedules TO safeme_app;

ALTER TABLE tenant_schedules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_schedules_isolation ON tenant_schedules;
CREATE POLICY tenant_schedules_isolation ON tenant_schedules
  USING (app.is_platform() OR tenant_id = app.current_tenant())
  WITH CHECK (app.is_platform() OR tenant_id = app.current_tenant());

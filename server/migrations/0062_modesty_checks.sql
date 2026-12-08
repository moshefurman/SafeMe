-- ============================================================================
--  FilterPlus - 0062 - image modesty checks (customer trial)
--
--  The modesty engine is not part of the filtering yet. Before it is, people
--  upload images in the portal, see what the engine would do with each one,
--  and mark whether the result is right. This table keeps every check: the
--  image itself, the engine's full analysis, and the tester's feedback. The
--  wrong results are what the engine is retrained on.
--
--  The image is stored in the database, like the staff ticket screenshots:
--  the server has no file storage, and the volume is that of a short trial.
--
--  tenant_id is empty for a check made by platform staff.
-- ============================================================================

CREATE TABLE IF NOT EXISTS modesty_checks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid REFERENCES tenants(id) ON DELETE CASCADE,
  user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),

  mime          text NOT NULL,
  size_bytes    integer NOT NULL,
  content       bytea NOT NULL,

  verdict       text NOT NULL,
  score         real NOT NULL,
  analysis      jsonb NOT NULL,
  engine_ms     integer,

  feedback      text,
  feedback_note text,
  feedback_at   timestamptz,

  CONSTRAINT modesty_checks_mime
    CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  CONSTRAINT modesty_checks_size
    CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  CONSTRAINT modesty_checks_verdict
    CHECK (verdict IN ('pass', 'review', 'block')),
  CONSTRAINT modesty_checks_feedback
    CHECK (feedback IS NULL OR feedback IN ('correct', 'wrong'))
);

CREATE INDEX IF NOT EXISTS modesty_checks_user_idx
  ON modesty_checks (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS modesty_checks_created_idx
  ON modesty_checks (created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON modesty_checks TO safeme_app;

ALTER TABLE modesty_checks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS modesty_checks_isolation ON modesty_checks;

CREATE POLICY modesty_checks_isolation ON modesty_checks
  USING (app.is_platform() OR tenant_id = app.current_tenant())
  WITH CHECK (app.is_platform() OR tenant_id = app.current_tenant());

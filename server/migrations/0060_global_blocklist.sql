-- ============================================================================
--  FilterPlus - 0060 - global blocklist
--
--  One list for the whole platform: domains that are always blocked on every
--  computer that runs the agent, in every mode, including whitelist mode.
--  It is managed by platform staff only. A tenant cannot see, add or remove.
--
--  The list is signed into the global baseline policy, so it reaches every
--  agent through the normal policy pull.
-- ============================================================================

CREATE TABLE IF NOT EXISTS global_blocklist (
  domain      text PRIMARY KEY,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,

  CONSTRAINT global_blocklist_domain_shape
    CHECK (domain = lower(domain) AND length(domain) BETWEEN 3 AND 253)
);

GRANT SELECT, INSERT, DELETE ON global_blocklist TO safeme_app;

ALTER TABLE global_blocklist ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS global_blocklist_read ON global_blocklist;
DROP POLICY IF EXISTS global_blocklist_insert ON global_blocklist;
DROP POLICY IF EXISTS global_blocklist_delete ON global_blocklist;

CREATE POLICY global_blocklist_read ON global_blocklist
  FOR SELECT USING (app.is_platform());

CREATE POLICY global_blocklist_insert ON global_blocklist
  FOR INSERT WITH CHECK (app.is_platform());

CREATE POLICY global_blocklist_delete ON global_blocklist
  FOR DELETE USING (app.is_platform());

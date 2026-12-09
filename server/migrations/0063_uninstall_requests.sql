-- ============================================================================
--  FilterPlus 0063: identification codes sent to support from the uninstall
--  screen.
--
--  The uninstall screen shows a 36 character identification code, which the
--  person removing the software used to read to a support agent by phone.
--  The "send to support" button sends it here through the agent, and the
--  support desk shows it without anybody reading anything aloud.
--
--  A row here issues nothing and approves nothing. It only saves typing:
--  issuing stays on the existing path, after identity verification, and the
--  uninstall code is still handed over by the agent.
--
--  One row per device. A new identification code replaces the previous one,
--  which is no longer valid on the machine anyway.
--
--  ASCII only, so the file can be pasted into the SQL editor as it is.
-- ============================================================================

CREATE TABLE IF NOT EXISTS uninstall_requests (
  device_id  uuid NOT NULL,
  tenant_id  uuid NOT NULL,
  challenge  text NOT NULL,

  requested_at timestamptz NOT NULL DEFAULT now(),

  /* When a code was issued for the device. Handled rows leave the desk. */
  handled_at timestamptz,

  PRIMARY KEY (device_id),
  FOREIGN KEY (device_id, tenant_id) REFERENCES devices (id, tenant_id) ON DELETE CASCADE,

  CONSTRAINT uninstall_request_shape CHECK (length(challenge) BETWEEN 20 AND 80)
);

COMMENT ON TABLE uninstall_requests IS
  'Identification codes sent to support from the uninstall screen. Saves reading them by phone, issues nothing.';

GRANT SELECT, INSERT, UPDATE, DELETE ON uninstall_requests TO safeme_app;

ALTER TABLE uninstall_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS uninstall_requests_isolation ON uninstall_requests;

CREATE POLICY uninstall_requests_isolation ON uninstall_requests
  USING (app.is_platform() OR tenant_id = app.current_tenant())
  WITH CHECK (app.is_platform() OR tenant_id = app.current_tenant());

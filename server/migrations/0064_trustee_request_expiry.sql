-- ============================================================================
-- 0064: a trustee request that got no answer within 3 days closes itself.
--
-- Until now a request waited forever. A request from two weeks ago still
-- "held" the same change: asking again answered "already waiting" and sent
-- nothing, so the trustee never heard about the new attempt.
--
-- The new status is separate from 'cancelled' on purpose: the owner did not
-- cancel it, and the screen should say what happened.
-- ============================================================================

ALTER TABLE trustee_requests DROP CONSTRAINT IF EXISTS trustee_request_status_known;

ALTER TABLE trustee_requests ADD CONSTRAINT trustee_request_status_known CHECK (
  status IN ('pending', 'approved', 'denied', 'cancelled', 'executed', 'expired')
);

COMMENT ON TABLE trustee_requests IS
  'Requests of the account owner for an easing or a removal, waiting for the trustee. A pending request closes itself (expired) after 3 days.';

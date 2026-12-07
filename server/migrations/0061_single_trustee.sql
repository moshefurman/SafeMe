-- ============================================================================
--  FilterPlus - 0061 - one trustee per account
--
--  An account could hold up to three trustees, and any one of them could
--  approve. Adding a trustee is immediate, so the account owner could add a
--  second address of their own and approve their own requests with it: a way
--  around the trustee.
--
--  From here an account has at most one trustee. Replacing them goes through
--  the existing removal: the trustee approves it, or it takes effect after
--  seven days, and only then can another one be invited.
--
--  Accounts that already hold more than one keep a single trustee: the one
--  who accepted the role first, or the oldest invitation when nobody accepted.
-- ============================================================================

DELETE FROM trustees t
 WHERE t.id <> (
   SELECT k.id
     FROM trustees k
    WHERE k.tenant_id = t.tenant_id
    ORDER BY (k.verified_at IS NULL), k.created_at, k.id
    LIMIT 1
 );

CREATE UNIQUE INDEX IF NOT EXISTS trustees_one_per_tenant ON trustees (tenant_id);

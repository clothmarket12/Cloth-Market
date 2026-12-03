-- Run only as a database owner on the intended control-plane / PK development database.
-- Replace the psql variables with an already-verified user ID and a separately approved role.
-- Platform memberships are not self-service and must be granted out-of-band with an audit record.
-- Example:
--   psql ... -v user_id='00000000-0000-0000-0000-000000000001' -v role_key='platform_tenant_verifier' -f this_file.sql

\if :{?user_id}
\else
  \echo 'ERROR: provide -v user_id=<verified-user-uuid>'
  \quit 2
\endif
\if :{?role_key}
\else
  \echo 'ERROR: provide -v role_key=<approved-platform-role>'
  \quit 2
\endif

INSERT INTO platform_memberships (id, user_id, role_key, status, effective_from, created_at, updated_at)
VALUES (gen_random_uuid(), :'user_id'::uuid, :'role_key', 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT (user_id, role_key) DO UPDATE
SET status = 'active', effective_from = CURRENT_TIMESTAMP, effective_to = NULL, updated_at = CURRENT_TIMESTAMP;

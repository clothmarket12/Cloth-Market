-- 016_staff_grants.sql
-- Staff management (FR-AUTH-003) mutates users + role_assignments, which 013
-- made read-only. Grant the app role exactly the DML the staff feature needs:
-- INSERT/UPDATE on users (phone-OTP accounts, no DELETE — deactivation only)
-- and full DML on role_assignments (the source of truth for staff roles).
--
--   psql -U postgres -d clothmarket -f 016_staff_grants.sql

GRANT SELECT, INSERT, UPDATE ON users TO clothmarket;
GRANT SELECT, INSERT, UPDATE, DELETE ON role_assignments TO clothmarket;

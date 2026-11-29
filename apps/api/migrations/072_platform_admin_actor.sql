-- 072_platform_admin_actor.sql
-- adm-19/adm-16 (Phase 6): resolveAdminActorId (admin.util.ts) maps the
-- 'admin-*' dev identities to a FIXED platform-admin user id, but no
-- migration ever seeded that row — fresh databases (CI service containers,
-- scratch DBs) violated the platform_settings.updated_by and
-- reports.resolved_by FKs on every admin-console write. Seed it
-- idempotently; status 'blocked' so the fixed phone can never authenticate —
-- the row exists purely as the FK/audit actor target for dev-admin sessions.
INSERT INTO users (id, phone, name, status)
VALUES ('00000000-0000-4000-8000-000000000001', '+923000000000', 'Platform Admin', 'blocked')
ON CONFLICT DO NOTHING;

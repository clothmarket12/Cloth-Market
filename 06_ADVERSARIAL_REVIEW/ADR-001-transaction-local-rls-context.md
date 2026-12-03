# ADR-001 — Transaction-local RLS context for tenant API requests

**Status:** Adopted for the v3.7 M0 remediation baseline; PostgreSQL CI proof pending.

## Context

The v3.6 scaffold used session-level PostgreSQL settings and required direct/session pooling, while the detailed v3.5 database design described transaction-local settings. Long-lived PHP workers and connection pools make session-state cleanup a security-sensitive failure path.

## Decision

Use PostgreSQL transaction-local settings only: `set_config('app.user_id', value, true)` and `set_config('app.tenant_id', value, true)`. `ResolveTenantContext` opens a database transaction before setting user context, verifies active membership and active tenant, sets tenant context, runs the protected request, and commits. Exceptions roll back. `SET LOCAL` state disappears automatically at commit/rollback. If transaction cleanup fails, the connection is purged.

The middleware is only for tenant-scoped, non-streaming API routes; streamed callbacks must not issue tenant queries after the request transaction commits. `TenantContext` is container-scoped, not a process-wide singleton. All queries protected by these policies must use the same Laravel connection and transaction. Queued jobs must establish the same transaction-local context from a server-verified tenant/job envelope; never inherit HTTP connection state.

## Consequences

- Removes dependency on session-pooler session affinity; transaction pooling is acceptable only if the whole protected request stays in one real DB transaction and the actual Supabase/PDO topology passes integration tests.
- The tenant ID header is a selector only. User identity comes from Sanctum; active membership is verified before tenant ID is installed.
- Global identity/token tables remain outside tenant RLS and require their own authorization and operational controls.
- Platform/system workers do not receive an implicit RLS bypass. Tenant outbox events are tenant-bound; system-wide events must use a separate table/role.
- Tenant membership rows are self-readable under the starter policy; membership administration and tenant provisioning are deliberately not granted through a broad RLS write policy. Implement them through a reviewed provisioning path with dedicated tests before enabling those operations.

## Required proof

No context denies reads/writes; tenant A cannot read/write tenant B; correct tenant can access its rows; exceptions and rollbacks reset state; concurrent requests and connection reuse do not leak settings; tests run as a non-owner, non-superuser, non-BYPASSRLS role; selected pooler and PDO driver are tested.

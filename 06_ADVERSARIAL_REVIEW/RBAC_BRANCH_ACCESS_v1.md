# ClothHub bootstrap RBAC and branch access v1

This is a fail-closed bootstrap policy catalogue for the first API vertical slice. It is not the finished tenant-custom role administration module.

## Authorization decision order

1. A protected request must have an authenticated actor and a server-resolved active tenant context.
2. The actor must have an active `tenant_memberships` row for that tenant.
3. The membership `role_key` must resolve to a server-owned role in `config/clothhub_permissions.php`.
4. The permission key must exist in the server-owned permission catalogue and be granted by the role (or by the tenant owner/admin wildcard).
5. Tenant-scope permissions do not require an individual branch assignment. Branch-scope permissions require an explicit `membership_branch_access` row for the requested branch.
6. The branch assignment level must satisfy the permission's required access level. Unknown role keys, permission keys, branch IDs or access levels deny by default.

## Branch access levels

| Assignment level | Read permission | Write permission | Manager permission |
|---|---|---|---|
| `read_only` | Allowed | Denied | Denied |
| `operational` | Allowed | Allowed | Denied |
| `manager` | Allowed | Allowed | Allowed |

The database CHECK constraint accepts only these three values. New branch-access rows default to `read_only`; privileged write access must be explicitly assigned. The Laravel authorization service also treats any unknown value as deny. The branch access row is unique per `(tenant_id, membership_id, branch_id)` and has composite foreign keys proving that both referenced membership and branch belong to that tenant.

## Starter tests

`tests/Feature/MembershipAuthorizationTest.php` proves:
- Tenant-scoped catalogue read/create follows role permission grants.
- A branch-scoped permission denies when no branch assignment exists.
- A `read_only` assignment allows an authorized branch read but rejects a POS write.
- Changing that assignment to `operational` permits the authorized write.
- Unknown permission keys fail closed.

## Scope limit

The catalogue is intentionally static and server-owned. Do not let tenant administrators submit arbitrary permission strings. Full ABAC predicates, delegated role administration, temporary grants, shift windows, approval limits, resource ownership rules and complete enforcement across future domain APIs must be designed and tested as those modules are implemented. Do not infer that the current ProductPolicy proves all business resources are covered.

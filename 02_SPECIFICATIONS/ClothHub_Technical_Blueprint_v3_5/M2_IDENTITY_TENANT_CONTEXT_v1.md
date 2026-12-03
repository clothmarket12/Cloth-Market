# ClothHub M2 — Identity, tenant onboarding and country context

**Release:** v3.12 source slice  
**Status:** Partially implemented in Laravel source; PostgreSQL/PHPUnit runtime proof pending.  
**Scope:** M2 only. Global identity/control-plane routing and user-facing app screens remain open.

## 1. Purpose

M2 establishes a safe single-country starter identity and tenant onboarding lifecycle. It prevents an unverified user from entering tenant operations, prevents a tenant applicant from granting itself platform privileges, requires a platform reviewer to approve a shop before tenant access, and ensures a change-requested application can be resubmitted without silently erasing review history.

The starter data plane is configured for Pakistan (`PK`). This is a fail-closed development profile, not evidence that production data residency, local legal requirements or payment/courier integrations have been approved.

## 2. API surface

All routes remain under `/api/v1`; see `03_CODE/laravel-api/openapi/clothhub_api_v1.json` for request/response schemas. The table below lists paths relative to `/api/v1` and matches `routes/api.php`.

| Method / path | Purpose | Main controls |
|---|---|---|
| `POST /auth/register` | Create user identity | Validation, auth throttle; no tenant access yet |
| `GET /auth/email/verify/{id}/{hash}` | Verify email | Signed verification flow and auth-verification throttle |
| `POST /auth/token` | Issue Sanctum bearer token | Email verified; UUID token morph |
| `POST /auth/email/verification-notification` | Resend verification email | Authenticated identity; auth throttle |
| `DELETE /auth/token` | Revoke current token | Authenticated current token principal |
| `POST /auth/password/forgot` | Start password reset | Rate limit and no user enumeration |
| `POST /auth/password/reset` | Complete password reset | One-use token, validation, hashed password and token revocation |
| `GET /me/tenants` | List caller memberships in active country | Authenticated verified user; self membership RLS |
| `POST /tenants` | Create tenant application | Verified email, active country, terms accepted, idempotency key |
| `POST /platform/tenants/{tenant}/onboarding-review` | Platform reviewer decision | Active/effective platform role; approve/request_changes/reject |
| `POST /tenants/{tenant}/onboarding/resubmit` | Owner resubmission after changes requested | Verified active owner, latest review request_changes, idempotency key |

## 3. Tenant application transaction

A successful tenant application creates the following records atomically:

1. Tenant in `pending_review` status with immutable country code and shop slug.
2. Active owner membership linked to the verified user.
3. Primary legal entity with country and functional/base currency snapshot.
4. Default branch linked to the legal entity.
5. Main sellable stock location.
6. Owner branch-access row set to `read_only` (branch access and tenant role are independent).
7. Immutable onboarding submission snapshot and terms acceptance snapshot.
8. User-scoped idempotency record.

The application does not authorize product, inventory, POS, order, payment, seller settlement or accounting writes. Tenant entry is denied until the platform verifier approves the application.

## 4. Review and resubmission lifecycle

| Current tenant state | Review / owner operation | Result |
|---|---|---|
| `pending_review` | Platform reviewer approves | Tenant and primary legal entity become `active`; verification fields identify reviewer |
| `pending_review` | Reviewer requests changes | Tenant and primary legal entity become `restricted`; submission becomes `changes_requested`; immutable review row is added |
| `pending_review` | Reviewer rejects | Tenant and legal entity become `restricted`; submission becomes `rejected`; review row is immutable |
| `restricted` after latest `request_changes` | Active owner resubmits | Tenant/legal entity return to `pending_review`; new immutable submission number and idempotency row are created |
| `restricted` after latest `reject` | Owner tries resubmit | Denied; rejection cannot be reopened by owner |
| Any other state | Owner attempts resubmit | Denied |

Resubmission cannot change country or tenant slug. A resubmission retry with the same key and identical payload returns the original submission. Reusing the same key with a different payload is rejected. A draft reversal or partial review is never reported as a successful replay.

## 5. Database enforcement

Migration 009 creates platform memberships, tenant creation idempotency, legal entities, branch/legal-entity relationship, onboarding submissions and immutable review records. Migration 010 adds resubmission idempotency plus PostgreSQL triggers for review-controlled fields and lifecycle restrictions.

`rls_m2_identity_tenant_policies.sql` is applied after `rls_app_role_policies.sql` and `grant_runtime_role.sql`. Its policies:

- Allow tenant creation only when `owner_user_id` equals the current app user, country equals `app.active_country`, and status is `pending_review`.
- Allow the caller to bootstrap only their own active owner membership for that tenant.
- Allow platform reads/updates only to active, effective platform reviewer memberships.
- Require the transaction-local `app.platform_review=1` flag for platform write policies; database triggers independently verify role membership and constrain changed columns.
- Allow owner resubmission only when the latest immutable review decision is `request_changes`, the tenant is restricted, and the active owner is operating in that tenant context.
- Keep tenant verification fields, legal entity status and submission profile snapshots platform-controlled / immutable outside the approved state transition.
- Keep `tenant_onboarding_idempotency` scoped to current tenant and user.

Platform memberships are not self-service. Provision them out-of-band using `database/reference/bootstrap_platform_membership.sql` after staff identity vetting and approval. The runtime app role has SELECT only on `platform_memberships`.

## 6. Transaction-local RLS context

The following custom PostgreSQL settings are treated as transaction-local and explicitly reset on successful request/action/job completion:

- `app.user_id`
- `app.tenant_id`
- `app.active_country`
- `app.platform_review`

When a database exception aborts a transaction, roll back to the original transaction/savepoint rather than trying to run more SQL in the failed transaction. Request and queue middleware must not inherit context from another request/job. The PostgreSQL test suite verifies cleanup and exception rollback under the CI test role.

## 7. Country boundaries

The starter is PK-only. HTTP tenant middleware, onboarding actions and tenant job middleware compare the tenant country to the server-configured active country. A tenant ID, country in JSON, or header cannot select a database region. Multi-country routing requires a trusted global control-plane registry, identity mapping, country-aware token resolution and deployment/data-residency design. India and Bangladesh must remain disabled until those pieces and local validations are complete.

## 8. Runtime acceptance criteria

On disposable PostgreSQL 16, after running Laravel migrations, base RLS/grants and the M2 policy overlay:

- Verified users can register/verify/issue/revoke UUID Sanctum tokens; unverified users cannot issue or use tenant APIs.
- A verified user can create a pending application once; idempotent retry returns the same tenant and conflicting payload/key reuse is rejected.
- Tenant owner membership and default branch access are created correctly; branch access is `read_only`.
- Tenant owner cannot call platform review or change platform verification fields directly.
- Active platform reviewer can request changes, approve or reject; reviewer cannot rewrite tenant/legal-entity profile or the immutable submitted snapshot.
- Only the owner of a `request_changes` application can resubmit; the operation creates submission #2 and same-key retry is idempotent; rejected applications cannot be reopened.
- The complete flow runs under `clothhub_test_app`, which must be non-owner, non-superuser and `NOBYPASSRLS`.
- `tenant_onboarding_negative.sql` passes with `ON_ERROR_STOP=1`.
- HTTP and queue contexts clear user, tenant, active-country and platform-review settings on success; exceptions roll back without context leakage.
- PK data plane rejects an IN/BD tenant in HTTP, onboarding and queue paths.

## 9. Explicit non-goals / remaining work

M2 does not supply the global control plane, separate country Supabase projects, cross-country identity/token mapping, invitation lifecycle, member role editor, fine-grained enterprise custom role UX, MFA/SSO/phone OTP, KYC provider integration, user self-service UI, full Platform Admin UI, Flutter/Web integration, country legal opinions or production identity operations. These remain visible implementation/release gates.
